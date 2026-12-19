/**
 * Code mode for an afora run (`--context code`): the agent gets one tool,
 * `execute_code`, built with `codeModeTool` of `@afora/mcp/experimental`
 * over the tools of the afora MCP server, and its code runs in
 * `cloudflareExecutor` on a local workerd, as `test:mcp:workerd` runs it.
 *
 * - workerd is code that runs code written by a model: it is started like
 *   every such process (scripts/sandbox.ts), as AFORA_EVAL_SANDBOX_USER
 *   when it is set, with the allow-listed environment.
 * - The tools stay in this process. The Worker (scripts/code-mode-worker.ts)
 *   calls them back over HTTP on 127.0.0.1 with the id of the execution, a
 *   random UUID given in the request that started it; a call with another
 *   id, or after the execution ended, reaches no tool.
 * - `allowAnonymous`: the server is in process and has one caller, the
 *   script. Each inner call is still checked by the tool it calls.
 * - workerd run locally enforces neither the CPU nor the memory limit of the
 *   sandbox; the time, the calls, the result and the input are bounded by
 *   `codeModeTool` in this process.
 * - Every inner call that reaches a tool is recorded, in the order it
 *   settles, as `{ tool, arguments, isError, via: "execute_code" }`: what
 *   tool-calls.json holds and scripts/replay.ts replays, without the code.
 */
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mcpTools } from "@afora/mcp";
import {
	type CodeModeLimits,
	type CodeModeTool,
	codeModeTool,
	type Executor,
	type ExecutorOutcome,
} from "@afora/mcp/experimental";
import type { McpSession, RecordedCall, ToolResult } from "./mcp.ts";
import { kill, sandboxed, sandboxUser } from "./sandbox.ts";

/** The name of the one tool a code mode run gets. */
export const CODE_TOOL = "execute_code";

/**
 * The limits of an execution, over `DEFAULT_CODE_MODE_LIMITS`: the time is
 * raised from 5 seconds because `afora_generate` type-checks the project.
 */
export const CODE_MODE_LIMITS: Partial<CodeModeLimits> = Object.freeze({
	timeMs: 120_000,
});

const PLATFORMS: Record<string, string> = {
	"darwin-arm64": "darwin-arm64",
	"darwin-x64": "darwin-64",
	"linux-arm64": "linux-arm64",
	"linux-x64": "linux-64",
	"win32-x64": "windows-64",
};

/** The workerd binary the `workerd` devDependency of @afora/mcp installs. */
export function workerdBinary(): string {
	const platform = PLATFORMS[`${process.platform}-${process.arch}`];
	if (!platform) {
		throw new Error(
			`workerd has no build for ${process.platform}-${process.arch}`,
		);
	}
	const mcp = resolve(import.meta.dir, "../../../packages/mcp");
	const root = dirname(Bun.resolveSync("workerd/package.json", mcp));
	const pkg = Bun.resolveSync(
		`@cloudflare/workerd-${platform}/package.json`,
		root,
	);
	return join(
		dirname(pkg),
		"bin",
		process.platform === "win32" ? "workerd.exe" : "workerd",
	);
}

let built: Promise<string> | undefined;

/** scripts/code-mode-worker.ts as one ES module, built once per process. */
function workerModule(): Promise<string> {
	built ??= (async () => {
		const output = await Bun.build({
			entrypoints: [join(import.meta.dir, "code-mode-worker.ts")],
			target: "browser",
			format: "esm",
			external: ["cloudflare:workers"],
		});
		if (!output.success) {
			throw new AggregateError(
				output.logs,
				"code-mode-worker.ts did not build",
			);
		}
		return (output.outputs[0] as Blob).text();
	})();
	return built;
}

const freePort = (): number => {
	const server = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: { data() {} },
	});
	const port = server.port;
	server.stop(true);
	return port;
};

/**
 * The workerd configuration: the Worker, its Worker Loader, the host as a
 * service, and `nonce`, which /health answers so the host knows the workerd
 * it reached on `port` is the one it started (the port is free when it is
 * picked, and another run's workerd can take it before this one binds it).
 */
