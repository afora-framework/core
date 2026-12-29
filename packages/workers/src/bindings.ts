import type { ExecutionContextLike } from "./handler";

/** What a request of a Worker came with: what `workerBindingsOf` reads. */
export interface WorkerBindings<Env = unknown> {
	readonly request: Request;
	readonly env: Env;
	readonly ctx: ExecutionContextLike;
}

/** The bindings of each request, by its `Request` and by its context. */
const made = new WeakMap<object, WorkerBindings>();

/** Keeps the bindings of a request, for `workerBindingsOf`. */
export function bind(
	request: Request,
	env: unknown,
	ctx: ExecutionContextLike,
): void {
	const bindings = Object.freeze({ request, env, ctx });
	for (const key of [request, ctx]) {
		if (typeof key === "object" && key !== null) made.set(key, bindings);
	}
}

const read = (from: unknown, key: string): unknown =>
	typeof from === "object" && from !== null
		? (from as Record<string, unknown>)[key]
		: undefined;

const find = (key: unknown) =>
	typeof key === "object" && key !== null ? made.get(key) : undefined;

/**
 * The `{ request, env, ctx }` of the request a `workerOf` worker is answering,
 * from the `native` of a service scope: with Hono, its context; with Elysia
 * (which runs on Workers only with `precompile: true`), its context too; else the `Request` or the context of Cloudflare themselves.
 * `undefined` outside such a worker.
 *
 * `env` is that of this request. `Env` is not checked: it is what you say the
 * bindings of the worker are.
 *
 * Experimental: stable once a maintainer has deployed the recipe.
 */
export function workerBindingsOf<Env = unknown>(
	native: unknown,
): WorkerBindings<Env> | undefined {
	let found =
		find(native) ??
		find(read(read(native, "req"), "raw")) ??
		find(read(native, "request"));
	if (found === undefined) {
		// The context is the key that stays when a middleware replaces the
		// request. Hono's getter throws when there is none.
		try {
			found = find(read(native, "executionCtx"));
		} catch {
			return undefined;
		}
	}
	return found as WorkerBindings<Env> | undefined;
}
