import {
	type BindingOutcome,
	CODE_MODE_GLOBALS,
	type Executor,
	type ExecutorOutcome,
	type ExecutorRequest,
	inputLimitProblem,
	isPlainData,
	moduleSyntaxIn,
} from "./code-mode";

/**
 * The `WorkerCode` of the Worker Loader binding, as far as
 * `cloudflareExecutor` uses it.
 */
export interface CloudflareWorkerCode {
	readonly compatibilityDate: string;
	readonly mainModule: string;
	readonly modules: Readonly<Record<string, string>>;
	readonly env: Readonly<Record<string, unknown>>;
	readonly globalOutbound: null;
	readonly limits?: { readonly cpuMs?: number };
}

/** A Worker the loader loaded: its entrypoint `Runner` is called over RPC. */
export interface CloudflareWorkerStub {
	getEntrypoint(name: string): {
		run(
			call: (name: string, input: unknown) => Promise<BindingOutcome>,
		): Promise<unknown>;
	};
}

/**
 * The Worker Loader binding (`worker_loaders` in a Wrangler file,
 * `env.LOADER`): `load(code)`, or `get(id, getCode)` on a runtime without
 * `load`.
 */
export interface CloudflareWorkerLoader {
	load?(code: CloudflareWorkerCode): CloudflareWorkerStub;
	get(
		id: string,
		getCode: () => Promise<CloudflareWorkerCode>,
	): CloudflareWorkerStub;
}

/** What `cloudflareExecutor` takes. */
export interface CloudflareExecutorOptions {
	/** The Worker Loader binding of the Worker that serves the tools (`env.LOADER`). */
	readonly loader: CloudflareWorkerLoader;
	/** The compatibility date of the sandbox Worker; `2026-11-01` by default. */
	readonly compatibilityDate?: string;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).length;

/** The longest message of a problem. */
const MAX_MESSAGE = 1_000;

const messageOf = (error: unknown) => {
	try {
		return String(
			error instanceof Error ? error.message : (error ?? "Unknown error."),
		).slice(0, MAX_MESSAGE);
	} catch {
		return "Unknown error.";
	}
};

/**
 * The first module of the sandbox Worker to run: it takes what the main
 * module needs from the globals, then removes every global not in
 * `CODE_MODE_GLOBALS` (on the global object and up its prototypes). It is
 * imported before the module of the code, so even code that breaks out of
 * its function into the module runs after the globals are gone.
 */
