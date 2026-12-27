import { ExceptionLayers, exceptionOf } from "@afora/core";

/**
 * A key that is not a relative path of safe segments: empty, too long, with
 * `..`, `.`, an empty segment, a leading `/`, a backslash, a colon, NUL or
 * another control character, a segment that starts with a dot, or a
 * character outside letters, digits, `.`, `_` and `-`. `reason` says which.
 * A key that would leave the directory of `localStorage` through a symbolic
 * link is refused with it too. The key itself is not in the message.
 */
export const InvalidStorageKey = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidStorageKey",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid storage key: ${reason}`,
});

/** `getOrThrow` found no object under the key. */
export const StorageObjectNotFound = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "StorageObjectNotFound",
	message: ({ key }: { readonly key: string }) =>
		`There is no stored object "${key}".`,
});

/**
 * The backend failed: a disk that refused a write, a server that could not
 * be reached or answered with an error. `backend` names it, `status` is the
 * HTTP status when there was one, and `detail` what the backend said (an
 * error code, never a credential).
 */
export const StorageTransportFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "StorageTransportFailed",
	message: ({
		backend,
	}: {
		readonly backend: string;
		readonly status?: number;
		readonly detail?: string;
	}) => `The storage "${backend}" failed.`,
});

/**
 * A request refused before the backend runs: a body that is not a `Blob`,
 * a content type that is not a media type, an `expiresIn` that is not a
 * whole number of seconds between 1 and 604800 (3600 for `uploadUrl`), a
 * size `uploadUrl` cannot sign. `reason` says which.
 */
export const InvalidStorageRequest = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidStorageRequest",
	message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * `storageOf`, `localStorage` or `s3Storage` was given what it cannot use
 * (a backend without a method, a bucket name S3 refuses, an endpoint that
 * is not an origin); `reason` says what.
 */
export const InvalidStorageDeclaration = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidStorageDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});
