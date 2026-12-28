import { ExceptionLayers, exceptionOf } from "@afora/core";
import type { IndexIdentity } from "./types";

const described = ({ embedder, dimensions }: IndexIdentity) =>
	`"${embedder}" (${dimensions} dimensions)`;

/**
 * An index opened with an embedder other than the one that built it: its
 * vectors cannot be compared with the new ones.
 */
export const EmbedderMismatch = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "EmbedderMismatch",
	message: ({
		index,
		given,
	}: {
		readonly index: IndexIdentity;
		readonly given: IndexIdentity;
	}) =>
		`The index was built with the embedder ${described(index)}, not ${described(given)}: rebuild the index.`,
});

/**
 * A vector of the wrong length, or with a number that is not finite. `reason`
 * says which.
 */
export const InvalidVector = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidVector",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid vector: ${reason}`,
});

/** A `limit` or a query that cannot be used; `reason` says which. */
export const InvalidRetrieval = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidRetrieval",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid retrieval: ${reason}`,
});

const REBUILD = "run `afora rag index --force` to build it again.";

/** An index file of a format this version does not know. */
export const UnknownIndexFormat = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "UnknownIndexFormat",
	message: ({ format }: { readonly format: unknown }) =>
		`The index has the format ${JSON.stringify(format)}, which this version does not read: ${REBUILD}`,
});

/** An index file that is not whole; no part of it is used. */
export const BrokenIndex = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "BrokenIndex",
	message: ({ reason }: { readonly reason: string }) =>
		`The index cannot be read (${reason}): ${REBUILD}`,
});

/** Another process is writing the index. */
export const IndexLocked = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "IndexLocked",
	message: ({ pid }: { readonly pid: number | undefined }) =>
		`Another process${pid === undefined ? "" : ` (${pid})`} is writing the index: try again when it is done.`,
});

/**
 * A vector store with ids the index did not write: it may be another's, such
 * as that of a running application. `ids` are some of them.
 */
export const ForeignVectorStore = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ForeignVectorStore",
	message: ({ ids }: { readonly ids: readonly string[] }) =>
		`The vector store holds ids this index did not write (${ids.join(", ")}): it may be another's. Give the index a store of its own, or clear this one with \`afora rag index --force\`.`,
});

/**
 * An index whose vectors are in a store, run without it: the store would be
 * left behind.
 */
export const VectorStoreRequired = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "VectorStoreRequired",
	message: ({ index }: { readonly index: IndexIdentity }) =>
		`The vectors of this index are in a vector store, of the embedder ${described(index)}: give it, or replace the index with \`afora rag index --force\`.`,
});
