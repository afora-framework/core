import type { ILogger, ITracer, ITraceSpan, LogFields } from "@afora/core";
import type { McpCallExtra, McpToolResult, McpTools } from "./sink";
import { callerOf, serveWith } from "./sink";
import {
	functionNamesOf,
	type TypeScriptToolInput,
	toTypeScript,
} from "./typescript";

/**
 * The limits of one execution of `execute_code`. Exceeding one ends the
 * execution, and the call answers a problem. Inner calls already started
 * are not rolled back: the answer waits for them a short while, and its
 * problem counts them (`pendingCalls`, and `unsettledCalls` for those still
 * running when it is sent).
 */
export interface CodeModeLimits {
	/** Wall-clock time of the execution, in milliseconds. */
	readonly timeMs: number;
	/** Memory of the sandbox, in bytes, as far as the executor can bound it. */
	readonly memoryBytes: number;
	/** Inner tool calls, in all. */
	readonly calls: number;
	/** The result, as JSON text, in bytes (UTF-8). */
	readonly resultBytes: number;
	/** The code, in bytes (UTF-8). */
	readonly codeBytes: number;
	/**
	 * The input of one inner call, as JSON text, in bytes (UTF-8). A larger
	 * input never reaches the tool: the call answers a 413 problem.
	 */
	readonly inputBytes: number;
}

/** The limits a `codeModeTool` uses where none is given. */
export const DEFAULT_CODE_MODE_LIMITS: CodeModeLimits = Object.freeze({
	timeMs: 5_000,
	memoryBytes: 64 * 1024 * 1024,
	calls: 50,
	resultBytes: 64 * 1024,
	codeBytes: 64 * 1024,
	inputBytes: 256 * 1024,
});

/** The problem of a tool call, as `mcp.call` answers it (`problemOf`). */
export interface ToolProblem {
	readonly type?: string;
	readonly title?: string;
	readonly status: number;
	readonly detail?: string;
	readonly [key: string]: unknown;
}

/**
 * What a binding resolves with: the value the tool answered (sensitive
 * values masked), or its problem. A binding never rejects.
 */
export type BindingOutcome =
	| { readonly ok: true; readonly value: unknown }
	| { readonly ok: false; readonly problem: ToolProblem };

/** A tool of the server as a function, bound to the caller of `execute_code`. */
export type CodeModeBinding = (input: unknown) => Promise<BindingOutcome>;

/** What ended an execution that gave no result. */
export type ExecutionProblemKind =
	| "time"
	| "memory"
	| "calls"
	| "result"
	| "error";

/** Why an execution gave no result. */
export interface ExecutionProblem {
	readonly kind: ExecutionProblemKind;
	/** What happened, for the agent: the message the code threw, or the limit. */
	readonly message: string;
}

/**
 * What an executor resolves with: the result of the code as JSON text,
 * serialized inside the sandbox, or a problem.
 */
export type ExecutorOutcome =
	| { readonly ok: true; readonly result: string }
	| { readonly ok: false; readonly problem: ExecutionProblem };

/** What `Executor.run` is given. */
export interface ExecutorRequest {
	/**
	 * The body of an async function, written by an agent: it calls the
	 * bindings by name, `await`s them and `return`s the result.
	 */
	readonly code: string;
	/**
	 * The tools, by the function name the `declarations` give them. Inside
	 * the sandbox each is a function that resolves with the value of the
	 * tool, or throws a `ToolError` carrying the problem.
	 */
	readonly bindings: Readonly<Record<string, CodeModeBinding>>;
	/** The `.d.ts` of the bindings and of `ToolError`, for the agent. */
	readonly declarations: string;
	readonly limits: CodeModeLimits;
	/** Aborted when the host ends the execution (a limit reached, the call over). */
	readonly signal: AbortSignal;
}

