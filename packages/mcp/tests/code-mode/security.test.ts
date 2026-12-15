import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	Forbidden,
	outputOf,
	useCaseOf,
} from "@afora/core";
import {
	type BindingOutcome,
	type CloudflareWorkerLoader,
	type CodeModeLimits,
	cloudflareExecutor,
	codeModeTool,
	DEFAULT_CODE_MODE_LIMITS,
	type Executor,
} from "../../src/experimental";
import { moduleSyntaxIn } from "../../src/code-mode";
import { type McpTools, type McpToolsHooks, mcpTools } from "../../src/index";

const parse = (result: { content: readonly { text: string }[] }) =>
	JSON.parse(result.content[0]?.text ?? "null");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Effects the `Write` use case committed, in order. */
const committed: string[] = [];
let writeDelay = 0;
let writeForever = false;
class Write extends useCaseOf({
	name: "Write",
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
}) {
	override async execute() {
		if (writeForever) await new Promise(() => {});
		await sleep(writeDelay);
		committed.push(this.input.id);
		return { id: this.input.id };
	}
}
class Purge extends useCaseOf({
	name: "Purge",
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
	access: { scopes: ["admin"] },
}) {
	override async execute() {
		return { ok: true };
	}
}
class Ping extends useCaseOf({
	name: "Ping",
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
	access: { public: true },
}) {
	override async execute() {
		return { id: this.input.id };
	}
}
const Notes = commandOf({
	name: "Notes",
	useCases: { purge: Purge, ping: Ping, write: Write },
});

const build = (hooks?: McpToolsHooks, include?: readonly string[]) =>
	outputOf({
		name: "Notes",
		commands: [Notes],
		pipe: [
			mcpTools(
				{ name: "notes", version: "1.0.0", ...(include ? { include } : {}) },
				hooks,
			),
		],
	}).build() as McpTools;

/** An executor that hands the bindings to `body` and returns what it gives. */
const scripted = (
	body: (
		bindings: Readonly<
			Record<string, (input: unknown) => Promise<BindingOutcome>>
		>,
	) => Promise<unknown>,
): Executor => ({
	async run({ bindings }) {
		const value = await body(bindings);
		return { ok: true, result: JSON.stringify(value) ?? "null" };
	},
});

const LIMITS: CodeModeLimits = {
	...DEFAULT_CODE_MODE_LIMITS,
	timeMs: 2_000,
	calls: 5,
};

/** A loader whose sandbox runs `body` with the `call` of the host. */
const fakeLoader = (
	body: (
		call: (name: string, input: unknown) => Promise<BindingOutcome>,
	) => Promise<unknown>,
): CloudflareWorkerLoader => {
	const stub = {
		getEntrypoint: () => ({ run: body }),
	};
	return { load: () => stub, get: () => stub };
};

const runCloudflare = (
	loader: CloudflareWorkerLoader,
	bindings: Record<string, (input: unknown) => Promise<BindingOutcome>>,
	limits: Partial<CodeModeLimits> = {},
) =>
	cloudflareExecutor({ loader }).run({
		code: "return 1;",
		bindings: Object.freeze(bindings),
		declarations: "",
		limits: { ...LIMITS, ...limits },
		signal: new AbortController().signal,
	});

describe("SEC-60: inner calls in flight when a limit ends the execution", () => {
	test("SEC-60: a time limit is answered after the calls already started have settled, with their count", async () => {
		committed.length = 0;
		writeDelay = 150;
		const code = codeModeTool(build(), {
			allowAnonymous: true,
			limits: { timeMs: 30 },
			executor: scripted(async (bindings) => {
				for (const id of ["a", "b", "c"]) void bindings.notes_write?.({ id });
				await new Promise(() => {});
			}),
		});
		const result = await code.run({ code: "return 1;" });
		expect(parse(result)).toMatchObject({
			title: "TimeLimitExceeded",
			status: 429,
			pendingCalls: 3,
		});
		expect(committed.sort()).toEqual(["a", "b", "c"]);
		writeDelay = 0;
	});

	test("SEC-60: a call limit is answered after the calls already started have settled", async () => {
		committed.length = 0;
		writeDelay = 100;
		const code = codeModeTool(build(), {
			allowAnonymous: true,
			limits: { calls: 3 },
			executor: scripted(async (bindings) => {
				const started = ["t1", "t2", "t3", "t4"].map((id) =>
					bindings.notes_write?.({ id }),
				);
				// The code stops at the refused call, the others still running.
				return (await started[3])?.ok;
			}),
		});
		const result = await code.run({ code: "return 1;" });
		expect(parse(result)).toMatchObject({
			title: "CallLimitExceeded",
			status: 429,
		});
		expect(committed.sort()).toEqual(["t1", "t2", "t3"]);
		writeDelay = 0;
	});

	test("SEC-60: the wait for calls in flight is bounded, and the problem says how many never settled", async () => {
		writeForever = true;
		try {
			const code = codeModeTool(build(), {
				allowAnonymous: true,
				limits: { timeMs: 30 },
				executor: scripted(async (bindings) => {
					void bindings.notes_write?.({ id: "x" });
					await new Promise(() => {});
				}),
			});
			const started = Date.now();
			const result = await code.run({ code: "return 1;" });
			expect(Date.now() - started).toBeLessThan(3_000);
			expect(parse(result)).toMatchObject({
				title: "TimeLimitExceeded",
				pendingCalls: 1,
				unsettledCalls: 1,
			});
		} finally {
			writeForever = false;
		}
	});
});

