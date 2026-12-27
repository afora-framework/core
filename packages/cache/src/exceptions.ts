import { ExceptionLayers, exceptionOf } from "@afora/core";

/**
 * A key that is not a cache key: not a string, empty, too long, with a
 * control character or an unpaired surrogate. `reason` says which; the key
 * itself is not in the error.
 */
export const InvalidCacheKey = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidCacheKey",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid cache key: ${reason}`,
});

/**
 * A value that would not come back from JSON as it went in: `undefined`, a
 * `Date`, a `Map`, an instance of a class, `NaN`, a cycle and the like.
 * `reason` says which; the value is not in the error.
 */
export const InvalidCacheValue = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidCacheValue",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid cache value: ${reason}`,
});

/** A `ttl` or a `produce` that cannot be used; `reason` says which. */
export const InvalidCacheRequest = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidCacheRequest",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * The backend failed: it could not be reached, did not answer in time,
 * answered with an error, or holds what is not a value of a cache.
 * `operation` says what was asked, `status` is the HTTP status when there
 * was one, and `code` a short code; never a key, a value or a credential.
 */
export const CacheTransportFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "CacheTransportFailed",
	message: ({
		backend,
		operation,
		code,
	}: {
		readonly backend: string;
		readonly operation: string;
		readonly code: string;
		readonly status?: number;
	}) => `The cache "${backend}" failed on ${operation} (${code}).`,
});

/** `cacheOf`, `memoryCache` or `redisCache` was given what it cannot use; `reason` says what. */
export const InvalidCacheDeclaration = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidCacheDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});
