import type { ILogger } from "@afora/core";
import {
	CacheTransportFailed,
	InvalidCacheDeclaration,
	InvalidCacheKey,
	InvalidCacheRequest,
} from "./exceptions";
import type {
	CacheBackend,
	CacheEntryOptions,
	CacheOptions,
	CacheWithLogger,
} from "./types";
import { textOf } from "./value";

/** The most bytes (UTF-8) of a key, without the prefix. */
export const MAX_KEY_BYTES = 512;
/** The longest `ttl`, in seconds: the largest 32-bit integer. */
export const MAX_TTL = 2_147_483_647;

const NAME = /^[a-zA-Z][a-zA-Z0-9-]*$/;
const PREFIX = /^[A-Za-z0-9._-]{1,64}$/;
const CODE = /^[A-Za-z0-9_]{1,64}$/;
const encoder = new TextEncoder();

/** A read and, on a miss, a `produce` that calls of one key wait for together. */
interface Flight {
	text?: Promise<string>;
	/** Set by `set` and `delete`: what this flight produces is older than them. */
	stale: boolean;
}

/** Why `key` is not a cache key, or `undefined`. */
function keyIssue(key: unknown): string | undefined {
	if (typeof key !== "string") return "a key is a string.";
	if (key === "") return "a key is not empty.";
	if (
		key.length > MAX_KEY_BYTES ||
		encoder.encode(key).length > MAX_KEY_BYTES
	) {
		return `a key has at most ${MAX_KEY_BYTES} bytes.`;
	}
	if (/\p{Cc}/u.test(key)) return "a key holds no control character.";
	// Two unpaired surrogates become the same bytes, so two keys would be one.
	if (/\p{Cs}/u.test(key)) return "a key holds no unpaired surrogate.";
	return undefined;
}

/** A short code of an error, never its message: it may hold a key or a value. */
export const codeOf = (error: unknown): string => {
	const { code, name } = (error ?? {}) as {
		code?: unknown;
		name?: unknown;
	};
	for (const value of [code, name]) {
		if (typeof value === "string" && CODE.test(value)) return value;
	}
	return "unknown";
};

const declare = (source: string, reason: string): never => {
	throw new InvalidCacheDeclaration({ source, details: { reason } });
};

/**
 * Makes a cache from a backend. What every cache of afora does is here: the
 * keys and the `ttl` are checked before the backend runs, values go to it as
 * JSON text, `remember` calls `produce` once for the calls of a key that run
 * together, and what the backend throws becomes `CacheTransportFailed`.
 *
 * Make it once for the process: the calls in flight belong to it.
 *
 * @throws {@link InvalidCacheDeclaration} for a name, a method or an option
 * that cannot be used.
 * @experimental
 */
