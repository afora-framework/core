import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	type StepSpec,
	specGraphOf,
	specSchema,
	specWarnings,
	validateSpec,
} from "../src";
import { everyStepOf } from "../src/nested-steps";
import { PACKAGE_ERRORS } from "../src/try";
import { makeProject, removeProject, run } from "./project";

/** Entries with a status and versions, over `steps`. */
const cms = (steps: readonly unknown[]): Spec => ({
	version: 1,
	name: "cms",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Entry: {
			fields: {
				title: "text",
				status: { enum: ["draft", "published"] },
				ownerId: "string",
			},
			change: ["status", "title"],
		},
	},
	repositories: {
		Entries: {
			entity: "Entry",
			actions: ["findById", "findMany", "count", "create", "update"],
		},
	},
	exceptions: { NotAllowed: { layer: "use-case", message: "Not allowed." } },
	useCases: {
		Publish: {
			input: { fields: { id: "string", title: "text?" } },
			context: { fields: { userId: "string", mayPublish: "boolean?" } },
			response: { fields: { entry: "Entry" } },
			dependencies: { entries: "Entries" },
			errors: ["NotAllowed"],
			implementation: { steps: steps as StepSpec[] },
		},
	},
	commands: { Cms: { useCases: { publish: "Publish" } } },
});

const found = [
	{ find: "entries.findById", args: ["$input.id"], as: "entry" },
	{ ensure: "exists", value: "$entry", error: "NotAllowed" },
];
const done = { return: { entry: "$entry" } };
const issues = (steps: readonly unknown[]) =>
	validateSpec(cms(steps)).map(
		({ code, path }) => `${code}@${path.slice(4).join("/")}`,
	);
const warnings = (steps: readonly unknown[]) =>
	specWarnings(cms(steps)).map(({ code }) => code);

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** Generates the application of `steps`, type-checks it and loads it. */
async function build(steps: readonly unknown[], specOf = cms) {
	const spec = specOf(steps);
	expect(validateSpec(spec)).toEqual([]);
	expect(Value.Check(specSchema, spec)).toBe(true);
	const dir = await makeProject(generate(spec), {});
	projects.push(dir);
	const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
	expect(tsc.output).toBe("");
	const domain = await import(join(dir, "src/domain/index.ts"));
	expect(normalizeSpec(extractSpec(domain.App))).toEqual(normalizeSpec(spec));
	const create = (values: object) =>
		domain.App.repositories.Entries.create(
			new domain.Entry({
				title: "Hello",
				status: "draft",
				ownerId: "u1",
				...values,
			}),
		);
	const publish = (input: object, context: object = {}) =>
		domain.App.useCases.Publish.run(input, {
			context: { userId: "u1", ...context },
		});
	return { domain, create, publish };
}

describe("expressions in afora.json", () => {
	const allowed = {
		ensure: {
			or: [
				{ eq: ["$entry.ownerId", "$context.userId"] },
				{ and: [{ exists: "$input.title" }, "$context.mayPublish"] },
			],
		},
		error: "NotAllowed",
	};

	test("an ensure of an expression is generated, type-checked, run and extracted back (#358)", async () => {
		const { create, publish } = await build([...found, allowed, done]);
		const { id } = await create({});
		expect((await publish({ id })).entry.title).toBe("Hello");
		const refused = await publish({ id }, { userId: "u2" }).catch(
			(error: Error) => error,
		);
		expect(refused.name).toBe("NotAllowed");
		const context = { userId: "u2", mayPublish: true };
		expect((await publish({ id, title: "x" }, context)).entry.id).toBe(id);
	}, 120_000);

	test("an unknown reference inside one is reported where it is (#358)", () => {
		expect(
			issues([
				...found,
				{
					...allowed,
					ensure: {
						and: [{ eq: ["$entri.status", "x"] }, { not: "$input.nope" }],
					},
				},
				done,
			]),
		).toEqual([
			"unbound_reference@2/ensure/and/0/eq/0",
			"unknown_key@2/ensure/and/1/not",
		]);
		const [issue] = validateSpec(
			cms([...found, { ...allowed, ensure: { exists: "$entri" } }, done]),
		);
		expect(issue?.suggestion).toBe("$entry");
	});

	test("a tree that is not an expression is an issue, and does not fit the schema (#358)", () => {
		const wrong = [...found, { ...allowed, ensure: { equals: [1, 2] } }, done];
		expect(issues(wrong)).toEqual(["invalid_expression@2/ensure"]);
		expect(Value.Check(specSchema, cms(wrong))).toBe(false);
		expect(issues([...found, { ...allowed, value: 1 }, done])).toEqual([
			"invalid_step@2/value",
		]);
	});

	test("a condition on what was read, before a write, asks for a transaction (#358)", () => {
		const write = [
			{ change: "$entry", key: "status", value: "published" },
			{ update: "entries", value: "$entry", as: "saved" },
			{ return: { entry: "$saved" } },
		];
		const over = (ensure: unknown) =>
			warnings([...found, { ensure, error: "NotAllowed" }, ...write]);
		expect(over({ not: { eq: ["$entry.status", "published"] } })).toEqual([
			"read_then_write_without_transaction",
		]);
		expect(over({ in: [["$entry.status"], [[["draft"]]]] })).toEqual([
			"read_then_write_without_transaction",
		]);
		expect(over({ in: ["draft", [["x", ["$entry.status"]]]] })).toEqual([
			"read_then_write_without_transaction",
		]);
		// Who calls is not a value a concurrent call changes, nor is existing.
		expect(over({ eq: ["$entry.ownerId", "$context.userId"] })).toEqual([]);
		expect(over({ exists: "$entry" })).toEqual([]);
	});
});

