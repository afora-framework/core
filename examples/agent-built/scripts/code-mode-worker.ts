/**
 * The Worker that workerd runs for a code mode run (scripts/code-mode.ts):
 * it holds the Worker Loader binding and runs each execution with
 * `cloudflareExecutor`, as `test:mcp:workerd` does. The tools stay in the
 * host: each binding the sandbox calls is a request to the host (`HOST`, a
 * service bound to the host's address), carrying the id of the execution,
 * which the host gave in the request that started it and nothing else holds.
 */
import {
	type CloudflareWorkerLoader,
	cloudflareExecutor,
} from "../../../packages/mcp/src/cloudflare.ts";
import type {
	BindingOutcome,
	CodeModeBinding,
	CodeModeLimits,
} from "../../../packages/mcp/src/code-mode.ts";

interface Env {
	readonly LOADER: CloudflareWorkerLoader;
	readonly HOST: {
		fetch(input: string, init?: RequestInit): Promise<Response>;
	};
	/** A random value the host wrote in the configuration: /health answers it, so the host knows it reached its own workerd. */
	readonly NONCE: string;
}

/** What the host sends to start an execution. */
interface RunRequest {
	readonly id: string;
	readonly code: string;
	readonly names: readonly string[];
	readonly declarations: string;
	readonly limits: CodeModeLimits;
}

const unreachable: BindingOutcome = {
	ok: false,
	problem: {
		title: "HostUnreachable",
		status: 502,
		detail: "The host did not answer the call.",
	},
};

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const url = new URL(request.url);
		if (url.pathname === "/health") return new Response(env.NONCE);
		if (request.method !== "POST" || url.pathname !== "/run") {
			return new Response("Not found", { status: 404 });
		}
		const body = (await request.json()) as RunRequest;
		const bindings: Record<string, CodeModeBinding> = Object.create(null);
		for (const name of body.names) {
			bindings[name] = async (input) => {
				try {
					const response = await env.HOST.fetch("http://host/call", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ id: body.id, name, input }),
					});
					return (await response.json()) as BindingOutcome;
				} catch {
					return unreachable;
				}
			};
		}
		const outcome = await cloudflareExecutor({ loader: env.LOADER }).run({
			code: body.code,
			bindings: Object.freeze(bindings),
			declarations: body.declarations,
			limits: body.limits,
			signal: request.signal ?? new AbortController().signal,
		});
		return Response.json(outcome);
	},
};
