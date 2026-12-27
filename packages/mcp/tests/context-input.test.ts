import { afterEach, describe, expect, test } from "bun:test";
import { type Connected, connect, makeProject, removeProject } from "./project";

/**
 * The input schemas of afora_spec_validate, afora_spec_write and
 * afora_spec_upsert no longer carry the JSON Schema of afora.json: the
 * server validates what it receives, as it always did. These codes were
 * captured before the schema left the input schemas, and must not change.
 */
let opened: { dir: string; client: Connected }[] = [];

async function setup() {
	const dir = await makeProject();
	const client = await connect({ project: dir, discover: false });
	opened.push({ dir, client });
	return client;
}

afterEach(async () => {
	for (const { dir, client } of opened) {
		await client.close();
		await removeProject(dir);
	}
	opened = [];
});

type Issue = { code: string; path: (string | number)[] };
const pairs = (issues: Issue[]) =>
	issues.map(({ code, path }) => [code, path.join(".")]).sort();

/** Unknown types, an invalid `with` option, a findBy on a key that is not unique. */
const semantic = {
	version: 1,
	properties: { Age: { base: "integer", with: { pattern: "^a" } } },
	entities: {
		User: {
			fields: { name: "text", email: "emial", age: "Age", team: "Team" },
			unique: ["name"],
		},
	},
	repositories: {
		Users: { entity: "User", actions: ["findById", "findByAge", "create"] },
	},
};
const SEMANTIC = [
	["action_not_unique", "repositories.Users.actions.1"],
	["invalid_with", "properties.Age.with.pattern"],
	["unknown_type", "entities.User.fields.email.type"],
	["unknown_type", "entities.User.fields.team.type"],
];

/** What the JSON Schema of afora.json used to describe: unknown keys, another version. */
const structural = {
	version: 2,
	foo: 1,
	blueprints: { A: { fields: { x: "text" }, extra: true } },
};
const STRUCTURAL = [
	["unknown_key", "blueprints.A.extra"],
	["unknown_key", "foo"],
	["unsupported_version", "version"],
];

describe("an invalid spec is refused with the same codes as before", () => {
	test("afora_spec_validate", async () => {
		const client = await setup();
		for (const [spec, codes] of [
			[semantic, SEMANTIC],
			[structural, STRUCTURAL],
		] as const) {
			const { data } = await client.call("afora_spec_validate", { spec });
			expect(data.valid).toBe(false);
			expect(pairs(data.issues)).toEqual(codes as unknown as string[][]);
		}
	});

	test("afora_spec_write", async () => {
		const client = await setup();
		for (const [spec, codes] of [
			[semantic, SEMANTIC],
			[structural, STRUCTURAL],
		] as const) {
			const { data } = await client.call("afora_spec_write", { spec });
			expect(data.written).toBe(false);
			expect(data.valid).toBe(false);
			expect(pairs(data.issues)).toEqual(codes as unknown as string[][]);
		}
		const notObject = await client.call("afora_spec_write", { spec: [] });
		expect(notObject.isError).toBe(true);
		expect(notObject.data).toContain("`spec` must be a JSON object");
	});

	test("afora_spec_upsert", async () => {
		const client = await setup();
		const entity = await client.call("afora_spec_upsert", {
			kind: "entity",
			name: "User",
			declaration: semantic.entities.User,
		});
		expect(entity.data.written).toBe(false);
		expect(pairs(entity.data.issues)).toEqual([
			["unknown_type", "entities.User.fields.age.type"],
			["unknown_type", "entities.User.fields.email.type"],
			["unknown_type", "entities.User.fields.team.type"],
		]);
		const fields = await client.call("afora_spec_upsert", {
			kind: "blueprint",
			name: "A",
			declaration: { fields: 5 },
		});
		expect(fields.data.written).toBe(false);
		expect(pairs(fields.data.issues)).toEqual([
			["invalid_fields", "blueprints.A.fields"],
		]);
		const notObject = await client.call("afora_spec_upsert", {
			kind: "blueprint",
			name: "A",
			declaration: [],
		});
		expect(notObject.isError).toBe(true);
		expect(notObject.data).toContain("`declaration` must be a JSON object");
	});
});

describe("afora_schema", () => {
	const KINDS = [
		"property",
		"blueprint",
		"record",
		"entity",
		"environment",
		"repository",
		"exception",
		"useCase",
		"command",
		"output",
	];

	test("full, the JSON Schema of afora.json, as the resource gives it", async () => {
		const client = await setup();
		const { isError, data } = await client.call("afora_schema", {
			full: true,
		});
		expect(isError).toBe(false);
		const resource = (
			await client.client.readResource({ uri: "afora://spec/schema" })
		).contents[0] as { text: string };
		expect(data).toEqual(JSON.parse(resource.text));
		expect(data.title).toBe("afora.json");
		expect(Object.keys(data.$defs)).toEqual([
			"Field",
			"EntityEvent",
			"Step",
			"StepExpression",
			"StepCatch",
			"StepRetry",
			"Presentation",
		]);
	});

	test("full with kind, the schema of one declaration, with each $defs it references once", async () => {
		const client = await setup();
		for (const kind of KINDS) {
			const { isError, data } = await client.call("afora_schema", {
				kind,
				full: true,
			});
			expect(isError).toBe(false);
			const text = JSON.stringify(data);
			const refs = new Set(
				[...text.matchAll(/"#\/\$defs\/(\w+)"/g)].map((match) =>
					String(match[1]),
				),
			);
			expect(Object.keys(data.$defs ?? {}).sort()).toEqual([...refs].sort());
			// $defs only at the root: nothing is repeated inside.
			const { $defs: _defs, ...rest } = data;
			expect(JSON.stringify(rest)).not.toContain('"$defs"');
		}
		const entity = await client.call("afora_schema", {
			kind: "entity",
			full: true,
		});
		expect(JSON.stringify(entity.data)).toContain('"variant"');
	});

	test("an unknown kind is refused, naming the kinds", async () => {
		const client = await setup();
		const { isError, data } = await client.call("afora_schema", {
			kind: "table",
		});
		expect(isError).toBe(true);
		expect(data).toContain("`kind` must be one of: property");
	});

	test("the tools that take a spec or a declaration do not inline its schema", async () => {
		const client = await setup();
		const { tools } = await client.client.listTools();
		for (const name of [
			"afora_spec_validate",
			"afora_spec_write",
			"afora_spec_upsert",
		]) {
			const tool = tools.find((candidate) => candidate.name === name);
			const text = JSON.stringify(tool?.inputSchema);
			expect(text).not.toContain("$defs");
			expect(text).toContain("afora_schema");
		}
	});
});