export function cacheOf(
	backend: CacheBackend,
	options: CacheOptions = {},
): CacheWithLogger {
	const name = backend?.name;
	if (typeof name !== "string" || !NAME.test(name)) {
		declare("cacheOf", "The name of a cache backend is an identifier.");
	}
	for (const method of ["get", "set", "delete", "has"] as const) {
		if (typeof backend[method] !== "function") {
			declare("cacheOf", `The cache backend "${name}" needs ${method}.`);
		}
	}
	const { prefix, failOpen = true } = options;
	if (
		prefix !== undefined &&
		(typeof prefix !== "string" || !PREFIX.test(prefix))
	) {
		declare(
			name,
			"A prefix is 1 to 64 letters, digits, `.`, `_` and `-` (no `:`, which ends it).",
		);
	}
	if (typeof failOpen !== "boolean") declare(name, "failOpen is a boolean.");

	const flights = new Map<string, Flight>();
	/** The last write of each key still running: the next one waits for it. */
	const writes = new Map<string, Promise<unknown>>();

	const fullKey = (key: unknown): string => {
		const reason = keyIssue(key);
		if (reason !== undefined) {
			throw new InvalidCacheKey({ source: name, details: { reason } });
		}
		return prefix === undefined ? (key as string) : `${prefix}:${key}`;
	};

	const ttlOf = (given: CacheEntryOptions | undefined): number => {
		const ttl = given?.ttl;
		if (
			typeof ttl !== "number" ||
			!Number.isInteger(ttl) ||
			ttl < 1 ||
			ttl > MAX_TTL
		) {
			throw new InvalidCacheRequest({
				source: name,
				details: {
					reason: `ttl is a whole number of seconds from 1 to ${MAX_TTL}.`,
				},
			});
		}
		return ttl;
	};

	const run = async <Value>(
		operation: string,
		call: () => Promise<Value>,
	): Promise<Value> => {
		try {
			return await call();
		} catch (error) {
			if (error instanceof CacheTransportFailed) throw error;
			throw new CacheTransportFailed({
				source: name,
				details: { backend: name, operation, code: codeOf(error) },
			});
		}
	};

	/** Runs the writes of one key in the order they were asked. */
	const inOrder = (key: string, write: () => Promise<void>): Promise<void> => {
		const before = writes.get(key);
		const next = before === undefined ? write() : before.then(write, write);
		writes.set(key, next);
		const settled = () => {
			if (writes.get(key) === next) writes.delete(key);
		};
		next.then(settled, settled);
		return next;
	};

	/** What a call in flight produces from here on is older than this write. */
	const overtake = (key: string) => {
		const flight = flights.get(key);
		if (flight === undefined) return;
		flight.stale = true;
		flights.delete(key);
	};

	const readText = (key: string) =>
		run("get", async () => {
			const text = await backend.get(key);
			if (text === undefined) return undefined;
			try {
				JSON.parse(text);
			} catch {
				throw new CacheTransportFailed({
					source: name,
					details: { backend: name, operation: "get", code: "NOT_JSON" },
				});
			}
			return text;
		});

	const over = (logger: ILogger | undefined): CacheWithLogger => {
		/** Throws `error` with `failOpen` off, else says what was gone without. */
		const goOn = (error: unknown) => {
			if (!failOpen) throw error;
			const details = (error as InstanceType<typeof CacheTransportFailed>)
				.details;
			logger?.warn("cache.failed_open", {
				backend: name,
				operation: details.operation,
				code: details.code,
			});
		};

		const flightOf = <Value>(
			key: string,
			ttl: number,
			produce: () => Value | Promise<Value>,
		): Promise<string> => {
			const flight: Flight = { stale: false };
			const land = async () => {
				try {
					const found = await readText(key);
					if (found !== undefined) return found;
				} catch (error) {
					goOn(error);
				}
				const text = textOf(await produce(), name);
				if (!flight.stale) {
					try {
						await inOrder(key, () =>
							run("set", () => backend.set(key, text, ttl)),
						);
					} catch (error) {
						goOn(error);
					}
				}
				return text;
			};
			flights.set(key, flight);
			flight.text = land().finally(() => {
				if (flights.get(key) === flight) flights.delete(key);
			});
			return flight.text;
		};

		return Object.freeze({
			backend: name,
			async get<Value = unknown>(key: string): Promise<Value | undefined> {
				const text = await readText(fullKey(key));
				return text === undefined ? undefined : (JSON.parse(text) as Value);
			},
			async set(key: string, value: unknown, given: CacheEntryOptions) {
				const full = fullKey(key);
				const ttl = ttlOf(given);
				const text = textOf(value, name);
				overtake(full);
				await inOrder(full, () =>
					run("set", () => backend.set(full, text, ttl)),
				);
			},
			async delete(key: string) {
				const full = fullKey(key);
				overtake(full);
				await inOrder(full, () => run("delete", () => backend.delete(full)));
			},
			async has(key: string) {
				const full = fullKey(key);
				return (await run("has", () => backend.has(full))) === true;
			},
			async remember<Value>(
				key: string,
				given: CacheEntryOptions,
				produce: () => Value | Promise<Value>,
			): Promise<Value> {
				const full = fullKey(key);
				const ttl = ttlOf(given);
				if (typeof produce !== "function") {
					throw new InvalidCacheRequest({
						source: name,
						details: { reason: "remember needs the function that produces." },
					});
				}
				const shared = flights.get(full)?.text;
				return JSON.parse(
					await (shared ?? flightOf(full, ttl, produce)),
				) as Value;
			},
			withLogger: (next: ILogger) => over(next),
		});
	};

	return over(options.logger);
}