/**
 * Runs agent-written code in a sandbox. `cloudflareExecutor` is one; the
 * kit `executorContract` of `@afora/mcp/testing` says what another must do:
 *
 * - the code sees the bindings, `ToolError` and the globals of
 *   `CODE_MODE_GLOBALS`, nothing else: no network, no file system, no
 *   module loading, no environment;
 * - a binding called from the code calls the one given; a binding that
 *   resolves with a problem throws a `ToolError` in the code;
 * - the result is serialized inside the sandbox (a getter, a `toJSON` or a
 *   cycle runs or fails there, never in the host);
 * - a binding gets plain JSON data only (`isPlainData`), never a function,
 *   a getter or a reference into the sandbox;
 * - the sandbox is set up before any of the code runs, and two executions
 *   share nothing;
 * - each limit ends the execution with a problem of its kind, and no
 *   binding runs once `run` has settled;
 * - `run` never rejects: what goes wrong is a problem.
 */
export interface Executor {
	run(request: ExecutorRequest): Promise<ExecutorOutcome>;
}

/**
 * The globals code may see in the sandbox, besides the bindings and
 * `ToolError`: the standard built-ins of the language and a few functions
 * with no reach outside the sandbox. A sandbox shows a subset of these.
 */
export const CODE_MODE_GLOBALS: readonly string[] = Object.freeze([
	"AggregateError",
	"Array",
	"ArrayBuffer",
	"AsyncDisposableStack",
	"BigInt",
	"BigInt64Array",
	"BigUint64Array",
	"Boolean",
	"DataView",
	"Date",
	"DisposableStack",
	"Error",
	"EvalError",
	"FinalizationRegistry",
	"Float16Array",
	"Float32Array",
	"Float64Array",
	"Function",
	"Infinity",
	"Int16Array",
	"Int32Array",
	"Int8Array",
	"Intl",
	"Iterator",
	"JSON",
	"Map",
	"Math",
	"NaN",
	"Number",
	"Object",
	"Promise",
	"Proxy",
	"RangeError",
	"ReferenceError",
	"Reflect",
	"RegExp",
	"Set",
	"String",
	"SuppressedError",
	"Symbol",
	"SyntaxError",
	"TypeError",
	"URIError",
	"Uint16Array",
	"Uint32Array",
	"Uint8Array",
	"Uint8ClampedArray",
	"WeakMap",
	"WeakRef",
	"WeakSet",
	"decodeURI",
	"decodeURIComponent",
	"encodeURI",
	"encodeURIComponent",
	"escape",
	"eval",
	"globalThis",
	"isFinite",
	"isNaN",
	"parseFloat",
	"parseInt",
	"undefined",
	"unescape",
	"console",
	"setTimeout",
	"clearTimeout",
	"queueMicrotask",
	"structuredClone",
	"atob",
	"btoa",
	"TextEncoder",
	"TextDecoder",
	"URL",
	"URLSearchParams",
]);

/**
 * The first `import` or `export` keyword of `code`, with its line, or
 * `undefined`. `import` loads a module (static, dynamic, `import.meta`);
 * `export ... from` loads one too, and only code that closed the function it
 * is wrapped in can write it. Code cannot build either keyword at run time
 * (no `eval` or `Function` from strings in a sandbox, and an escaped keyword
 * is a syntax error), so refusing the words refuses module loading; a
 * string or comment holding one is refused too.
 */
export function moduleSyntaxIn(
	code: string,
):
	| { readonly keyword: "import" | "export"; readonly line: number }
	| undefined {
	// A keyword right after a single `.` is a property name (`a.import`);
	// anywhere else it is refused.
	const match = /(?<![\w$])(?<!(?<!\.)\.)(import|export)(?![\w$])/.exec(code);
	if (!match) return undefined;
	return {
		keyword: match[1] as "import" | "export",
		line: code.slice(0, match.index).split("\n").length,
	};
}

/**
 * Whether `value` is plain JSON data: `null`, a boolean, a finite number, a
 * string, an array or an object whose prototype is `Object.prototype` or
 * `null`, each part plain too, at most `depth` levels deep. Reads no getter
 * (a getter, a function, a symbol, a class instance or an RPC stub is not
 * plain), so a host can check what a sandbox sent before it touches it.
 */
