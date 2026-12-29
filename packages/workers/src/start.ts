import { InvalidApplicationEnvironment, InvalidEnvironment } from "@afora/core";
import type { ExecutionContextLike } from "./handler";

/** Why a request cannot reach the app: the names of the variables, if any. */
export interface StartFailure {
	readonly variables: readonly string[];
}

/**
 * The names of the variables a failed start rejected, sorted, each once;
 * `undefined` when the error is not one of an environment.
 *
 * The class of the error itself decides, not that of a cause: the `details`
 * of an exception of the application over one of these are not names.
 */
function variablesOf(error: unknown): string[] | undefined {
	try {
		let names: unknown[];
		if (error instanceof InvalidApplicationEnvironment) {
			const { environments } = error.details as { environments: object };
			names = Object.values(environments).flat();
		} else if (error instanceof InvalidEnvironment) {
			names = [...(error.details as { keys: unknown[] }).keys];
		} else {
			return undefined;
		}
		// `""` is the issue of a blueprint as a whole, which names no variable.
		const strings = names.filter(
			(name): name is string => typeof name === "string" && name !== "",
		);
		return [...new Set(strings)].sort();
	} catch {
		// The handler never rejects for what was thrown.
		return undefined;
	}
}

/**
 * The name of an error, when it is a plain identifier: any other may hold a
 * value, or forge a line of the console.
 */
function nameOf(error: unknown): string {
	try {
		if (error instanceof Error) {
			const { name } = error as { name: unknown };
			if (typeof name === "string" && /^[\w.$-]{1,100}$/.test(name)) {
				return name;
			}
		}
	} catch {
		// A getter or a proxy that throws.
	}
	return "UnknownError";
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
						nameOf(error),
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
