/**
 * `@afora/rag/experimental`: the ports of retrieval and their errors. It may
 * change in any release. Each export says when it is promoted.
 */

// promote when: an index refused for its embedder is seen in a store outside
// this package, and the error has not changed for one minor release.
// promote when: with `VectorStore`, below.
// promote when: with `Retriever`, below.
export {
	EmbedderMismatch,
	InvalidRetrieval,
	InvalidVector,
} from "./exceptions";
// promote when: an embedder over a real model, outside this package, is used
// with it and the port has not changed for one minor release.
// promote when: a store over a database, outside this package, keeps the
// identity and the filter as written here.
// promote when: with `VectorStore` and `Retriever`.
// promote when: a retriever is used by another package of afora and the types
// have not changed for one minor release.
// promote when: a reranker over a real model is used through it.
export type {
	Chunk,
	Embedder,
	Filter,
	Hit,
	IndexIdentity,
	Metadata,
	MetadataValue,
	Reranker,
	RetrievedHit,
	Retriever,
	VectorStore,
} from "./types";