export function isPlainData(value: unknown, depth = 64): boolean {
	if (value === null) return true;
	switch (typeof value) {
		case "boolean":
		case "string":
			return true;
		case "number":
			return Number.isFinite(value);
		case "object":
			break;
		default:
			return false;
	}
	if (depth <= 0) return false;
	if (Array.isArray(value)) {
		const prototype = Object.getPrototypeOf(value);
		if (prototype !== Array.prototype) return false;
		for (let index = 0; index < value.length; index++) {
			const descriptor = Object.getOwnPropertyDescriptor(value, index);
			if (!descriptor || !("value" in descriptor)) return false;
			if (!isPlainData(descriptor.value, depth - 1)) return false;
		}
		return true;
	}
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) return false;
	for (const key of Reflect.ownKeys(value as object)) {
		if (typeof key !== "string") return false;
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (!descriptor || !("value" in descriptor)) return false;
		if (!isPlainData(descriptor.value, depth - 1)) return false;
	}
	return true;
}

/**
 * Whether the JSON text of `value`, plain data (`isPlainData`), is surely
 * over `max` bytes, from a lower bound of its size that stops as soon as it
 * passes `max`: a host can refuse a large input before it copies it.
 */
function plainDataOver(value: unknown, max: number): boolean {
	let size = 0;
	const stack: unknown[] = [value];
	while (stack.length > 0) {
		const item = stack.pop();
		if (typeof item === "string") size += item.length + 2;
		else if (Array.isArray(item)) {
			// Measured before its elements are stacked, so a large array is
			// refused without a copy of it.
			size += item.length + 1;
			if (size > max) return true;
			for (const element of item) stack.push(element);
		} else if (typeof item === "object" && item !== null) {
			for (const [key, element] of Object.entries(item)) {
				size += key.length + 4;
				if (size > max) return true;
				stack.push(element);
			}
			size += 1;
		} else size += 1;
		if (size > max) return true;
	}
	return false;
}

/** The problem of an inner call whose input is over `inputBytes`. */
export const inputLimitProblem = (inputBytes: number) => ({
	title: "InputLimitExceeded",
	status: 413,
	detail: `The input is over ${inputBytes} bytes.`,
});

/** The text of the `ToolError` declaration the agent reads. */
const TOOL_ERROR_DECLARATION = `/**
 * What a tool function throws when the tool answers a problem (invalid
 * input, 401, 403, 404...): \`problem\` is the problem as the tool sent it.
 */
export declare class ToolError extends Error {
	readonly name: "ToolError";
	readonly status: number;
	readonly problem: {
		readonly type?: string;
		readonly title?: string;
		readonly status: number;
		readonly detail?: string;
		readonly [key: string]: unknown;
	};
}
`;

/** What `codeModeTool` takes. */
export interface CodeModeOptions {
	/** Runs the code: `cloudflareExecutor({ loader })`, or another sandbox. */
	readonly executor: Executor;
	/** Each limit, over `DEFAULT_CODE_MODE_LIMITS`. */
	readonly limits?: Partial<CodeModeLimits>;
	/** The name of the tool; `execute_code` by default. */
	readonly name?: string;
	/**
	 * Gets a line for each execution and each inner call: names, the
	 * request, statuses and counts, never an input, a result or the code.
	 */
	readonly logger?: ILogger;
	/** Gets a span for each execution, and one for each inner call inside it. */
	readonly tracer?: ITracer;
	/**
	 * Dangerous: runs code for a caller with no principal. By default
	 * `execute_code` asks who calls as an operation with an `access` does
	 * (`extra.principal`, else the authenticator of `mcp`) and answers the
	 * same 401 problem without one, before the code reaches the executor.
	 * With `true`, anyone who can reach the server runs code in the sandbox
	 * and spends its limits; only the inner calls are still checked. For a
	 * local server whose one caller is trusted (stdio), never for one on a
	 * network.
	 */
	readonly allowAnonymous?: boolean;
}

/** The `execute_code` tool, as `tools/list` gives it. */
export interface CodeModeToolDefinition {
	readonly name: string;
	/** What the tool does, how to write the code, and the `declarations`. */
	readonly description: string;
	readonly inputSchema: {
		readonly type: "object";
		readonly [key: string]: unknown;
	};
	readonly annotations: {
		readonly readOnlyHint: false;
		readonly destructiveHint: true;
	};
}

