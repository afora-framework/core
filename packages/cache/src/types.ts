import type { ILogger } from "@afora/core";

/** The options of `set` and `remember`. */
export interface CacheEntryOptions {
	/** For how many seconds the entry is kept: a whole number, 1 or more. */
	readonly ttl: number;
}

/**
 * A cache: the value of the service `Cache`. Values are JSON, and every
 * entry expires.
 *
 * @experimental
 */
export interface CacheService {
	/** The name of the backend (`"memory"`, `"redis"`, or a backend's own). */
	readonly backend: string;
	/**
	 * The value under `key`, or `undefined` when there is none: a stored
	 * `null` comes back as `null`. The type is a claim of the caller, not
	 * checked.
	 */
	get<Value = unknown>(key: string): Promise<Value | undefined>;
	/** Stores `value` under `key` for `ttl` seconds, replacing what was there. */
	set(key: string, value: unknown, options: CacheEntryOptions): Promise<void>;
	/** Removes the entry under `key`; nothing happens when there is none. */
	delete(key: string): Promise<void>;
	/** Whether there is an entry under `key`. */
	has(key: string): Promise<boolean>;
	/**
	 * The value under `key`; on a miss, what `produce` gives, stored for `ttl`
	 * seconds. Calls for one key that run at the same time in one process share
	 * one `produce`, and each gets its own copy of the value.
	 */
	remember<Value>(
		key: string,
		options: CacheEntryOptions,
		produce: () => Value | Promise<Value>,
	): Promise<Value>;
}

/** What `cacheOf`, `memoryCache` and `redisCache` give. */
export interface CacheWithLogger extends CacheService {
	/**
	 * The same cache, with the same entries and the same calls in flight,
	 * writing to `logger` what `remember` goes on without.
	 */
	withLogger(logger: ILogger): CacheWithLogger;
}

/** The options every cache of the package takes. */
export interface CacheOptions {
	/**
	 * Put before every key, with a `:`, so that applications or environments
	 * on one store do not meet: letters, digits, `.`, `_` and `-`.
	 */
	readonly prefix?: string;
	/**
	 * Whether `remember` goes on when the backend fails: it calls `produce`
	 * on a failed read, and gives the value when the write fails.
	 *
	 * @default true
	 */
	readonly failOpen?: boolean;
	/**
	 * How long a call waits for what another call of the same process left
	 * unfinished (the `produce` it joined, the write before its own), and how
	 * long `remember` waits for its read and its write, in milliseconds. Past
	 * it, the call goes on by itself. It is what keeps a request that was
	 * abandoned from holding the ones after it.
	 *
	 * @default 5000
	 */
	readonly waitMs?: number;
	/** Told what `remember` went on without; nothing is written without it. */
	readonly logger?: ILogger;
}

/**
 * What a backend implements, given to `cacheOf`. Every key it gets was
 * checked and prefixed, every value is the JSON text of a JSON value and
 * every `ttl` a whole number of seconds.
 */
export interface CacheBackend {
	/** The name of the backend, an identifier. */
	readonly name: string;
	/** The text under `key`, or `undefined`. */
	get(key: string): Promise<string | undefined>;
	/** Stores `text` with its expiry, in one operation. */
	set(key: string, text: string, ttl: number): Promise<void>;
	delete(key: string): Promise<void>;
	has(key: string): Promise<boolean>;
}