export function workerdConfig(
	port: number,
	hostPort: number,
	nonce: string,
): string {
	if (!/^[0-9a-f-]+$/.test(nonce)) throw new Error("the nonce is a UUID");
	return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .parent),
    (name = "host", external = (address = "127.0.0.1:${hostPort}", http = ())),
  ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const parent :Workerd.Worker = (
  modules = [ (name = "parent.js", esModule = embed "parent.js") ],
  compatibilityDate = "2026-11-01",
  bindings = [ (name = "LOADER", workerLoader = ()), (name = "HOST", service = "host"), (name = "NONCE", text = "${nonce}") ],
);
`;
}

/**
 * How workerd is started for `config`: as any process that runs code a model
 * wrote (scripts/sandbox.ts), as `user` (AFORA_EVAL_SANDBOX_USER by default)
 * with the allow-listed environment.
 */
export function workerdCommand(
	config: string,
	{
		user = sandboxUser(),
		env = process.env,
	}: {
		user?: string;
		env?: Readonly<Record<string, string | undefined>>;
	} = {},
): { command: string[]; env: Record<string, string> } {
	return sandboxed(
		[workerdBinary(), "serve", "--experimental", config],
		{},
		{ ...(user === undefined ? {} : { user }), env },
	);
}

/** A workerd started for code mode, and the executor that runs code in it. */
export interface Workerd {
	readonly executor: Executor;
	/** The command workerd was started with (`sudo -n -u <user> ...` as the sandbox user). */
	readonly command: readonly string[];
	close(): Promise<void>;
}

const failure = (message: string): ExecutorOutcome => ({
	ok: false,
	problem: { kind: "error", message: `The executor failed: ${message}` },
});

/** What starts a process: `Bun.spawn` by default, a fake in a test. */
export type Spawn = (
	command: string[],
	options: { env: Record<string, string> },
) => Pick<Bun.Subprocess, "pid" | "kill" | "exitCode" | "exited"> & {
	readonly stderr: ReadableStream<Uint8Array>;
};

const spawnWorkerd: Spawn = (command, { env }) =>
	Bun.spawn(command, {
		env,
		stdin: "ignore",
		stdout: "ignore",
		stderr: "pipe",
	});

/**
 * Starts workerd with the Worker of scripts/code-mode-worker.ts, as `user`
 * (AFORA_EVAL_SANDBOX_USER by default), and gives an `Executor` that runs
 * code in it. Close it when the run ends.
 *
 * Run locally, workerd does not stop code that never yields (`while (true)
 * {}`): when an execution is aborted (its time limit), the workerd that runs
 * it is killed and the next execution starts a new one, so one execution
 * that loops does not stall the ones after it.
 */
export async function startWorkerd({
	user = sandboxUser(),
	startTimeoutMs = 20_000,
	spawn = spawnWorkerd,
	port: fixedPort,
}: {
	user?: string;
	startTimeoutMs?: number;
	/** How workerd is spawned (a test passes a fake). */
	spawn?: Spawn;
	/** The port workerd listens on; a free one by default (a test sets it). */
	port?: number;
} = {}): Promise<Workerd> {
	const executions = new Map<string, ExecutorRequestBindings>();
	const host = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			if (
				request.method !== "POST" ||
				new URL(request.url).pathname !== "/call"
			) {
				return new Response("Not found", { status: 404 });
			}
			let body: { id?: unknown; name?: unknown; input?: unknown };
			try {
				body = (await request.json()) as typeof body;
			} catch {
				return Response.json(ended);
			}
			const bindings =
				typeof body.id === "string" ? executions.get(body.id) : undefined;
			const binding =
				bindings && typeof body.name === "string"
					? bindings[body.name]
					: undefined;
			if (!binding) return Response.json(ended);
			return Response.json(await binding(body.input));
		},
	});
	const dir = await mkdtemp(join(tmpdir(), "afora-code-mode-"));
	// the sandbox user reads the Worker and the configuration, never writes them
	await chmod(dir, 0o755);
	const worker = await workerModule();
	let command: readonly string[] = [];

	interface Instance {
		readonly child: ReturnType<Spawn>;
		readonly base: string;
	}
	const stop = async (child: ReturnType<Spawn>) => {
		kill(child, { user });
		await Promise.race([child.exited, Bun.sleep(2_000)]);
	};
	const boot = async (): Promise<Instance> => {
		const port = fixedPort ?? freePort();
		const nonce = crypto.randomUUID();
		for (const [name, text] of [
			["parent.js", worker],
			["config.capnp", workerdConfig(port, host.port as number, nonce)],
		] as const) {
			await writeFile(join(dir, name), text);
			await chmod(join(dir, name), 0o644);
		}
		const started = workerdCommand(join(dir, "config.capnp"), { user });
		command = started.command;
		const child = spawn(started.command, { env: started.env });
		let stderr = "";
		void (async () => {
			for await (const chunk of child.stderr) {
				stderr = (stderr + new TextDecoder().decode(chunk)).slice(-4_000);
			}
		})().catch(() => {});
		const base = `http://127.0.0.1:${port}`;
		const deadline = Date.now() + startTimeoutMs;
		for (;;) {
			try {
				const response = await fetch(`${base}/health`, {
					signal: AbortSignal.timeout(2_000),
				});
				// another workerd on the port answers another nonce: not this one
				if (response.ok && (await response.text()) === nonce) break;
			} catch {}
			if (child.exitCode !== null || Date.now() > deadline) {
				await stop(child);
				throw new Error(`workerd did not start: ${stderr.trim()}`);
			}
			await Bun.sleep(100);
		}
		return { child, base };
	};

	let current: Promise<Instance>;
	try {
		current = Promise.resolve(await boot());
	} catch (error) {
		host.stop(true);
		await rm(dir, { recursive: true, force: true });
		throw error;
	}
	const close = async () => {
		await current.then(({ child }) => stop(child)).catch(() => {});
		host.stop(true);
		await rm(dir, { recursive: true, force: true });
	};

	const executor: Executor = {
		async run(request) {
			let instance: Instance;
			try {
				instance = await current;
			} catch (error) {
				// the last restart failed: try once more
				current = boot();
				try {
					instance = await current;
				} catch {
					return failure(
						`workerd did not start again: ${(error as Error).message}`,
					);
				}
			}
			const id = crypto.randomUUID();
			executions.set(id, request.bindings);
			// an execution aborted while it runs (its time limit) may still be
			// running, as a loop workerd does not stop: the workerd is replaced at
			// once, before the next execution can be sent to it
			let running = true;
			const replace = () => {
				if (!running) return;
				running = false;
				current = stop(instance.child).then(boot);
				// a failed restart is reported by the next execution, not as unhandled
				current.catch(() => {});
			};
			request.signal.addEventListener("abort", replace, { once: true });
			try {
				const response = await fetch(`${instance.base}/run`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						id,
						code: request.code,
						names: Object.keys(request.bindings),
						declarations: request.declarations,
						limits: request.limits,
					}),
					signal: request.signal,
				});
				if (!response.ok)
					return failure(`workerd answered ${response.status}.`);
				return (await response.json()) as ExecutorOutcome;
			} catch {
				return failure(
					instance.child.exitCode !== null
						? `workerd exited (${instance.child.exitCode}).`
						: "workerd did not answer.",
				);
			} finally {
				running = false;
				request.signal.removeEventListener("abort", replace);
				executions.delete(id);
			}
		},
	};
	return {
		executor,
		get command() {
			return command;
		},
		close,
	};
}

