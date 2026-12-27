import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Connected, connect, makeProject, removeProject } from "./project";

let opened: { dir: string; client: Connected }[] = [];
async function setup() {
	const dir = await makeProject();
	const client = await connect({ project: dir, discover: false });
	opened.push({ dir, client });
	return { dir, client };
}
afterEach(async () => {
	for (const { dir, client } of opened) {
		await client.close();
		await removeProject(dir);
	}
	opened = [];
});

const spec = {
	version: 1,
	entities: {
		User: { fields: { name: "text", email: "email" }, unique: ["email"] },
	},
	repositories: {
		Users: { entity: "User", actions: ["findById", "findByEmail", "create"] },
	},
};

describe("generate: true on the tools that write a spec", () => {
	test("afora_spec_write writes, then generates in the same call", async () => {
		const { dir, client } = await setup();
		const { data } = await client.call("afora_spec_write", {
			spec,
			generate: true,
		});
		expect(data.written).toBe(true);
		expect(data.generation.generated).toBe(true);
		expect(data.generation.typecheck).toEqual(
			expect.objectContaining({ ran: true, ok: true }),
		);
		expect(data.generation.written.length).toBeGreaterThan(0);
		expect(existsSync(join(dir, "src/domain"))).toBe(true);
	});

	test("afora_spec_upsert writes one declaration, then generates", async () => {
		const { dir, client } = await setup();
		await client.call("afora_spec_write", { spec });
		const { data } = await client.call("afora_spec_upsert", {
			kind: "blueprint",
			name: "Address",
			declaration: { fields: { street: "string" } },
			generate: true,
		});
		expect(data.written).toBe(true);
		expect(data.action).toBe("added");
		expect(data.generation.generated).toBe(true);
		expect(
			data.generation.written.some((path: string) =>
				path.includes("blueprint"),
			),
		).toBe(true);
		expect(existsSync(join(dir, "src/domain"))).toBe(true);
	});

	test("an invalid spec is not written, so nothing is generated", async () => {
		const { dir, client } = await setup();
		const { data } = await client.call("afora_spec_upsert", {
			kind: "entity",
			name: "Post",
			declaration: { fields: { author: "Author" } },
			generate: true,
		});
		expect(data.written).toBe(false);
		expect(data.issues[0].code).toBe("unknown_type");
		expect(data.generation).toEqual({
			skipped: "Nothing was written, so nothing was generated.",
		});
		expect(existsSync(join(dir, "src/domain"))).toBe(false);
	});

	test("without generate, the result is what it was", async () => {
		const { dir, client } = await setup();
		const { data } = await client.call("afora_spec_write", { spec });
		expect(data).toEqual({
			written: true,
			path: "afora.json",
			valid: true,
			issues: [],
			warnings: [],
			guarantees: { lost: [], added: ["409: User.email is unique"] },
			action: "replaced",
		});
		expect(existsSync(join(dir, "src/domain"))).toBe(false);
	});

	test("generate must be a boolean, and afora_spec_write writes nothing when it is not", async () => {
		const { dir, client } = await setup();
		const result = await client.call("afora_spec_write", {
			spec,
			generate: "yes",
		});
		expect(result.isError).toBe(true);
		expect(result.data).toContain("`generate` must be a boolean");
		expect(existsSync(join(dir, "afora.json"))).toBe(false);
	});

	test("a generate that is not a boolean leaves afora.json as it was on afora_spec_upsert", async () => {
		const { dir, client } = await setup();
		await client.call("afora_spec_write", { spec });
		const before = readFileSync(join(dir, "afora.json"), "utf8");
		for (const generate of [1, "true"]) {
			const result = await client.call("afora_spec_upsert", {
				kind: "blueprint",
				name: "Address",
				declaration: { fields: { street: "string" } },
				generate,
			});
			expect(result.isError).toBe(true);
			expect(result.data).toContain("`generate` must be a boolean");
		}
		expect(readFileSync(join(dir, "afora.json"), "utf8")).toBe(before);
	});
});

describe("a suggested fix comes back with the issue", () => {
	test("afora_spec_upsert gives `suggestion` for a misspelt type", async () => {
		const { client } = await setup();
		const { data } = await client.call("afora_spec_upsert", {
			kind: "entity",
			name: "User",
			declaration: { fields: { email: "emial" } },
		});
		expect(data.written).toBe(false);
		expect(data.issues).toEqual([
			expect.objectContaining({
				code: "unknown_type",
				suggestion: "email",
				message: expect.stringContaining('Did you mean "email"?'),
			}),
		]);
	});
});
