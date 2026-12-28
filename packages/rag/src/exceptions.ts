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
