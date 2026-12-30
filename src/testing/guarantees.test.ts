import { describe, expect, it, test } from "bun:test";
import type { IRepositoryProvider } from "../adapters";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	wrapProvider,
} from "../index";
import { runCheck } from "./guarantees/run";
import {
	faultyProvider,
	GuaranteeBroken,
	type GuaranteeWorld,
	guaranteeEntities,
	guarantees,
	guaranteesContract,
	type ProviderFault,
	runGuarantees,
} from "./index";

guaranteesContract({ describe, it, expect }, () => inMemoryProvider());

describe("the list", () => {
	test("has an entry for each guarantee of the table of the README (#691)", () => {
		const ids = guarantees.map(({ id }) => id);
		expect(ids).toEqual([...new Set(ids)]);
		for (const id of [
			"masked-values",
			"undeclared-keys",
			"error-statuses",
			"unique-keys",
			"ownership",
		]) {
			expect(ids).toContain(id);
		}
	});

	test("has an entry for stock and seats (#691)", () => {
		const ids = guarantees.map(({ id }) => id);
		expect(ids).toContain("stock");
		expect(ids).toContain("seats");
	});

	test("each guarantee has a check with calls at once or a failure, and what its careless variant does (#691)", () => {
		for (const { checks } of guarantees) {
			expect(checks.length).toBeGreaterThan(0);
			for (const { holds, careless } of checks) {
				expect([holds.length > 0, careless.length > 0]).toEqual([true, true]);
			}
		}
	});

	test("names each entity it stores once (#691)", () => {
		const names = guaranteeEntities.map(({ name }) => name);
		expect(names).toEqual([...new Set(names)]);
	});
});

