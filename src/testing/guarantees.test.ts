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
		expect(report?.checks[0]).toMatchObject({
			id: "revoke-all",
			state: "broken",
		});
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
	const attempt = (run: (world: { careless: boolean }) => Promise<void>) =>
		runCheck({}, { ...check, run }, () => inMemoryProvider(), 4);
	const broken = () =>
		new GuaranteeBroken({ source: "test", details: { reason: "z" } });

	test("does not accept a check its careless variant passes (#691)", async () => {
		expect((await attempt(async () => {})).state).toBe("blind");
	});

	test("nor one whose careless variant fails for another reason (#691)", async () => {
		const report = await attempt(async ({ careless }) => {
			if (careless) throw new Error("the table is missing");
		});
		expect(report.state).toBe("blind");
		expect(report.reason).toContain("the table is missing");
	});

	test("accepts one that finds the careless variant broken (#691)", async () => {
		const report = await attempt(async ({ careless }) => {
			if (careless) throw broken();
		});
		expect(report).toEqual({ id: "try", state: "holds" });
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