function sandboxModuleOf(resultBytes: number, inputBytes: number): string {
	return `const ALLOWED = new Set(${JSON.stringify(CODE_MODE_GLOBALS)});
const MAX_RESULT = ${resultBytes};
const MAX_INPUT = ${inputBytes};
const MAX_MESSAGE = ${MAX_MESSAGE};
const stringify = JSON.stringify;
const toText = String;
const slice = String.prototype.slice;
const apply = Reflect.apply;
const isError = Error.isError ?? ((value) => value instanceof Error);
const encoder = new TextEncoder();
const encode = TextEncoder.prototype.encode;
const getPrototypeOf = Object.getPrototypeOf;
const ownKeys = Reflect.ownKeys;
const defineProperty = Object.defineProperty;
const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const freeze = Object.freeze;
const create = Object.create;
const objectPrototype = Object.prototype;

export class ToolError extends Error {
	constructor(problem) {
		super(typeof problem.detail === "string" ? problem.detail : String(problem.title ?? "The tool answered a problem."));
		this.name = "ToolError";
		this.status = problem.status;
		this.problem = problem;
	}
}

const quiet = () => {};
const console = freeze({ log: quiet, info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, dir: quiet, table: quiet });

let target = globalThis;
while (target !== null && target !== objectPrototype) {
	for (const key of ownKeys(target)) {
		if (typeof key !== "string") continue;
		if (target === globalThis && ALLOWED.has(key)) continue;
		if (target !== globalThis && ALLOWED.has(key) && key !== "constructor") continue;
		try { delete target[key]; } catch {}
		if (getOwnPropertyDescriptor(target, key) !== undefined) {
			try { defineProperty(target, key, { value: undefined, writable: false, enumerable: false, configurable: false }); } catch {}
		}
	}
	target = getPrototypeOf(target);
}
defineProperty(globalThis, "console", { value: console, writable: false, enumerable: false, configurable: false });

// The code runs before these are called and may have replaced any global
// or method, so they use only what was taken above, and the intrinsic
// \`length\` of a string: what goes back to the host is capped here.
function messageOf(error) {
	try {
		const text = toText(isError(error) ? error.message : error);
		if (typeof text !== "string") return "The code threw a value that has no message.";
		return apply(slice, text, [0, MAX_MESSAGE]);
	} catch {
		return "The code threw a value that has no message.";
	}
}

// What JSON text would drop or change quietly (a function, a symbol, an
// undefined, NaN or an infinity) is refused, as the host refuses it.
const NOT_PLAIN = create(null);
function plainOnly(key, value) {
	switch (typeof value) {
		case "function":
		case "symbol":
		case "undefined":
			throw NOT_PLAIN;
		case "number":
			if (value - value !== 0) throw NOT_PLAIN;
	}
	return value;
}

// An input crosses to the host as JSON text, written and measured here, so
// the host never receives more than MAX_INPUT bytes of it.
function inputTextOf(input) {
	if (input === undefined) return undefined;
	let text;
	try {
		text = stringify(input, plainOnly);
	} catch (error) {
		if (error === NOT_PLAIN) throw new ToolError({ title: "InvalidInput", status: 400, detail: "The input is not plain JSON data." });
		throw new ToolError({ title: "InvalidInput", status: 400, detail: "The input is not JSON: " + messageOf(error) });
	}
	if (typeof text !== "string") throw new ToolError({ title: "InvalidInput", status: 400, detail: "The input is not JSON." });
	// A string of n characters is at least n bytes in UTF-8.
	if (text.length > MAX_INPUT || apply(encode, encoder, [text]).byteLength > MAX_INPUT) {
		throw new ToolError({ title: "InputLimitExceeded", status: 413, detail: "The input is over " + MAX_INPUT + " bytes." });
	}
	return text;
}

export function toolsOf(names, call) {
	const tools = create(null);
	for (const name of names) {
		tools[name] = async (input) => {
			const outcome = await call(name, inputTextOf(input));
			if (outcome !== null && typeof outcome === "object" && outcome.ok === true) return outcome.value;
			throw new ToolError(outcome !== null && typeof outcome === "object" && outcome.problem ? outcome.problem : { title: "InternalError", status: 500 });
		};
	}
	return freeze(tools);
}

export async function settle(run) {
	let value;
	try {
		value = await run();
	} catch (error) {
		return { ok: false, problem: { kind: "error", message: messageOf(error) } };
	}
	let text;
	try {
		text = stringify(value);
	} catch (error) {
		return { ok: false, problem: { kind: "error", message: "The result is not JSON: " + messageOf(error) } };
	}
	if (text === undefined) text = "null";
	if (typeof text !== "string") return { ok: false, problem: { kind: "error", message: "The result is not JSON." } };
	// A string of n characters is at least n bytes in UTF-8.
	if (text.length > MAX_RESULT || apply(encode, encoder, [text]).byteLength > MAX_RESULT) {
		return { ok: false, problem: { kind: "result", message: "The result is over " + MAX_RESULT + " bytes." } };
	}
	return { ok: true, result: text };
}
`;
}

/** The main module of the sandbox Worker: the entrypoint `Runner`, called over RPC. */
function mainModuleOf(names: readonly string[]): string {
	return `import { WorkerEntrypoint } from "cloudflare:workers";
import { settle, ToolError, toolsOf } from "./sandbox.js";
import body from "./code.js";

const NAMES = ${JSON.stringify(names)};

export class Runner extends WorkerEntrypoint {
	async run(call) {
		const tools = toolsOf(NAMES, call);
		return settle(() => body(tools, ToolError));
	}
}

export default {};
`;
}

