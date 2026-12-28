/**
 * `@afora/rag/experimental`: the ports of retrieval, the in-memory vector
 * store and the errors. It may change in any release. Each comment says when
 * the exports below it are promoted.
 */

// promote when: the ports below are promoted. `EmbedderMismatch` and
// `InvalidVector` go with `VectorStore`, `InvalidRetrieval` with `Retriever`.
export {
	EmbedderMismatch,
	InvalidRetrieval,
	InvalidVector,
} from "./exceptions";
// promote when: with `Retriever`, below.
export { hybridRetriever } from "./hybrid";
// promote when: with `Retriever`, below.
export { lexicalRanker } from "./lexical";
// promote when: with `VectorStore`, below.
export { inMemoryVectorStore } from "./memory-store";
// promote when: each port has an implementation outside this package (a real
// model, a database, a reranker) and has not changed for one minor release.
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
