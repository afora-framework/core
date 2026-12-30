import { describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	blueprintOf,
	commandOf,
	entityOf,
	enumOf,
	listOf,
	outputOf,
	toOpenAPI,
	useCaseOf,
} from "@afora/core";
import { sliceOf } from "@afora/core/experimental";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { Accounts, Blog } from "../../../examples/blog/src/domain/commands";
import { blog } from "../../hono/tests/blog";
import { type McpTools, mcpTools, toTypeScript } from "../src/index";

class Badge extends entityOf(
	blueprintOf((ctx) => ({
		label: ctx.text,
		level: enumOf(["bronze", "gold"]),
		pin: ctx.integer,
		note: ctx.optional.string,
	})),
	{ sensitive: ["pin"] },
) {}

const badge = {
	label: "First",
	level: "gold",
	pin: 987654321,
};

class Health extends useCaseOf({
	name: "Health",
	description: "Says whether the service is up.",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({
		ok: ctx.boolean,
		since: ctx.optional.string,
	})),
}) {
	override async execute() {
		return { ok: true };
	}
}

class ListBadges extends useCaseOf({
	name: "ListBadges",
	blueprint: blueprintOf(() => ({})),
	response: listOf(Badge),
}) {
	override async execute() {
		return [new Badge(badge as never), new Badge(badge as never)];
	}
}

class Award extends useCaseOf({
	name: "Award",
	blueprint: blueprintOf((ctx) => ({ label: ctx.text })),
	response: blueprintOf(() => ({ badge: Badge })),
}) {
	override async execute({ input = this.input } = {}) {
		return { badge: new Badge({ ...badge, label: input.label } as never) };
	}
}

const Badges = commandOf({
	name: "Badges",
	useCases: { health: Health, list: ListBadges, award: Award },
});

const build = () =>
	outputOf({
		name: "Badges",
		commands: [Badges],
		pipe: [mcpTools({ name: "badges", version: "1.0.0" })],
	}).build() as McpTools;