describe("SEC-61: a byte limit on the input of an inner call", () => {
	test("SEC-61: inputBytes has a default and is validated as the other limits", () => {
		expect(DEFAULT_CODE_MODE_LIMITS.inputBytes).toBeGreaterThan(0);
		expect(() =>
			codeModeTool(build(), {
				executor: scripted(async () => 1),
				limits: { inputBytes: 0 },
			}),
		).toThrow(TypeError);
	});

	test("SEC-61: an input over inputBytes never reaches the tool", async () => {
		committed.length = 0;
		let outcome: BindingOutcome | undefined;
		const code = codeModeTool(build(), {
			allowAnonymous: true,
			limits: { inputBytes: 1_024 },
			executor: scripted(async (bindings) => {
				outcome = await bindings.notes_write?.({ id: "x".repeat(2_000) });
				const small = await bindings.notes_write?.({ id: "y" });
				return small?.ok;
			}),
		});
		expect(parse(await code.run({ code: "return 1;" }))).toBe(true);
		expect(outcome).toMatchObject({
			ok: false,
			problem: { title: "InputLimitExceeded", status: 413 },
		});
		expect(committed).toEqual(["y"]);
	});

	test("SEC-61: cloudflareExecutor refuses an input over inputBytes before the binding", async () => {
		const reached: unknown[] = [];
		const answered: BindingOutcome[] = [];
		const outcome = await runCloudflare(
			fakeLoader(async (call) => {
				// The sandbox sends each input as the JSON text it wrote.
				answered.push(
					await call("write", JSON.stringify({ id: "x".repeat(4_096) })),
				);
				answered.push(await call("write", { id: "not text" }));
				answered.push(await call("write", JSON.stringify({ id: "y" })));
				return { ok: true, result: "1" };
			}),
			{
				write: async (input) => {
					reached.push(input);
					return { ok: true, value: null };
				},
			},
			{ inputBytes: 1_024 },
		);
		expect(outcome).toEqual({ ok: true, result: "1" });
		expect(reached).toEqual([{ id: "y" }]);
		expect(answered[0]).toMatchObject({
			ok: false,
			problem: { title: "InputLimitExceeded", status: 413 },
		});
		expect(answered[1]).toMatchObject({ ok: false, problem: { status: 400 } });
	});
});

describe("SEC-62: a result too deep to serialize again", () => {
	test("SEC-62: run answers a problem and never rejects", async () => {
		// Valid JSON text, deeper than JSON.stringify of this engine handles.
		const depth = 200_000;
		const text = "[".repeat(depth) + "]".repeat(depth);
		const code = codeModeTool(build(), {
			allowAnonymous: true,
			limits: { resultBytes: 1024 * 1024 },
			executor: { run: async () => ({ ok: true, result: text }) },
		});
		const result = await code.run({ code: "return 1;" });
		expect(result.isError).toBe(true);
		expect(parse(result)).toMatchObject({
			title: "ExecutionFailed",
			status: 422,
		});
		// Parsing 200,000 levels takes seconds (3.5 s alone, past 5 s under the
		// load of the whole suite): the default timeout made it flaky.
	}, 20_000);
});

describe("SEC-63: module syntax after a spread", () => {
	test("SEC-63: moduleSyntaxIn finds import and export after a spread", () => {
		for (const code of [
			`const [p] = [...import("m")];`,
			`f(...import("m"));`,
			`return {...import.meta};`,
			`return [...export];`,
		]) {
			expect({ code, found: moduleSyntaxIn(code) !== undefined }).toEqual({
				code,
				found: true,
			});
		}
	});

	test("SEC-63: a property named import or export is still allowed", () => {
		for (const code of [
			`return a.import;`,
			`return a?.export;`,
			`return a.import(1);`,
		]) {
			expect(moduleSyntaxIn(code)).toBeUndefined();
		}
	});

	test("SEC-63: cloudflareExecutor refuses such code before it loads it", async () => {
		let loaded = 0;
		const loader: CloudflareWorkerLoader = {
			load() {
				loaded += 1;
				throw new Error("loaded");
			},
			get() {
				loaded += 1;
				throw new Error("loaded");
			},
		};
		const outcome = await cloudflareExecutor({ loader }).run({
			code: `const [p] = [...import("m")]; return await p;`,
			bindings: Object.freeze({}),
			declarations: "",
			limits: LIMITS,
			signal: new AbortController().signal,
		});
		expect(outcome.ok).toBe(false);
		expect(loaded).toBe(0);
	});
});