describe("when, return and cases in afora.json", () => {
	const early = {
		when: { eq: ["$entry.status", "published"] },
		return: { entry: "$entry" },
	};
	const upsert = [
		{ find: "entries.findById", args: ["$input.id"], as: "entry" },
		{
			cases: "$entry",
			present: [
				{
					cases: "$entry.status",
					of: {
						published: [{ return: { entry: "$entry" } }],
						draft: [
							{
								when: { exists: "$input.title" },
								change: "$entry",
								key: "title",
								value: "$input.title",
							},
							{ change: "$entry", key: "status", value: "published" },
							{ update: "entries", value: "$entry", as: "saved" },
						],
					},
					default: [{ update: "entries", value: "$entry", as: "saved" }],
				},
			],
			absent: [
				{
					build: "Entry",
					values: { title: "New", status: "draft", ownerId: "$context.userId" },
					as: "built",
				},
				{
					ensure: { eq: ["$context.userId", "u1"] },
					error: "NotAllowed",
				},
				{ create: "entries", value: "$built", as: "saved" },
			],
		},
		{ return: { entry: "$saved" } },
	];

	test("they are generated, type-checked, run and extracted back (#359)", async () => {
		const { create, publish } = await build(upsert);
		const created = (
			await publish({ id: "00000000-0000-7000-8000-000000000000" })
		).entry;
		expect([created.title, created.status]).toEqual(["New", "draft"]);
		const { id } = await create({});
		const saved = (await publish({ id, title: "Changed" })).entry;
		expect([saved.title, saved.status]).toEqual(["Changed", "published"]);
		// Published already, so it answers before the change.
		expect((await publish({ id, title: "Again" })).entry.title).toBe("Changed");
	}, 120_000);

	test("an early return is generated, type-checked and run (#359)", async () => {
		const { create, publish } = await build([
			...found,
			early,
			{ change: "$entry", key: "title", value: "Reached" },
			done,
		]);
		const { id } = await create({ status: "published" });
		expect((await publish({ id })).entry.title).toBe("Hello");
		const draft = await create({});
		expect((await publish({ id: draft.id })).entry.title).toBe("Reached");
	}, 120_000);

	test("the graph of the spec has what the steps of a case use (#359)", () => {
		const graph = JSON.stringify([...specGraphOf(cms(upsert)).values()]);
		expect(graph).toContain("repositoryActions.create");
		expect(graph).toContain("repositoryActions.update");
	});

	test("what is wrong inside a case is reported where it is (#359)", () => {
		expect(
			issues([
				...found,
				{
					cases: "$entry.status",
					of: {
						draft: [
							{ update: "entries", value: "$entri" },
							{ delete: "entries", value: "$entry" },
						],
					},
					default: [{ ...done, when: { exists: "$nope" } }],
				},
				done,
			]),
		).toEqual([
			"unbound_reference@2/default/0/when/exists",
			"unbound_reference@2/of/draft/0/value",
			"unknown_action@2/of/draft/1/delete",
		]);
	});

	test("a name bound in some cases only is not in scope after them (#359)", () => {
		const bind = (list: unknown[]) => [
			...found,
			{ cases: "$input.title", present: [list[0]], absent: list.slice(1) },
			{ return: { entry: "$saved" } },
		];
		const save = { update: "entries", value: "$entry", as: "saved" };
		expect(issues(bind([save]))).toEqual(["unbound_reference@3/return/entry"]);
		expect(issues(bind([save, save]))).toEqual([]);
		expect(issues(bind([save, done]))).toEqual([]);
	});

	test("a malformed cases, or a list that does not return, is an issue (#359)", () => {
		const cases = (more: object) =>
			issues([...found, { cases: "$input.title", ...more }, done]);
		expect(cases({})).toEqual(["invalid_step@2"]);
		expect(cases({ of: {} })).toEqual(["invalid_step@2/of"]);
		expect(cases({ present: [], default: [] })).toEqual(["invalid_step@2"]);
		expect(cases({ present: {} })).toEqual(["invalid_step@2/present"]);
		expect(cases({ present: [done], absent: [done] })).toEqual([
			"misplaced_return@2",
		]);
		expect(cases({ present: [done, found[0]] })).toEqual([
			"misplaced_return@2/present/0",
			"invalid_step_name@2/present/1/as",
		]);
		expect(issues([...found, early])).toEqual(["missing_return@3"]);
		expect(Value.Check(specSchema, cms([{ cases: "input.id" }]))).toBe(false);
	});

	test("a condition on what was read, before a write, asks for a transaction (#359)", () => {
		const save = { update: "entries", value: "$entry" };
		const unsafe = ["read_then_write_without_transaction"];
		expect(warnings([...found, early, save, done])).toEqual(unsafe);
		expect(
			warnings([
				...found,
				{ cases: "$entry.status", of: { draft: [save] } },
				done,
			]),
		).toEqual(unsafe);
		// What one case checked says nothing of what another writes.
		expect(
			warnings([
				...found,
				{ cases: "$input.title", present: [early], absent: [save] },
				done,
			]),
		).toEqual([]);
	});
});

