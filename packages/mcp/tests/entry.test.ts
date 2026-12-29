import { afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AGENT_INSTRUCTIONS, AGENT_STEPS, type Spec } from "@afora/codegen";
import { llmsTxtOf } from "../src/docs";
import { wholeWriteHint } from "../src/hints";
import { CODE_PROJECT } from "../src/instructions";
import { tools } from "../src/tools";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
	await Promise.all(projects.splice(0).map(removeProject));
});

async function setup(
	files: Record<string, string> = {},
	options: { app?: string } = {},
) {
	const dir = await makeProject(files);
	projects.push(dir);
	const client = await connect({ project: dir, discover: false, ...options });
	clients.push(client);
	return { dir, client };
}

const entity = (fields: Record<string, string>) => ({ fields });
const SPEC = {
	version: 1,
	entities: {
		Post: entity({ title: "text" }),
		User: entity({ name: "text" }),
	},
} as unknown as Spec;

describe("the entry an agent finds on its own (#463)", () => {
	test("the server says the lines afora init writes, from one source (#463)", async () => {
		const { client } = await setup();
		expect(client.client.getInstructions()).toBe(AGENT_INSTRUCTIONS.join("\n"));
		expect(AGENT_INSTRUCTIONS.length).toBeLessThanOrEqual(8);
	});

	test("the lines, the prompts and the first description name only tools the server has (#463)", async () => {
		const names = new Set(tools.map((tool) => tool.name));
		const { client } = await setup();
		const prompts = await Promise.all(
			["afora:new", "afora:change"].map((name) =>
				client.client.getPrompt({ name }),
			),
		);
		const text = [
			...AGENT_INSTRUCTIONS,
			CODE_PROJECT,
			JSON.stringify(prompts),
			...tools.map((tool) => tool.description),
		].join("\n");
		for (const [name] of text.matchAll(/afora_[a-z_]+/g)) {
			expect(names).toContain(name);
		}
	});

	test('the entry tool is first in tools/list, and alone starts with "Start here" (#463)', async () => {
		const { client } = await setup();
		const { tools: listed } = await client.client.listTools();
		expect(listed[0]?.name).toBe("afora_spec_read");
		expect(
			listed
				.filter((tool) => tool.description?.startsWith("Start here"))
				.map((tool) => tool.name),
		).toEqual(["afora_spec_read"]);
		// On an empty project its answer names the next call.
		const { data } = await client.call("afora_spec_read");
		expect(data.source).toBe("none");
		expect(data.note).toContain("afora_spec_write");
		expect(data.note).toContain('"generate": true');
	});

	test("llms.txt carries the same lines (#463)", () => {
		const text = llmsTxtOf([], "1.2.3");
		for (const line of AGENT_INSTRUCTIONS) expect(text).toContain(`- ${line}`);
	});
});

describe("a whole write where one declaration changed (#463)", () => {
	const changed = (post: unknown) =>
		({ ...SPEC, entities: { ...SPEC.entities, Post: post } }) as Spec;

	test("is written, and one line points at afora_spec_upsert (#463)", async () => {
		const { client } = await setup({ "afora.json": JSON.stringify(SPEC) });
		const spec = changed(entity({ title: "text", body: "text" }));
		const { data } = await client.call("afora_spec_write", { spec });
		expect(data.written).toBe(true);
		expect(data.hint).toBe(
			'Only the entity Post changed: afora_spec_upsert with { "kind": "entity", "name": "Post", "declaration": ... } does it without the whole spec.',
		);
		expect(data.hint).not.toContain("\n");
		// Nothing changed this time: nothing to point at.
		const again = await client.call("afora_spec_write", { spec });
		expect(again.data).not.toHaveProperty("hint");
	});

	test("on a spec the root extends, the line names that spec (#463)", async () => {
		const path = "lib/afora.json";
		const { client } = await setup({
			"afora.json": JSON.stringify({ version: 1, extends: [`./${path}`] }),
			[path]: JSON.stringify(SPEC),
		});
		const { data } = await client.call("afora_spec_write", {
			path,
			spec: changed(entity({ title: "text", body: "text" })),
		});
		expect(data.written).toBe(true);
		expect(data.hint).toContain(`"spec": "${path}"`);
		expect(data.hint).not.toContain("\n");
	});

	test("a new spec and an unreadable one get no hint, and a refused write keeps its own (#463)", async () => {
		const { client } = await setup();
		const created = await client.call("afora_spec_write", { spec: SPEC });
		expect(created.data.written).toBe(true);
		expect(created.data).not.toHaveProperty("hint");
		const refused = await client.call("afora_spec_write", {
			spec: changed(entity({ title: "nope" })),
		});
		expect(refused.data.written).toBe(false);
		expect(refused.data.hint).toStartWith("Nothing was written.");
		const broken = await setup({ "afora.json": "{ not json" });
		const replaced = await broken.client.call("afora_spec_write", {
			spec: SPEC,
		});
		expect(replaced.data.written).toBe(true);
		expect(replaced.data).not.toHaveProperty("hint");
	});

	test("only one declaration, and nothing else, gives the hint (#463)", () => {
		const { Post, User } = SPEC.entities as Record<string, unknown>;
		const of = (after: object) =>
			wholeWriteHint(SPEC, { ...SPEC, ...after } as Spec);
		expect(of({ entities: { Post } })).toContain("afora_spec_remove");
		expect(of({ entities: { User, Post } })).toBeUndefined();
		expect(of({ entities: { Post: User, User: Post } })).toBeUndefined();
		expect(of({ provider: "inMemory" })).toBeUndefined();
		expect(of({ records: { Tag: entity({ name: "text" }) } })).toContain(
			'"kind": "record", "name": "Tag"',
		);
		expect(of({ provider: "inMemory", entities: { Post } })).toBeUndefined();
	});
});

