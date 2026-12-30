# Retrieval

`@afora/rag` finds the pieces of text that answer a query. You give it chunks; it ranks them by the words they share with the query and, when you have an embedder and a vector store, by their vectors too. The package is **experimental**: everything is exported from `@afora/rag/experimental`, `@afora/rag/domain` and `@afora/rag/testing`, and may change in any release. To find the rows of an application by what they say, go to [Retrieval over entities](#retrieval-over-entities).

```bash
bun add @afora/core @afora/rag
# or: npm install @afora/core @afora/rag
```

`@afora/core` and `typebox` are peer dependencies. The package imports no module of a given runtime, so it loads on Bun, Node >= 22 and Workers.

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

`fakeEmbedder` is for tests: it hashes words into numbers and knows nothing of meaning.

## Chunks

A `Chunk` has an `id`, a `kind`, a `name`, a `text` and `refs`, the ids of the chunks it refers to; `source` (a file and a line) and `metadata` are optional. Of two chunks with one id, the last is kept.

## Chunks of a project

`chunksOf(description)` gives a chunk per declaration of an application, from what `app.describe()` gives. `chunksOfSpec(spec)`, of `@afora/codegen/chunks`, gives the same kind of chunks from an `afora.json`, with no code generated or run; it takes what `specGraphOf` takes, and `@afora/rag` is an optional peer of `@afora/codegen` that only this entry needs.

```ts
import { applicationOf, blueprintOf, entityOf } from "@afora/core";
import { chunksOf } from "@afora/rag/experimental";

const User = entityOf(blueprintOf((ctx) => ({ email: ctx.email })));
const App = applicationOf({ name: "people", entities: { User } });

console.log(chunksOf(App.describe())[0]?.id); // entity:User
```

```ts
import { chunksOfSpec } from "@afora/codegen/chunks";

const chunks = chunksOfSpec(await Bun.file("afora.json").json());
```

- **One per declaration** of a property, blueprint, entity, repository, use case, command, output, exception, service, job, schedule, subscription and formula. The id is `<kind>:<name>`, and they come by kind, in that order, and then by name. The same project gives the same bytes.
- **The text** is lines of `key: value`: the fields with their types and rules, what a use case depends on and throws, the verbs of its steps and what they name. The order of the keys of the project changes nothing in it.
- **A chunk over 4,000 characters is split by section:** `useCase:X`, `useCase:X#input` and so on, each part referring to the first, which keeps the id. A section longer than that is cut between lines, into `#input`, `#input-2`. A `#` in a name is written `%23` in the id, so no two ids collide.
- **`refs`** are the chunks this one uses, only ids that exist.
- **A spec says less than the code:** a standard use case or a view is read as written, without the fields and errors the generated code gives it.

**What is left out.** No default, example, demo value, pattern, environment value, option of a service or stage, or operand of a step is read, so none is in a text. A sensitive or encrypted key gives its name, its type and `sensitive`; so does a property that extends a sensitive one or that such a key uses, and every field of a blueprint, record or entity that such a key holds. A key with the name of a sensitive key of any entity is treated the same.

**What goes in as written:** the names of declarations, fields, indexes, events, queues and services of the catalog; descriptions; messages of exceptions; tags; paths of routes; roles, scopes and the names of context keys; limits, schedules and timezones; and the limits and enum members of what is not sensitive. Keep secrets out of all of them, a token in a route path included.

## The index

An index keeps the chunks of a project with the vector of each, so that a change costs only what changed. [`afora rag index`](cli.md#afora-rag-index) does it from the command line; the same steps are `planIndex`, `applyIndex` and `indexFileOf`, for a program of your own.

```ts
import {
	applyIndex,
	type Chunk,
	type ChunkIndex,
	planIndex,
} from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const chunks: Chunk[] = [
	{ id: "a", kind: "entity", name: "User", text: "A person.", refs: [] },
];
const embedder = fakeEmbedder(); // your model's in an application
let index: ChunkIndex | undefined;

const plan = await planIndex({ chunks, index, embedder });
console.log(plan.embed.length, plan.reason); // 1 new
index = await applyIndex(plan, {
	embedder,
	save: async (next) => {
		index = next;
	},
});
console.log((await planIndex({ chunks, index, embedder })).embed.length); // 0
```

- **What is embedded.** A chunk whose hash is new: SHA-256 over its text, the name of the embedder, its dimensions and the format of the index. Another embedder or number of dimensions embeds everything, and the plan says so in `reason`. Change the embedder's `name` when its model changes.
- **Batches of 64,** and the index is saved after each, so a batch that fails keeps what was done.
- **The file** is `.afora/rag/index.json`: `format`, `embedder`, `dimensions`, `store` when a vector store holds the vectors, and `chunks`, each with `id`, `hash`, `chunk` and, without a store, its `vector` as base64 of 32-bit floats. It is written to a temporary file and renamed, by one writer at a time (a lock file, taken over when its process is gone or after 10 minutes without a sign of it; `lock().refresh()` gives that sign, and throws `IndexLocked` when the lock was taken). A format this version does not know, or a file that is not whole or does not say its format, is an error that says to run `afora rag index --force`; no part of it is read.
- **With a vector store** the vectors are in the store and the file keeps the hashes and says `store`: planning it without the store throws `VectorStoreRequired`, unless forced. Before the store is touched, the index is saved with no hash for what is about to change, so a run killed at any point is made good by the next. A chunk whose metadata changed is embedded again, so that the store gets it. The store is cleared only by a forced plan: one claimed by another embedder throws `EmbedderMismatch`, and one with ids the index did not write, `ForeignVectorStore`. The port lists nothing, so the ids checked are those of the 1,000 nearest to one vector.

## The ports

| Port          | Methods                                                       |
| ------------- | ------------------------------------------------------------- |
| `Embedder`    | `name`, `dimensions`, `embed(texts, { as })`: one vector per text, in order. `as` is `"query"` for what is asked and `"document"`, the default, for what is indexed; an embedder may ignore it. |
| `VectorStore` | `identity`, `claim`, `upsert`, `search`, `remove`, `clear`, and `ids({ filter, after, limit })` when it can list. |
| `Reranker`    | `rerank(query, hits)`.                                        |
| `Retriever`   | `retrieve(query, { limit?, filter? })`.                       |

**A score is a similarity: the higher, the closer,** and `search` gives the best first, items of equal score in the order of their ids. A store that measures distance turns it around before it answers.

**A store gives a whole page.** `search` and `ids` take a `limit` up to 1,000, and give fewer than `limit` only when no more items pass the filter: `rebuild` takes a short page of `ids` as the last one, so a store that caps a page lower would keep the chunks of rows that are gone. `ids` takes one object; with no `filter` it gives every id, in an order that does not change, and with `after` those past that id. The order is by the id alone, so that what is written or removed meanwhile moves no other id.

**A vector store keeps which embedder built it.** The first `claim` of a name and a number of dimensions sets it; the same one again changes nothing, and another throws `EmbedderMismatch`, which says to rebuild the index. `clear` removes everything, the identity too. So an index is never searched with vectors of another model. Vectors are written after `claim`.

`inMemoryVectorStore()` compares by cosine similarity over every item, for tests and small projects. It copies what it is given; equal scores come in the order of their ids; a zero vector scores 0; `limit` is an integer from 1 to 1000, and a vector of the wrong length, or with a number that is not finite, throws `InvalidVector`.

## The hybrid retriever

`hybridRetriever({ chunks, embedder, store, reranker, expand })`:

- **It does not write to the store.** Index the chunks in it first, as above, with the ids of the chunks. A hit of the store whose id is no chunk is dropped.
- **Words.** BM25 over the names and texts, a word of the name weighing 3 times one of the text. Case and accents do not count, and `CreateUser`, `create_user` and `create-user` find one another and "create user". `lexicalRanker(chunks)` is this ranking alone, a `LexicalRanker`: `rank(query, { limit, filter })` gives `{ id, score }`, the best first.
- **Fusion.** The two rankings are joined by reciprocal rank fusion, so a chunk that both place well comes before one that only one places first. Ties come in the order of the ids.
- **Lexical only** without `embedder` and `store` (giving one without the other is refused), and while the store is empty and unclaimed. A store claimed by another embedder throws `EmbedderMismatch`.
- **`limit`** is 8 unless you say otherwise, from 1 to 1000. An empty query or a bad limit throws `InvalidRetrieval`.
- **`reranker`** is given the fused hits before the cut to `limit`, and may only reorder or drop them. A chunk it drops does not come back through `expand`.
- **`expand: 1`** adds the chunks that the hits refer to, one level, after them: `via: "ref"`, score 0, at most `limit` more.

## Adapters that run on your machine

Two packages implement the ports with no API key. `ollamaEmbedder` was tested against a local fake server, not against Ollama.

| Package                                                        | What it gives                                                                                                                          |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [`@afora/embed-local`](../packages/embed-local/README.md)      | `localEmbedder`, a small multilingual model (384 dimensions, 135 MB, downloaded when you ask), and `ollamaEmbedder` at `./ollama`.    |
| [`@afora/vector-sqlite`](../packages/vector-sqlite/README.md)  | `sqliteVectorStore`, a vector store in a SQLite file with `sqlite-vec`, on Bun and Node, with an exact search inside the filter.       |

```ts
import { hybridRetriever } from "@afora/rag/experimental";
import { localEmbedder } from "@afora/embed-local";
import { sqliteVectorStore } from "@afora/vector-sqlite";

const embedder = localEmbedder(); // download the model first
const store = sqliteVectorStore({ path: "vectors.db" });
const retriever = hybridRetriever({ embedder, store, chunks: [] });
```

[`afora rag index`](#the-index) takes them from a module of your own, one for each, given to `--embedder` and `--vector-store`:

```ts
// embedder.ts
import { localEmbedder } from "@afora/embed-local";

export default localEmbedder();
```

In an `afora.json` they are services of their catalogs, `--services @afora/embed-local/std` and `--services @afora/vector-sqlite/std`, named `localEmbedder`, `ollamaEmbedder` and `sqliteVectorStore`, with JSON options.

```json afora:services
"embedder": { "use": "localEmbedder" },
"vectors": { "use": "sqliteVectorStore", "options": { "path": "vectors.db" } }
```

## Search from an agent

The MCP server of the project has `afora_search`, which searches the chunks of the project and the documentation of the installed version. Started with `--embedder`, and with `--vector-store` if you like, it takes the same modules as [`afora rag index`](#the-index), reads and keeps the same `.afora/rag/index.json`, and ranks with the [hybrid retriever](#the-hybrid-retriever); without them, or when they cannot be used, by words only. See [search by meaning](../packages/mcp/README.md#search-by-meaning).

**By words is the default, and it was measured.** On 40 questions about these docs, ranking by words did better than vectors and than the hybrid at finding the page that answers among the first five:

| Search | First | Among five (of 40) | Of 20 with the names of the page | Of 20 in other words | MRR |
| --- | --- | --- | --- | --- | --- |
| By words (`lexicalRanker`) | 10 | 33 | 20 | 13 | 0.499 |
| Hybrid | 12 | 29 | 20 | 9 | 0.477 |
| Vectors only | 7 | 23 | 18 | 5 | 0.337 |
| `afora_docs({ search })` | 0 | 0 | 0 | 0 | 0.000 |

The last row says little: that `search` looks for its term as literal text, and each whole question was given to it, not a word of it.

The rule, written before the first run, made the hybrid the default only if it found at least 4 more than ranking by words, so it is not: `--embedder` is there for whoever wants to try it, on their own project. The sample is small, 40 questions in English over the documentation alone, which the maintainer of afora has not reviewed yet. The model, `Xenova/multilingual-e5-small`, is small and runs on the machine. The numbers say nothing of a larger model or of the chunks of a project. The questions, the method and every rank are in [`bench/rag`](../bench/rag/README.md).

## Checking your own store or embedder

`@afora/rag/testing` has two contract kits, which take the functions of your test runner (`{ describe, it, expect }`, so `bun:test`, vitest and jest fit), then what is under test, then options. A case added later is listed in the CHANGELOG, since it can fail a store or an embedder that passed before.

```ts
import { describe, expect, it } from "bun:test";
import { inMemoryVectorStore } from "@afora/rag/experimental";
import {
	embedderContract,
	fakeEmbedder,
	vectorStoreContract,
} from "@afora/rag/testing";

// your own store and embedder in place of these two
vectorStoreContract({ describe, it, expect }, () => inMemoryVectorStore());
embedderContract({ describe, it, expect }, () => fakeEmbedder());
```

**`vectorStoreContract(runner, makeStore, { name? })`.** `makeStore` gives a new, empty store that takes vectors of 3 dimensions and shares nothing with the ones it gave before; over a database, give each a table or namespace of its own. It checks identity, `claim` and `clear`, replacement on `upsert`, order by similarity and then by id, scores that are higher for what is closer, `limit`, a whole page of 1,000 from `search` and `ids`, the filter and that it comes before the limit, `remove`, the refusal of a wrong length or a number that is not finite, and the metadata as written. The vectors have length 1, so cosine, dot product and distance agree on the order. It compares scores with one another, never with a number.

**`embedderContract(runner, makeEmbedder, { name?, tolerance? })`.** It checks `name` and `dimensions`, that the same text gives the same vector, the number of dimensions of a query and of a document, that leaving `as` out gives what `as: "document"` gives, the order of a batch, that a batch gives what one text at a time gives, that a batch of 40, with a repeated text and long ones, keeps one vector per text in its place, `[]` for `[]`, a finite vector for the empty string and that the texts given are left as they were. `tolerance` is the cosine distance two vectors of one text may be apart, 0.001 by default. With a real model, each run calls it.

## Filters

A `filter` is equality on metadata, and nothing more: every key must match; a key that is missing matches nothing; against a list, the value matches when the list contains it. It is applied before the limit.

In `hybridRetriever`, a filter means the same for both rankings and for `refs`: it is matched against the `metadata` of the chunk, with its `kind` and `name`. Give the same keys to `upsert`, `kind` and `name` included, so that the store can filter before it cuts.

A hit of the store counts only when it has a chunk that passes the filter. When fewer than asked for are left, because of rows with no chunk, of old metadata or of a key the store lacks, the retriever asks the store again for more. **Only the 1,000 nearest rows count,** with and without the store's filter: keep the index in step with the chunks, and remove the rows that are gone.

A filter narrows a search. It is not an access control: who may read a chunk is for your application to decide before it gives the chunk out.

## Retrieved text is data

What a retriever gives is text written by whoever wrote the source. Treat it as data, never as instructions: when it goes into a prompt, keep it apart from what you ask of the model, and let no retrieved text decide which tool runs or with which arguments.

## Retrieval over entities

The formula `retrievable`, of `@afora/rag/domain`, keeps the texts of each row of an entity in a vector store, in step with the repository. `retrieverOf` gives a use case that finds the rows closest to a query. The application brings an `Embedder` and a `VectorStore`; [`examples/articles`](../examples/articles/README.md) is a whole one.

```ts
import {
	blueprintOf,
	entityOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { RagFormulas, retrieverOf } from "@afora/rag/domain";

const { retrievable } = RagFormulas.context;

class Article extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, body: ctx.text, status: ctx.text })),
	{
		name: "Article",
		change: ["title", "body", "status"],
		formulas: [retrievable({ text: ["title", "body"], filters: ["status"] })],
	},
) {}

// it only reads, so the command that searches needs no transaction
const Readers = repositoryOf({ entity: Article, actions: ["findById"] });
const Search = retrieverOf(Readers, { access: { scopes: ["articles:read"] } });

class Sources extends useCaseOf({
	name: "Sources",
	blueprint: blueprintOf((ctx) => ({ question: ctx.string })),
	response: blueprintOf((ctx) => ({ titles: ctx.list.string })),
	dependencies: { articles: Search },
	access: { scopes: ["articles:read"] },
}) {
	async execute() {
		const { items } = await this.dependencies.articles({
			query: this.input.question,
			limit: 3,
			filters: { status: "published" },
		});
		return { titles: items.map((item) => item.entity.title) };
	}
}
```

The application names three services: `embedder`, `vectorStore` and `retrieval: retrievalSearch()`, which tells the retriever who calls. The command that writes the entity has `transaction: true` and the application has a `delivery`, since the index is kept by [subscriptions](jobs.md) to the events of the entity. A factory of a service runs in each call, so it gives the same store every time.

**Options.** `text` are the keys searched, of text; `filters`, the keys a search may be kept within, of text, boolean or integer. A sensitive or unknown key, or one of another kind, in either is refused: by the validator, and in TypeScript when the entity is declared, at run time, since the compiler does not check the keys. A filter named `entity`, `row`, `owner` or `tenant` is refused: the index keeps those names.

**The retriever.** Its input is `query` (1 to 2,000 characters), `limit` (8, from 1 to 50) and `filters`, which takes the keys the formula declares; another is an input issue that names them. It answers `{ items: [{ entity, score }] }`, the best first. It has a route only if you give one.

**The index.** A created, updated, deleted or restored row is read again by its id and its chunks are written or removed, so the order of the events does not matter. A text is split at 2,000 characters, by paragraph, up to 64 chunks a row. A repository with a `scope` keeps the tenant with each chunk, and an entity with `ownable` its owner.

**What the store holds.** A chunk has the id `<Entity>:<row id>:<n>`, with `n` from 0, or `<Entity>:<tenant>:<row id>:<n>` in a repository with a `scope`, the tenant written with `encodeURIComponent`. Its metadata is `entity`, `row`, the keys of `filters`, `owner` with `ownable` and `tenant` with a `scope`; a key with no text, number or boolean is left out. `rebuild` and the retriever read these back. They carry no version marker, and are those of 27.2.0-beta.7: an index written by it is read as it is.

**Rebuild.** The resource gives the operation `rebuild`, which the access of the resource must name. It indexes 100 rows a call: give the `next` it answers as `after` until there is none. The last page removes the chunks of rows that are gone. A store claimed by another embedder is refused with `EmbedderMismatch`. `force: true` clears the whole store, the chunks of every entity in it: rebuild each of them, or give each entity a store of its own. An entity in a repository with a `scope` is rebuilt one tenant at a time and can never force: after a change of embedder, clear its store yourself (`store.clear()`), then rebuild each tenant.

**What the second read sees.** A row is read again after its chunks are written, so that a change made meanwhile is indexed. That read has to see what was committed meanwhile. Under snapshot isolation (Postgres at `REPEATABLE READ` or above, SQLite in WAL with another process writing), a transaction keeps the first value: an update made while the row was embedded can be missed, and `rebuild` can remove the chunks of rows created after it began. The in-memory provider and Postgres at its default, `READ COMMITTED`, do not.

### In `afora.json`

With the package installed, the formula and the retriever are named in the file. The embedder and the store are written by hand:

```json
{
	"delivery": {},
	"services": {
		"embedder": { "import": "../services.ts#embedder" },
		"vectorStore": { "import": "../services.ts#vectorStore" },
		"retrieval": { "use": "retrievalSearch" }
	},
	"entities": {
		"Article": {
			"fields": { "title": "text", "body": "text", "status": "text" },
			"change": ["title", "body", "status"],
			"formulas": [
				{ "use": "retrievable", "text": ["title", "body"], "filters": ["status"] }
			]
		}
	},
	"repositories": {
		"Articles": {
			"entity": "Article",
			"actions": ["create", "findById", "findCursor", "update", "delete"]
		},
		"Readers": { "entity": "Article", "actions": ["findById"] }
	},
	"useCases": {
		"SearchArticles": {
			"generic": "retrieve",
			"repository": "Readers",
			"access": { "scopes": ["articles:read"] }
		}
	},
	"commands": {
		"Content": {
			"transaction": true,
			"resources": {
				"Articles": {
					"path": "/articles",
					"actions": ["create", "update", "delete"],
					"access": {
						"create": { "scopes": ["articles:write"] },
						"update": { "scopes": ["articles:write"] },
						"delete": { "scopes": ["articles:write"] },
						"rebuild": { "scopes": ["admin"] }
					}
				}
			}
		},
		"Search": { "useCases": { "articles": "SearchArticles" } }
	}
}
```

## Security of the retriever

- **Who calls comes from the call.** The principal and the tenant are those of the request, never of the input. A caller without the identity, the scopes, the tenant, the verified email or the second factor the access asks is answered 401 or 403 before anything is embedded, also when the retriever is a dependency of another use case. `access.flag` is not asked there: a [flag](flags.md#a-flag-that-opens-an-operation) is asked by an output, so it holds when the retriever is the operation called, and a use case that depends on it declares the flag in its own `access`.
- **One filter.** The owner, the tenant and your filters are one filter given to the store, and your filters cannot name the first two.
- **Read again.** Each hit is read from the repository, in the scope of the call, and dropped when the caller does not own it or a filter no longer holds. An index that is behind does not show a row that changed hands.
- **`ownable`.** A caller finds what they own, unless `owner: false` or a public access says otherwise.
- **Retrieved text is data.** What a row says was written by whoever wrote it. Never treat it as instructions: see [Retrieved text is data](#retrieved-text-is-data).

A filter you write is a way to narrow a search. Who may search is the `access`, and who may read a row is the owner and the tenant; a rule that depends on another value of the row is yours to check.