describe("each in afora.json", () => {
	const all = { find: "entries.findMany", as: "all" };
	const retitle = {
		each: "$all",
		item: "one",
		steps: [
			{
				when: { eq: ["$one.status", "draft"] },
				change: "$one",
				key: "title",
				value: "$input.title",
				ifPresent: true,
			},
			{ update: "entries", value: "$one", as: "saved" },
		],
		collect: "$saved",
		limit: 2,
		as: "changed",
	};

	test("it is generated, type-checked, run and extracted back (#360)", async () => {
		const { create, publish, domain } = await build([
			all,
			retitle,
			{ find: "entries.findById", args: ["$input.id"], as: "entry" },
			{ ensure: "exists", value: "$entry", error: "NotAllowed" },
			done,
		]);
		const { id } = await create({});
		await create({ status: "published" });
		expect((await publish({ id, title: "All" })).entry.title).toBe("All");
		const titles = (await domain.App.repositories.Entries.findMany()).map(
			({ title }: { title: string }) => title,
		);
		expect(titles.sort()).toEqual(["All", "Hello"]);
		await create({});
		const error = await publish({ id, title: "x" }).catch(
			(thrown: { details: object }) => thrown,
		);
		expect(error.details).toMatchObject({ index: 1, code: "limit_exceeded" });
	}, 120_000);

	test("what is wrong in it is reported where it is, and the item has its own scope (#360)", () => {
		const over = (more: object) =>
			issues([...found, all, { ...retitle, ...more }, done]);
		expect(over({})).toEqual([]);
		expect(over({ collect: "$savd" })).toEqual(["unbound_reference@3/collect"]);
		expect(over({ item: "entry" })).toEqual(
			expect.arrayContaining(["invalid_step_name@3/item"]),
		);
		expect(over({ limit: 0 })).toEqual(["invalid_step@3/limit"]);
		expect(over({ as: undefined })).toEqual(["invalid_step@3"]);
		expect(over({ steps: [] })).toEqual(["invalid_step@3/steps"]);
		expect(
			over({ steps: [{ delete: "entries", value: "$one", as: "saved" }] }),
		).toEqual(["unknown_action@3/steps/0/delete"]);
		expect(
			issues([...found, all, retitle, { return: { entry: "$one" } }]),
		).toEqual(["unbound_reference@4/return/entry"]);
	});

	test("a check at the end of the steps is before the writes of the next item (#360)", () => {
		const over = (steps: unknown[]) =>
			warnings([...found, { each: "$input.ids", item: "one", steps }, done]);
		const save = { update: "entries", value: "$entry" };
		const count = { find: "entries.count", as: "total" };
		const guard = {
			ensure: "lessThan",
			value: "$total",
			other: 3,
			error: "NotAllowed",
		};
		const unsafe = ["read_then_write_without_transaction"];
		expect(over([save, count, guard])).toEqual(unsafe);
		expect(over([count, guard, save])).toEqual(unsafe);
		expect(over([save, count])).toEqual([]);
		expect(over([count, guard])).toEqual([]);
	});

	test("an item of a list that was read is a value read (#360)", () => {
		expect(
			warnings([
				...found,
				all,
				{
					each: "$all",
					item: "one",
					steps: [
						{
							when: { ne: ["$one.status", "draft"] },
							update: "entries",
							value: "$one",
						},
					],
				},
				done,
			]),
		).toEqual(["read_then_write_without_transaction"]);
	});
});

