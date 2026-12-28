# Changelog

## Unreleased

- The first version, experimental: the types of the retrieval ports, their errors, `inMemoryVectorStore`, `lexicalRanker` (BM25), `hybridRetriever` and `fakeEmbedder` (#395).
- `vectorStoreContract` and `embedderContract`, the contract kits, in `@afora/rag/testing` (#397).
- `chunksOf`, a chunk per declaration of a project, with no value of it (#396).
- `planIndex`, `applyIndex` and `indexFileOf`, an index that re-embeds only what changed (#400).
- `Embedder.embed` takes `{ as: "query" | "document" }`, a document when left out; the retriever asks as a query, `embedderContract` checks both, and `fakeEmbedder` keeps its `calls`. An embedder of one argument keeps working (#398).