type ExecutorRequestBindings = Parameters<Executor["run"]>[0]["bindings"];

const ended = {
	ok: false,
	problem: {
		title: "ExecutionEnded",
		status: 409,
		detail: "The execution has ended.",
	},
} as const;

type McpResult = Awaited<ReturnType<CodeModeTool["run"]>>;

/**
 * The result of a call to the afora MCP server as `codeModeTool` reads it: a
 * failure the server answers as plain text becomes a 400 problem carrying
 * the text, so the code (and the agent) sees why the call failed. Until
 * code mode reads such failures itself (#451).
 */
export function asMcpResult(result: ToolResult): McpResult {
	const content = [{ type: "text" as const, text: result.text }];
	if (!result.isError) return { content };
	let parsed: unknown;
	try {
		parsed = JSON.parse(result.text);
	} catch {}
	if (
		typeof parsed === "object" &&
		parsed !== null &&
		typeof (parsed as { status?: unknown }).status === "number"
	) {
		return { isError: true, content };
	}
	const problem = {
		type: "urn:afora:mcp:tool-failed",
		title: "ToolFailed",
		status: 400,
		detail: result.text.slice(0, 4_000),
	};
	return {
		isError: true,
		content: [{ type: "text", text: JSON.stringify(problem) }],
	};
}