describe("catch and retry in afora.json", () => {
	const saved = {
		update: "entries",
		value: "$entry",
		as: "saved",
		catch: {
			RepositoryEntityNotFound: "NotAllowed",
			TypeError: { core: "UseCaseEntityConflict" },
		},
		retry: { times: 2, delay: 1, when: ["RepositoryConcurrencyConflict"] },
	};
	/** `cms` with the errors a catch may map to, its command in a transaction or not. */
	const over = (steps: readonly unknown[], transaction?: boolean): Spec => {
		const spec = structuredClone(cms(steps)) as unknown as {
			useCases: { Publish: { errors: string[] } };
			commands: { Cms: { transaction?: boolean } };
		};
		spec.useCases.Publish.errors.push(
			"UseCaseEntityConflict",
			"RepositoryEntityNotFound",
		);
		if (transaction) spec.commands.Cms.transaction = true;
		return spec as unknown as Spec;
	};
	const issuesOf = (step: object) =>
		validateSpec(over([...found, { ...saved, ...step }, done])).map(
			({ code, path }) => `${code}@${path.slice(5).join("/")}`,
		);

	test("both are generated, type-checked, run and extracted back (#361)", async () => {
		const { domain, create, publish } = await build(
			[...found, saved, { return: { entry: "$saved" } }],
			over,
		);
		const { id } = await create({});
		expect((await publish({ id })).entry.id).toBe(id);
		let calls = 0;
		const fails = (error: Error) => ({
			context: { userId: "u1" },
			dependencies: {
				entries: {
					update: async () => {
						calls++;
						throw error;
					},
				},
			},
		});
		const run = (error: Error) =>
			domain.App.useCases.Publish.run({ id }, fails(error)).catch(
				(thrown: Error) => thrown,
			);
		const conflict = Object.assign(new Error("again"), {
			name: "RepositoryConcurrencyConflict",
		});
		expect((await run(conflict)).message).toBe("again");
		expect(calls).toBe(3);
		expect((await run(new TypeError("x"))).name).toBe("UseCaseEntityConflict");
		expect(calls).toBe(4);
	}, 120_000);

	test("what is wrong in them is reported where it is (#361)", () => {
		expect(issuesOf({})).toEqual([]);
		expect(issuesOf({ catch: { TypeError: "Nope" } })).toEqual([
			"unknown_exception@catch/TypeError",
		]);
		expect(issuesOf({ catch: { TypeError: "UseCaseEntityNotFound" } })).toEqual(
			["undeclared_error@catch/TypeError"],
		);
		// Its message reads the details a catch does not give.
		expect(
			issuesOf({ catch: { TypeError: "RepositoryEntityNotFound" } }),
		).toEqual(["invalid_step@catch/TypeError"]);
		expect(issuesOf({ catch: {} })).toEqual(["invalid_step@catch"]);
		const when = ["TypeError"];
		for (const [retry, at] of [
			[{ times: 0, when }, "retry/times"],
			[{ times: 11, when }, "retry/times"],
			[{ times: 1, delay: 10_001, when }, "retry/delay"],
			[{ times: 1, when: [] }, "retry/when"],
			[{ times: 1, when, until: 1 }, "retry/until"],
			[3, "retry"],
		] as const) {
			expect(issuesOf({ retry })).toEqual([`invalid_step@${at}`]);
			expect(
				Value.Check(specSchema, over([...found, { ...saved, retry }, done])),
			).toBe(false);
		}
		const [first, ...rest] = found;
		expect(
			validateSpec(
				over([first, { ...rest[0], retry: saved.retry }, saved, done]),
			).map(({ code, path }) => `${code}@${path.slice(4).join("/")}`),
		).toEqual(["invalid_step@1/retry"]);
	});

	test("a retry after a write is refused in a command with a transaction (#361)", () => {
		const after = (steps: readonly unknown[], transaction = true) =>
			validateSpec(over(steps, transaction)).map(
				({ code, path }) => `${code}@${path.slice(4).join("/")}`,
			);
		const { retry } = saved;
		const write = { update: "entries", value: "$entry" };
		expect(after([...found, saved, done])).toEqual([]);
		expect(after([...found, write, saved, done], false)).toEqual([]);
		expect(after([...found, write, saved, done])).toEqual([
			"retry_after_write@3/retry",
		]);
		const each = (steps: readonly unknown[]) => [
			...found,
			{ find: "entries.findMany", as: "all" },
			{ each: "$all", item: "one", steps },
			done,
		];
		expect(after(each([{ ...write, retry }]))).toEqual([
			"retry_after_write@3/steps/0/retry",
		]);
		expect(after(each([{ find: "entries.count", retry }]))).toEqual([]);
		expect(
			after([
				...found,
				{ cases: "$input.title", present: [write], absent: [saved] },
				{ find: "entries.count", retry },
				done,
			]),
		).toEqual(["retry_after_write@3/retry"]);
	});

	test("a write in a list that returns is not before the steps after it (#361)", () => {
		const { retry } = saved;
		const write = { update: "entries", value: "$entry" };
		const count = { find: "entries.count", retry };
		const after = (...steps: readonly unknown[]) =>
			validateSpec(over([...found, ...steps, done], true)).map(
				({ code, path }) => `${code}@${path.slice(4).join("/")}`,
			);
		const cases = (
			present: readonly unknown[],
			absent: readonly unknown[],
		) => ({
			cases: "$input.title",
			present,
			absent,
		});
		expect(after(cases([write, done], []), count)).toEqual([]);
		// Those of the list itself are checked.
		expect(after(cases([write, count, done], []), count)).toEqual([
			"retry_after_write@2/present/1/retry",
		]);
		// One that returns on a condition lets the next steps run.
		expect(
			after(cases([write, { ...done, when: { exists: "$entry" } }], []), count),
		).toEqual(["retry_after_write@3/retry"]);
		// Each way through the list returns.
		expect(after(cases([write, cases([done], [done])], []), count)).toEqual([]);
		expect(after(cases([write, cases([done], [])], []), count)).toEqual([
			"retry_after_write@3/retry",
		]);
	});

	test("a use case that writes in a list that returns has written for the one that calls it (#361)", () => {
		const steps = [
			...found,
			{ call: "inner", input: {}, as: "called" },
			{ find: "entries.count", retry: saved.retry },
			done,
		];
		const spec = over(steps, true) as unknown as {
			useCases: Record<string, Record<string, unknown>>;
		};
		const [name = "", outer = {}] = Object.entries(spec.useCases)[0] ?? [];
		const inner = {
			...outer,
			implementation: {
				steps: [
					...found,
					{
						cases: "$input.title",
						present: [{ update: "entries", value: "$entry" }, done],
						absent: [],
					},
					done,
				],
			},
		};
		const codes = validateSpec({
			...spec,
			useCases: {
				...spec.useCases,
				[name]: {
					...outer,
					dependencies: { ...(outer.dependencies as object), inner: "Inner" },
				},
				Inner: inner,
			},
		} as never).map(({ code }) => code);
		expect(codes).toContain("retry_after_write");
	});

	test("the exceptions a catch maps to are in the graph of the spec (#361)", () => {
		const graph = specGraphOf(over([...found, saved, done]));
		expect(JSON.stringify([...graph.values()])).toContain(
			"coreExceptions.UseCaseEntityConflict",
		);
	});
});

