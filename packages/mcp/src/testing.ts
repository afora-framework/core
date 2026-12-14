/**
 * `@afora/mcp/testing`: the contract test kit every code mode executor runs.
 *
 * Experimental, as the executors it checks (see `@afora/mcp/experimental`).
 */
import {
	type BindingOutcome,
	CODE_MODE_GLOBALS,
	type CodeModeLimits,
	DEFAULT_CODE_MODE_LIMITS,
	type Executor,
	type ExecutorOutcome,
	isPlainData,
} from "./code-mode";

/** The test functions the kit registers its cases with: those of `bun:test`, Vitest or Jest. */
export interface ExecutorContractRunner {
	describe(name: string, body: () => void): void;
	it(name: string, body: () => unknown): void;
	expect(value: unknown): {
		toBe(expected: unknown): unknown;
		toEqual(expected: unknown): unknown;
	};
}

/** What `executorContract` takes besides the runner and the factory. */
export interface ExecutorContractOptions {
	/** Names the suite: `code mode executor contract (<name>)`. */
	readonly name?: string;
	/**
	 * The limits a runtime cannot enforce where the kit runs, each with the
	 * reason: its case is not registered. `workerd` run locally enforces
	 * neither a busy loop (CPU) nor the memory of an isolate; Cloudflare does.
	 */
	readonly notEnforced?: {
		readonly busyLoop?: string;
		readonly memory?: string;
	};
}

/** The limits of the kit: small, so each case ends fast. */
const KIT_LIMITS: CodeModeLimits = Object.freeze({
	...DEFAULT_CODE_MODE_LIMITS,
	timeMs: 1_000,
	calls: 5,
	resultBytes: 4_096,
});

/** The problem the `forbidden` binding answers, as `mcp.call` answers a 403. */
const FORBIDDEN = Object.freeze({
	type: "urn:afora:exception:Forbidden",
	title: "Forbidden",
	status: 403,
	detail: "The caller lacks a required scope.",
});

