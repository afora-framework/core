import { ExceptionLayers, exceptionOf } from "@afora/core";

/**
 * A store that cannot be made or written as it was asked: an empty `path`, a
 * `table` that is not a plain identifier, or metadata that JSON does not keep.
 * `reason` says which.
 */
export const InvalidVectorStore = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidVectorStore",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid vector store: ${reason}`,
});

/**
 * The database cannot be used: `sqlite-vec` is not installed, the SQLite of
 * the runtime loads no extension, or the file cannot be opened. `reason` says
 * which, and what to do.
 */
export const VectorStoreUnavailable = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "VectorStoreUnavailable",
	message: ({ reason }: { readonly reason: string }) =>
		`The vector store cannot be used: ${reason}`,
});