describe("runGuarantees", () => {
	test("tells a provider that does not keep a guarantee (#691)", async () => {
		const forgetful = () =>
			wrapProvider(inMemoryProvider(), {
				// Reads as if every row were there once.
				around: async ({ operation }, next) =>
					(operation === "count" ? 2 : await next()) as never,
			});
		const [report] = await runGuarantees(forgetful, { only: ["unique-keys"] });
		expect(report?.state).toBe("broken");
		expect(report?.checks[0]).toMatchObject({
			id: "race",
			state: "broken",
			reason: "GuaranteeBroken: rows with the value: expected 1, found 2.",
		});
	});

	test("says what a provider without a capability does not offer (#691)", async () => {
		const plain = () => {
			const provider = inMemoryProvider();
			const { transactions: _, ...capabilities } = provider.capabilities;
			return Object.defineProperties(
				{},
				{
					...Object.getOwnPropertyDescriptors(provider),
					capabilities: { value: capabilities },
				},
			) as IRepositoryProvider;
		};
		const reports = await runGuarantees(plain, {
			only: ["outbox", "limits", "unique-keys"],
		});
		expect(reports.map(({ state }) => state)).toEqual([
			"not-offered",
			"limited",
			"holds",
		]);
	});

	/** In memory, with `operation` done by `instead`. */
	const altered = (
		operations: readonly string[],
		instead: (
			inner: IRepositoryProvider,
			call: { operation: string; context: never; args: readonly unknown[] },
		) => unknown,
	) => {
		const alter = (inner: IRepositoryProvider): IRepositoryProvider =>
			wrapProvider(inner, {
				around: async (call, next) =>
					(operations.includes(call.operation)
						? await instead(inner, call as never)
						: await next()) as never,
			});
		return () => alter(inMemoryProvider());
	};
	const withoutTenant = (
		inner: IRepositoryProvider,
		{ operation, context, args }: Parameters<Parameters<typeof altered>[1]>[1],
	) => {
		const [first, ...rest] = args;
		const query = first as { where?: Record<string, unknown> };
		const reads = ["findOne", "findMany", "count"].includes(operation);
		const { tenantId: _, ...where } = (reads && query?.where) || {};
		const given = reads ? { ...query, where } : first;
		const over = { ...(context as object), scope: undefined };
		return (inner as unknown as Record<string, (...all: unknown[]) => unknown>)[
			operation
		]?.(over, given, ...rest);
	};

	for (const operation of [
		"findOne",
		"findMany",
		"count",
		"increment",
		"patch",
	]) {
		test(`tells a provider whose ${operation} ignores the tenant (#691)`, async () => {
			const [report] = await runGuarantees(
				altered([operation], withoutTenant),
				{ only: ["tenants"] },
			);
			expect(report?.state).toBe("broken");
		});
	}

	/** In memory, with what `writeMany` is asked for changed, also in a transaction. */
	const overMany =
		(
			change: (where: { stock?: unknown }, write: { bounds?: unknown }) => void,
		) =>
		() =>
			wrapProvider(inMemoryProvider(), {
				around: async ({ operation, args }, next) => {
					if (operation === "writeMany") {
						const [query, write] = args as [never, never];
						change((query as { where: object }).where, write);
					}
					return (await next()) as never;
				},
			});
	const stockStates = async (make: () => IRepositoryProvider) => {
		const [report] = await runGuarantees(make, { only: ["stock"] });
		return Object.fromEntries(
			(report?.checks ?? []).map(({ id, state }) => [id, state]),
		);
	};

	test("tells a provider whose writeMany ignores the where (#691)", async () => {
		const provider = overMany((where, write) => {
			delete where.stock;
			delete write.bounds;
		});
		expect((await stockStates(provider))["last-unit"]).toBe("broken");
	});

	test("tells a provider whose writeMany ignores the bounds (#691)", async () => {
		const provider = overMany((_, write) => delete write.bounds);
		expect(await stockStates(provider)).toMatchObject({
			"last-unit": "holds",
			floor: "broken",
			"stopped-halfway": "holds",
		});
	});

	test("stock is not offered without many (#691)", async () => {
		const plain = () => {
			const provider = inMemoryProvider();
			const { many: _, ...capabilities } = provider.capabilities;
			return Object.defineProperties(
				{},
				{
					...Object.getOwnPropertyDescriptors(provider),
					capabilities: { value: capabilities },
				},
			) as IRepositoryProvider;
		};
		const [report] = await runGuarantees(plain, { only: ["stock"] });
		expect(report?.state).toBe("not-offered");
	});

	test("tells a provider whose transactions do not hold the team (#691)", async () => {
		// No lock on the row, and transactions that run side by side. A slow
		// count, so that every caller counts before one of them writes.
		const provider = () => {
			const loose: IRepositoryProvider = wrapProvider(inMemoryProvider(), {
				around: async ({ operation, args }, next) => {
					if (operation === "findOne") {
						delete (args[0] as { lock?: boolean }).lock;
					}
					const result = await next();
					if (operation === "count") await Bun.sleep(50);
					return result as never;
				},
			});
			const open: IRepositoryProvider = Object.defineProperties(
				{},
				{
					...Object.getOwnPropertyDescriptors(loose),
					transaction: {
						value: (run: (child: IRepositoryProvider) => unknown) => run(open),
					},
				},
			) as IRepositoryProvider;
			return open;
		};
		const [report] = await runGuarantees(provider, { only: ["seats"] });
		const join = report?.checks.find(({ id }) => id === "join");
		expect(join?.state).toBe("broken");
		expect(join?.reason).toStartWith("GuaranteeBroken: members: expected 3");
	});

	test("seats is not offered without locks (#691)", async () => {
		const plain = () => {
			const provider = inMemoryProvider();
			const { locks: _, ...capabilities } = provider.capabilities;
			return Object.defineProperties(
				{},
				{
					...Object.getOwnPropertyDescriptors(provider),
					capabilities: { value: capabilities },
				},
			) as IRepositoryProvider;
		};
		const [report] = await runGuarantees(plain, { only: ["seats"] });
		expect(report?.state).toBe("not-offered");
	});

	test("tells a link that opened a session before it was marked (#691)", async () => {
		// The mark is lost: the first use left the link as it was.
		const provider = altered(["update"], () => undefined);
		const [report] = await runGuarantees(provider, {
			only: ["single-use-links"],
		});
		expect(
			report?.checks.find(({ id }) => id === "stopped-halfway"),
		).toMatchObject({
			state: "broken",
			reason: "GuaranteeBroken: sessions: expected 0, found 1.",
		});
	});

	/** Whether `where`, of the query of a read, asks with one of `words`. */
	const asksWith = (query: unknown, words: readonly string[]) => {
		const where = (query as { where?: object } | undefined)?.where;
		return words.some((word) => JSON.stringify(where)?.includes(`"${word}":`));
	};
	for (const words of [["or"], ["not"], ["gte", "lt"]]) {
		test(`tells a provider that forgets the tenant beside ${words.join(", ")} (#691)`, async () => {
			const provider = altered(["findMany", "count"], (inner, call) =>
				asksWith(call.args[0], words)
					? withoutTenant(inner, call)
					: (inner as never as Record<string, (...all: unknown[]) => unknown>)[
							call.operation
						]?.(call.context, ...call.args),
			);
			const [report] = await runGuarantees(provider, {
				only: ["tenant-conditions"],
			});
			expect(report?.state).toBe("broken");
		});
	}

	test("does not run a check whose operators the provider lacks (#691)", async () => {
		const plain = () => {
			const provider = inMemoryProvider();
			const capabilities = { ...provider.capabilities, operators: ["gt"] };
			return Object.defineProperties(
				{},
				{
					...Object.getOwnPropertyDescriptors(provider),
					capabilities: { value: capabilities },
				},
			) as IRepositoryProvider;
		};
		const reports = await runGuarantees(plain, {
			only: ["tenant-conditions", "cursors"],
		});
		expect(reports.map(({ state }) => state)).toEqual([
			"not-offered",
			"not-offered",
		]);
	});

	test("tells a cursor that skips a row between two pages (#691)", async () => {
		const provider = altered(["findMany"], async (inner, { context, args }) => {
			const query = args[0] as { after?: unknown };
			const rows = await inner.findMany(context, query as never);
			return query.after ? rows.slice(1) : rows;
		});
		const [report] = await runGuarantees(provider, { only: ["cursors"] });
		expect(report?.checks[0]).toMatchObject({ id: "race", state: "broken" });
		expect(report?.checks[0]?.reason).toContain("GuaranteeBroken: rows given");
	});

	test("tells a store that says a write was done when another came first (#691)", async () => {
		const provider = () =>
			wrapProvider(inMemoryProvider(), {
				around: async ({ operation, args }, next) =>
					(operation === "update"
						? await next().catch(() => args[0])
						: await next()) as never,
			});
		const reports = await runGuarantees(provider, {
			only: ["second-factor", "password-reset", "single-use-links"],
		});
		expect(reports.map(({ state }) => state)).toEqual([
			"broken",
			"broken",
			"broken",
		]);
	});

	test("tells a link that is not marked as used, for a password and for an email (#691)", async () => {
		const provider = altered(["update"], () => undefined);
		const reports = await runGuarantees(provider, {
			only: ["password-reset", "email-change"],
		});
		expect(reports.map(({ state }) => state)).toEqual(["broken", "broken"]);
	});

	test("tells sessions that stay after they were ended (#691)", async () => {
		const provider = altered(["remove"], () => undefined);
		const [report] = await runGuarantees(provider, {
			only: ["ended-sessions"],
		});
		expect(report?.checks.map(({ state }) => state)).toEqual([
			"broken",
			"broken",
		]);
	});

	test("tells a delivery of a webhook that is lost (#691)", async () => {
		const provider = () =>
			wrapProvider(inMemoryProvider(), {
				around: async ({ operation, context }, next) =>
					(operation === "insert" && context.entity.name === "Delivery"
						? undefined
						: await next()) as never,
			});
		const [report] = await runGuarantees(provider, { only: ["webhooks"] });
		expect(report?.state).toBe("broken");
	});

	const check = {
		id: "try",
		kind: "concurrency",
		holds: "x",
		careless: "y",
	} as const;
	const attempt = (run: (world: GuaranteeWorld) => Promise<void>) =>
		runCheck({}, { ...check, run }, () => inMemoryProvider(), 4);
	/** Four callers that meet, as a check with calls at once has to have. */
	const met = async ({ meet }: GuaranteeWorld) => {
		const arrive = meet();
		await Promise.all([arrive(), arrive(), arrive(), arrive()]);
	};
	const broken = () =>
		new GuaranteeBroken({ source: "test", details: { reason: "z" } });

	test("does not accept a check its careless variant passes (#691)", async () => {
		const report = await attempt(met);
		expect(report.state).toBe("blind");
		expect(report.reason).toContain("passed too");
	});

	test("nor one whose careless variant fails for another reason (#691)", async () => {
		const report = await attempt(async (world) => {
			await met(world);
			if (world.careless) throw new Error("the table is missing");
		});
		expect(report.state).toBe("blind");
		expect(report.reason).toContain("the table is missing");
	});

	test("accepts one that finds the careless variant broken (#691)", async () => {
		const report = await attempt(async (world) => {
			await met(world);
			if (world.careless) throw broken();
		});
		expect(report).toEqual({ id: "try", state: "holds" });
	});

	/** What a race says of callers that each run `call` over a repository of notes. */
	const raced = (
		call: (world: GuaranteeWorld) => (n: number) => Promise<unknown>,
	) =>
		attempt(async (world) => {
			if (world.careless) throw broken();
			const one = call(world);
			await Promise.all([0, 1, 2, 3].map(one));
		});
	class Seat extends entityOf(blueprintOf((ctx) => ({ row: ctx.string }))) {}
	const seatsOf = (provider: IRepositoryProvider) =>
		repositoryOf({
			entity: Seat,
			provider,
			actions: ["create", "count", "findMany"],
		});
	const reads = ({ operation }: { operation: string }) => operation === "count";

	test("does not count a race whose callers never met (#691)", async () => {
		const nowhere = await raced(({ provider }) => {
			const Seats = seatsOf(provider);
			return () => Seats.create({ row: "a" });
		});
		expect(nowhere).toEqual({
			id: "try",
			state: "blind",
			reason: "The callers did not overlap. It has no place where they meet.",
		});
		const three = await raced(({ crowd }) => {
			const Seats = seatsOf(crowd(reads));
			return async (n) => (n === 3 ? undefined : Seats.count());
		});
		expect(three.state).toBe("blind");
		expect(three.reason).toContain("Of 4 callers, 3 met.");
	});

	test("nor one where a caller wrote before all had read (#691)", async () => {
		const report = await raced(({ crowd }) => {
			const Seats = seatsOf(crowd(reads));
			return async (n) => {
				if (n === 3) {
					await new Promise((resolve) => setTimeout(resolve, 20));
					await Seats.create({ row: "a" });
				}
				await Seats.count();
			};
		});
		expect(report.state).toBe("blind");
		expect(report.reason).toContain("wrote before all had read");
	});

	test("nor one where nothing ran between a read and its write (#691)", async () => {
		const report = await raced(({ between }) => {
			const Seats = seatsOf(between(reads, async () => {}));
			return () => Seats.count();
		});
		expect(report.state).toBe("blind");
		expect(report.reason).toContain("Nothing ran between");
	});

	test("each caller of a crowd has read before one writes (#691)", async () => {
		const seen: number[] = [];
		const report = await raced(({ crowd }) => {
			const Seats = seatsOf(crowd(reads));
			return async () => {
				seen.push(await Seats.count());
				await Seats.create({ row: "a" });
			};
		});
		expect(report.state).toBe("holds");
		expect(seen).toEqual([0, 0, 0, 0]);
	});

	test("refuses a name it does not have, and too few callers (#691)", async () => {
		const make = () => inMemoryProvider();
		expect(runGuarantees(make, { only: ["nothing"] })).rejects.toThrow(
			'No guarantee is called "nothing".',
		);
		expect(runGuarantees(make, { callers: 1 })).rejects.toThrow(
			"Expected callers",
		);
	});
});