/**
 * Tools `codeModeTool` can take besides those of an `mcpTools` output: their
 * input schemas and a way to call them, as `authoringTools` gives the tools
 * of the authoring server. `call` checks the input and decides what `extra`,
 * the caller of `execute_code`, may do; a failure is a result with `isError`
 * whose text is a problem (`{ status, title, detail }`).
 */
export interface CodeModeSource {
	readonly tools: readonly TypeScriptToolInput[];
	call(
		name: string,
		input: unknown,
		extra?: McpCallExtra,
	): Promise<McpToolResult>;
}

/** What `codeModeTool` returns for a `CodeModeSource`: the tool, with no server. */
export interface CodeModeSourceTool
	extends Pick<CodeModeTool, "definition" | "declarations" | "run" | "call"> {
	/** The tools of the source, then `execute_code`. */
	readonly tools: readonly (TypeScriptToolInput | CodeModeToolDefinition)[];
}

/** What `codeModeTool` returns: the tool, and the server of `mcp` with it added. */
export interface CodeModeTool {
	readonly definition: CodeModeToolDefinition;
	/** The `.d.ts` of the functions the code can call, and of `ToolError`. */
	readonly declarations: string;
	/** Runs `execute_code` for the caller of `extra`. Never throws. */
	run(args: unknown, extra?: McpCallExtra): Promise<McpToolResult>;
	/** The tools of `mcp`, then `execute_code`. */
	readonly tools: readonly (
		| McpTools["tools"][number]
		| CodeModeToolDefinition
	)[];
	/** `run` for `execute_code`, `mcp.call` for every other tool. */
	call: McpTools["call"];
	/** As `mcp.register`, with `execute_code` listed and served. */
	register: McpTools["register"];
	/** As `mcp.server`, with `execute_code`. */
	server: McpTools["server"];
	/** As `mcp.fetch` (the same authentication), with `execute_code`. */
	fetch: McpTools["fetch"];
}

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const encoder = new TextEncoder();
const bytesOf = (text: string) => encoder.encode(text).length;

/** Names a binding may not take: the sandbox needs them, or strict mode refuses them. */
const RESERVED_BINDINGS = new Set(["ToolError", "eval", "arguments"]);

const TITLES: Readonly<Record<ExecutionProblemKind, string>> = {
	time: "TimeLimitExceeded",
	memory: "MemoryLimitExceeded",
	calls: "CallLimitExceeded",
	result: "ResultLimitExceeded",
	error: "ExecutionFailed",
};

/** The longest message of a problem that reaches the agent. */
const MAX_MESSAGE = 1_000;

/**
 * How long an execution that has ended waits for the inner calls it had
 * started, before it answers.
 */
const SETTLE_GRACE_MS = 1_000;

const errorResult = (problem: Obj): McpToolResult => ({
	isError: true,
	content: [{ type: "text", text: JSON.stringify(problem) }],
});

const problemOfExecution = (
	problem: ExecutionProblem,
	inFlight: { readonly pending: number; readonly unsettled: number } = {
		pending: 0,
		unsettled: 0,
	},
): Obj => ({
	type: `urn:afora:code-mode:${problem.kind}`,
	title: TITLES[problem.kind],
	status: problem.kind === "error" ? 422 : 429,
	detail: problem.message.slice(0, MAX_MESSAGE),
	// Inner calls already started when the execution ended: they ran on and
	// are not rolled back.
	...(inFlight.pending > 0 ? { pendingCalls: inFlight.pending } : {}),
	...(inFlight.unsettled > 0 ? { unsettledCalls: inFlight.unsettled } : {}),
});

const invalid = (detail: string): McpToolResult =>
	errorResult({
		type: "urn:afora:code-mode:invalid",
		title: "InvalidCode",
		status: 400,
		detail,
	});

