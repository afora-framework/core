import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	type InMemoryProvider,
	InvalidRepositoryQuery,
	inMemoryProvider,
	RepositoryOf,
	type RepositoryWhere,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { spyProvider } from "../../testing";

class Task extends entityOf(
	blueprintOf((ctx) => ({
		code: ctx.string,
		title: ctx.string,
		status: ctx.enumOf(["open", "done", "cancelled"]),
		urgent: ctx.boolean,
		points: ctx.integer,
		assignee: ctx.optional.string,
		author: ctx.string,
		due: ctx.optional.dateTime,
		tags: ctx.optionalOf(ctx.listOf(ctx.string)),
		data: ctx.optional.json,
	})),
	{ name: "Task", unique: ["code"], change: ["points"] },
) {}

const ACTIONS = [
	"create",
	"findByCode",
	"findMany",
	"findPage",
	"findCursor",
	"count",
	"exists",
	"explain",
	"patch",
] as const;

const tasksOf = (provider = inMemoryProvider()) =>
	repositoryOf({
		entity: Task,
		provider,
		actions: ACTIONS,
		indexes: {
			byAssignee: { where: ["assignee"], orderBy: "points" },
			byAuthor: { where: ["author"] },
			byPoints: { where: [], orderBy: "points" },
		},
	});

const task = (code: string, rest: object = {}) => ({
	code,
	title: code,
	status: "open" as const,
	urgent: false,
	points: 1,
	author: "bob",
	...rest,
});

const codes = (found: readonly { readonly code: string }[]) =>
	found.map(({ code }) => code);

const reasonOf = async (call: Promise<unknown>) => {
	const error = await call.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	expect(error).toBeInstanceOf(InvalidRepositoryQuery);
	return (error as { details: { reason: string } }).details.reason;
};

