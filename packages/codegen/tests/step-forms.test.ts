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
async function build(steps: readonly unknown[]) {
	const spec = cms(steps);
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
					default: [{ when: { exists: "$nope" }, return: {} }],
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
		expect(issues(bind([save]))).toEqual(["unbound_reference@3/return"]);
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
		).toEqual(["unbound_reference@4/return"]);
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
