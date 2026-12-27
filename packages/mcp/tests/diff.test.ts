import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

async function setup(files: Record<string, unknown>) {
	const dir = await makeProject(
		Object.fromEntries(
			Object.entries(files).map(([path, value]) => [
				path,
				JSON.stringify(value),
			]),
		),
	);
	projects.push(dir);
	const client = await connect({ project: dir });
	clients.push(client);
	return client;
}

const spec = (access: Record<string, unknown>) => ({
	version: 1,
	entities: { Post: { fields: { title: "text" } } },
	repositories: { Posts: { entity: "Post", actions: ["findById"] } },
	useCases: { Read: { generic: "get", repository: "Posts", access } },
	commands: { Blog: { useCases: { read: "Read" } } },
});

describe("afora_diff (#273)", () => {
	test("compares an older spec with afora.json, read-only (#273)", async () => {
		const client = await setup({
			"old.json": spec({ scopes: ["posts:read"] }),
			"afora.json": spec({ public: true }),
		});
		const result = await client.call("afora_diff", { before: "old.json" });
		expect(result.isError).toBe(false);
		expect(result.data.weaker).toBe(true);
		expect(result.data.changes[0]).toMatchObject({
			effect: "weaker",
			name: "Blog.read",
		});
		const { tools } = await client.client.listTools();
		const tool = tools.find((one) => one.name === "afora_diff");
		expect(tool?.annotations?.readOnlyHint).toBe(true);
	});

	test("a spec it extends that is not valid is told, not compared (#687)", async () => {
		const client = await setup({
			"old.json": spec({ public: true }),
			"desk/afora.json": {
				version: 1,
				entities: { X: { fields: { a: "nope" } } },
			},
			"afora.json": {
				...spec({ public: true }),
				extends: ["./desk/afora.json"],
			},
		});
		const { data } = await client.call("afora_diff", { before: "old.json" });
		expect(data).toMatchObject({
			file: "afora.json",
			extends: "./desk/afora.json",
			valid: false,
		});
	});

	test("refuses a path outside the project and reports an invalid side (#273)", async () => {
		const client = await setup({
			"old.json": { version: 1, entities: { X: { fields: { a: "nope" } } } },
			"afora.json": spec({ public: true }),
		});
		const invalid = await client.call("afora_diff", { before: "old.json" });
		expect(invalid.data.valid).toBe(false);
		for (const before of ["../old.json", "/etc/hosts", "none.json"]) {
			const refused = await client.call("afora_diff", { before });
			expect(refused.isError).toBe(true);
		}
	});
});