test("the validator follows lists of steps no deeper than they may nest", () => {
	const nested = (levels: number) => {
		let steps: unknown[] = [{ return: "$input" }];
		for (let level = 0; level < levels; level++) {
			steps = [{ cases: "$input.a", present: steps }];
		}
		return { steps };
	};
	expect(everyStepOf(nested(5))).toHaveLength(6);
	expect(everyStepOf(nested(50_000)).length).toBeLessThan(30);
	const issues = validateSpec({
		version: 1,
		blueprints: { In: { fields: { a: "string?" } } },
		useCases: {
			Deep: { input: "In", response: "In", implementation: nested(500) },
		},
	} as never);
	expect(issues.map(({ code }) => code)).toEqual([
		"invalid_step",
		"missing_return",
	]);
});

describe("computed values in afora.json", () => {
	const flow = [
		...found,
		{
			change: "$entry",
			key: "title",
			value: { expr: { coalesce: ["$input.title", "Untitled"] } },
		},
		{ update: "entries", value: "$entry", as: "saved" },
		{
			cases: "$saved",
			present: [
				{
					find: "entries.findMany",
					args: [
						{
							where: { ownerId: { expr: { concat: ["$context.userId", ""] } } },
							limit: { expr: { coalesce: [5] } },
						},
					],
				},
				{
					ensure: "true",
					value: { expr: { gt: ["$now", "2026"] } },
					error: "NotAllowed",
				},
			],
		},
		{ return: { entry: "$saved" } },
	];

	test("they are generated, type-checked, run and extracted back (#609)", async () => {
		const { create, publish } = await build(flow);
		const { id } = await create({});
		expect((await publish({ id })).entry.title).toBe("Untitled");
		expect((await publish({ id, title: "New" })).entry.title).toBe("New");
	}, 120_000);

	test("what is wrong in one is reported where it is (#609)", () => {
		expect(
			issues([
				{ return: { entry: { expr: { concat: ["$input.nope", "$entri"] } } } },
			]),
		).toEqual([
			"unknown_key@0/return/entry/expr/concat/0",
			"unbound_reference@0/return/entry/expr/concat/1",
		]);
		expect(issues([{ return: { expr: { add: [1, 2] } } }])).toEqual([
			"invalid_expression@0/return/expr",
		]);
		expect(issues([{ return: { entry: "$now.year" } }])).toEqual([
			"unknown_key@0/return/entry",
		]);
	});

	test("the scope of holds may be computed, and one in a literal is data (#609)", () => {
		const holds = (value: unknown) =>
			issues([
				...found,
				{ ensure: "holds", value, error: "NotAllowed" },
				done,
			]).filter((found) => found.endsWith("/value"));
		const expr = { concat: ["entries:", "publish"] };
		expect(holds({ expr })).toEqual([]);
		expect(holds({ literal: { expr } })).toEqual(["invalid_step@2/value"]);
	});

	test("now is a reserved name, told by a clear issue (#609)", () => {
		const count = { find: "entries.findMany", as: "now" };
		const reserved = validateSpec(
			cms([
				count,
				{ ...count, as: "list" },
				{
					each: "$list",
					item: "now",
					steps: [{ find: "entries.count" }],
				},
				{ return: { entry: "$list.0" } },
			]),
		);
		expect(reserved.map(({ code }) => code)).toEqual([
			"invalid_step_name",
			"invalid_step_name",
		]);
		for (const { message } of reserved)
			expect(message).toContain("$now is the time of the call");
	});

	test("a check of a computed value on what was read asks for a transaction (#609)", () => {
		expect(
			warnings([
				...found,
				{
					ensure: "true",
					value: { expr: { eq: ["$entry.status", "draft"] } },
					error: "NotAllowed",
				},
				{ update: "entries", value: "$entry" },
				done,
			]),
		).toEqual(["read_then_write_without_transaction"]);
	});
});

