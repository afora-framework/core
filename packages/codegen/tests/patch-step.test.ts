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

const patch = {
	patch: "keys",
	id: "$context.keyId",
	set: {
		lastUsedAt: "$now",
		status: { expr: { coalesce: ["$input.status", "running"] } },
		note: null,
	},
	where: { status: "queued", revokedAt: null },
	as: "patched",
};
const answer = [
	{ ensure: "exists", value: "$patched", error: "NotQueued" },
	{ return: { key: "$patched" } },
];

/** API keys over `steps`, with what `more` says of the entity and the repository. */
const keys = (
	steps: readonly unknown[],
	more: { readonly entity?: object; readonly repository?: object } = {},
): Spec => ({
	version: 1,
	name: "keys",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		ApiKey: {
			fields: {
				name: "text",
				projectId: "string",
				status: { enum: ["queued", "running"] },
				note: "text?",
				lastUsedAt: "dateTime?",
				revokedAt: "dateTime?",
			},
			change: ["status", "note", "lastUsedAt", "revokedAt"],
			versioned: true,
			...more.entity,
		},
	},
	repositories: { ApiKeys: { entity: "ApiKey", ...more.repository } },
	exceptions: { NotQueued: { layer: "use-case", message: "Not queued." } },
	useCases: {
		Use: {
			input: { fields: { status: { enum: ["running"], optional: true } } },
			context: { fields: { keyId: "string" } },
			response: { fields: { key: "ApiKey" } },
			dependencies: { keys: "ApiKeys" },
			errors: ["NotQueued"],
			implementation: { steps: steps as StepSpec[] },
		},
	},
	commands: {
		Keys: { useCases: { use: "Use" } },
	},
});
const issues = (
	step: object,
	more?: Parameters<typeof keys>[1],
): readonly string[] =>
	validateSpec(keys([{ ...patch, ...step }, ...answer], more)).map(
		({ code, path }) => `${code}@${path.join("/")}`,
	);
const at = (path: string) => `useCases/Use/implementation/steps/0/${path}`;

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

describe("patch in afora.json", () => {
	test("it is generated, type-checked, run and extracted back, its action derived (#608)", async () => {
		const spec = keys([patch, ...answer]);
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		expect(normalizeSpec(spec).repositories?.ApiKeys?.actions).toEqual([
			"patch",
		]);
		const withCreate: Spec = {
			...spec,
			repositories: {
				ApiKeys: { entity: "ApiKey", actions: ["create", "patch"] },
			},
		};
		const dir = await makeProject(generate(withCreate), {});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = await import(join(dir, "src/domain/index.ts"));
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(withCreate));
		const { id } = await App.repositories.ApiKeys.create({
			name: "ci",
			projectId: "p",
			status: "queued",
			note: "old",
		});
		const before = new Date().toISOString();
		const use = () =>
			App.useCases.Use.run({}, { context: { keyId: id } }).then(
				({ key }: { key: object }) => JSON.parse(JSON.stringify(key)),
				(error: Error) => error.name,
			);
		const given = await Promise.all([use(), use(), use()]);
		expect(given.filter((one) => one === "NotQueued")).toHaveLength(2);
		const key = given.find((one) => one !== "NotQueued");
		expect(key).toMatchObject({
			status: "running",
			version: 2,
		});
		expect(key.lastUsedAt >= before).toBe(true);
		expect(key).not.toHaveProperty("note");
	}, 120_000);

	test("a key that is no change key, and what else is wrong, is reported where it is (#608)", () => {
		expect(issues({})).toEqual([]);
		expect(issues({ set: { name: "x", nope: 1 } })).toEqual([
			`invalid_change_key@${at("set/name")}`,
			`invalid_change_key@${at("set/nope")}`,
		]);
		expect(issues({ set: { status: null } })).toEqual([
			`invalid_step@${at("set/status")}`,
		]);
		expect(issues({ set: {} })).toEqual([`invalid_step@${at("set")}`]);
		expect(issues({ set: "$input" })).toEqual([`invalid_step@${at("set")}`]);
		expect(issues({ set: { note: "$input.nope" } })).toEqual([
			`unknown_key@${at("set/note")}`,
		]);
		expect(issues({ where: { nope: 1 } })).toEqual([
			`unknown_key@${at("where/nope")}`,
		]);
		expect(issues({ where: "$input" })).toEqual([
			`invalid_step@${at("where")}`,
		]);
		expect(issues({ value: 1 })[0]).toBe(`invalid_step@${at("value")}`);
		expect(issues({}, { repository: { actions: ["findById"] } })).toEqual([
			`unknown_action@${at("patch")}`,
		]);
	});

	test("the key of the tenant is not one it changes (#608)", () => {
		const scoped = {
			entity: { change: ["status", "projectId"] },
			repository: {
				actions: ["patch"],
				scope: { key: "projectId", context: "keyId" },
			},
		};
		expect(issues({ set: { projectId: "other" } }, scoped)).toEqual([
			`invalid_change_key@${at("set/projectId")}`,
		]);
		expect(issues({ set: { status: "running" } }, scoped)).toEqual([]);
	});

	test("the action is refused for an entity that cannot have it (#608)", () => {
		const repository = { actions: ["patch"] };
		const refused = "patch_unavailable@repositories/ApiKeys/actions/0";
		expect(issues({}, { repository, entity: { change: [] } })).toContain(
			refused,
		);
		expect(
			issues(
				{},
				{
					repository,
					entity: {
						schemaVersion: 2,
						upgrade: { "2": { import: "./upgrade.ts#toTwo" } },
					},
				},
			),
		).toContain(refused);
	});

	test("it is a write: no retry after it in a transaction, and a check of what was read before it (#608)", () => {
		const read = [
			{ find: "keys.findById", args: ["$context.keyId"], as: "before" },
			{
				ensure: "equals",
				value: "$before.status",
				other: "queued",
				error: "NotQueued",
			},
		];
		expect(
			specWarnings(keys([...read, patch, ...answer])).map(({ code }) => code),
		).toEqual(["read_then_write_without_transaction"]);
		const retry = { times: 1, when: ["RepositoryUniqueViolation"] };
		const inTransaction = (steps: readonly unknown[]) => {
			const spec = keys(steps);
			return validateSpec({
				...spec,
				commands: { Keys: { useCases: { use: "Use" }, transaction: true } },
			}).map(({ code }) => code);
		};
		expect(inTransaction([{ ...patch, retry }, ...answer])).toEqual([]);
		expect(
			inTransaction([patch, { find: "keys.findMany", retry }, ...answer]),
		).toEqual(["retry_after_write"]);
	});
});