describe("or and not in where", () => {
	test("give what they ask for, in every query (#661)", async () => {
		const Tasks = tasksOf();
		for (const given of [
			task("a", { assignee: "ana" }),
			task("b", { author: "ana", status: "cancelled" }),
			task("c", { assignee: "ana", author: "ana", points: 3 }),
			task("d", { urgent: true, status: "done" }),
		]) {
			await Tasks.create(given);
		}
		const orderBy = [{ key: "code" }] as const;
		const mine = [{ assignee: "ana" }, { author: "ana" }] as const;
		const where = { or: mine, status: { not: "cancelled" } } as const;
		expect(codes(await Tasks.findMany({ where, orderBy }))).toEqual(["a", "c"]);
		expect(await Tasks.count({ where })).toBe(2);
		expect(await Tasks.exists({ where })).toBe(true);
		const page = await Tasks.findPage({
			where: { or: mine },
			orderBy,
			limit: 2,
		});
		expect([codes(page.items), page.total]).toEqual([["a", "b"], 3]);
		const found = async (given: RepositoryWhere<typeof Task>) =>
			codes(await Tasks.findMany({ where: given, orderBy }));
		expect(await found({ assignee: { not: "eve" } })).toEqual(["a", "c"]);
		expect(await found({ urgent: { not: true } })).toEqual(["a", "b", "c"]);
		expect(await found({ status: { not: { in: ["open", "done"] } } })).toEqual([
			"b",
		]);
		expect(
			await found({ or: [{ points: { gte: 2 } }, { code: "d" }] }),
		).toEqual(["c", "d"]);
	});

	test("a cursor gives a row of two branches once, and agrees with the count (#661)", async () => {
		const Tasks = tasksOf();
		for (let index = 0; index < 9; index++) {
			await Tasks.create(
				task(`t${index}`, {
					points: index % 3,
					...(index % 2 === 0 ? { assignee: "ana" } : {}),
					author: index % 4 === 0 ? "ana" : "bob",
				}),
			);
		}
		const where = {
			or: [{ assignee: "ana" }, { author: "ana" }, { points: 2 }],
		};
		const seen: string[] = [];
		let after: string | undefined;
		do {
			const page = await Tasks.findCursor({
				where,
				orderBy: [{ key: "points", direction: "desc" }],
				limit: 2,
				...(after === undefined ? {} : { after }),
			});
			seen.push(...codes(page.items));
			after = page.next;
		} while (after !== undefined);
		expect(new Set(seen).size).toBe(seen.length);
		expect(seen.length).toBe(await Tasks.count({ where }));
		expect([...seen].sort()).toEqual(["t0", "t2", "t4", "t5", "t6", "t8"]);
	});

	test("a missing value matches nothing, also under not (#661)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const Tasks = tasksOf(spy as never);
		await Tasks.create(task("a"));
		const before = spy.calls("Task").length;
		for (const where of [
			{ code: { not: undefined } },
			{ code: { not: null } },
			{ code: { not: { in: undefined } } },
			{ code: { not: { in: ["b", undefined] } } },
			{ or: [] },
			{ or: undefined },
			{ or: [{ code: undefined }, { code: { not: null } }] },
		]) {
			expect(await Tasks.findMany({ where } as never)).toEqual([]);
			expect(await Tasks.count({ where } as never)).toBe(0);
		}
		expect(spy.calls("Task")).toHaveLength(before);
		expect(
			codes(
				await Tasks.findMany({
					where: { or: [{ code: undefined }, { code: "a" }] },
				} as never),
			),
		).toEqual(["a"]);
	});

	test("refuse a nested or, an empty branch and what is not a list or a value (#661)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const Tasks = tasksOf(spy as never);
		for (const [where, reason] of [
			[{ or: [{ or: [{ code: "a" }] }] }, 'cannot hold another "or"'],
			[{ or: [{ code: "a" }, {}] }, 'Branch 1 of "or" needs a condition'],
			[{ or: { code: "a" } }, '"or" takes a list'],
			[{ or: ["a"] }, "needs a condition"],
			[{ or: [{ missing: 1 }] }, 'Unknown query field "missing"'],
			[{ or: [{ points: { gte: "1" } }] }, '"gte" of "points"'],
			[{ code: { not: "a", gt: "b" } }, '"not" of "code" goes with no other'],
			[{ code: { not: { gt: "b" } } }, '"not" of "code" takes a value or'],
			[{ code: { not: { in: "b" } } }, "takes a list"],
			[{ tags: { not: "a" } }, '"tags" does not hold a scalar'],
			[{ not: { code: "a" } }, 'Unknown query field "not"'],
		] as const) {
			expect(await reasonOf(Tasks.findMany({ where } as never))).toContain(
				reason,
			);
		}
		expect(await reasonOf(Tasks.findByCode({ not: "a" } as never))).toContain(
			"{ not }: use findMany",
		);
		for (const where of [{ or: [{ points: 1 }] }, { points: { not: 1 } }]) {
			await reasonOf(Tasks.patch("x", { points: 1 }, { where } as never));
		}
		expect(spy.calls("Task")).toEqual([]);
	});

	test("a value of another type under not is refused, and not left unsaid (#661)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const Tasks = tasksOf(spy as never);
		for (const [where, expected] of [
			[{ points: { not: "1" } }, "takes an integer"],
			[{ points: { not: 1.5 } }, "takes an integer"],
			[{ points: { not: { in: [1, "2"] } } }, "takes an integer"],
			[{ points: { not: { in: ["2", undefined] } } }, "takes an integer"],
			[{ code: { not: 1 } }, "takes a text"],
			[{ urgent: { not: "true" } }, "takes true or false"],
			[{ status: { not: "opened" } }, 'takes "open" or "done"'],
			[{ due: { not: "2027-01-01" } }, "takes an ISO 8601 date and time"],
			[{ or: [{ points: { not: "1" } }] }, "takes an integer"],
		] as const) {
			for (const read of ["findMany", "count", "explain"] as const) {
				expect(
					await reasonOf(Tasks[read]({ where } as never) as Promise<unknown>),
				).toContain(expected);
			}
		}
		expect(spy.calls("Task")).toEqual([]);
	});

	test("a date with a time under not compares by time, given in any form (#661)", async () => {
		const Tasks = tasksOf();
		const due = "2027-01-01T00:00:00.000Z";
		await Tasks.create(task("a", { due }));
		await Tasks.create(task("b", { due: "2027-01-02T00:00:00.000Z" }));
		for (const not of [
			due,
			new Date(due),
			"2027-01-01T00:00:00Z",
			"2026-12-31T21:00:00-03:00",
			{ in: [new Date(due)] },
		]) {
			expect(codes(await Tasks.findMany({ where: { due: { not } } }))).toEqual([
				"b",
			]);
		}
	});

	test("a date and time stored in another form is not both a value and its not (#661)", async () => {
		const Tasks = tasksOf();
		const due = "2027-01-01T00:00:00Z";
		await Tasks.create(task("a", { due }));
		await Tasks.create(task("b", { due: "2027-01-02T00:00:00.000Z" }));
		expect(codes(await Tasks.findMany({ where: { due } }))).toEqual(["a"]);
		for (const not of [due, { in: [due] }]) {
			expect(codes(await Tasks.findMany({ where: { due: { not } } }))).toEqual([
				"b",
			]);
		}
	});

	test("without its indexes, a store that filters no row by an operator scans for one (#661)", async () => {
		const memory = inMemoryProvider();
		const Tasks = tasksOf({
			...memory,
			capabilities: {
				...memory.capabilities,
				indexedOperators: true,
				indexes: false,
			},
		} as InMemoryProvider);
		const index = { access: "index", index: "byAuthor" } as const;
		const or = [{ points: 1 }, { points: 2 }];
		for (const [where, plan] of [
			[{ author: "ana" }, index],
			[{ author: "ana", or: [] }, index],
			[{ author: "ana", points: { not: 1 } }, { access: "scan" }],
			[{ author: "ana", or }, { access: "scan" }],
			[{ code: "a", points: { not: 1 }, or }, { access: "unique" }],
		] as const) {
			expect(await Tasks.explain({ where })).toEqual(plan);
		}
	});

	test("explain agrees with a provider that reads no branch by itself (#661)", async () => {
		const memory = inMemoryProvider();
		const Tasks = tasksOf({
			...memory,
			capabilities: { ...memory.capabilities, indexedOperators: true },
		} as InMemoryProvider);
		const or = [{ assignee: "ana" }, { author: "ana" }];
		expect(await Tasks.explain({ where: { or } })).toEqual({ access: "scan" });
		expect(
			await Tasks.explain({ where: { or: [{ id: "a" }, { code: "b" }] } }),
		).toEqual({ access: "scan" });
		expect(await Tasks.explain({ where: { author: "ana", or } })).toEqual({
			access: "index",
			index: "byAuthor",
		});
	});

	test("an object is the value of a key that holds one (#661)", async () => {
		const Tasks = tasksOf();
		await Tasks.create(task("a", { data: { not: 1 } }));
		await Tasks.create(task("b", { data: 2 }));
		expect(
			codes(await Tasks.findMany({ where: { data: { not: 1 } } })),
		).toEqual(["a"]);
	});

	test("or is the key of an entity that has one, and not an operator (#661)", async () => {
		class Gate extends entityOf(
			blueprintOf((ctx) => ({ or: ctx.string, name: ctx.string })),
		) {}
		const Gates = repositoryOf({
			entity: Gate,
			provider: inMemoryProvider(),
			actions: ["create", "findMany", "findManyByOr"],
			indexes: { byOr: { where: ["or"] } },
		});
		await Gates.create({ or: "x", name: "1" });
		await Gates.create({ or: "y", name: "2" });
		const names = async (or: RepositoryWhere<typeof Gate>["or"]) =>
			(await Gates.findMany({ where: { or } })).map(({ name }) => name);
		expect(await names("x")).toEqual(["1"]);
		expect(await names({ in: ["y"] })).toEqual(["2"]);
		expect(await Gates.findManyByOr("y")).toHaveLength(1);
		// @ts-expect-error: a list is no value of the key.
		await Gates.findMany({ where: { or: [{ name: "1" }] } }).catch(() => []);
	});

	test("explain plans the conditions beside the or, then each branch (#661)", async () => {
		const Tasks = tasksOf();
		const plan = (where: RepositoryWhere<typeof Task>, orderBy?: "points") =>
			Tasks.explain({
				where,
				...(orderBy === undefined ? {} : { orderBy: [{ key: orderBy }] }),
			});
		const mine = [{ assignee: "ana" }, { author: "ana" }];
		// Served by themselves: the or only filters.
		expect(await plan({ code: "a", or: [{ title: "x" }] })).toEqual({
			access: "unique",
		});
		expect(await plan({ assignee: "ana", or: [{ title: "x" }] })).toEqual({
			access: "index",
			index: "byAssignee",
		});
		expect(await plan({ or: mine })).toEqual({
			access: "index",
			branches: [
				{ access: "index", index: "byAssignee" },
				{ access: "index", index: "byAuthor" },
			],
		});
		expect(await plan({ or: [{ id: "a" }, { code: "b" }] })).toEqual({
			access: "unique",
			branches: [{ access: "id" }, { access: "unique" }],
		});
		expect(await plan({ or: [] })).toEqual({ access: "id", branches: [] });
		// One branch no index serves, or not in the order asked.
		expect(await plan({ or: [...mine, { title: "x" }] })).toEqual({
			access: "scan",
		});
		expect(await plan({ or: mine }, "points")).toEqual({ access: "scan" });
		// not leaves most of the rows in: it never picks an index.
		for (const where of [
			{ code: { not: "a" } },
			{ assignee: { not: "ana" } },
			{ or: [{ author: "ana" }, { assignee: { not: "ana" } }] },
		]) {
			expect(await plan(where)).toEqual({ access: "scan" });
		}
	});

	test('scans: "reject" refuses an or with a branch no index serves (#661)', async () => {
		const spy = spyProvider(inMemoryProvider());
		const Strict = repositoryOf({
			entity: Task,
			provider: spy,
			actions: ["findMany"],
			indexes: { byAuthor: { where: ["author"] } },
			scans: "reject",
		});
		const or = [{ author: "ana" }, { title: "x" }];
		expect(await reasonOf(Strict.findMany({ where: { or } }))).toContain(
			"would read every row",
		);
		expect(spy.calls("Task")).toEqual([]);
		await Strict.findMany({ where: { or: [{ author: "ana" }, { id: "x" }] } });
		expect(await Strict.findMany({ where: { or: [] } })).toEqual([]);
	});

	test("a provider that does not list the operator is not called (#661)", async () => {
		const memory = inMemoryProvider();
		const spy = spyProvider({
			...memory,
			capabilities: {
				...memory.capabilities,
				operators: ["gt", "gte", "lt", "lte"],
			},
		} as InMemoryProvider);
		const Tasks = tasksOf(spy as never);
		expect(
			await reasonOf(Tasks.findMany({ where: { code: { not: "a" } } })),
		).toContain('does not serve "not"');
		expect(
			await reasonOf(
				Tasks.findMany({
					where: { or: [{ code: "a" }, { title: { not: "b" } }] },
				}),
			),
		).toContain('does not serve "or", "not"');
		expect(spy.calls("Task")).toEqual([]);
	});

	test("the type takes them where they mean something (#661)", () => {
		type Where = RepositoryWhere<typeof Task>;
		expectTypeOf<{ status: { not: "open" } }>().toExtend<Where>();
		expectTypeOf<{
			status: { not: { in: ["open"] } };
		}>().toExtend<Where>();
		expectTypeOf<{ urgent: { not: true } }>().toExtend<Where>();
		expectTypeOf<{
			or: [{ code: "a" }, { points: { gte: 1 } }];
		}>().toExtend<Where>();
		expectTypeOf<{ due: { not: Date } }>().toExtend<Where>();
		expectTypeOf<{ points: { not: Date } }>().not.toExtend<Where>();
		expectTypeOf<{ status: { not: "other" } }>().not.toExtend<Where>();
		expectTypeOf<{ tags: { not: "a" } }>().not.toExtend<Where>();
		expectTypeOf<{ or: [{ code: 1 }] }>().not.toExtend<Where>();
		const Tasks = tasksOf();
		// @ts-expect-error: an or holds no other.
		const nested = () => Tasks.count({ where: { or: [{ or: [] }] } });
		// @ts-expect-error: findBy<Key> takes a value.
		const one = () => Tasks.findByCode({ not: "a" });
		expect([nested, one]).toHaveLength(2);
	});
});

