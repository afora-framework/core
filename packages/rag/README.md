# @afora/rag

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

Retrieval for [afora](https://github.com/afora-framework/core#readme), for an application that has to find the text that answers a query. It has ports for an embedder, a vector store and a reranker, an in-memory vector store, and a retriever that fuses a ranking by words (BM25) with a ranking by vectors. **Experimental:** everything is exported from `@afora/rag/experimental`, `@afora/rag/domain` and `@afora/rag/testing`, and may change in any release (see [VERSIONING.md](../../VERSIONING.md)).

```bash
bun add @afora/core @afora/rag
# or: npm install @afora/core @afora/rag
```

```ts
import {
	type Chunk,
	hybridRetriever,
	inMemoryVectorStore,
} from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const chunks: Chunk[] = [
	{
		id: "password",
		kind: "property",
		name: "Password",
		text: "Stored hashed, masked in logs.",
		refs: [],
	},
	{
		id: "slug",
		kind: "property",
		name: "Slug",
		text: "A readable part of a URL.",
		refs: [],
	},
];
const embedder = fakeEmbedder(); // for tests: give your model's in an application
const store = inMemoryVectorStore();
await store.claim({ embedder: embedder.name, dimensions: embedder.dimensions });
const vectors = await embedder.embed(chunks.map((chunk) => chunk.text));
await store.upsert(
	chunks.map(({ id }, at) => ({ id, vector: vectors[at] ?? [], metadata: {} })),
);
const retriever = hybridRetriever({ embedder, store, chunks });
const [hit] = await retriever.retrieve("keep a password out of the logs");
console.log(hit?.chunk.name); // Password
```

No model is in the package: `fakeEmbedder` shares words, not meaning, and is for tests. Without `embedder` and `store`, `hybridRetriever({ chunks })` ranks by words alone.

## Retrieval over entities

The formula `retrievable`, of `@afora/rag/domain`, indexes the rows of an entity, and `retrieverOf` finds those a caller may read for a query. See [Retrieval over entities](../../docs/rag.md#retrieval-over-entities).

## Chunks of a project

`chunksOf(app.describe())` gives a chunk per declaration, with the chunks it refers to and no default, example or environment value of the project; `chunksOfSpec(spec)` of `@afora/codegen/chunks` does the same from an `afora.json`. See [Chunks of a project](../../docs/rag.md#chunks-of-a-project).

## The index

`planIndex` says what changed since the last run and `applyIndex` embeds only that; [`afora rag index`](../../docs/cli.md#afora-rag-index) does both from the command line. See [The index](../../docs/rag.md#the-index).

## The ports

A store or an embedder of your own is checked with `vectorStoreContract` and `embedderContract`, from `@afora/rag/testing` (see [the kits](../../docs/rag.md#checking-your-own-store-or-embedder)).

| Port          | What it does                                                           |
| ------------- | ---------------------------------------------------------------------- |
| `Embedder`    | Turns texts into vectors, under a `name` and a number of `dimensions`. |
| `VectorStore` | Keeps vectors with their metadata, and the identity of their embedder. |
| `Reranker`    | Reorders or drops the hits of a query.                                 |
| `Retriever`   | Gives the chunks that answer a query.                                  |

What each one promises, what a filter means and what to do with retrieved text are in [docs/rag.md](../../docs/rag.md).
