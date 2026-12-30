/**
 * `@afora/rag/experimental`: the ports of retrieval, the in-memory vector
 * store and the errors. It may change in any release. Each comment says when
 * the exports below it are promoted.
 */

// promote when: the index of a project outside this repository is built from
// it, and the text of a chunk has not changed for one minor release.
export { chunksOf } from "./chunks";
// promote when: the ports below are promoted. `EmbedderMismatch` and
// `InvalidVector` go with `VectorStore`, `InvalidRetrieval` with `Retriever`.
// promote when: with `planIndex`, below.
export {
	BrokenIndex,
	EmbedderMismatch,
	ForeignVectorStore,
	IndexLocked,
	InvalidRetrieval,
	InvalidVector,
	UnknownIndexFormat,
	VectorStoreRequired,
} from "./exceptions";
// promote when: with `Retriever`, below.
export { hybridRetriever } from "./hybrid";
// promote when: with `planIndex`, below.
export { applyIndex } from "./index-apply";
// promote when: with `planIndex`, below.
export { type IndexFiles, type IndexLock, indexFileOf } from "./index-file";
// promote when: `afora rag index` keeps the index of a project outside this
// repository, and the format of the file has not changed for one minor release.
export {
	type ChunkIndex,
	type IndexEntry,
	type IndexPlan,
	planIndex,
} from "./index-plan";
// promote when: with `Retriever`, below.
export { type LexicalRanker, lexicalRanker } from "./lexical";
// promote when: with `VectorStore`, below.
export { inMemoryVectorStore } from "./memory-store";
// promote when: with `chunksOf`, above.
export type { ProjectDescription } from "./project";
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
