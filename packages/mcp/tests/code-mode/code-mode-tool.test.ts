import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	type ILogger,
	type LogFields,
	memoryTracer,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
	type BindingOutcome,
	type CodeModeOptions,
	codeModeTool,
	DEFAULT_CODE_MODE_LIMITS,
	type Executor,
} from "../../src/experimental";
import {
	type McpTools,
	type McpToolsHooks,
	mcpTools,
	toTypeScript,
} from "../../src/index";
import { nodeExecutor } from "./node-executor";

class Badge extends entityOf(
	blueprintOf((ctx) => ({ label: ctx.text, pin: ctx.integer })),
	{ sensitive: ["pin"] },
) {}

let reads = 0;
class Read extends useCaseOf({
	name: "Read",
	description: "Reads a note.",
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string, words: ctx.integer })),
	route: { method: "get", path: "/notes/{id}" },
}) {
	override async execute() {
		reads += 1;
		return { id: this.input.id, words: this.input.id.length * 10 };
	}
}
class Remove extends useCaseOf({
	name: "Remove",
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf((ctx) => ({ by: ctx.string })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	route: { method: "delete", path: "/notes/{id}" },
	access: { scopes: ["notes:write"], context: { userId: "subject" } },
}) {
	override async execute() {
		return { by: this.context.userId };
	}
}
class Award extends useCaseOf({
	name: "Award",
	blueprint: blueprintOf((ctx) => ({ label: ctx.text })),
	response: blueprintOf(() => ({ badge: Badge })),
}) {
	override async execute({ input = this.input } = {}) {
		return {
			badge: new Badge({ label: input.label, pin: 987654321 } as never),
		};
	}
}
const Notes = commandOf({
	name: "Notes",
	useCases: { read: Read, remove: Remove, award: Award },
});

const build = (hooks?: McpToolsHooks) =>
	outputOf({
		name: "Notes",
		commands: [Notes],
		pipe: [mcpTools({ name: "notes", version: "1.0.0" }, hooks)],
	}).build() as McpTools;

const parse = (result: { content: readonly { text: string }[] }) =>
	JSON.parse(result.content[0]?.text ?? "null");

const writer = { subject: "u1", scopes: ["notes:write"] };
const reader = { subject: "u2", scopes: [] };

/**
 * The fictitious executor of these tests: it runs the code in this process,
 * with no sandbox at all, so the tests here check what the server does
 * around any executor (the bindings, the caller, the limits it applies
 * itself, the logs). The sandbox is checked by `executorContract`.
 */
const AsyncFunction = (async () => {}).constructor as new (
	...args: string[]
) => (...values: unknown[]) => Promise<unknown>;

class ToolError extends Error {
	override readonly name = "ToolError";
	readonly status: number;
	constructor(readonly problem: { status: number; detail?: string }) {
		super(problem.detail ?? "Tool error");
		this.status = problem.status;
	}
}

const fakeExecutor = (): Executor => ({
	async run({ code, bindings }) {
		const names = Object.keys(bindings);
		const functions = names.map((name) => async (input: unknown) => {
			const outcome = (await bindings[name]?.(input)) as BindingOutcome;
			if (outcome.ok) return outcome.value;
			throw new ToolError(outcome.problem);
		});
		try {
			const value = await new AsyncFunction(...names, "ToolError", code)(
				...functions,
				ToolError,
			);
			return { ok: true, result: JSON.stringify(value) ?? "null" };
		} catch (error) {
			return {
				ok: false,
				problem: { kind: "error", message: (error as Error).message },
			};
		}
	},
});

const codeMode = (
	mcp: McpTools = build(),
	options: Partial<CodeModeOptions> = {},
) => codeModeTool(mcp, { executor: fakeExecutor(), ...options });

describe("codeModeTool", () => {
	test("a tool that answers a text and not JSON gives the code the text (#464)", async () => {
		const page = "---\nname: auth\n---\n# Access\n";
		const mcp = build();
		const answers = (text: string, isError?: true): McpTools =>
			Object.assign(build(), {
				call: async () => ({
					content: [{ type: "text" as const, text }],
					...(isError ? { isError } : {}),
				}),
			});
		const code = `return await ${mcp.tools[0]?.name}({});`;
		const run = (tools: McpTools) =>
			codeMode(tools, { allowAnonymous: true }).run({ code });
		expect(parse(await run(answers(page)))).toBe(page);
		expect(parse(await run(answers('{"a":1}')))).toEqual({ a: 1 });
		// A failure answered as a text is still a problem, never the text.
		expect((await run(answers(page, true))).isError).toBe(true);
	});

	test("mcpTools does not register execute_code; the host builds it (#317)", async () => {
		const mcp = build();
		expect(mcp.tools.map((tool) => tool.name)).not.toContain("execute_code");
		const unknown = await mcp.call("execute_code", { code: "return 1;" });
		expect(parse(unknown)).toMatchObject({ title: "NotFound", status: 404 });

		const code = codeMode(mcp, { allowAnonymous: true });
		expect(code.tools.map((tool) => tool.name)).toEqual([
			"notes_read",
			"notes_remove",
			"notes_award",
			"execute_code",
		]);
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "test", version: "1.0.0" });
		await Promise.all([
			code.server().connect(serverTransport),
			client.connect(clientTransport),
		]);
		const listed = await client.listTools();
		const tool = listed.tools.find((one) => one.name === "execute_code");
		expect(tool?.inputSchema.required).toEqual(["code"]);
		expect(tool?.description).toContain(code.declarations);
		const result = await client.callTool({
			name: "execute_code",
			arguments: { code: "return (await notes_read({ id: 'abc' })).words;" },
		});
		expect(parse(result as never)).toBe(30);
		const plain = await client.callTool({
			name: "notes_read",
			arguments: { id: "a" },
		});
		expect(parse(plain as never)).toEqual({ id: "a", words: 10 });
		await client.close();
	});

	test("binds the tools as functions typed by toTypeScript (#317)", () => {
		const mcp = build();
		const code = codeMode(mcp);
		expect(code.declarations.startsWith(toTypeScript(mcp.tools))).toBe(true);
		expect(code.declarations).toContain(
			"export declare class ToolError extends Error",
		);
		expect(code.definition.description).toContain(
			`${DEFAULT_CODE_MODE_LIMITS.calls} tool calls`,
		);
		expect(() => codeMode(mcp, { limits: { calls: 0 } })).toThrow(
			"limits.calls",
		);
		expect(() => codeMode(mcp, { limits: { cpu: 1 } as never })).toThrow(
			'no limit "cpu"',
		);
		expect(() => codeMode(mcp, { name: "notes_read" })).toThrow(
			"already has a tool",
		);
		expect(() => codeModeTool(mcp, {} as never)).toThrow("needs an executor");
		expect(() =>
			codeModeTool({ ...mcp }, { executor: fakeExecutor() }),
		).toThrow("mcpTools stage built");
	});

	test("a script calls two tools and combines the results into one value (#317)", async () => {
		const code = codeMode(build(), {
			allowAnonymous: true,
			executor: nodeExecutor(),
		});
		const result = await code.run({
			code: `
				const [a, b] = await Promise.all([notes_read({ id: "a" }), notes_read({ id: "abcd" })]);
				return { words: a.words + b.words, ids: [a.id, b.id] };
			`,
		});
		expect(result.isError).toBeUndefined();
		expect(parse(result)).toEqual({ words: 50, ids: ["a", "abcd"] });
		expect(result.structuredContent).toEqual({
			words: 50,
			ids: ["a", "abcd"],
		});
	});

	test("a failing inner call is a ToolError the code can catch (#317)", async () => {
		const code = codeMode(build(), {
			allowAnonymous: true,
			executor: nodeExecutor(),
		});
		const result = await code.run({
			code: `
				try {
					await notes_read({ id: 42 });
				} catch (error) {
					return { name: error.name, status: error.status, title: error.problem.title };
				}
			`,
		});
		expect(parse(result)).toEqual({
			name: "ToolError",
			status: 400,
			title: "InvalidUseCaseInput",
		});
		const uncaught = await code.run({
			code: `await notes_read({ id: 42 }); return "reached";`,
		});
		expect(uncaught.isError).toBe(true);
		expect(parse(uncaught)).toMatchObject({
			type: "urn:afora:code-mode:error",
			title: "ExecutionFailed",
			status: 422,
		});
	});

	test("an inner call answers the same 401 and 403 as outside the sandbox (#317)", async () => {
		const mcp = build();
		const code = codeMode(mcp);
		const caught = `
			try { return await notes_remove({ id: "n1" }); }
			catch (error) { return error.problem; }
		`;
		for (const extra of [
			undefined,
			{ principal: null },
			{ principal: reader },
		]) {
			const outside = parse(
				await mcp.call("notes_remove", { id: "n1" }, extra),
			);
			expect([401, 403]).toContain(outside.status);
			const inside = parse(await code.run({ code: caught }, extra));
			expect(inside).toEqual(outside);
		}
		expect(
			parse(await code.run({ code: caught }, { principal: writer })),
		).toEqual({ by: "u1" });
	});

	test("execute_code needs an authenticated caller by default: the 401 of an operation with access (#317)", async () => {
		let ran = 0;
		const counting: Executor = {
			run: async () => {
				ran += 1;
				return { ok: true, result: "1" };
			},
		};
		const mcp = build({
			authenticator: (request) =>
				request.header("authorization") === "Bearer good" ? writer : null,
		});
		const code = codeModeTool(mcp, { executor: counting });
		const outside = await mcp.call("notes_remove", { id: "n1" }, {});
		for (const extra of [
			undefined,
			{},
			{ principal: null },
			{ values: { authorization: "Bearer bad" } },
			{ principal: { subject: 1, scopes: [] } as never },
		]) {
			const refused = await code.run({ code: "return 1;" }, extra);
			expect(refused.isError).toBe(true);
			expect(parse(refused)).toEqual(parse(outside));
			expect(parse(refused)).toMatchObject({
				title: "Unauthenticated",
				status: 401,
			});
		}
		// Through `call` and with invalid input too: nothing reaches the executor.
		expect(parse(await code.call("execute_code", { nope: 1 }))).toMatchObject({
			status: 401,
		});
		expect(ran).toBe(0);
		expect(
			parse(
				await code.run(
					{ code: "return 1;" },
					{ values: { authorization: "Bearer good" } },
				),
			),
		).toBe(1);
		expect(
			parse(await code.run({ code: "return 1;" }, { principal: reader })),
		).toBe(1);
		expect(ran).toBe(2);

		// No authenticator at all (a stdio server): still refused by default.
		const bare = codeModeTool(build(), { executor: counting });
		expect(parse(await bare.run({ code: "return 1;" }))).toMatchObject({
			status: 401,
		});
		// An authenticator that fails is a 500 that says nothing of it.
		const failing = codeModeTool(
			build({
				authenticator: () => {
					throw new Error("secret host detail");
				},
			}),
			{ executor: counting },
		);
		const broken = await failing.run({ code: "return 1;" });
		expect(parse(broken)).toMatchObject({ status: 500 });
		expect(broken.content[0]?.text).not.toContain("secret host detail");
		expect(ran).toBe(2);
	});

	test("allowAnonymous runs code for a caller with no principal, inner calls still checked (#317)", async () => {
		const code = codeMode(build(), { allowAnonymous: true });
		const result = await code.run({
			code: `
				const read = await notes_read({ id: "abc" });
				try { await notes_remove({ id: "n1" }); } catch (error) { return [read.words, error.status]; }
			`,
		});
		expect(parse(result)).toEqual([30, 401]);
	});

	test("the code cannot raise its authority or choose another caller (#317)", async () => {
		const mcp = build({
			authenticator: (request) =>
				request.header("authorization") === "Bearer good" ? writer : null,
		});
		const code = codeMode(mcp, { allowAnonymous: true });
		expect(
			parse(
				await mcp.call(
					"notes_remove",
					{ id: "n1" },
					{ values: { authorization: "Bearer good" } },
				),
			),
		).toEqual({ by: "u1" });
		const attempts = `
			const tried = [];
			for (const input of [
				{ id: "n1", authorization: "Bearer good" },
				{ id: "n1", principal: { subject: "root", scopes: ["notes:write"] } },
				{ id: "n1", _meta: { authorization: "Bearer good" } },
			]) {
				try { tried.push(await notes_remove(input)); }
				catch (error) { tried.push(error.status); }
			}
			return tried;
		`;
		const anonymous = parse(await code.run({ code: attempts }, { values: {} }));
		expect(
			anonymous.every((status: unknown) => status === 401 || status === 400),
		).toBe(true);
		const lacking = parse(
			await code.run({ code: attempts }, { principal: reader }),
		);
		expect(
			lacking.every((status: unknown) => status === 403 || status === 400),
		).toBe(true);
	});

	test("the server bounds the calls even when the executor does not (#317)", async () => {
		reads = 0;
		const code = codeMode(build(), {
			allowAnonymous: true,
			limits: { calls: 3 },
		});
		const result = await code.run({
			code: `
				for (let i = 0; i < 20; i++) {
					try { await notes_read({ id: "n" + i }); } catch {}
				}
				return "kept going";
			`,
		});
		expect(parse(result)).toMatchObject({
			type: "urn:afora:code-mode:calls",
			title: "CallLimitExceeded",
			status: 429,
		});
		expect(reads).toBe(3);
	});

	test("the server bounds the time, and no call runs after it (#317)", async () => {
		reads = 0;
		let late: Promise<BindingOutcome> | undefined;
		const hanging: Executor = {
			run({ bindings }) {
				setTimeout(() => {
					late = bindings.notes_read?.({ id: "late" });
				}, 80);
				return new Promise(() => {});
			},
		};
		const code = codeMode(build(), {
			allowAnonymous: true,
			executor: hanging,
			limits: { timeMs: 30 },
		});
		const result = await code.run({ code: "while (true) {}" });
		expect(parse(result)).toMatchObject({
			title: "TimeLimitExceeded",
			status: 429,
		});
		await Bun.sleep(120);
		expect(await late).toMatchObject({ ok: false, problem: { status: 409 } });
		expect(reads).toBe(0);
	});

	test("the server bounds the result and the code (#317)", async () => {
		const large: Executor = {
			run: async () => ({ ok: true, result: JSON.stringify("x".repeat(200)) }),
		};
		const result = await codeMode(build(), {
			allowAnonymous: true,
			executor: large,
			limits: { resultBytes: 100 },
		}).run({ code: "" });
		expect(parse(result)).toMatchObject({
			title: "ResultLimitExceeded",
			status: 429,
		});
		const notJson: Executor = { run: async () => ({ ok: true, result: "{" }) };
		expect(
			parse(
				await codeMode(build(), {
					allowAnonymous: true,
					executor: notJson,
				}).run({ code: "" }),
			),
		).toMatchObject({ title: "ExecutionFailed", status: 422 });
		const code = codeMode(build(), {
			allowAnonymous: true,
			limits: { codeBytes: 10 },
		});
		expect(
			parse(await code.run({ code: "return 'more than ten';" })),
		).toMatchObject({
			title: "InvalidCode",
			status: 400,
		});
		for (const args of [undefined, {}, { code: 1 }, { code: "", other: 1 }]) {
			expect(parse(await code.run(args))).toMatchObject({ status: 400 });
		}
	});

	test("an executor that throws is a problem that says nothing of the host (#317)", async () => {
		const broken: Executor = {
			run: async () => {
				throw new Error("secret host detail");
			},
		};
		const result = await codeMode(build(), {
			allowAnonymous: true,
			executor: broken,
		}).run({
			code: "return 1;",
		});
		expect(parse(result)).toEqual({
			type: "urn:afora:code-mode:error",
			title: "ExecutionFailed",
			status: 422,
			detail: "The executor failed.",
		});
		const odd: Executor = { run: async () => ({ weird: true }) as never };
		expect(
			parse(
				await codeMode(build(), {
					allowAnonymous: true,
					executor: odd,
				}).run({ code: "" }),
			),
		).toMatchObject({ detail: "The executor gave no result." });
		// A kind inherited from Object.prototype is no kind.
		for (const kind of ["constructor", "toString", "__proto__"]) {
			const inherited: Executor = {
				run: async () =>
					({ ok: false, problem: { kind, message: "m" } }) as never,
			};
			expect(
				parse(
					await codeMode(build(), {
						allowAnonymous: true,
						executor: inherited,
					}).run({ code: "" }),
				),
			).toEqual({
				type: "urn:afora:code-mode:error",
				title: "ExecutionFailed",
				status: 422,
				detail: "The executor gave no result.",
			});
		}
	});

	test("output keeps masked values masked, and cannot carry a sensitive field (#317)", async () => {
		const code = codeMode(build(), {
			allowAnonymous: true,
			executor: nodeExecutor(),
		});
		const result = await code.run({
			code: `
				const { badge } = await notes_award({ label: "First" });
				return { label: badge.label, pin: badge.pin, all: badge };
			`,
		});
		const text = result.content[0]?.text ?? "";
		expect(text).not.toContain("987654321");
		expect(parse(result)).toMatchObject({
			label: "First",
			pin: "********",
			all: { label: "First", pin: "********" },
		});
	});

	test("every inner call is logged and traced with the outer request, masked (#317)", async () => {
		const lines: { event: string; fields: LogFields }[] = [];
		const logger: ILogger = {
			debug: (event, fields = {}) => lines.push({ event, fields }),
			info: (event, fields = {}) => lines.push({ event, fields }),
			warn: (event, fields = {}) => lines.push({ event, fields }),
			error: (event, fields = {}) => lines.push({ event, fields }),
		};
		const tracer = memoryTracer();
		const code = codeMode(build(), {
			allowAnonymous: true,
			logger,
			tracer,
		});
		await code.run(
			{
				code: `
					await notes_read({ id: "secret-note" });
					const awarded = await notes_award({ label: "Gold" });
					try { await notes_remove({ id: "n1" }); } catch {}
					return awarded;
				`,
			},
			{ values: { "x-request-id": "req-1" } },
		);
		expect(lines.map(({ event, fields }) => [event, fields])).toEqual([
			["mcp.code.start", { tool: "execute_code", request: "req-1" }],
			[
				"mcp.code.call",
				{ tool: "notes_read", request: "req-1", call: 1, status: 200 },
			],
			[
				"mcp.code.call",
				{ tool: "notes_award", request: "req-1", call: 2, status: 200 },
			],
			[
				"mcp.code.call",
				{ tool: "notes_remove", request: "req-1", call: 3, status: 401 },
			],
			[
				"mcp.code.end",
				{ tool: "execute_code", request: "req-1", calls: 3, outcome: "ok" },
			],
		]);
		const outer = tracer.spans.find((span) => span.name === "mcp.execute_code");
		expect(outer?.parent).toBeUndefined();
		expect(outer?.attributes["afora.mcp.request"]).toBe("req-1");
		const inner = tracer.spans.filter((span) =>
			span.name.startsWith("mcp.call "),
		);
		expect(inner.map((span) => span.name)).toEqual([
			"mcp.call notes_read",
			"mcp.call notes_award",
			"mcp.call notes_remove",
		]);
		for (const span of inner) {
			expect(span.parent).toBe(outer as never);
			expect(span.attributes["afora.mcp.request"]).toBe("req-1");
		}
		const recorded = JSON.stringify({
			lines,
			spans: tracer.spans.map(({ parent: _, ...span }) => span),
		});
		for (const value of ["987654321", "secret-note", "Gold"]) {
			expect(recorded).not.toContain(value);
		}
		// Without a request id, each execution gets its own.
		lines.length = 0;
		await code.run({ code: "return 1;" });
		await code.run({ code: "return 1;" });
		const ids = lines
			.filter((line) => line.event === "mcp.code.start")
			.map((line) => line.fields.request);
		expect(new Set(ids).size).toBe(2);
	});

	test("over HTTP, execute_code sits behind the same authentication (#317)", async () => {
		const mcp = build({
			authenticator: (request) =>
				request.header("authorization") === "Bearer good" ? writer : null,
		});
		const code = codeMode(mcp);
		const body = JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name: "execute_code", arguments: { code: "return 1;" } },
		});
		const headers = {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
		};
		const refused = await code.fetch(
			new Request("http://localhost/mcp", { method: "POST", headers, body }),
		);
		expect(refused.status).toBe(401);
		const answered = await code.fetch(
			new Request("http://localhost/mcp", {
				method: "POST",
				headers: { ...headers, authorization: "Bearer good" },
				body,
			}),
		);
		expect(answered.status).toBe(200);
		const json = (await answered.json()) as {
			result: { content: { text: string }[] };
		};
		expect(json.result.content[0]?.text).toBe("1");
	});

	test("the code cannot reach execute_code itself (#317)", async () => {
		const code = codeMode(build(), {
			allowAnonymous: true,
			executor: nodeExecutor(),
		});
		const result = await code.run({
			code: "return [typeof execute_code, typeof notes_read];",
		});
		expect(parse(result)).toEqual(["undefined", "function"]);
	});
});
