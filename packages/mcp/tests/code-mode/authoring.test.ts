import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	authoringTools,
	type CodeModeSource,
	codeModeTool,
	type Executor,
} from "../../src/experimental";
import { tools, toTypeScript } from "../../src/index";
import { nodeExecutor } from "./node-executor";

let dir: string;
let source: CodeModeSource;
beforeAll(async () => {
	dir = await mkdtemp(join(tmpdir(), "afora-authoring-"));
	source = await authoringTools({ project: dir, discover: false });
});
afterAll(async () => {
	await rm(dir, { recursive: true, force: true });
});

const parse = (result: { content: readonly { text: string }[] }) =>
	JSON.parse(result.content[0]?.text ?? "null");

const caller = { principal: { subject: "u1", scopes: [] } };

const unused: Executor = {
	run: async () => ({ ok: true, result: "1" }),
};

describe("codeModeTool over the authoring server", () => {
	test("takes the authoring tools as a source, typed from their input schemas (#450)", () => {
		expect(source.tools.map((tool) => tool.name)).toEqual(
			tools.map((tool) => tool.name),
		);
		const code = codeModeTool(source, { executor: unused });
		expect(code.declarations.startsWith(toTypeScript(source.tools))).toBe(true);
		expect(code.tools.map((tool) => tool.name)).toEqual([
			...tools.map((tool) => tool.name),
			"execute_code",
		]);
		expect(Object.isFrozen(code)).toBe(true);
		expect("fetch" in code).toBe(false);
		expect("server" in code).toBe(false);
	});

	test("the code calls the tools and gets their values, a page as an object (#450)", async () => {
		const code = codeModeTool(source, {
			executor: nodeExecutor(),
			allowAnonymous: true,
		});
		const result = await code.run({
			code: `
				const { valid } = await afora_spec_validate({ spec: { version: 1 } });
				const page = await afora_docs({ name: "jobs" });
				return { valid, keys: Object.keys(page) };
			`,
		});
		expect(result.isError).toBeUndefined();
		expect(parse(result).valid).toBe(true);
		expect(parse(result).keys).toContain("text");
	});

	test("each inner call goes through `call` with the caller's extra (#450)", async () => {
		const seen: unknown[] = [];
		const code = codeModeTool(
			{
				tools: source.tools,
				call(name, input, extra) {
					seen.push([name, input, extra]);
					return source.call(name, input, extra);
				},
			},
			{ executor: nodeExecutor() },
		);
		await code.run({ code: "return await afora_spec_validate({});" }, caller);
		expect(seen).toEqual([["afora_spec_validate", {}, caller]]);
	});

	test("refuses an anonymous caller before the code runs (#450)", async () => {
		let ran = 0;
		const code = codeModeTool(source, {
			executor: {
				run: async () => {
					ran++;
					return { ok: true, result: "1" };
				},
			},
		});
		for (const extra of [undefined, {}, { principal: null }]) {
			const result = await code.run({ code: "return 1;" }, extra);
			expect(parse(result).status).toBe(401);
		}
		expect(ran).toBe(0);
		expect((await code.run({ code: "return 1;" }, caller)).isError).toBeFalsy();
	});

	test("refuses a copy of the tools of an mcpTools stage (#450)", () => {
		expect(() =>
			codeModeTool({ ...source, fetch: async () => new Response() } as never, {
				executor: unused,
			}),
		).toThrow("mcpTools stage built");
	});

	test("an expected tool failure is a 400 problem with its text in the code (#451)", async () => {
		const code = codeModeTool(source, {
			executor: nodeExecutor(),
			allowAnonymous: true,
		});
		const result = await code.run({
			code: `
				try {
					await afora_catalog({ section: 1 });
				} catch (error) {
					return error.problem;
				}
			`,
		});
		expect(parse(result)).toEqual({
			type: "urn:afora:mcp:tool-failed",
			title: "ToolFailed",
			status: 400,
			detail: "`section` must be a string.",
		});
	});

	test("bounds the text of a failure (#451)", async () => {
		const result = await source.call("afora_catalog", {
			name: "x".repeat(20_000),
		});
		expect(result.isError).toBe(true);
		expect(parse(result).status).toBe(400);
		expect(parse(result).detail.length).toBeLessThanOrEqual(4_000);
	});

	test("an unexpected throw is a 500 with no detail (#451)", async () => {
		const catalog = tools.find((tool) => tool.name === "afora_catalog");
		const handle = spyOn(
			catalog as never as { handle(): Promise<unknown> },
			"handle",
		).mockImplementation(async () => {
			throw new Error("secret detail");
		});
		try {
			const result = await source.call("afora_catalog", {});
			expect(result.isError).toBe(true);
			expect(parse(result)).toEqual({ title: "InternalError", status: 500 });
		} finally {
			handle.mockRestore();
		}
	});

	test("an unknown tool and an input that is no object are problems (#451)", async () => {
		expect(parse(await source.call("nope", {})).status).toBe(404);
		expect(parse(await source.call("afora_catalog", [1])).status).toBe(400);
	});

	test("a source that rejects is a 500 with no detail in the code (#451)", async () => {
		const code = codeModeTool(
			{
				tools: source.tools,
				call: async () => {
					throw new Error("secret detail");
				},
			},
			{ executor: nodeExecutor(), allowAnonymous: true },
		);
		const result = await code.run({
			code: `try { await afora_catalog({}); } catch (error) { return error.problem; }`,
		});
		expect(parse(result)).toEqual({ title: "InternalError", status: 500 });
	});

	test("a source that answers no result is a 500 with no detail in the code (#451)", async () => {
		for (const answer of [undefined, null, {}, { content: [null] }]) {
			const code = codeModeTool(
				{ tools: source.tools, call: async () => answer as never },
				{ executor: nodeExecutor(), allowAnonymous: true },
			);
			const result = await code.run({
				code: `try { await afora_catalog({}); } catch (error) { return error.problem; }`,
			});
			expect(parse(result)).toEqual({ title: "InternalError", status: 500 });
		}
	});
});

test("has afora_probe only when its options ask for it, as the server (#468)", async () => {
	const names = async (options: { probe?: boolean }) =>
		(
			await authoringTools({ project: dir, discover: false, ...options })
		).tools.map(({ name }) => name);
	expect(await names({})).not.toContain("afora_probe");
	expect(await names({ probe: true })).toContain("afora_probe");
});
