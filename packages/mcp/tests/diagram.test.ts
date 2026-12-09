import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { diagramOf, generate, type Spec } from "@afora/codegen";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

async function setup(
	files: Record<string, string> = {},
	options: { app?: string } = {},
) {
	const dir = await makeProject(files);
	projects.push(dir);
	const client = await connect({ project: dir, ...options });
	clients.push(client);
	return { dir, client };
}

const spec: Spec = {
	version: 1,
	entities: {
		User: {
			fields: { name: "text", email: "email", password: "password" },
			unique: ["email"],
		},
		Post: { fields: { title: "text", author: "User" } },
	},
	repositories: {
		Users: { entity: "User", actions: ["findById", "create"] },
		Posts: {
			entity: "Post",
			actions: ["findById", "create"],
			relations: ["Users"],
		},
	},
	useCases: {
		Write: {
			generic: "create",
			repository: "Posts",
			access: { scopes: ["posts:write"] },
		},
	},
	commands: { Blog: { useCases: { write: "Write" } } },
};

describe("afora_diagram (#308)", () => {
	test("draws afora.json in each view and format, as diagramOf does (#308)", async () => {
		const { client } = await setup({ "afora.json": JSON.stringify(spec) });
		for (const view of ["entities", "operations", "events"] as const) {
			for (const format of ["mermaid", "plantuml"] as const) {
				const result = await client.call("afora_diagram", { view, format });
				expect(result.isError).toBe(false);
				expect(result.data).toMatchObject({ source: "file", view, format });
				expect(result.data.diagram).toBe(diagramOf(spec, { view, format }));
			}
		}
		const defaults = await client.call("afora_diagram");
		expect(defaults.data.diagram.startsWith("erDiagram\n")).toBe(true);
	});

	test("is read-only, refuses an unknown view and reports an invalid spec (#308)", async () => {
		const { client, dir } = await setup({
			"afora.json": JSON.stringify({
				version: 1,
				entities: { X: { fields: { a: "nope" } } },
			}),
		});
		const { tools } = await client.client.listTools();
		const tool = tools.find((one) => one.name === "afora_diagram");
		expect(tool?.annotations?.readOnlyHint).toBe(true);
		const before = await readdir(dir);
		const invalid = await client.call("afora_diagram");
		expect(invalid.data.valid).toBe(false);
		expect(invalid.data.diagram).toBeUndefined();
		expect(invalid.data.issues[0].code).toBe("unknown_type");
		expect(
			(await client.call("afora_diagram", { view: "tables" })).isError,
		).toBe(true);
		expect(
			(await client.call("afora_diagram", { format: "dot" })).isError,
		).toBe(true);
		expect(await readdir(dir)).toEqual(before);
	});

	test("draws an application written in code when there is no afora.json (#308)", async () => {
		const files = Object.fromEntries(
			generate({ ...spec, provider: "inMemory" }, {}).map((file) => [
				file.path,
				file.contents,
			]),
		);
		const { client } = await setup(files, {
			app: "src/domain/application.ts#App",
		});
		const result = await client.call("afora_diagram", { view: "operations" });
		expect(result.isError).toBe(false);
		expect(result.data.source).toBe("app");
		expect(result.data.diagram).toBe(diagramOf(spec, { view: "operations" }));
		expect(
			(await client.call("afora_diagram", { source: "file" })).isError,
		).toBe(true);
	});

	test("source app without an application says so (#308)", async () => {
		const { client } = await setup({ "afora.json": JSON.stringify(spec) });
		const result = await client.call("afora_diagram", { source: "app" });
		expect(result.isError).toBe(true);
		expect(result.data).toContain(
			'`source` is "app" and no application is known',
		);
	});
});
