import { bind } from "./bindings";
import { InvalidWorkerOptions } from "./exceptions";
import { type StartFailure, startOnce } from "./start";

/** What a module worker gets as its third argument: the part `workerOf` uses. */
export interface ExecutionContextLike {
	waitUntil(promise: Promise<unknown>): void;
	passThroughOnException?(): void;
}

/** Anything that answers a `Request`: the Hono app of `@afora/hono`, or any `fetch`. */
export interface FetchApp<Env = unknown> {
	// `ctx` is optional for Hono's `fetch`, whose own context is optional and
	// has more members, to be accepted. `workerOf` always gives it.
	fetch(
		request: Request,
		env: Env,
		ctx?: ExecutionContextLike,
	): Response | Promise<Response>;
}

/** The options of `workerOf`. */
export interface WorkerOptions {
	/**
	 * The application to start before the first request (`app.start()`):
	 * started once per isolate, and again on the next request when it failed.
	 */
	readonly start?: { start(): unknown };
	/**
	 * How long, in milliseconds, a request waits for the start before it gets a
	 * 500. An integer from 1 to 2147483647 (`InvalidWorkerOptions` otherwise).
	 *
	 * @default 30_000
	 */
	readonly startTimeoutMs?: number;
}

/** The module worker `workerOf` makes: its `fetch`. */
export interface WorkerHandler<Env = unknown> {
	fetch(
		request: Request,
		env: Env,
		ctx: ExecutionContextLike,
	): Promise<Response>;
}

const DEFAULT_START_TIMEOUT_MS = 30_000;
/** The longest delay a timer takes. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * The answer to a request the app cannot take: a problem naming, at most, the
 * variables of the environment that are missing or rejected.
 */
const failed = ({ variables }: StartFailure) =>
	new Response(
		JSON.stringify({
			type: "about:blank",
			title: "Internal Server Error",
			status: 500,
			...(variables.length === 0 ? {} : { variables }),
		}),
		{
			status: 500,
			headers: {
				"content-type": "application/problem+json",
				"cache-control": "no-store",
			},
		},
	);

const invalid = (reason: string) =>
	new InvalidWorkerOptions({ source: "workerOf", details: { reason } });

/**
 * A Cloudflare module worker for `app`, anything with
 * `fetch(request, env, ctx)`: the Hono app an `@afora/hono` output builds, or
 * any other. The app gets the request, the `env` and the context of
 * Cloudflare as they are, and a service factory reads them with
 * `workerBindingsOf(scope.native)`.
 *
 * With `start`, `start.start()` runs before the first request, once per
 * isolate; requests that arrive meanwhile wait for the same attempt. When it
 * fails, each of them gets a 500 problem that names, at most, the variables of
 * the environment that are missing or rejected, `console.error` gets the name
 * of the error and those names, and the next request tries again. An
 * environment already loaded stays as it is, so only the others read the
 * variables again. A request waits at most `startTimeoutMs`; the attempt is
 * not abandoned, and later requests wait for it too.
 *
 * Experimental: stable once a maintainer has deployed the recipe.
 */
// For an app written in the call, whose `ctx` is always there.
export function workerOf<Env = unknown>(
	app: {
		fetch(
			request: Request,
			env: Env,
			ctx: ExecutionContextLike,
		): Response | Promise<Response>;
	},
	options?: WorkerOptions,
): WorkerHandler<Env>;
// For any `FetchApp`, as Hono's, whose context is optional.
export function workerOf<Env = unknown>(
	app: FetchApp<Env>,
	options?: WorkerOptions,
): WorkerHandler<Env>;
export function workerOf<Env = unknown>(
	app: FetchApp<Env>,
	options: WorkerOptions = {},
): WorkerHandler<Env> {
	if (typeof app?.fetch !== "function") {
		throw invalid("app must be an object with a fetch function.");
	}
	const { start, startTimeoutMs = DEFAULT_START_TIMEOUT_MS } = options;
	if (
		!Number.isInteger(startTimeoutMs) ||
		startTimeoutMs < 1 ||
		startTimeoutMs > MAX_TIMER_MS
	) {
		throw invalid(
			`startTimeoutMs must be an integer from 1 to ${MAX_TIMER_MS}; got ${String(startTimeoutMs)}.`,
		);
	}
	const started = startOnce(start, startTimeoutMs);

	return {
		async fetch(request, env, ctx) {
			const waiting = started(env, ctx);
			if (waiting !== undefined) {
				const failure = await waiting;
				if (failure !== undefined) return failed(failure);
			}
			bind(request, env, ctx);
			return app.fetch(request, env, ctx);
		},
	};
}