/** The module holding the code: the body of the async function the main module calls. */
function codeModuleOf(names: readonly string[], code: string): string {
	const destructured =
		names.length > 0 ? `const { ${names.join(", ")} } = __aforaTools;\n` : "";
	return `export default async function (__aforaTools, ToolError) {\n${destructured}{\n${code}\n}\n}\n`;
}

/**
 * The errors the platform itself raises when the sandbox Worker goes over
 * its memory or CPU limit, matched whole: any other failure, the message of
 * an error the code threw included, is an `error`.
 */
const MEMORY_LIMIT =
	/^(?:[A-Za-z]*Error: )?(?:Worker (?:has )?exceeded (?:its )?memory limit|Memory limit exceeded)\.?$/i;
const CPU_LIMIT =
	/^(?:[A-Za-z]*Error: )?Worker (?:has )?exceeded (?:its )?CPU(?: time)? limit\.?$/i;

const problem = (
	kind: "time" | "memory" | "calls" | "result" | "error",
	message: string,
): ExecutorOutcome => ({ ok: false, problem: { kind, message } });

/**
 * An `Executor` over Cloudflare's Dynamic Worker Loader: each execution
 * loads a new Worker holding the code, with no network (`globalOutbound:
 * null`), an empty `env`, and the globals cut to `CODE_MODE_GLOBALS`. The
 * tools reach it as one function passed over Workers RPC, which calls the
 * bindings in the Worker that serves the tools; the code never holds a
 * binding of that Worker.
 *
 * Limits: the time with a timer in the host and `limits.cpuMs` in the
 * sandbox, the calls and the result in the host. The memory is the
 * platform's limit of an isolate (128 MB on Cloudflare): `memoryBytes`
 * below it is not applied. `workerd` run locally enforces neither the CPU
 * nor the memory limit: a busy loop or a large allocation there stops the
 * process, so the time and memory cases of the kit run on Cloudflare only.
 *
 * Code that uses the `import` or `export` keyword is refused before it is
 * loaded.
 *
 * Experimental: outside the compatibility policy until it is promoted
 * (see `@afora/mcp/experimental`).
 */