describe("faultyProvider", () => {
	class Row extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.string })),
		{
			name: "Row",
		},
	) {}
	const rowsOf = (provider: IRepositoryProvider) =>
		repositoryOf({ entity: Row, provider, actions: ["create", "findMany"] });
	const storedIn = async (provider: IRepositoryProvider) =>
		(await rowsOf(provider).findMany()).map(({ name }) => name);
	/** Writes `a`, then `b`, in a transaction or not. */
	const write = async (provider: IRepositoryProvider, inside: boolean) => {
		const both = async (over: IRepositoryProvider) => {
			await rowsOf(over).create({ name: "a" });
			await rowsOf(over).create({ name: "b" });
		};
		if (inside) await provider.transaction?.(both);
		else await both(provider);
	};

	const cases: [ProviderFault["at"], boolean, string[]][] = [
		["before-commit", false, []],
		["after-commit", false, ["a"]],
		["mid-batch", false, ["a"]],
		["before-commit", true, []],
		["after-commit", true, ["a", "b"]],
		["mid-batch", true, []],
	];
	for (const [at, inside, left] of cases) {
		const where = inside ? "in a transaction" : "in writes of their own";
		test(`${at}, ${where}: a process that stops leaves ${JSON.stringify(left)} (#691)`, async () => {
			const store = inMemoryProvider();
			const { provider, happened } = faultyProvider(store, { at });
			let answered = false;
			const answer = () => {
				answered = true;
			};
			void write(provider, inside).then(answer, answer);
			await happened;
			expect(await storedIn(store)).toEqual(left);
			// The process is gone: nothing else of it reaches the store.
			void rowsOf(provider).create({ name: "late" }).then(answer, answer);
			await Bun.sleep(5);
			expect([answered, await storedIn(store)]).toEqual([false, left]);
			await write(store, inside);
			expect(await storedIn(store)).toEqual([...left, "a", "b"]);
		});

		test(`${at}, ${where}: a lost connection is an error and leaves ${JSON.stringify(left)} (#691)`, async () => {
			const store = inMemoryProvider();
			const { provider, happened } = faultyProvider(store, {
				at,
				as: "error",
			});
			expect(write(provider, inside)).rejects.toThrow("connection");
			await happened;
			expect(await storedIn(store)).toEqual(left);
			await rowsOf(provider).create({ name: "next" });
			expect(await storedIn(store)).toEqual([...left, "next"]);
		});
	}

	test("a write lost in a transaction undoes it, also when the work goes on (#691)", async () => {
		const store = inMemoryProvider();
		const { provider } = faultyProvider(store, {
			at: "mid-batch",
			as: "error",
		});
		const work = provider.transaction?.(async (inside) => {
			await rowsOf(inside).create({ name: "a" });
			await rowsOf(inside)
				.create({ name: "b" })
				.catch(() => {});
		});
		expect(work).rejects.toThrow("connection");
		await work?.catch(() => {});
		expect(await storedIn(store)).toEqual([]);
	});

	test("counts only the writes of `on`, up to `nth` (#691)", async () => {
		const store = inMemoryProvider();
		const { provider, happened } = faultyProvider(store, {
			at: "before-commit",
			on: ({ operation, entity, args }) =>
				operation === "insert" &&
				entity === "Row" &&
				(args[0] as { name: string }).name === "b",
			nth: 2,
		});
		await write(provider, false);
		void write(provider, false);
		await happened;
		expect(await storedIn(store)).toEqual(["a", "b", "a"]);
	});
});