describe("try in afora.json", () => {
	const attempt = {
		try: [
			{ find: "entries.findById", args: ["$input.id"], as: "entry" },
			{ ensure: "exists", value: "$entry", error: "NotAllowed" },
			{ change: "$entry", key: "status", value: "published" },
			{ update: "entries", value: "$entry", as: "saved" },
		],
		catch: [
			{
				on: ["RepositoryConcurrencyConflict", "TypeError"],
				when: { exists: "$input.title" },
				as: "error",
				steps: [
					{
						build: "Entry",
						values: {
							title: "$error.name",
							status: "draft",
							ownerId: "$context.userId",
						},
						as: "saved",
					},
				],
			},
			{
				on: ["NotAllowed"],
				steps: [
					{
						build: "Entry",
						values: { title: "none", status: "draft", ownerId: "u1" },
						as: "none",
					},
					{ return: { entry: "$none" } },
				],
			},
		],
	};
	const answer = { return: { entry: "$saved" } };
	const inCommand = (steps: readonly unknown[], transaction: boolean) => {
		const spec = structuredClone(cms(steps)) as unknown as {
			commands: { Cms: { transaction?: boolean } };
		};
		if (transaction) spec.commands.Cms.transaction = true;
		return spec as unknown as Spec;
	};

	test("it is generated, type-checked, run and extracted back (#607)", async () => {
		const { create, publish, domain } = await build([attempt, answer]);
		const { id } = await create({});
		expect((await publish({ id })).entry.status).toBe("published");
		expect((await publish({ id: "nope" })).entry.title).toBe("none");
		const failing = (input: object) =>
			domain.App.useCases.Publish.run(input, {
				context: { userId: "u1" },
				dependencies: {
					entries: {
						update: async () => {
							throw new TypeError("x");
						},
					},
				},
			}).catch((error: Error) => error);
		expect((await failing({ id, title: "t" })).entry.title).toBe("TypeError");
		expect((await failing({ id })).message).toBe("x");
	}, 120_000);

	test("what is wrong in it is reported where it is (#607)", () => {
		const read = { find: "entries.count", as: "total" };
		const nope = { find: "entries.nope" };
		const over = (step: object) => issues([...found, step, done]);
		expect(over({ try: [read] })).toEqual(["invalid_step@2"]);
		expect(over({ try: [], catch: [{ steps: [] }] })).toEqual([
			"invalid_step@2/try",
		]);
		for (const wrong of [[], { NotAllowed: "NotAllowed" }]) {
			expect(over({ try: [read], catch: wrong })).toEqual([
				"invalid_step@2/catch",
			]);
		}
		expect(
			over({
				try: [nope],
				catch: [
					1,
					{ steps: [] },
					{ on: [], steps: [] },
					{ on: ["InvalidUseCaseStep"], steps: [] },
					{ when: { exists: "$total" }, steps: [nope] },
					{ on: ["NotAllowed"], as: "input", steps: [] },
					{ on: ["NotAllowed"], step: [], steps: [] },
					{ as: "error" },
				],
			}),
		).toEqual([
			"invalid_step@2/catch/0",
			"invalid_step@2/catch/1",
			"invalid_step@2/catch/2/on",
			"invalid_step@2/catch/3/on/0",
			"unknown_action@2/catch/4/steps/0/find",
			"unbound_reference@2/catch/4/when/exists",
			"invalid_step_name@2/catch/5/as",
			"invalid_step@2/catch/6/step",
			"invalid_step@2/catch/7/steps",
			"unknown_action@2/try/0/find",
		]);
		expect(
			Value.Check(specSchema, cms([{ try: [read], catch: [] }, done])),
		).toBe(false);
	});

	test("a name is in scope after it when every way through binds it (#607)", () => {
		const read = (as: string) => ({ find: "entries.count", as });
		const over = (handler: object, name = "a") =>
			issues([
				...found,
				{ try: [read("a")], catch: [handler] },
				{ when: { exists: `$${name}` }, ...done },
				done,
			]);
		expect(over({ as: "error", steps: [read("a")] })).toEqual([]);
		expect(over({ steps: [done] })).toEqual([]);
		expect(over({ steps: [] })).toEqual(["unbound_reference@3/when/exists"]);
		expect(over({ as: "error", steps: [read("a")] }, "error")).toEqual([
			"unbound_reference@3/when/exists",
		]);
		expect(
			issues([...found, { try: [done], catch: [{ steps: [done] }] }]),
		).toEqual([]);
		expect(
			issues([...found, { try: [done], catch: [{ steps: [done] }] }, done]),
		).toEqual(["misplaced_return@2"]);
	});

	test("an exception name nothing has is a warning, with what was meant (#607)", () => {
		const named = (on: readonly string[]) =>
			specWarnings(
				cms([
					...found,
					{ try: [{ find: "entries.count" }], catch: [{ on, steps: [] }] },
					done,
				]),
			);
		expect(
			named([
				"NotAllowed",
				"RepositoryUniqueViolation",
				"UnexpectedError",
				"TypeError",
				"InvalidUseCaseInput",
				"PaymentDeclined",
			]),
		).toEqual([]);
		expect(named(["TypeError", "NotAlowed"])).toMatchObject([
			{
				code: "unknown_handled_exception",
				path: [
					"useCases",
					"Publish",
					"implementation",
					"steps",
					2,
					"catch",
					0,
					"on",
					1,
				],
				suggestion: "NotAllowed",
			},
		]);
	});

	test("the exceptions of the packages are known (#607)", async () => {
		const names = await Promise.all(
			["dynamodb", "mail", "payments", "storage"].map(async (name) =>
				[
					...(
						await Bun.file(
							join(import.meta.dir, `../../${name}/src/exceptions.ts`),
						).text()
					).matchAll(/export const (\w+) = exceptionOf\(/g),
				].map((match) => match[1] as string),
			),
		);
		expect([...PACKAGE_ERRORS]).toEqual(names.flat().sort());
	});

	test("a check in it, before a write after a failure, asks for a transaction (#607)", () => {
		const check = {
			ensure: "equals",
			value: "$entry.status",
			other: "draft",
			error: "NotAllowed",
		};
		const write = { update: "entries", value: "$entry" };
		expect(
			warnings([...found, { try: [check], catch: [{ steps: [write] }] }, done]),
		).toEqual(["read_then_write_without_transaction"]);
		expect(
			warnings([...found, { try: [write], catch: [{ steps: [check] }] }, done]),
		).toEqual([]);
	});

	test("in a transaction it may come after a write, and a retry in it may not (#607)", () => {
		const { try: tried } = attempt;
		const count = {
			find: "entries.count",
			retry: { times: 1, when: ["TypeError"] },
		};
		const write = { update: "entries", value: "$entry" };
		const after = (...steps: readonly unknown[]) =>
			validateSpec(inCommand([...found, ...steps, done], true)).map(
				({ code, path }) => `${code}@${path.slice(4).join("/")}`,
			);
		expect(
			after(write, { try: tried.slice(1), catch: [{ steps: [] }] }),
		).toEqual([]);
		expect(after(write, { try: [count], catch: [{ steps: [] }] })).toEqual([
			"retry_after_write@3/try/0/retry",
		]);
		// What the list wrote is undone before the steps of a catch.
		expect(after({ try: [write], catch: [{ steps: [count] }] })).toEqual([]);
		expect(after({ try: [write], catch: [{ steps: [] }] }, count)).toEqual([
			"retry_after_write@3/retry",
		]);
	});

	test("the graph of the spec has what its lists use (#607)", () => {
		const graph = JSON.stringify([
			...specGraphOf(cms([attempt, answer])).values(),
		]);
		expect(graph).toContain("repositoryActions.update");
	});
});

describe("increment in afora.json", () => {
	/** A quota over `steps`: a counter of each metric, and entries. */
	const quota = (steps: readonly unknown[], counters: object = {}): Spec => ({
		version: 1,
		name: "quota",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Counter: {
				fields: { metric: "text", used: "integer", cost: "number" },
				change: ["used", "cost", "metric"],
			},
			Entry: { fields: { title: "text" } },
		},
		repositories: {
			Counters: { entity: "Counter", ...counters },
			Entries: { entity: "Entry", actions: ["findMany"] },
		},
		exceptions: { QuotaSpent: { layer: "use-case", message: "Spent." } },
		useCases: {
			Publish: {
				input: { fields: { id: "string", metric: "text", n: "integer?" } },
				response: { fields: { used: "integer" } },
				dependencies: { counters: "Counters", entries: "Entries" },
				errors: ["QuotaSpent"],
				implementation: { steps: steps as StepSpec[] },
			},
		},
		commands: { Quota: { useCases: { publish: "Publish" } } },
	});
	const add = {
		increment: "counters",
		id: "$input.id",
		by: { used: { expr: { coalesce: ["$input.n", 1] } }, cost: 0.5 },
		create: { metric: "$input.metric" },
		as: "counter",
	};
	const flow = [
		add,
		{
			ensure: "atMost",
			value: "$counter.used",
			other: 3,
			error: "QuotaSpent",
		},
		{ return: { used: "$counter.used" } },
	];
	const issues = (steps: readonly unknown[], counters: object = {}) =>
		validateSpec(quota(steps, counters)).map(
			({ code, path }) => `${code}@${path.join("/")}`,
		);
	const at = (path: string) => `useCases/Publish/implementation/steps/${path}`;

	test("it is generated, type-checked, run and extracted back, its action derived (#605)", async () => {
		const spec = quota(flow);
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(normalizeSpec(spec).repositories?.Counters?.actions).toEqual([
			"increment",
		]);
		const dir = await makeProject(generate(spec), {});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = await import(join(dir, "src/domain/index.ts"));
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));
		const publish = (input: object = {}) =>
			App.useCases.Publish.run({
				id: "0192f0c1-0000-7000-8000-000000000001",
				metric: "builds",
				...input,
			});
		await Promise.all([publish(), publish()]);
		expect((await publish()).used).toBe(3);
		const spent = await publish().catch((error: Error) => error);
		expect(spent.name).toBe("QuotaSpent");
	}, 120_000);

	test("what is wrong in one is reported where it is (#605)", () => {
		const wrong = (step: object, counters?: object) =>
			issues([{ ...add, ...step }, ...flow.slice(1)], counters);
		expect(wrong({}, { actions: ["findById"] })).toEqual([
			`unknown_action@${at("0/increment")}`,
		]);
		expect(wrong({ by: { metric: 1, nope: 1 } })).toEqual([
			`invalid_change_key@${at("0/by/metric")}`,
			`invalid_change_key@${at("0/by/nope")}`,
		]);
		expect(wrong({ by: { used: "1" } })).toEqual([
			`invalid_step@${at("0/by/used")}`,
		]);
		expect(wrong({ by: {} })).toEqual([`invalid_step@${at("0/by")}`]);
		expect(wrong({ by: { used: 1.5, cost: 1.5 } })).toEqual([
			`invalid_step@${at("0/by/used")}`,
		]);
		for (const create of [
			"counters",
			["$input.metric"],
			{ literal: "x" },
			{ expr: { coalesce: ["$input.n", 1] } },
		]) {
			expect(wrong({ create })).toEqual([`invalid_step@${at("0/create")}`]);
		}
		expect(wrong({ create: { metric: "a", metrc: "a" } })).toEqual([
			`unknown_key@${at("0/create/metrc")}`,
		]);
		expect(wrong({ create: { literal: { metrc: "a" } } })).toEqual([
			`unknown_key@${at("0/create/literal/metrc")}`,
		]);
		expect(wrong({ create: { metric: "$input.metrc" } })).toEqual([
			`unknown_key@${at("0/create/metric")}`,
		]);
		expect(wrong({ increment: "nope" }, { actions: ["increment"] })).toEqual([
			`unknown_dependency@${at("0/increment")}`,
		]);
	});

	test("a delta is a multiple of what the key is one of, through its declared properties (#605)", () => {
		const spec = quota([
			{ ...add, by: { used: 6, cost: 5 } },
			...flow.slice(1),
		]) as unknown as { properties: object; entities: { Counter: object } };
		spec.properties = { Dozen: { base: "integer", with: { multipleOf: 12 } } };
		spec.entities.Counter = {
			fields: {
				metric: "text",
				used: "Dozen",
				cost: { type: "number", with: { multipleOf: 2 } },
			},
			change: ["used", "cost"],
		};
		expect(
			validateSpec(spec as unknown as Spec).map(({ message }) => message),
		).toEqual([
			'increment.by cannot add 5 to "cost": Expected a multiple of 2.',
			'increment.by cannot add 6 to "used": Expected a multiple of 12.',
		]);
		const [step] = (
			spec as unknown as {
				useCases: { Publish: { implementation: { steps: { by: object }[] } } };
			}
		).useCases.Publish.implementation.steps;
		(step as { by: object }).by = { used: 12, cost: 0.5 };
		expect(
			validateSpec(spec as unknown as Spec).map(({ message }) => message),
		).toEqual([
			'increment.by cannot add 0.5 to "cost": Expected a multiple of 2.',
		]);
		// The difference of two decimals is rarely an exact multiple.
		spec.entities.Counter = {
			fields: {
				metric: "text",
				used: "integer",
				cost: { type: "number", with: { multipleOf: 0.01 } },
			},
			change: ["used", "cost"],
		};
		(step as { by: object }).by = { used: 1, cost: 1.01 - 1 };
		expect(validateSpec(spec as unknown as Spec)).toEqual([]);
	});

	test("it creates no entity whose id or sequence only create gives (#605)", () => {
		const of = (entity: object, step: object = add) => {
			const spec = quota([step, ...flow.slice(1)]);
			const { Counter, ...entities } = spec.entities as never as Record<
				string,
				{ fields: object }
			>;
			const { Publish } = spec.useCases as never as {
				Publish: { input: { fields: object } };
			};
			// The id given is of the type of those of the entity.
			const id = Object.hasOwn(entity, "id") ? "integer" : "string";
			return validateSpec({
				...spec,
				useCases: {
					Publish: {
						...Publish,
						input: { fields: { ...Publish.input.fields, id } },
					},
				},
				entities: {
					...entities,
					Counter: {
						...Counter,
						...entity,
						fields: {
							...Counter?.fields,
							...(entity as Spec & { fields?: object }).fields,
						},
					},
				},
			} as unknown as Spec).map(
				({ code, path }) => `${code}@${path.join("/")}`,
			);
		};
		const refused = [`invalid_step@${at("0/create")}`];
		const { create: _create, ...only } = add;
		for (const entity of [
			{ id: "serial" },
			{ fields: { number: { sequence: {} } } },
		]) {
			expect(of(entity)).toEqual(refused);
			expect(of(entity, { ...add, create: "$input" })).toEqual(refused);
			expect(of(entity, only)).toEqual([]);
		}
	});

	test("the entity of a use case is the one it writes besides what it counts (#605)", () => {
		const store = [
			{ build: "Entry", values: { title: "$input.metric" }, as: "entry" },
			{ create: "entries", value: "$entry" },
		];
		const command = (steps: readonly unknown[]) => {
			const { commands: _commands, ...spec } = quota(steps);
			return Object.keys(
				(
					normalizeSpec({
						...spec,
						outputs: { Api: { pipe: [{ sink: "openapi" }] } },
					} as Spec) as { commands?: object }
				).commands ?? {},
			);
		};
		expect(command([...flow.slice(0, 2), ...store, flow[2]])).toEqual([
			"EntryCommands",
		]);
		expect(command(flow)).toEqual(["CounterCommands"]);
	});

	test("a check of what an increment gave asks for no transaction, whatever limit it is against (#605)", () => {
		const plan = {
			find: "counters.findById",
			args: ["$input.id"],
			as: "plan",
		};
		const store = [
			{ build: "Entry", values: { title: "$input.metric" }, as: "entry" },
			{ create: "entries", value: "$entry" },
			{ return: { used: 1 } },
		];
		const warned = (...steps: readonly unknown[]) =>
			specWarnings(quota([plan, add, ...steps, ...store])).map(
				({ code }) => code,
			);
		const error = "QuotaSpent";
		const limit = "$plan.used";
		for (const ensure of [
			{ ensure: "atMost", value: "$counter.used", other: limit },
			{ ensure: "atLeast", value: limit, other: "$counter.used" },
			{ ensure: { lte: ["$counter.used", { coalesce: [limit, 5] }] } },
		]) {
			expect(warned({ ...ensure, error })).toEqual([]);
		}
		const race = ["read_then_write_without_transaction"];
		expect(warned({ ensure: "atMost", value: limit, other: 3, error })).toEqual(
			race,
		);
		expect(
			warned({
				ensure: { and: [{ lte: ["$counter.used", 3] }, { lte: [limit, 3] }] },
				error,
			}),
		).toEqual(race);
	});

	test("it is a write: no retry after it in a transaction, and a check of what was read before it (#605)", () => {
		const retry = { times: 1, when: ["RepositoryUniqueViolation"] };
		const inTransaction = (steps: readonly unknown[]) => {
			const spec = quota(steps);
			return validateSpec({
				...spec,
				commands: {
					Quota: { useCases: { publish: "Publish" }, transaction: true },
				},
			}).map(({ code }) => code);
		};
		const read = [
			{ find: "counters.findById", args: ["$input.id"], as: "before" },
			{
				ensure: "atMost",
				value: "$before.used",
				other: 3,
				error: "QuotaSpent",
			},
		];
		expect(inTransaction([{ ...add, retry }, ...flow.slice(1)])).toEqual([]);
		expect(
			inTransaction([
				add,
				{ find: "entries.findMany", retry },
				...flow.slice(1),
			]),
		).toEqual(["retry_after_write"]);
		const warned = (steps: readonly unknown[]) =>
			specWarnings(quota(steps)).map(({ code }) => code);
		expect(warned([...read, ...flow])).toEqual([
			"read_then_write_without_transaction",
		]);
		// What the increment gave is no longer a read another call can outrun.
		expect(
			warned([
				...flow.slice(0, 2),
				{ increment: "counters", id: "$input.id", by: { used: 1 } },
				flow[2],
			]),
		).toEqual([]);
	});
});