function limitsOf(given: Partial<CodeModeLimits> | undefined): CodeModeLimits {
	const limits = { ...DEFAULT_CODE_MODE_LIMITS, ...(given ?? {}) };
	for (const key of Object.keys(given ?? {})) {
		if (!(key in DEFAULT_CODE_MODE_LIMITS)) {
			throw new TypeError(`codeModeTool has no limit "${key}".`);
		}
	}
	for (const [key, value] of Object.entries(limits)) {
		if (!Number.isSafeInteger(value) || value <= 0) {
			throw new TypeError(
				`Expected codeModeTool limits.${key} to be a positive integer.`,
			);
		}
	}
	return Object.freeze(limits);
}

/** The request an execution belongs to: `x-request-id` of the call, else a new one. */
function requestOf(extra: McpCallExtra | undefined): string {
	const given = extra?.values?.["x-request-id"];
	return typeof given === "string" && /^[\w.:-]{1,128}$/.test(given)
		? given
		: globalThis.crypto.randomUUID();
}

/** Logs, and never breaks the call it logs. */
function log(logger: ILogger | undefined, event: string, fields: LogFields) {
	try {
		logger?.info(event, fields);
	} catch {
		// Logging is bookkeeping.
	}
}

function start(
	tracer: ITracer | undefined,
	name: string,
	attributes: Readonly<Record<string, string | number | boolean>>,
	parent: ITraceSpan | undefined,
): ITraceSpan | undefined {
	try {
		return tracer?.startSpan(name, attributes, parent);
	} catch {
		return undefined;
	}
}

function end(
	span: ITraceSpan | undefined,
	ok: boolean,
	attributes: Readonly<Record<string, string | number | boolean>>,
) {
	try {
		span?.end(ok ? "ok" : "error", attributes);
	} catch {
		// Tracing is bookkeeping.
	}
}

/** Whether `value` has the text content `outcomeOf` reads. */
function isToolResult(value: unknown): value is McpToolResult {
	if (!isObject(value) || !Array.isArray(value.content)) return false;
	const [first] = value.content as unknown[];
	return (
		first === undefined || (isObject(first) && typeof first.text === "string")
	);
}

/** The caller of a source: `extra.principal`, when it is one. */
function principalOf(extra: McpCallExtra | undefined) {
	const principal = extra?.principal as unknown;
	return isObject(principal) &&
		typeof principal.subject === "string" &&
		Array.isArray(principal.scopes)
		? { principal }
		: undefined;
}

/**
 * The value a tool answered, or its problem, from what `mcp.call` returned.
 * A tool that answers a text and not JSON (a page as Markdown) gives the text.
 */
function outcomeOf(result: McpToolResult): BindingOutcome {
	const text = result.content[0]?.text ?? "null";
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		parsed = text;
	}
	if (result.isError) {
		const problem =
			isObject(parsed) && typeof parsed.status === "number"
				? (parsed as ToolProblem)
				: { title: "InternalError", status: 500 };
		return { ok: false, problem };
	}
	return { ok: true, value: parsed };
}

/**
 * The `execute_code` tool of code mode, over the tools of `mcp`: an agent
 * sends the body of an async function that calls the tools as functions,
 * and gets back what it returns, as one value.
 *
 * - Only an authenticated caller runs code: with no principal
 *   (`extra.principal`, else the authenticator of `mcp`) the tool answers
 *   the 401 problem of an operation with an `access`, unless the host sets
 *   `allowAnonymous` (dangerous).
 * - The code runs in the sandbox of `executor`, with no network, no file
 *   system and no environment; it sees the tools and nothing else of the host.
 * - Each tool function calls `mcp.call(name, input, extra)` with the
 *   `extra` of the caller of `execute_code`: validation, `access` and the
 *   masking of sensitive values apply to each inner call as to an outer
 *   one, and the code cannot choose another caller. A problem (401, 403,
 *   400...) is thrown in the code as a `ToolError` with the same problem.
 * - `limits` bound the time, the memory, the inner calls, the result and
 *   the code; exceeding one ends the execution with a problem (`429`, its
 *   `type` saying which). A failure of the code is a `422`, invalid input
 *   a `400`. The tool never throws.
 * - The tool is off unless the host builds it: `mcpTools` does not list it.
 *   Register `register`, `server` or `fetch` of the result in place of
 *   those of `mcp`.
 *
 * It also takes any `CodeModeSource` (`tools` and `call`), such as
 * `authoringTools`: the result then has no `register`, `server` or `fetch`,
 * and an authenticated caller is one with `extra.principal`.
 *
 * Experimental: outside the compatibility policy until it is promoted
 * (see `@afora/mcp/experimental`).
 */
