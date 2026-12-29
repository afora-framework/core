import {
	Exception,
	InvalidApplicationEnvironment,
	InvalidEnvironment,
} from "@afora/core";
import type { ExecutionContextLike } from "./handler";

/** Why a request cannot reach the app: the names of the variables, if any. */
export interface StartFailure {
	readonly variables: readonly string[];
}

/**
 * The names of the variables a failed start rejected, sorted, each once;
 * `undefined` when the error is not one of an environment.
 */
function variablesOf(error: unknown): string[] | undefined {
	if (!(error instanceof Exception)) return undefined;
	let names: readonly string[];
	if (error.is(InvalidApplicationEnvironment)) {
		const { environments } = error.details as {
			environments: Readonly<Record<string, readonly string[]>>;
		};
		names = Object.values(environments).flat();
	} else if (error.is(InvalidEnvironment)) {
		names = (error.details as { keys: readonly string[] }).keys;
	} else {
		return undefined;
	}
	// `""` is the issue of a blueprint as a whole, which names no variable.
	return [...new Set(names)].filter((name) => name !== "").sort();
}

/**
 * Whether `process.env` holds none of the string bindings of `env`, as when
 * the platform did not fill it.
 */
function unfilled(env: unknown): boolean {
	if (typeof env !== "object" || env === null) return false;
	const names = Object.entries(env)
		.filter(([, value]) => typeof value === "string")
		.map(([name]) => name);
	const held = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process?.env;
	return names.length > 0 && names.every((name) => held?.[name] === undefined);
}

/**
 * The one line of a failed start. It holds names alone: a message, a cause or
 * a stack may hold a value, such as a connection string.
 */
function report(
	name: string,
	variables: readonly string[],
	flags: boolean,
): void {
	const named =
		variables.length === 0 ? "" : ` (variables: ${variables.join(", ")})`;
	const hint = flags
		? ". process.env holds no binding of env: the worker needs the nodejs_compat flag and a compatibility_date of 2025-04-01 or later"
		: "";
	console.error(`@afora/workers: the start failed: ${name}${named}${hint}`);
}

/**
 * Runs `start.start()` once for an isolate, whose module is kept across
 * requests, and makes each request wait for it at most `timeoutMs`. When it
 * fails, the next request tries again. When it does not end in time, the
 * attempt is kept: the application would give the same pending one.
 *
 * The function returned never rejects, and returns `undefined`, without
 * waiting, once started.
 */
export function startOnce(
	start: { start(): unknown } | undefined,
	timeoutMs: number,
): (
	env: unknown,
	ctx: ExecutionContextLike,
) => Promise<StartFailure | undefined> | undefined {
	let ready = start === undefined;
	let attempt: Promise<StartFailure | undefined> | undefined;
	let timedOut = false;

	const begin = (env: unknown) =>
		Promise.resolve()
			.then(() => start?.start())
			.then(
				() => {
					ready = true;
					return undefined;
				},
				(error: unknown): StartFailure => {
					attempt = undefined;
					const variables = variablesOf(error);
					report(
						error instanceof Error ? error.name : "UnknownError",
						variables ?? [],
						variables !== undefined && unfilled(env),
					);
					return { variables: variables ?? [] };
				},
			);

	return (env, ctx) => {
		if (ready) return undefined;
		if (attempt === undefined) {
			timedOut = false;
			attempt = begin(env);
		}
		const current = attempt;
		// Workers may drop the I/O of a request whose client left: keep the
		// start, which other requests wait for, alive.
		ctx.waitUntil(current);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<StartFailure>((resolve) => {
			timer = setTimeout(() => {
				if (!timedOut) report("StartTimedOut", [], false);
				timedOut = true;
				resolve({ variables: [] });
			}, timeoutMs);
		});
		return Promise.race([current, late]).finally(() => clearTimeout(timer));
	};
}