describe("or and not in the steps of a use case", () => {
	const Tasks = tasksOf();
	const settings = {
		name: "CountMine",
		blueprint: blueprintOf((ctx) => ({
			me: ctx.optional.string,
			but: ctx.string,
			points: ctx.integer,
		})),
		response: blueprintOf((ctx) => ({ count: ctx.integer })),
		dependencies: { tasks: Tasks },
		strictSteps: true,
	} as const;

	test("take references at any depth, and strictSteps checks them (#661)", async () => {
		await Tasks.create(task("a", { assignee: "ana" }));
		await Tasks.create(task("b", { author: "ana" }));
		await Tasks.create(task("c"));
		class CountMine extends useCaseOf({
			...settings,
			steps: [
				{
					find: "tasks.count",
					args: [
						{
							where: {
								or: [{ assignee: "$input.me" }, { author: "$input.me" }],
								code: { not: "$input.but" },
							},
						},
					],
					as: "count",
				},
				{ return: { count: "$count" } },
			],
		}) {}
		const count = async (input: { me?: string; but: string }) =>
			(await CountMine.run({ points: 1, ...input })).count;
		expect(await count({ me: "ana", but: "z" })).toBe(2);
		expect(await count({ me: "ana", but: "b" })).toBe(1);
		expect(await count({ but: "z" })).toBe(0);
		useCaseOf({
			...settings,
			steps: [
				{
					find: "tasks.count",
					// @ts-expect-error: points is an integer, and code a text.
					args: [{ where: { or: [{ code: "$input.points" }] } }],
					as: "count",
				},
				{ return: { count: "$count" } },
			],
		});
	});
});

