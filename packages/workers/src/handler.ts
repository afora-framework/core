import { InvalidWorkerOptions } from "./exceptions";
import { startOnce } from "./start";

/** What a module worker gets as its third argument: the part `workerOf` uses. */
export interface ExecutionContextLike {
	waitUntil(promise: Promise<unknown>): void;
	passThroughOnException?(): void;
}

/** Anything that answers a `Request`: the Hono app of `@afora/hono`, or any `fetch`. */
export interface FetchApp<Env = unknown> {
	fetch(
		request: Request,
		env: Env,
		ctx: ExecutionContextLike,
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
	 * How long, in milliseconds, a request waits for the start. An integer
	 * from 1 to 2147483647 (`InvalidWorkerOptions` otherwise).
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

const invalid = (reason: string) =>
	new InvalidWorkerOptions({ source: "workerOf", details: { reason } });

/**
 * A Cloudflare module worker for `app`, anything with
 * `fetch(request, env, ctx)`: the Hono app an `@afora/hono` output builds, or
 * any other. The app gets the request, the `env` and the context of
 * Cloudflare as they are. With `start`, `start.start()` runs before the
 * first request.
 *
 * Experimental: stable once a maintainer has deployed the recipe.
 */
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
	const started = startOnce(start);

	return {
		async fetch(request, env, ctx) {
			await started();
			return app.fetch(request, env, ctx);
		},
	};
}