/**
 * `execute_code` over the tools of `mcp`. `codeModeTool` takes the tools an
 * `mcpTools` stage built, and the afora MCP server is not one: the stage is
 * built with no operation and given the tools of the server, called through
 * `mcp`. Each inner call that reaches the server goes to `record`. Until
 * `codeModeTool` takes the server's tools itself (#450).
 */
export async function codeModeOf(
	mcp: McpSession,
	executor: Executor,
	record: (call: RecordedCall) => void,
	limits: Partial<CodeModeLimits> = CODE_MODE_LIMITS,
): Promise<CodeModeTool> {
	const { tools } = await mcp.client.listTools();
	const stage = mcpTools({ name: "afora", version: "1.0.0" }).build([], {
		output: { name: "afora", statuses: {} },
	});
	Object.assign(stage, {
		tools: tools.map((tool) => ({
			name: tool.name,
			description: tool.description ?? "",
			inputSchema: tool.inputSchema,
			operation: tool.name,
		})),
		async call(name: string, args: unknown) {
			const input = (args ?? {}) as Record<string, unknown>;
			const result = await mcp.callTool(name, input);
			record({
				tool: name,
				arguments: input,
				isError: result.isError,
				via: CODE_TOOL,
			});
			// A page comes as Markdown with front matter: the code gets the
			// object it got in 27.1, so the runs stay comparable.
			const page = /^---\n([\s\S]*?)\n---\n/.exec(result.text);
			if (!result.isError && page) {
				const fields = (page[1] as string).split("\n").map((line) => {
					const at = line.indexOf(": ");
					const value = line.slice(at + 2);
					return [
						line.slice(0, at),
						value.startsWith('"') ? JSON.parse(value) : value,
					];
				});
				const text = JSON.stringify({
					...Object.fromEntries(fields),
					text: result.text.slice(page[0].length),
				});
				return { content: [{ type: "text", text }] };
			}
			return asMcpResult(result);
		},
	});
	return codeModeTool(stage, { executor, allowAnonymous: true, limits });
}

/** The kind of an `urn:afora:code-mode:*` problem a result carries, if it carries one. */
export function codeModeProblemOf(text: string): string | undefined {
	try {
		const parsed = JSON.parse(text) as { type?: unknown };
		return typeof parsed.type === "string" &&
			parsed.type.startsWith("urn:afora:code-mode:")
			? parsed.type
			: undefined;
	} catch {
		return undefined;
	}
}

/** Why a code mode run wrote no valid spec, from the last problem of its executions. */
export type CodeModeCause = "executor" | "limit" | "code" | "none";

export function causeOf(
	last: { type: string; detail?: string } | undefined,
): CodeModeCause {
	if (!last) return "none";
	if (last.type === "urn:afora:code-mode:error") {
		return last.detail?.startsWith("The executor") ? "executor" : "code";
	}
	return "limit";
}

// the workflow checks that the sandbox user can run it: bun scripts/code-mode.ts prints its path
if (import.meta.main) console.log(workerdBinary());