describe("the prompts of the server (#463)", () => {
	const textOf = (result: { messages: { content: unknown }[] }) =>
		(result.messages.at(0) as { content: { text: string } }).content.text;

	test("afora:new and afora:change are listed, each with one optional argument (#463)", async () => {
		const { client } = await setup();
		const { prompts } = await client.client.listPrompts();
		expect(
			prompts.map(({ name, arguments: args }) => [name, args?.length]),
		).toEqual([
			["afora:new", 1],
			["afora:change", 1],
		]);
		expect(prompts.every((p) => p.arguments?.[0]?.required === false)).toBe(
			true,
		);
	});

	test("each carries what was asked and its own path, or asks first (#463)", async () => {
		const { client } = await setup();
		const create = textOf(
			await client.client.getPrompt({
				name: "afora:new",
				arguments: { application: "a blog" },
			}),
		);
		expect(create).toStartWith("Build this application with afora: a blog\n");
		expect(create).toContain(AGENT_STEPS.create);
		expect(create).not.toContain(AGENT_STEPS.change);
		const change = textOf(
			await client.client.getPrompt({ name: "afora:change" }),
		);
		expect(change).toContain("Ask me what should be different");
		expect(change).toContain(AGENT_STEPS.change);
		expect(change).not.toContain(AGENT_STEPS.create);
	});

	test("with --app they keep the project in code; an unknown name is an error (#463)", async () => {
		const { client } = await setup(
			{ "src/app.ts": "export const App = 1;\n" },
			{ app: "src/app.ts#App" },
		);
		const text = textOf(await client.client.getPrompt({ name: "afora:new" }));
		expect(text).toContain(CODE_PROJECT);
		expect(text).not.toContain("afora_spec_write");
		expect(client.client.getPrompt({ name: "nope" })).rejects.toThrow(
			'Unknown prompt "nope".',
		);
	});
});

describe("the docs of the entry (#463)", () => {
	test("building-with-an-agent shows the lines as they are (#463)", async () => {
		const page = await readFile(
			join(
				resolve(import.meta.dir, "../../.."),
				"docs/building-with-an-agent.md",
			),
			"utf8",
		);
		for (const line of AGENT_INSTRUCTIONS)
			expect(page).toContain(`- ${line}\n`);
	});
});

describe("a large new spec written whole (#463)", () => {
	const HINT =
		"Next time, for a brief with HTTP routes, afora_from_contract drafts this from the route table.";

	/** An entity with `count` use cases that read it, each with its own route unless `route` is false. */
	const specOf = (count: number, route = true) =>
		({
			version: 1,
			entities: { Post: entity({ title: "text" }) },
			repositories: { Posts: { entity: "Post", actions: ["findById"] } },
			useCases: Object.fromEntries(
				Array.from({ length: count }, (_, i) => [
					`GetPost${i}`,
					{
						input: { fields: { id: "text" } },
						response: { fields: { id: "text" } },
						dependencies: { posts: "Posts" },
						...(route
							? { route: { method: "get", path: `/posts${i}/{id}` } }
							: {}),
						implementation: {
							steps: [
								{ find: "posts.findById", args: ["$input.id"], as: "post" },
								{ return: { id: "$input.id" } },
							],
						},
					},
				]),
			),
		}) as unknown as Spec;

	async function written(spec: Spec, files: Record<string, string> = {}) {
		const { client } = await setup(files);
		const { data } = await client.call("afora_spec_write", { spec });
		expect(data.written).toBe(true);
		return data.hint;
	}

	test("a large new spec with routes is pointed at afora_from_contract (#463)", async () => {
		expect(await written(specOf(6))).toBe(HINT);
		// An existing file that declares nothing is as empty as none.
		expect(await written(specOf(6), { "afora.json": '{ "version": 1 }' })).toBe(
			HINT,
		);
	});

	test("a small one, an existing file and a spec without routes get no hint (#463)", async () => {
		expect(await written(specOf(5))).toBeUndefined();
		expect(await written(specOf(6, false))).toBeUndefined();
		expect(
			await written(specOf(6), { "afora.json": JSON.stringify(SPEC) }),
		).toBeUndefined();
		// A root that only extends is an application already.
		expect(
			await written(specOf(6), {
				"afora.json": '{ "version": 1, "extends": ["./blog.json"] }',
				"blog.json": JSON.stringify(SPEC),
			}),
		).toBeUndefined();
		expect(
			await written(specOf(6), { "afora.json": "{ not json" }),
		).toBeUndefined();
	});
});
