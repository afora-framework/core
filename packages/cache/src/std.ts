/**
 * `@afora/cache/std`: Redis, and the catalog builders of the two caches, so
 * an `afora.json` names them. Experimental.
 */
import { blueprintOf, environmentOf, type ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { type MemoryCacheOptions, memoryCache } from "./memory";
import { redisCache } from "./redis";
import type { CacheService, CacheWithLogger } from "./types";

export {
	type CacheFetch,
	type ClientRedisCacheOptions,
	type HttpRedisCacheOptions,
	type RedisCacheClient,
	type RedisCacheOptions,
	redisCache,
} from "./redis";

/**
 * Where the Redis of `redisCacheService` is, read from the variables an
 * Upstash database gives: `UPSTASH_REDIS_REST_URL` and
 * `UPSTASH_REDIS_REST_TOKEN`. Loaded on first use.
 */
export const RedisCacheCredentials = environmentOf(
	blueprintOf((ctx) => ({
		UPSTASH_REDIS_REST_URL: ctx.string,
		UPSTASH_REDIS_REST_TOKEN: ctx.string,
	})),
);

/** The JSON options of {@link memoryCacheService}. */
export interface MemoryCacheServiceOptions {
	readonly maxEntries?: number;
	readonly prefix?: string;
	readonly failOpen?: boolean;
	readonly waitMs?: number;
}

/** The JSON options of {@link redisCacheService}: never where the Redis is, nor the token. */
export interface RedisCacheServiceOptions {
	readonly prefix?: string;
	readonly failOpen?: boolean;
	readonly timeoutMs?: number;
	readonly waitMs?: number;
}

/**
 * The catalog builder of `memoryCache`: one cache for the factory, shared by
 * the calls, each with its logger.
 *
 * @experimental
 */
export function memoryCacheService(
	options: MemoryCacheServiceOptions = {},
): ServiceFactory<CacheService> {
	let cache: CacheWithLogger | undefined;
	return serviceFactoryOf({
		name: "memoryCache",
		options,
		create: (scope, given: MemoryCacheOptions) => {
			cache ??= memoryCache(given);
			return cache.withLogger(scope.logger);
		},
	});
}

/**
 * The catalog builder of `redisCache` over HTTP: one cache for the factory,
 * made on first use from `RedisCacheCredentials`.
 *
 * @experimental
 */
export function redisCacheService(
	options: RedisCacheServiceOptions = {},
): ServiceFactory<CacheService> {
	let cache: CacheWithLogger | undefined;
	return serviceFactoryOf({
		name: "redisCache",
		options,
		create: (scope, given: RedisCacheServiceOptions) => {
			if (cache === undefined) {
				const env = scope.environment(RedisCacheCredentials);
				cache = redisCache({
					...given,
					url: env.UPSTASH_REDIS_REST_URL,
					token: env.UPSTASH_REDIS_REST_TOKEN,
				});
			}
			return cache.withLogger(scope.logger);
		},
	});
}

const METHODS = { get: 1, set: 3, delete: 1, has: 1 };
const PREFIX = { type: "string", pattern: "^[A-Za-z0-9._-]{1,64}$" };

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/cache/std`).
 */
export const services = [
	{
		name: "memoryCache",
		module: "@afora/cache/std",
		export: "memoryCacheService",
		methods: METHODS,
		description:
			"A cache in the memory of the process (experimental): JSON values that expire, shared by the calls of one process only.",
		options: {
			type: "object",
			additionalProperties: false,
			properties: {
				maxEntries: { type: "integer", minimum: 1 },
				prefix: PREFIX,
				failOpen: { type: "boolean" },
				waitMs: { type: "integer", minimum: 1 },
			},
		},
	},
	{
		name: "redisCache",
		module: "@afora/cache/std",
		export: "redisCacheService",
		methods: METHODS,
		description:
			"A cache on an HTTP Redis of the Upstash REST shape (experimental). Its URL and token are read from UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN.",
		options: {
			type: "object",
			additionalProperties: false,
			properties: {
				prefix: PREFIX,
				failOpen: { type: "boolean" },
				timeoutMs: { type: "integer", minimum: 1 },
				waitMs: { type: "integer", minimum: 1 },
			},
		},
	},
] as const;