describe("SEC-64: the operation the authentication of execute_code asks about", () => {
	test("SEC-64: only an operation the server serves is asked about", async () => {
		const asked: string[] = [];
		const hooks: McpToolsHooks = {
			authenticator: (request) => {
				asked.push(request.operation.id);
				const key = request.header("authorization");
				if (request.operation.id === "Notes.purge") {
					return key === "Bearer admin"
						? { subject: "admin", scopes: ["admin"] }
						: null;
				}
				return key ? { subject: "user", scopes: [] } : null;
			},
		};
		const mcp = build(hooks, ["Notes.ping"]);
		expect(mcp.tools.map((tool) => tool.name)).toEqual(["notes_ping"]);
		const code = codeModeTool(mcp, {
			executor: scripted(async (bindings) => {
				const outcome = await bindings.notes_ping?.({ id: "p" });
				return outcome?.ok ? outcome.value : outcome;
			}),
		});
		const result = await code.run(
			{ code: "return 1;" },
			{ values: { authorization: "Bearer user" } },
		);
		expect(parse(result)).toEqual({ id: "p" });
		expect(asked).not.toContain("Notes.purge");

		asked.length = 0;
		const response = await code.fetch(
			new Request("http://localhost/mcp", {
				method: "POST",
				headers: {
					authorization: "Bearer user",
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			}),
		);
		expect(response.status).toBe(200);
		expect(asked).not.toContain("Notes.purge");
	});
});

describe("SEC-65: an authenticator that fails in execute_code", () => {
	test("SEC-65: answers the InternalError problem the HTTP gate answers", async () => {
		const mcp = build({
			authenticator: () => {
				throw new Forbidden({ source: "auth", details: { reason: "scope" } });
			},
		});
		const code = codeModeTool(mcp, { executor: scripted(async () => 1) });
		const problem = parse(await code.run({ code: "return 1;" }));
		const response = await code.fetch(
			new Request("http://localhost/mcp", {
				method: "POST",
				headers: {
					authorization: "Bearer x",
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			}),
		);
		const gate = await response.json();
		expect(problem).toEqual(gate);
		expect(problem).toMatchObject({ title: "InternalError", status: 500 });
	});
});

describe("SEC-65: the HTTP gate and execute_code read a throw the same way", () => {
	const gateOf = async (code: ReturnType<typeof codeModeTool>) => {
		const response = await code.fetch(
			new Request("http://localhost/mcp", {
				method: "POST",
				headers: {
					authorization: "Bearer x",
					"content-type": "application/json",
					accept: "application/json, text/event-stream",
				},
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			}),
		);
		return { status: response.status, body: await response.json() };
	};

	test("SEC-65: a thrown value that is not an Error is the InternalError problem in both", async () => {
		for (const thrown of ["boom", { message: "no" }, undefined, null]) {
			const mcp = build({
				authenticator: () => {
					throw thrown;
				},
			});
			const code = codeModeTool(mcp, { executor: scripted(async () => 1) });
			const problem = parse(await code.run({ code: "return 1;" }));
			const gate = await gateOf(code);
			expect(gate.status).toBe(500);
			expect(problem).toEqual(gate.body);
			expect(problem).toMatchObject({ title: "InternalError", status: 500 });
		}
	});

	test("SEC-65: a throw named Unauthenticated is a 401 in both", async () => {
		const mcp = build({
			authenticator: () => {
				throw { name: "Unauthenticated" };
			},
		});
		const code = codeModeTool(mcp, { executor: scripted(async () => 1) });
		const problem = parse(await code.run({ code: "return 1;" }));
		const gate = await gateOf(code);
		expect(gate.status).toBe(401);
		expect(problem).toMatchObject({ status: 401 });
	});
});

describe("SEC-66: how cloudflareExecutor names a failure of the sandbox", () => {
	const kindOf = async (error: Error) => {
		const outcome = await runCloudflare(
			fakeLoader(async () => {
				throw error;
			}),
			{},
		);
		return outcome.ok ? "ok" : outcome.problem.kind;
	};

	test("SEC-66: an error of the code while the Worker starts is an error, whatever its message", async () => {
		for (const message of [
			"Failed to start Worker:\nUncaught Error: Out of Memory\n  at code.js:5:7",
			"Failed to start Worker:\nUncaught Error: cpu\n  at code.js:5:7",
			"Failed to start Worker:\nUncaught Error: Worker exceeded CPU time limit.",
			"Out of memory",
			"cpu",
		]) {
			expect({ message, kind: await kindOf(new Error(message)) }).toEqual({
				message,
				kind: "error",
			});
		}
	});

	test("SEC-66: the platform's own limit errors are still limits", async () => {
		expect(await kindOf(new Error("Worker exceeded CPU time limit."))).toBe(
			"time",
		);
		expect(await kindOf(new Error("Worker exceeded memory limit."))).toBe(
			"memory",
		);
	});
});