describe("or, not and the rows a repository keeps out", () => {
	class Project extends entityOf(
		blueprintOf((ctx) => ({ tenant: ctx.string, name: ctx.string })),
		{ name: "Project" },
	) {}
	class Note extends entityOf(
		blueprintOf((ctx) => ({
			tenant: ctx.string,
			projectId: ctx.string,
			text: ctx.string,
			endsAt: ctx.optional.dateTime,
		})),
		{ name: "Note", expires: { at: "endsAt" } },
	) {}
	const Nothing = blueprintOf(() => ({}));
	const scope = { key: "tenant", context: "tenant" } as const;

	/** What each read of a call of the tenant "a" gives for `where`: one live note, of its own. */
	const reads = async (where: RepositoryWhere<typeof Note>) => {
		const provider = inMemoryProvider();
		const Projects = repositoryOf({
			entity: Project,
			provider,
			actions: ["create", "findMany"],
			scope,
		});
		const Declared = repositoryOf({
			entity: Note,
			provider,
			actions: [
				"create",
				"delete",
				"findMany",
				"findPage",
				"findCursor",
				"count",
				"exists",
			],
			deletion: "soft",
			parents: { projectId: { repository: Projects, onDelete: "cascade" } },
			scope,
		});
		class Notes extends RepositoryOf(Declared) {
			/** A method written by hand, over the provider. */
			raw(given: object) {
				return this.provider.findMany(this.context, { where: given });
			}
		}
		const notes = new Notes();
		const seen: Record<string, unknown> = {};
		const context = blueprintOf((ctx) => ({ tenant: ctx.string }));
		const settings = {
			blueprint: Nothing,
			response: Nothing,
			context,
			dependencies: { notes, projects: Projects },
		};
		class Seed extends useCaseOf({ name: "Seed", ...settings }) {
			override async execute() {
				const { notes, projects } = this.dependencies;
				const { id: projectId } = await projects.create({ name: "p" });
				await notes.create({ projectId, text: "live" });
				await notes.create({
					projectId,
					text: "expired",
					endsAt: "2020-01-01T00:00:00.000Z",
				});
				const gone = await notes.create({ projectId, text: "deleted" });
				await notes.delete(gone);
				return {};
			}
		}
		class Read extends useCaseOf({ name: "Read", ...settings }) {
			override async execute() {
				const { notes, projects } = this.dependencies;
				const told = (rows: readonly unknown[]) =>
					rows.map((row) => {
						const { tenant, text } = row as Note;
						return `${tenant}:${text}`;
					});
				const query = { where };
				const [project] = await projects.findMany(
					{},
					{
						include: {
							notes: { repository: notes, where },
							number: { repository: notes, where, count: true },
						},
					},
				);
				Object.assign(seen, {
					findMany: told(await notes.findMany(query)),
					findPage: told((await notes.findPage(query)).items),
					findCursor: told((await notes.findCursor(query)).items),
					include: told(project?.notes ?? []),
					included: project?.number,
					count: await notes.count(query),
					exists: await notes.exists(query),
					raw: told(await notes.raw({ ...where, text: "live" })),
				});
				return {};
			}
		}
		await Seed.run({}, { context: { tenant: "a" } });
		await Seed.run({}, { context: { tenant: "b" } });
		await Read.run({}, { context: { tenant: "a" } });
		return seen;
	};
	const own = {
		findMany: ["a:live"],
		findPage: ["a:live"],
		findCursor: ["a:live"],
		include: ["a:live"],
		included: 1,
		count: 1,
		exists: true,
		raw: ["a:live"],
	};
	const none = {
		findMany: [],
		findPage: [],
		findCursor: [],
		include: [],
		included: 0,
		count: 0,
		exists: false,
		raw: [],
	};

	test("no branch reaches a row of another tenant, a deleted nor an expired one (#661)", async () => {
		// A branch that names the other tenant, and one that is true of every row.
		const every = { text: { not: "" } };
		expect(await reads({ or: [{ tenant: "b" }, every] })).toEqual(own);
		expect(await reads({ or: [every, every] })).toEqual(own);
		expect(
			await reads({ or: [{ text: "deleted" }, { text: "expired" }, every] }),
		).toEqual(own);
		expect(await reads({ or: [{ tenant: { not: "a" } }, every] })).toEqual(own);
		// Only branches of the other tenant, or of rows that are gone.
		expect(await reads({ or: [{ tenant: "b" }] })).toEqual(none);
		expect(await reads({ or: [{ tenant: { not: "a" } }] })).toEqual(none);
		expect(
			await reads({ or: [{ endsAt: { lt: "2021-01-01T00:00:00Z" } }] }),
		).toEqual(none);
	});

	test("not on the key of the tenant is read with the tenant of the call (#661)", async () => {
		expect(await reads({ tenant: { not: "b" } })).toEqual(own);
		expect(await reads({ tenant: { not: "a" } })).toEqual(none);
		expect(await reads({ tenant: { not: { in: ["a", "c"] } } })).toEqual(none);
	});

	test("the parent of an include is no condition of a branch (#661)", async () => {
		const error = await reads({ or: [{ projectId: "x" }] }).catch(
			(thrown: unknown) => thrown,
		);
		expect(JSON.stringify(error)).toContain('cannot hold \\"projectId\\"');
	});
});