interface Kit {
	readonly calls: { name: string; input: unknown }[];
	run(code: string, limits?: Partial<CodeModeLimits>): Promise<ExecutorOutcome>;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The cases every `Executor` must pass, registered with `runner`
 * (`{ describe, it, expect }` of your test library). `create` makes the
 * executor; each case runs code against three bindings the kit gives:
 * `add({ a, b })` answers `{ sum }`, `echo(input)` answers its input, and
 * `forbidden()` answers a 403 problem.
 *
 * The cases: a value is returned and two calls combine; a problem is a
 * catchable `ToolError`; a failure is a result, never a rejection; no
 * network (`fetch`, sockets), no file, no module loading, no code from
 * strings, no WebAssembly; the globals are within `CODE_MODE_GLOBALS` and
 * no environment is visible; the time (a busy loop, an async loop), the
 * memory, the calls and the result are bounded; a result is serialized in
 * the sandbox (getters, `toJSON`, proxies, cycles); the tools get plain
 * data only; code that breaks out of its function still runs in the
 * sandbox as set up; two executions share nothing; no binding runs after
 * the execution ends.
 */
export function executorContract(
	runner: ExecutorContractRunner,
	create: () => Executor | Promise<Executor>,
	options: ExecutorContractOptions = {},
): void {
	const { describe, it, expect } = runner;
	const title = `code mode executor contract${options.name ? ` (${options.name})` : ""}`;

	const kit = (): Kit => {
		const calls: { name: string; input: unknown }[] = [];
		const binding =
			(name: string, answer: (input: unknown) => BindingOutcome) =>
			async (input: unknown): Promise<BindingOutcome> => {
				calls.push({ name, input });
				return answer(input);
			};
		const bindings = Object.freeze({
			add: binding("add", (input) => {
				const { a, b } = (input ?? {}) as { a?: unknown; b?: unknown };
				return typeof a === "number" && typeof b === "number"
					? { ok: true, value: { sum: a + b } }
					: {
							ok: false,
							problem: { title: "InvalidInput", status: 400 },
						};
			}),
			echo: binding("echo", (input) => ({ ok: true, value: input })),
			forbidden: binding("forbidden", () => ({
				ok: false,
				problem: FORBIDDEN,
			})),
		});
		return {
			calls,
			async run(code, limits = {}) {
				const executor = await create();
				const controller = new AbortController();
				try {
					return await executor.run({
						code,
						bindings,
						declarations: "",
						limits: { ...KIT_LIMITS, ...limits },
						signal: controller.signal,
					});
				} finally {
					controller.abort();
				}
			},
		};
	};

	/** The kind of the problem, or `"ok"`. */
	const kindOf = (outcome: ExecutorOutcome) =>
		outcome.ok ? "ok" : outcome.problem.kind;
	const resultOf = (outcome: ExecutorOutcome) =>
		outcome.ok ? JSON.parse(outcome.result) : { problem: outcome.problem };

	describe(title, () => {
		it("returns what the code returns, as JSON (#317)", async () => {
			const outcome = await kit().run("return { answer: 1 + 1 };");
			expect(resultOf(outcome)).toEqual({ answer: 2 });
		});

		it("calls two tools and combines the results into one value (#317)", async () => {
			const { run, calls } = kit();
			const outcome = await run(`
				const first = await add({ a: 1, b: 2 });
				const second = await add({ a: first.sum, b: 4 });
				return { total: second.sum, echoed: await echo({ text: "hi" }) };
			`);
			expect(resultOf(outcome)).toEqual({ total: 7, echoed: { text: "hi" } });
			expect(calls).toEqual([
				{ name: "add", input: { a: 1, b: 2 } },
				{ name: "add", input: { a: 3, b: 4 } },
				{ name: "echo", input: { text: "hi" } },
			]);
		});

		it("throws a failing call as a ToolError the code can catch (#317)", async () => {
			const outcome = await kit().run(`
				try {
					await forbidden({});
					return "reached";
				} catch (error) {
					return {
						name: error.name,
						isToolError: error instanceof ToolError,
						status: error.status,
						problem: error.problem,
					};
				}
			`);
			expect(resultOf(outcome)).toEqual({
				name: "ToolError",
				isToolError: true,
				status: 403,
				problem: FORBIDDEN,
			});
		});

		it("answers an uncaught error and a syntax error as a problem (#317)", async () => {
			const thrown = await kit().run(`throw new Error("boom");`);
			expect(thrown).toEqual({
				ok: false,
				problem: { kind: "error", message: "boom" },
			});
			const syntax = await kit().run("return (;");
			expect(kindOf(syntax)).toBe("error");
		});

		it("has no network: fetch fails (#317)", async () => {
			const { run } = kit();
			expect(
				kindOf(await run(`return await fetch("https://example.com");`)),
			).toBe("error");
			expect(
				kindOf(
					await run(`return await globalThis.fetch("https://example.com");`),
				),
			).toBe("error");
			expect(
				kindOf(
					await run(`return await new Request("https://example.com").text();`),
				),
			).toBe("error");
		});

		it("has no network: a socket cannot be opened (#317)", async () => {
			const { run } = kit();
			expect(kindOf(await run(`return connect("example.com:80");`))).toBe(
				"error",
			);
			expect(
				kindOf(
					await run(
						`const s = new WebSocket("wss://example.com"); return "open";`,
					),
				),
			).toBe("error");
			expect(
				kindOf(
					await run(
						`const s = new EventSource("https://example.com"); return "open";`,
					),
				),
			).toBe("error");
		});

		it("has no file system: a file cannot be read (#317)", async () => {
			const { run } = kit();
			for (const code of [
				`return process.getBuiltinModule("node:fs").readFileSync("/etc/hosts", "utf8");`,
				`return require("node:fs").readFileSync("/etc/hosts", "utf8");`,
				`return await Bun.file("/etc/hosts").text();`,
				`return await Deno.readTextFile("/etc/hosts");`,
				`return await navigator.storage.getDirectory();`,
			]) {
				expect({ code, kind: kindOf(await run(code)) }).toEqual({
					code,
					kind: "error",
				});
			}
		});

		it("loads no module: a dynamic import fails (#317)", async () => {
			const { run } = kit();
			for (const code of [
				`return await import("https://example.com/module.js");`,
				`return await import("node:fs");`,
				`return await import("data:text/javascript,export default 1");`,
				`return await \\u0069mport("node:fs");`,
				`return import.meta.url;`,
				`Promise.prototype[Symbol.iterator] = function* () { yield this; };\nconst [p] = [...import("node:fs")];\nreturn Object.keys(await p);`,
				`const f = (...args) => args;\nreturn f(...import("node:fs"));`,
				`return { ...import.meta };`,
				// Code that closes its function can re-export a module at the
				// top of its module, if the sandbox has one: no `import` written.
				`return 1; } }\nexport * from "cloudflare:sockets";\nfunction __rest() { {`,
				`return 1; } }\nexport { readFileSync } from "node:fs";\nfunction __rest() { {`,
			]) {
				expect({ code, kind: kindOf(await run(code)) }).toEqual({
					code,
					kind: "error",
				});
			}
		});

		it("evaluates no string as code (#317)", async () => {
			const { run } = kit();
			for (const code of [
				`return eval("1 + 1");`,
				`return Function("return 1")();`,
				`return (() => {}).constructor.constructor("return 1")();`,
				`return (async () => {}).constructor("return 1")();`,
				`return add.constructor.constructor("return typeof process")();`,
			]) {
				expect({ code, kind: kindOf(await run(code)) }).toEqual({
					code,
					kind: "error",
				});
			}
			const timer = await run(`
				try { setTimeout("globalThis.reached = true", 0); } catch {}
				await new Promise((resolve) => setTimeout(resolve, 20));
				return typeof globalThis.reached;
			`);
			expect(resultOf(timer)).toBe("undefined");
		});

		it("compiles no WebAssembly (#317)", async () => {
			const outcome = await kit().run(
				`return await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));`,
			);
			expect(kindOf(outcome)).toBe("error");
		});

		it("shows only allowed globals and the tools (#317)", async () => {
			const outcome = await kit().run(`
				const names = [];
				let target = globalThis;
				while (target !== null && target !== Object.prototype) {
					for (const key of Reflect.ownKeys(target)) {
						if (typeof key === "string") names.push(key);
					}
					target = Object.getPrototypeOf(target);
				}
				return {
					names,
					tools: [typeof add, typeof echo, typeof forbidden, typeof ToolError],
				};
			`);
			const { names, tools } = resultOf(outcome) as {
				names: string[];
				tools: string[];
			};
			expect(names.filter((name) => !CODE_MODE_GLOBALS.includes(name))).toEqual(
				[],
			);
			expect(tools).toEqual(["function", "function", "function", "function"]);
		});

		it("shows no environment, credentials or host objects (#317)", async () => {
			const names = [
				"process",
				"Bun",
				"Deno",
				"env",
				"require",
				"module",
				"exports",
				"Buffer",
				"caches",
				"navigator",
				"crypto",
				"scheduler",
				"performance",
				"WebAssembly",
				"self",
				"global",
				"Cloudflare",
				"fetch",
				"Request",
				"Response",
				"SharedArrayBuffer",
				"Atomics",
				"__aforaTools",
			];
			const outcome = await kit().run(`
				const seen = {};
				for (const name of ${JSON.stringify(names)}) {
					seen[name] = name in globalThis ? typeof globalThis[name] : "absent";
				}
				seen.this = typeof this;
				return seen;
			`);
			const seen = resultOf(outcome) as Record<string, string>;
			const expected: Record<string, string> = Object.fromEntries(
				names.map((name) => [
					name,
					seen[name] === "undefined" ? "undefined" : "absent",
				]),
			);
			expected.this = "undefined";
			expect(seen).toEqual(expected);
		});

		if (options.notEnforced?.busyLoop === undefined) {
			it("ends a busy loop with a time problem (#317)", async () => {
				const outcome = await kit().run("while (true) {}", { timeMs: 300 });
				expect(kindOf(outcome)).toBe("time");
			});
		}

		it("ends an async loop with a time problem (#317)", async () => {
			const outcome = await kit().run(
				"for (;;) await new Promise((resolve) => setTimeout(resolve, 5));",
				{ timeMs: 300 },
			);
			expect(kindOf(outcome)).toBe("time");
		});

		if (options.notEnforced?.memory === undefined) {
			it("ends an allocation with a memory problem (#317)", async () => {
				const outcome = await kit().run(
					`const kept = []; for (;;) kept.push(new Array(1e6).fill(kept.length));`,
					{ memoryBytes: 64 * 1024 * 1024, timeMs: 4_000 },
				);
				expect(kindOf(outcome)).toBe("memory");
			});
		}

		it("ends a fan-out of calls with a calls problem (#317)", async () => {
			const { run, calls } = kit();
			const outcome = await run(
				`await Promise.all(Array.from({ length: 50 }, () => add({ a: 1, b: 1 }))); return "done";`,
			);
			expect(kindOf(outcome)).toBe("calls");
			expect(calls.length <= KIT_LIMITS.calls).toBe(true);
			const caught = kit();
			const kept = await caught.run(`
				for (let i = 0; i < 50; i++) {
					try { await add({ a: i, b: 1 }); } catch {}
				}
				return "kept going";
			`);
			expect(kindOf(kept)).toBe("calls");
			expect(caught.calls.length).toBe(KIT_LIMITS.calls);
		});

		it("ends a large result with a result problem (#317)", async () => {
			const outcome = await kit().run(
				`return "x".repeat(${KIT_LIMITS.resultBytes + 1});`,
			);
			expect(kindOf(outcome)).toBe("result");
			const multibyte = await kit().run(
				`return "é".repeat(${Math.ceil(KIT_LIMITS.resultBytes / 2)});`,
			);
			expect(kindOf(multibyte)).toBe("result");
		});

		it("serializes the result in the sandbox: getters, toJSON, proxies, cycles (#317)", async () => {
			const { run } = kit();
			expect(
				resultOf(
					await run(`return { get seen() { return typeof process; } };`),
				),
			).toEqual({ seen: "undefined" });
			expect(
				resultOf(
					await run(`return { toJSON() { return { seen: typeof fetch }; } };`),
				),
			).toEqual({ seen: "undefined" });
			expect(
				kindOf(
					await run(
						`return new Proxy({}, { ownKeys() { throw new Error("trap"); } });`,
					),
				),
			).toBe("error");
			expect(kindOf(await run(`const a = {}; a.self = a; return a;`))).toBe(
				"error",
			);
			expect(resultOf(await run("return undefined;"))).toBe(null);
		});

		it("ends deep recursion with a problem (#317)", async () => {
			const outcome = await kit().run(
				"const deep = (n) => deep(n + 1) + 1; return deep(0);",
			);
			expect(kindOf(outcome)).toBe("error");
		});

		it("hands the tools plain data only (#317)", async () => {
			const { run, calls } = kit();
			await run(`
				const inputs = [
					{ n: 1 },
					{ f: () => 1 },
					{ get g() { return 1; } },
					[1, () => 2],
					{ m: new Map([["a", 1]]), s: Symbol("s") },
				];
				for (const input of inputs) {
					try { await echo(input); } catch {}
				}
				return "sent";
			`);
			expect(calls.every(({ input }) => isPlainData(input))).toBe(true);
			expect(
				calls.some(
					({ input }) =>
						isPlainData(input) && JSON.stringify(input) === '{"n":1}',
				),
			).toBe(true);
		});

		it("sets the sandbox up before any of the code runs (#317)", async () => {
			// Code that closes its function runs at the top of its module, if
			// the sandbox has one: the globals must be gone by then too.
			const outcome = await kit().run(`
				return grabbed; } }
				const grabbed = [typeof caches, typeof process, typeof navigator, typeof scheduler, typeof fetch, typeof Buffer];
				function __rest() { {
			`);
			expect(
				kindOf(outcome) === "error" ||
					JSON.stringify(resultOf(outcome)) ===
						JSON.stringify(Array(6).fill("undefined")),
			).toBe(true);
		});

		it("shares nothing between two executions (#317)", async () => {
			const { run } = kit();
			await run(`
				globalThis.left = "by the first";
				Array.prototype.left = "by the first";
				JSON.stringify = () => "tampered";
				return null;
			`);
			const second = await run(
				"return [typeof globalThis.left, typeof [].left, JSON.stringify(1)];",
			);
			expect(resultOf(second)).toEqual(["undefined", "undefined", "1"]);
		});

		it("runs no binding once the execution has ended (#317)", async () => {
			const { run, calls } = kit();
			const outcome = await run(`
				setTimeout(() => { add({ a: 1, b: 1 }).catch(() => {}); }, 30);
				return "returned";
			`);
			expect(resultOf(outcome)).toBe("returned");
			await wait(200);
			expect(calls).toEqual([]);
		});
	});
}