async function connected(mcp: McpTools) {
	const client = new Client({ name: "test", version: "1.0.0" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await Promise.all([mcp.server().connect(a), client.connect(b)]);
	return client;
}

const validator = new AjvJsonSchemaValidator();
const valid = (schema: object, value: unknown) =>
	validator.getValidator(schema as never)(value);

describe("typed results (#307)", () => {
	test("tools/list over the SDK returns an outputSchema for every tool: the response, a list wrapped (#307)", async () => {
		const mcp = build();
		const client = await connected(mcp);
		const { tools } = await client.listTools();
		expect(tools.map((tool) => tool.name)).toEqual([
			"badges_health",
			"badges_list",
			"badges_award",
		]);
		for (const tool of tools) {
			expect(tool.outputSchema?.type).toBe("object");
			expect(JSON.stringify(tool.outputSchema)).not.toContain("$ref");
		}
		const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
		expect(byName.badges_health?.outputSchema).toEqual(
			toOpenAPI(Health.response as never) as never,
		);
		const list = byName.badges_list?.outputSchema as unknown as {
			properties: { items: { items: { properties: object } } };
		};
		expect(list).toMatchObject({
			type: "object",
			required: ["items"],
			additionalProperties: false,
		});
		// The item is the record, its sensitive key described as sent: masked.
		const item = toOpenAPI(listOf(Badge)) as {
			items: { properties: Record<string, unknown> };
		};
		expect(list.properties.items.items.properties).toEqual({
			...item.items.properties,
			pin: { writeOnly: true, type: "string", const: "********" },
		});
		expect(mcp.tools.map((tool) => tool.outputSchema)).toEqual(
			tools.map((tool) => tool.outputSchema) as never,
		);
	});

	test("a call returns structuredContent valid against the outputSchema, the text as before (#307)", async () => {
		const mcp = build();
		const client = await connected(mcp);
		const { tools } = await client.listTools();
		const schemaOf = (name: string) =>
			tools.find((tool) => tool.name === name)?.outputSchema as object;

		// The client validates structuredContent against outputSchema itself.
		const health = await client.callTool({ name: "badges_health" });
		expect(health.structuredContent).toEqual({ ok: true });
		expect(
			valid(schemaOf("badges_health"), health.structuredContent).valid,
		).toBe(true);
		expect((health.content as { text: string }[])[0]?.text).toBe('{"ok":true}');

		const list = await client.callTool({ name: "badges_list" });
		const items = (list.structuredContent as { items: unknown[] }).items;
		expect(items).toHaveLength(2);
		expect(valid(schemaOf("badges_list"), list.structuredContent).valid).toBe(
			true,
		);
		// The text keeps the array.
		expect(
			JSON.parse((list.content as { text: string }[])[0]?.text ?? ""),
		).toEqual(items);
	});

	test("a sensitive field is masked in structuredContent as in the text (#307)", async () => {
		const mcp = build();
		const result = await mcp.call("badges_award", { label: "Brave" });
		const structured = result.structuredContent as {
			badge: Record<string, unknown>;
		};
		expect(structured.badge.pin).toBe("********");
		expect(JSON.parse(result.content[0]?.text ?? "")).toEqual(structured);
		expect(JSON.stringify(structured)).not.toContain("987654321");
		const tool = mcp.tools.find((one) => one.name === "badges_award");
		expect(valid(tool?.outputSchema as object, structured).valid).toBe(true);

		// A string with a format or a pattern (an argon2 hash) is masked too.
		const { Users, Posts } = blog();
		const accounts = outputOf({
			name: "Blog",
			commands: [Users, Posts],
			pipe: [mcpTools({ name: "blog", version: "1.0.0" })],
		}).build() as McpTools;
		const client = await connected(accounts);
		const registered = await client.callTool({
			name: "users_register",
			arguments: {
				name: "Ana",
				email: "ana@example.com",
				plainPassword: "S3cret-pass!",
			},
		});
		const user = (
			registered.structuredContent as { user: { password: string } }
		).user;
		expect(user.password).toBe("********");
	});

	test("an error result carries no structuredContent (#307)", async () => {
		const mcp = build();
		const result = await mcp.call("badges_award", { label: "" });
		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
		const missing = await mcp.call("nope", {});
		expect(missing.structuredContent).toBeUndefined();
	});
});

describe("toTypeScript (#307)", () => {
	const blogTools = () =>
		(
			outputOf({
				name: "Blog",
				commands: [Accounts, Blog],
				pipe: [mcpTools({ name: "blog", version: "1.0.0" })],
			}).build() as McpTools
		).tools;

	test("the declarations of the examples/blog tools type-check with tsc --noEmit (#307)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-mcp-dts-"));
		try {
			const file = join(dir, "tools.d.ts");
			await writeFile(file, toTypeScript(blogTools()));
			await writeFile(
				join(dir, "use.ts"),
				`import { accounts_register, blog_list_posts } from "./tools";
const page = await blog_list_posts({ limit: 10 });
const titles: string[] = page.items.map((post) => post.title);
const status: "draft" | "published" = page.items[0]!.status;
const { user } = await accounts_register({ name: "Ana", email: "a@b.c", password: "x" });
const name: string = user.name;
// @ts-expect-error a required key is missing
await accounts_register({ name: "Ana" });
export { titles, status, name };
`,
			);
			const tsc = resolve(import.meta.dir, "../../../node_modules/.bin/tsc");
			const result = Bun.spawnSync(
				[
					tsc,
					"--noEmit",
					"--strict",
					"--target",
					"es2022",
					"--module",
					"esnext",
					"--moduleResolution",
					"bundler",
					"--skipLibCheck",
					"false",
					file,
					join(dir, "use.ts"),
				],
				{ cwd: dir },
			);
			expect(`${result.stdout.toString()}${result.stderr.toString()}`).toBe("");
			expect(result.exitCode).toBe(0);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	test("the declarations cover optional keys, lists, variants and enums (#307)", () => {
		const Shape = blueprintOf((ctx) => ({
			shape: ctx.variantOf("kind", {
				circle: blueprintOf((c) => ({ radius: c.number })),
				square: blueprintOf((c) => ({ side: c.number })),
			}),
		}));
		const tools = [
			...blogTools(),
			{
				name: "shapes.draw-one",
				description: "Draws a shape.",
				inputSchema: toOpenAPI(Shape),
				outputSchema: toOpenAPI(Shape),
			},
		];
		const text = toTypeScript(tools);
		expect(text).toContain("tags?: string[];");
		expect(text).toContain('status: "draft" | "published";');
		expect(text).toContain('kind: "circle";');
		expect(text).toContain("export declare function shapes_draw_one(");
		expect(text).toMatchSnapshot();
	});

	test("a schema the grammar cannot express is unknown with a comment, never an exception (#307)", () => {
		const text = toTypeScript([
			{
				name: "odd",
				description: "Ends a */ comment",
				inputSchema: {
					type: "object",
					properties: {
						ref: { $ref: "#/components/schemas/User" },
						both: { allOf: [{ type: "string" }, { minLength: 1 }] },
						pair: { type: "array", prefixItems: [{ type: "string" }] },
						any: {},
						map: { type: "object", additionalProperties: { type: "number" } },
					},
					required: ["ref"],
				},
				outputSchema: { type: "object", not: { type: "null" } },
			},
			{ name: "class", inputSchema: { type: "object" } },
		]);
		expect(text).toContain("ref: unknown /* not expressed: $ref */;");
		expect(text).toContain("both?: unknown /* not expressed: allOf */;");
		expect(text).toContain("pair?: unknown /* not expressed: prefixItems */;");
		expect(text).toContain("any?: unknown;");
		expect(text).toContain("[key: string]: number;");
		expect(text).toContain("Promise<unknown /* not expressed: not */>");
		expect(text).toContain("Ends a *\\/ comment");
		expect(text).toContain("export declare function _class(");
		// A tool without an outputSchema resolves to unknown.
		expect(text).toMatch(/_class\(input: \{[^}]*\}\): Promise<unknown>;/);
	});
});

describe("masked keys of a blueprint outside its record (#307)", () => {
	const B = blueprintOf((ctx) => ({ label: ctx.text, pin: ctx.integer }));
	class Pinned extends entityOf(B, { sensitive: ["pin"] }) {}
	void Pinned;
	class Whole extends useCaseOf({
		name: "Whole",
		blueprint: blueprintOf(() => ({})),
		response: B,
	}) {
		override async execute() {
			return { label: "x", pin: 1234 };
		}
	}
	class Sliced extends useCaseOf({
		name: "Sliced",
		blueprint: blueprintOf(() => ({})),
		response: sliceOf(B, { pin: true }),
	}) {
		override async execute() {
			return { pin: 1234 };
		}
	}
	const Pins = commandOf({
		name: "Pins",
		useCases: { whole: Whole, sliced: Sliced },
	});

	test("a response that is a record's blueprint, or a slice of it, validates through client.callTool (#307)", async () => {
		const mcp = outputOf({
			name: "Pins",
			commands: [Pins],
			pipe: [mcpTools({ name: "pins", version: "1.0.0" })],
		}).build() as McpTools;
		const client = await connected(mcp);
		await client.listTools();
		for (const name of ["pins_whole", "pins_sliced"]) {
			const result = await client.callTool({ name });
			expect(result.isError).toBeFalsy();
			expect((result.structuredContent as { pin: unknown }).pin).toBe(
				"********",
			);
		}
	});
});

describe("toTypeScript over MCP (#307)", () => {
	test("the tools read with tools/list give the text of the server (#307)", async () => {
		const mcp = build();
		const { tools } = await (await connected(mcp)).listTools();
		expect(toTypeScript(tools)).toBe(toTypeScript(mcp.tools));
	});

	test("an empty closed object is Record<string, never> (#307)", () => {
		const text = toTypeScript([
			{
				name: "ping",
				inputSchema: {
					type: "object",
					properties: {},
					additionalProperties: false,
				},
			},
		]);
		expect(text).toContain("ping(input: Record<string, never>)");
	});
});
