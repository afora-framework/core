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
/** The codes an error may carry; anything else may hold a part of a key or a value. */
const CODES = new Set(
	[
		// ours
		"TIMEOUT NOT_JSON BAD_REPLY TOO_LARGE HTTP",
		// Redis
		"ERR WRONGTYPE WRONGPASS NOAUTH NOPERM OOM READONLY LOADING BUSY MOVED ASK",
		"TRYAGAIN CLUSTERDOWN MASTERDOWN MISCONF NOSCRIPT EXECABORT NOREPLICAS",
		"ERR_REDIS_CONNECTION_CLOSED ERR_REDIS_AUTHENTICATION_FAILED ERR_REDIS_INVALID_RESPONSE",
		// the system and the language
		"ECONNREFUSED ECONNRESET ECONNABORTED ETIMEDOUT ENOTFOUND EAI_AGAIN EPIPE",
		"EHOSTUNREACH ENETUNREACH Error TypeError RangeError SyntaxError",
		"AbortError TimeoutError",
	]
		.join(" ")
		.split(" "),
);
/** The most flights of one key a later write still reaches. */
const MAX_FLIGHTS = 100;
const encoder = new TextEncoder();

/** A read and, on a miss, a `produce` that calls of one key wait for together. */
interface Flight {
	/**
	 * What it ended with. It never rejects: a rejection is then the runtime's,
	 * as of a request that has ended.
	 */
	outcome?: Promise<Outcome>;
	/** It has passed the writes it waited for. */
	reading: boolean;
	/** Set by `set` and `delete`: what this flight produces is older than them. */
	stale: boolean;
}

type Outcome = { readonly text: string } | { readonly error: unknown };

/** The wait was over before what was waited for. */
const LATE = Symbol("late");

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

/** A code of an error from the list, never its message: it may hold a key or a value. */
export const codeOf = (error: unknown): string => {
	const { code, name } = (error ?? {}) as {
		code?: unknown;
		name?: unknown;
	};
	for (const value of [code, name]) {
		if (typeof value === "string" && CODES.has(value)) return value;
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
	const { prefix, failOpen = true, waitMs = 5_000 } = options;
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
	if (!Number.isSafeInteger(waitMs) || waitMs < 1 || waitMs > MAX_TTL) {
		declare(name, "waitMs is a whole number of milliseconds, 1 or more.");
	}

	/** The flight of each key a new call joins. */
	const flights = new Map<string, Flight>();
	/** Those of each key that may still store, the abandoned ones too. */
	const running = new Map<string, Set<Flight>>();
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

	/**
	 * `promise`, or `LATE` after `waitMs`. The timer is of the call that waits,
	 * so it fires when the call that made the promise is gone.
	 */
	const within = async <Value>(
		promise: Promise<Value>,
	): Promise<Value | typeof LATE> => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<typeof LATE>((done) => {
			timer = setTimeout(() => done(LATE), waitMs);
		});
		try {
			return await Promise.race([promise, late]);
		} finally {
			clearTimeout(timer);
		}
	};

	/** `promise`, or a failure of `operation` after `waitMs`. */
	const bounded = async <Value>(
		operation: string,
		promise: Promise<Value>,
	): Promise<Value> => {
		const value = await within(promise);
		if (value !== LATE) return value;
		throw new CacheTransportFailed({
			source: name,
			details: { backend: name, operation, code: "TIMEOUT" },
		});
	};

	/** Runs the writes of one key in the order they were asked, as far as `waitMs`. */
	const inOrder = (key: string, write: () => Promise<void>): Promise<void> => {
		const before = writes.get(key);
		const then = () => write();
		const next =
			before === undefined ? write() : within(before).then(then, then);
		writes.set(key, next);
		const settled = () => {
			if (writes.get(key) === next) writes.delete(key);
		};
		next.then(settled, settled);
		return next;
	};

	const leave = (key: string, flight: Flight) => {
		if (flights.get(key) === flight) flights.delete(key);
		const all = running.get(key);
		all?.delete(flight);
		if (all?.size === 0) running.delete(key);
	};

	/**
	 * What a flight of the key produces from here on is older than a write.
	 * Once the write settled, only those that no longer wait for it: the others
	 * read what it wrote.
	 */
	const overtake = (key: string, settled = false) => {
		for (const flight of running.get(key) ?? []) {
			if (settled && !flight.reading) continue;
			flight.stale = true;
			leave(key, flight);
		}
	};

	/** A write of `set` or `delete`: it wins over what is produced while it runs. */
	const writeOver = async (key: string, write: () => Promise<void>) => {
		overtake(key);
		try {
			await inOrder(key, write);
		} finally {
			overtake(key, true);
		}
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

		/** A flight of this call, which others join when the key has none. */
		const fly = <Value>(
			key: string,
			ttl: number,
			produce: () => Value | Promise<Value>,
		): Promise<Outcome> => {
			const flight: Flight = { reading: false, stale: false };
			const land = async (): Promise<string> => {
				const before = writes.get(key);
				// A write asked before this read is waited for, not read around.
				if (before !== undefined) await within(before).catch(() => {});
				flight.reading = true;
				let hung = false;
				try {
					const found = await bounded("get", readText(key));
					if (found !== undefined) return found;
				} catch (error) {
					goOn(error);
					hung =
						(error as InstanceType<typeof CacheTransportFailed>).details
							.code === "TIMEOUT";
				}
				const text = textOf(await produce(), name);
				// A cache that did not answer the read is not waited for a second time.
				if (!flight.stale && !hung) {
					try {
						await bounded(
							"set",
							inOrder(key, () => run("set", () => backend.set(key, text, ttl))),
						);
					} catch (error) {
						goOn(error);
					}
				}
				return text;
			};
			const all = running.get(key) ?? new Set();
			running.set(key, all.add(flight));
			if (all.size > MAX_FLIGHTS) {
				const oldest = all.values().next().value as Flight;
				oldest.stale = true;
				leave(key, oldest);
			}
			if (!flights.has(key)) flights.set(key, flight);
			flight.outcome = land()
				.then(
					(text) => ({ text }),
					(error: unknown) => ({ error }),
				)
				.finally(() => leave(key, flight));
			return flight.outcome;
		};

		/**
		 * The outcome of the flight another call started, or nothing when it did
		 * not come in `waitMs` or the runtime refused to give it.
		 */
		const join = async (
			key: string,
			flight: Flight,
		): Promise<Outcome | undefined> => {
			try {
				const outcome = await within(flight.outcome as Promise<Outcome>);
				if (outcome !== LATE) return outcome;
			} catch {
				// Not from `produce`, which the outcome holds.
			}
			if (flights.get(key) === flight) flights.delete(key);
			return undefined;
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
				await writeOver(full, () =>
					run("set", () => backend.set(full, text, ttl)),
				);
			},
			async delete(key: string) {
				const full = fullKey(key);
				await writeOver(full, () => run("delete", () => backend.delete(full)));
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
				// Looked up and, with no flight, started before any `await`: calls
				// that run together must find each other.
				const flight = flights.get(full);
				const outcome =
					(flight && (await join(full, flight))) ??
					(await fly(full, ttl, produce));
				if ("error" in outcome) throw outcome.error;
				return JSON.parse(outcome.text) as Value;
			},
			withLogger: (next: ILogger) => over(next),
		});
	};

	return over(options.logger);
}