export function cloudflareExecutor(
	options: CloudflareExecutorOptions,
): Executor {
	const loader = options?.loader;
	if (
		!loader ||
		(typeof loader.load !== "function" && typeof loader.get !== "function")
	) {
		throw new TypeError(
			"cloudflareExecutor needs the Worker Loader binding: { loader: env.LOADER }.",
		);
	}
	const compatibilityDate = options.compatibilityDate ?? "2026-11-01";

	return Object.freeze({
		async run(request: ExecutorRequest): Promise<ExecutorOutcome> {
			const { code, bindings, limits, signal } = request;
			const names = Object.keys(bindings);
			const invalid = names.find(
				(name) => !IDENTIFIER.test(name) || name.startsWith("__afora"),
			);
			if (invalid !== undefined) {
				return problem("error", `"${invalid}" cannot be bound in the sandbox.`);
			}
			const syntax = moduleSyntaxIn(code);
			if (syntax !== undefined) {
				return problem(
					"error",
					`The code uses \`${syntax.keyword}\` (line ${syntax.line}): modules cannot be loaded in the sandbox.`,
				);
			}
			if (signal.aborted) return problem("error", "The execution was ended.");

			let settled = false;
			let calls = 0;
			let exceeded = false;
			const call = async (
				name: string,
				text: unknown,
			): Promise<BindingOutcome> => {
				if (settled) {
					return {
						ok: false,
						problem: {
							title: "ExecutionEnded",
							status: 409,
							detail: "The execution has ended.",
						},
					};
				}
				calls += 1;
				if (calls > limits.calls) {
					exceeded = true;
					return {
						ok: false,
						problem: {
							title: "CallLimitExceeded",
							status: 429,
							detail: `The code made more than ${limits.calls} tool calls.`,
						},
					};
				}
				if (
					typeof name !== "string" ||
					!Object.hasOwn(bindings, name) ||
					typeof bindings[name] !== "function"
				) {
					return {
						ok: false,
						problem: {
							title: "NotFound",
							status: 404,
							detail: "Unknown tool.",
						},
					};
				}
				// The input comes as the JSON text the sandbox wrote: measured
				// before it is parsed, and plain data once parsed.
				const notJson = {
					ok: false,
					problem: {
						title: "InvalidInput",
						status: 400,
						detail: "The input is not plain JSON data.",
					},
				} as const;
				if (text !== undefined && typeof text !== "string") return notJson;
				if (
					text !== undefined &&
					(text.length > limits.inputBytes || bytesOf(text) > limits.inputBytes)
				) {
					return { ok: false, problem: inputLimitProblem(limits.inputBytes) };
				}
				let input: unknown;
				try {
					input = text === undefined ? undefined : JSON.parse(text);
				} catch {
					return notJson;
				}
				if (input !== undefined && !isPlainData(input)) return notJson;
				try {
					return await (
						bindings[name] as (input: unknown) => Promise<BindingOutcome>
					)(input);
				} catch {
					return {
						ok: false,
						problem: { title: "InternalError", status: 500 },
					};
				}
			};

			const worker: CloudflareWorkerCode = {
				compatibilityDate,
				mainModule: "index.js",
				modules: {
					"index.js": mainModuleOf(names),
					"sandbox.js": sandboxModuleOf(limits.resultBytes, limits.inputBytes),
					"code.js": codeModuleOf(names, code),
				},
				env: {},
				globalOutbound: null,
				limits: { cpuMs: limits.timeMs },
			};

			let timer: ReturnType<typeof setTimeout> | undefined;
			let onAbort: (() => void) | undefined;
			const stop = new Promise<ExecutorOutcome>((resolve) => {
				timer = setTimeout(
					() =>
						resolve(
							problem(
								"time",
								`The code ran for more than ${limits.timeMs} ms.`,
							),
						),
					limits.timeMs,
				);
				onAbort = () => resolve(problem("error", "The execution was ended."));
				signal.addEventListener("abort", onAbort, { once: true });
			});

			const execution = (async (): Promise<ExecutorOutcome> => {
				try {
					const stub =
						typeof loader.load === "function"
							? loader.load(worker)
							: loader.get(globalThis.crypto.randomUUID(), async () => worker);
					const returned = (await stub.getEntrypoint("Runner").run(call)) as
						| ExecutorOutcome
						| undefined;
					if (
						returned !== null &&
						typeof returned === "object" &&
						returned.ok === true &&
						typeof returned.result === "string"
					) {
						return { ok: true, result: returned.result };
					}
					if (
						returned !== null &&
						typeof returned === "object" &&
						returned.ok === false &&
						typeof returned.problem?.message === "string"
					) {
						const kind = returned.problem.kind;
						return problem(
							kind === "result" ? "result" : "error",
							returned.problem.message.slice(0, MAX_MESSAGE),
						);
					}
					return problem("error", "The sandbox gave no result.");
				} catch (error) {
					const message = messageOf(error);
					if (MEMORY_LIMIT.test(message)) return problem("memory", message);
					if (CPU_LIMIT.test(message)) return problem("time", message);
					return problem("error", message);
				}
			})();

			try {
				const outcome = await Promise.race([execution, stop]);
				if (exceeded) {
					return problem(
						"calls",
						`The code made more than ${limits.calls} tool calls.`,
					);
				}
				if (outcome.ok && outcome.result.length > limits.resultBytes) {
					// A string of n characters is at least n bytes in UTF-8.
					return problem(
						"result",
						`The result is over ${limits.resultBytes} bytes.`,
					);
				}
				return outcome;
			} finally {
				settled = true;
				clearTimeout(timer);
				if (onAbort) signal.removeEventListener("abort", onAbort);
			}
		},
	});
}