export function codeModeTool(
	mcp: McpTools,
	options: CodeModeOptions,
): CodeModeTool;
export function codeModeTool(
	source: CodeModeSource,
	options: CodeModeOptions,
): CodeModeSourceTool;
// Last, again: what `ReturnType<typeof codeModeTool>` reads.
export function codeModeTool(
	mcp: McpTools,
	options: CodeModeOptions,
): CodeModeTool;
export function codeModeTool(
	mcp: McpTools | CodeModeSource,
	options: CodeModeOptions,
): CodeModeTool | CodeModeSourceTool {
	if (!options || typeof options.executor?.run !== "function") {
		throw new TypeError(
			"codeModeTool needs an executor: { executor: cloudflareExecutor({ loader }) }.",
		);
	}
	const limits = limitsOf(options.limits);
	const name = options.name ?? "execute_code";
	if (!/^[A-Za-z0-9_.-]{1,128}$/.test(name)) {
		throw new TypeError(
			"Expected codeModeTool name to use only letters, digits, _, . and -.",
		);
	}
	// What has the serving members of an mcpTools output must be one: a copy
	// of it has lost its authenticator.
	const built = serveWith(mcp as McpTools, [], mcp.call) !== undefined;
	if (
		!built &&
		["register", "server", "fetch"].some((member) => member in mcp)
	) {
		throw new TypeError(
			"codeModeTool takes the tools an mcpTools stage built (output.build()).",
		);
	}
	const sourceTools: readonly TypeScriptToolInput[] = [...mcp.tools];
	if (sourceTools.some((tool) => tool.name === name)) {
		throw new TypeError(
			`codeModeTool: the server already has a tool named "${name}".`,
		);
	}
	const functionNames = functionNamesOf(sourceTools);
	for (const functionName of functionNames) {
		if (RESERVED_BINDINGS.has(functionName)) {
			throw new TypeError(
				`codeModeTool: a tool cannot be bound as "${functionName}".`,
			);
		}
	}
	const declarations = `${toTypeScript(sourceTools)}\n${TOOL_ERROR_DECLARATION}`;
	const { executor, logger, tracer } = options;

	const definition: CodeModeToolDefinition = Object.freeze({
		name,
		description: [
			"Runs JavaScript that calls the tools of this server as async functions, and returns what it returns, as JSON.",
			"`code` is the body of an async function: call the functions declared below with `await`, combine the results, and `return` one value. A function throws a `ToolError` when its tool answers a problem.",
			`The code has no network, no file system, no imports and no environment. Limits: ${limits.timeMs} ms, ${limits.calls} tool calls, a result of ${limits.resultBytes} bytes.`,
			"",
			declarations,
		].join("\n"),
		inputSchema: Object.freeze({
			type: "object" as const,
			properties: {
				code: {
					type: "string",
					description:
						"The body of an async function that calls the tools and returns a value.",
				},
			},
			required: ["code"],
			additionalProperties: false,
		}),
		annotations: Object.freeze({
			readOnlyHint: false as const,
			destructiveHint: true as const,
		}),
	});

	const allowAnonymous = options.allowAnonymous === true;

	// `mcp.call` never rejects and always answers a result; a source may do
	// neither, and what it did is not for the code.
	const invoke = async (
		toolName: string,
		input: unknown,
		extra: McpCallExtra | undefined,
	): Promise<McpToolResult> => {
		try {
			const result: unknown = await mcp.call(toolName, input, extra);
			if (isToolResult(result)) return result;
		} catch {
			// The same 500 as an answer that is no result.
		}
		return errorResult({ title: "InternalError", status: 500 });
	};

	const run: CodeModeTool["run"] = async (args, extra) => {
		if (!allowAnonymous) {
			// A source that is no mcpTools output has no authenticator.
			const caller = built
				? await callerOf(mcp as McpTools, name, extra)
				: principalOf(extra);
			if (!caller || "problem" in caller) {
				const problem = caller?.problem ?? {
					type: "urn:afora:exception:Unauthenticated",
					title: "Unauthenticated",
					status: 401,
					detail: "Authentication is required.",
				};
				log(logger, "mcp.code.refused", {
					tool: name,
					request: requestOf(extra),
					status: problem.status as number,
				});
				return errorResult(problem);
			}
		}
		if (
			!isObject(args) ||
			typeof args.code !== "string" ||
			Object.keys(args).some((key) => key !== "code")
		) {
			return invalid("Expected { code: string }.");
		}
		const code = args.code;
		if (bytesOf(code) > limits.codeBytes) {
			return invalid(`The code is over ${limits.codeBytes} bytes.`);
		}
		const request = requestOf(extra);
		const span = start(
			tracer,
			`mcp.${name}`,
			{ "afora.mcp.tool": name, "afora.mcp.request": request },
			undefined,
		);
		log(logger, "mcp.code.start", { tool: name, request });

		const controller = new AbortController();
		let calls = 0;
		let closed = false;
		let exceeded: ExecutionProblem | undefined;
		// The inner calls started and not yet settled.
		const pending = new Set<Promise<BindingOutcome>>();
		const bindings: Record<string, CodeModeBinding> = Object.create(null);
		sourceTools.forEach((tool, index) => {
			const functionName = functionNames[index] as string;
			bindings[functionName] = async (input) => {
				if (closed) {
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
				const call = calls;
				if (call > limits.calls) {
					exceeded ??= {
						kind: "calls",
						message: `The code made more than ${limits.calls} tool calls.`,
					};
					controller.abort();
					return {
						ok: false,
						problem: {
							title: TITLES.calls,
							status: 429,
							detail: exceeded.message,
						},
					};
				}
				const settled = callTool(call, input);
				const forget = () => pending.delete(settled);
				pending.add(settled);
				settled.then(forget, forget);
				return settled;
			};
			const callTool = async (
				call: number,
				input: unknown,
			): Promise<BindingOutcome> => {
				const inner = start(
					tracer,
					`mcp.call ${tool.name}`,
					{
						"afora.mcp.tool": tool.name,
						"afora.mcp.request": request,
						"afora.mcp.call": call,
					},
					span,
				);
				let copy: unknown;
				let over = false;
				// Plain data only, checked before it is read: what reaches the
				// tool is what JSON can carry, up to `inputBytes`, measured
				// before it is copied.
				if (isPlainData(input ?? {})) {
					over = plainDataOver(input ?? {}, limits.inputBytes);
					try {
						const text = over ? undefined : JSON.stringify(input ?? {});
						over ||=
							text === undefined ||
							text.length > limits.inputBytes ||
							bytesOf(text) > limits.inputBytes;
						if (!over && text !== undefined) copy = JSON.parse(text);
					} catch {
						copy = undefined;
					}
				}
				const result: McpToolResult = over
					? errorResult(inputLimitProblem(limits.inputBytes))
					: copy === undefined
						? errorResult({
								title: "InvalidInput",
								status: 400,
								detail: "The input is not plain JSON data.",
							})
						: await (inner && tracer?.withSpan
								? tracer.withSpan(inner, () => invoke(tool.name, copy, extra))
								: invoke(tool.name, copy, extra));
				const outcome = outcomeOf(result);
				const status = outcome.ok ? 200 : outcome.problem.status;
				log(logger, "mcp.code.call", {
					tool: tool.name,
					request,
					call,
					status,
				});
				end(inner, outcome.ok, {
					"afora.outcome": outcome.ok ? "ok" : "error",
					"afora.mcp.status": status,
				});
				return outcome;
			};
		});
		Object.freeze(bindings);

		let timer: ReturnType<typeof setTimeout> | undefined;
		const timeout = new Promise<ExecutorOutcome>((resolve) => {
			timer = setTimeout(() => {
				resolve({
					ok: false,
					problem: {
						kind: "time",
						message: `The code ran for more than ${limits.timeMs} ms.`,
					},
				});
			}, limits.timeMs);
		});
		let outcome: ExecutorOutcome;
		try {
			outcome = await Promise.race([
				Promise.resolve()
					.then(() =>
						executor.run({
							code,
							bindings,
							declarations,
							limits,
							signal: controller.signal,
						}),
					)
					.catch(
						(): ExecutorOutcome => ({
							ok: false,
							problem: { kind: "error", message: "The executor failed." },
						}),
					),
				timeout,
			]);
		} finally {
			clearTimeout(timer);
			closed = true;
			controller.abort();
		}
		if (exceeded) outcome = { ok: false, problem: exceeded };
		// A limit does not undo the inner calls already started: the answer
		// waits for them (for a short while), so it comes after their effects.
		const inFlight = { pending: pending.size, unsettled: 0 };
		if (inFlight.pending > 0) {
			let grace: ReturnType<typeof setTimeout> | undefined;
			await Promise.race([
				Promise.allSettled([...pending]),
				new Promise((resolve) => {
					grace = setTimeout(resolve, SETTLE_GRACE_MS);
				}),
			]);
			clearTimeout(grace);
			inFlight.unsettled = pending.size;
		}

		let result: McpToolResult;
		if (outcome?.ok === true && typeof outcome.result === "string") {
			// The size first, from the length of the text (a character is at
			// least a byte in UTF-8), so an oversized result is never parsed.
			const over =
				outcome.result.length > limits.resultBytes ||
				bytesOf(outcome.result) > limits.resultBytes;
			let value: unknown;
			let text = "";
			let parsed = !over;
			if (!over) {
				// Parsed, then written again by this engine, which may give up
				// on a value another engine wrote (too deep): not JSON here.
				try {
					value = JSON.parse(outcome.result);
					text = JSON.stringify(value ?? null);
				} catch {
					parsed = false;
				}
			}
			if (over) {
				outcome = {
					ok: false,
					problem: {
						kind: "result",
						message: `The result is over ${limits.resultBytes} bytes.`,
					},
				};
				result = errorResult(problemOfExecution(outcome.problem, inFlight));
			} else if (!parsed) {
				outcome = {
					ok: false,
					problem: { kind: "error", message: "The result is not JSON." },
				};
				result = errorResult(problemOfExecution(outcome.problem, inFlight));
			} else {
				result = isObject(value)
					? { content: [{ type: "text", text }], structuredContent: value }
					: { content: [{ type: "text", text }] };
			}
		} else {
			const problem: ExecutionProblem =
				outcome?.ok === false &&
				isObject(outcome.problem) &&
				typeof outcome.problem.kind === "string" &&
				Object.hasOwn(TITLES, outcome.problem.kind) &&
				typeof outcome.problem.message === "string"
					? outcome.problem
					: { kind: "error", message: "The executor gave no result." };
			outcome = { ok: false, problem };
			result = errorResult(problemOfExecution(problem, inFlight));
		}

		const kind = outcome.ok ? "ok" : outcome.problem.kind;
		log(logger, "mcp.code.end", {
			tool: name,
			request,
			calls: Math.min(calls, limits.calls),
			outcome: kind,
		});
		end(span, outcome.ok, {
			"afora.outcome": outcome.ok ? "ok" : "error",
			"afora.mcp.code.outcome": kind,
			"afora.mcp.code.calls": Math.min(calls, limits.calls),
		});
		return result;
	};

	const call: McpTools["call"] = (toolName, args, extra) =>
		toolName === name ? run(args, extra) : mcp.call(toolName, args, extra);
	const common = {
		definition,
		declarations,
		run,
		tools: Object.freeze([...sourceTools, definition]),
		call,
	};
	if (!built) return Object.freeze(common);
	const serve = serveWith(mcp as McpTools, [definition], call);
	return Object.freeze({ ...common, ...serve }) as CodeModeTool;
}
