/**
 * `@afora/cache`: a cache with one contract, `CacheService`, under the
 * service `Cache`: JSON values that expire, and `remember`. `memoryCache` is
 * here; Redis and the catalog builders are in `@afora/cache/std`, and the
 * contract test kit in `@afora/cache/testing`. Experimental.
 */
import { serviceOf } from "@afora/core";
import type { CacheService } from "./types";

export { cacheOf, MAX_KEY_BYTES, MAX_TTL } from "./cache";
export {
	CacheTransportFailed,
	InvalidCacheDeclaration,
	InvalidCacheKey,
	InvalidCacheRequest,
	InvalidCacheValue,
} from "./exceptions";
export { type MemoryCacheOptions, memoryCache } from "./memory";
export type {
	CacheBackend,
	CacheEntryOptions,
	CacheOptions,
	CacheService,
	CacheWithLogger,
} from "./types";

/**
 * The cache of an application, under the name `"cache"`: a use case declares
 * it in `dependencies`, and the application gives a cache in
 * `services.cache`.
 *
 * @experimental
 */
export const Cache = serviceOf<CacheService>("cache");
