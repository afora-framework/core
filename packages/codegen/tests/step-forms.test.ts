import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	type StepSpec,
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
