# Changelog

## Unreleased

- **Breaking.** `VectorStore.ids(filter, { after, limit })` is `ids({ filter, after, limit })`, and `filter` may be left out (#404).
- `vectorStoreContract` checks that `search` and `ids` give a whole page of 1,000. `LexicalRanker`, the type of what `lexicalRanker` returns, is exported, and its `rank` refuses a `limit` that is not a positive integer (#404).
- `retrieve` used as a dependency refuses a caller without a second factor when its `access` has `secondFactor` (experimental). The packages of this version need the core of this version (#668).
- `retrievable` 1.1.0: a restored row is indexed again, by the event `retrievableRestored` and the subscription `indexOnRestored`; it needs `@afora/core` of the same release (#913).

## 27.2.0-beta.7 — 2026-12-28

- The first version, experimental: the types of the retrieval ports, their errors, `inMemoryVectorStore`, `lexicalRanker` (BM25), `hybridRetriever` and `fakeEmbedder` (#395).
- `vectorStoreContract` and `embedderContract`, the contract kits, in `@afora/rag/testing` (#397).
- `chunksOf`, a chunk per declaration of a project, with no value of it (#396).
- `planIndex`, `applyIndex` and `indexFileOf`, an index that re-embeds only what changed (#400).
- `Embedder.embed` takes `{ as: "query" | "document" }`, a document when left out; the retriever asks as a query, `embedderContract` checks both, and `fakeEmbedder` keeps its `calls`. An embedder of one argument keeps working (#398).
- `@afora/rag/domain`: the formula `retrievable`, which keeps the rows of an entity in a vector store, and `retrieverOf`, the use case `retrieve` of a repository, limited to what the caller may read; both can be named in an `afora.json` (#402, #403).
- `VectorStore` may have `ids`, which `rebuild` uses to find the chunks of rows that are gone (#402).
