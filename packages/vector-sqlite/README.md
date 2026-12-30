# @afora/vector-sqlite

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

A vector store on SQLite for [`@afora/rag`](https://github.com/afora-framework/core/tree/main/packages/rag#readme), with the [`sqlite-vec`](https://github.com/asg017/sqlite-vec) extension: for an application that keeps its vectors in a file, with no server to run. **Experimental:** the port it implements, `VectorStore`, is in `@afora/rag/experimental`, and both may change in any release.

```bash
bun add @afora/core @afora/rag @afora/vector-sqlite sqlite-vec
# or: npm install @afora/core @afora/rag @afora/vector-sqlite sqlite-vec
```

```ts
import { sqliteVectorStore } from "@afora/vector-sqlite";

const store = sqliteVectorStore({ path: "vectors.db" }); // `table` names another index in the file
await store.claim({ embedder: "my-model", dimensions: 3 });
await store.upsert([
	{ id: "password", vector: [1, 0, 0], metadata: { kind: "property" } },
]);
const [hit] = await store.search([1, 0, 0], {
	limit: 5,
	filter: { kind: "property" },
});
console.log(hit?.id); // password
store.close();
```

It passes `vectorStoreContract` of `@afora/rag/testing`. The file is made on the first call, in a folder that must exist, and is the store's own: it keeps the tables `<table>`, `<table>:tags` and `<table>:identity` there. `table` is in lower case letters, digits and `_`, so the side tables of one store are the table of no other; a table of that name that the store did not make is refused. Ids are kept as their UTF-16 code units, in a blob: any string is kept, in the order of the memory store.

## In an `afora.json`

The catalog of `@afora/vector-sqlite/std` (also the `"afora"` field of the package.json) names `sqliteVectorStore` as a service, with its options as JSON:

```json afora:services
"vectors": { "use": "sqliteVectorStore", "options": { "path": "vectors.db" } }
```

```bash
afora generate --services @afora/vector-sqlite/std
```

## What it promises

- **The search is exact.** The filter is applied inside it, and the cosine distance is computed for every row that passes, so it gives `limit` hits whenever that many rows pass. A filter means what it means in `inMemoryVectorStore`: equality on every key, and a list that contains the value.
- **`ids({ filter, after, limit })`** gives the ids that pass `filter` (every id without one) in the order of their ids, those after `after`, 1,000 at most: page through them by giving the last one back.
- **Vectors are kept as 32-bit floats** at length 1, so a score may differ from that of the memory store past the seventh digit.
- **Metadata is JSON.** A number that JSON does not keep (`NaN`, an infinity) is refused with `InvalidVectorStore`, and nothing of that `upsert` is written.
- **Several processes of one machine may share the file** (journal in WAL mode, each write in one transaction, up to five seconds of waiting for another writer, after which `VectorStoreUnavailable` says the file is busy). Opening a file that is ready and searching it take no lock of writing. Keep it on a local disk: WAL does not work over a network file system.
- **The calls hold the thread** while SQLite works, as both drivers are synchronous.

## How many rows

Time of one search for 10 hits, vectors of 384 numbers, median of 15, on an Apple M2 with other work running, from [`scripts/measure.mjs`](scripts/measure.mjs) on 2026-12-28:

| Rows    | File   | All rows pass (Node 22) | All rows pass (Bun 1.4.4) | 1% pass |
| ------- | ------ | ----------------------- | ------------------------- | ------- |
| 1,000   | < 1 MB | 1.7 ms                  | 0.9 ms                    | 0.1 ms  |
| 10,000  | 22 MB  | 12 ms                   | 9 ms                      | 0.2 ms  |
| 50,000  | 113 MB | 60 ms                   | 43 ms                     | 1.3 ms  |
| 100,000 | 225 MB | 87 ms                   | 109 ms                    | 3.5 ms  |

The time follows the rows that **pass** the filter, not the rows of the table. It is comfortable up to about 50,000 passing rows; past that, a search takes a tenth of a second or more, and a store with an approximate index is a better fit.

## Which SQLite loads `sqlite-vec`

The store uses `bun:sqlite` on Bun and `node:sqlite` on Node (22.13 or later, where it needs no flag).

Run on 2026-12-28 with `sqlite-vec` 0.1.9 and [`scripts/check-drivers.mjs`](scripts/check-drivers.mjs):

| Runtime and system        | Driver                                 | Result                                             |
| ------------------------- | -------------------------------------- | -------------------------------------------------- |
| Bun 1.4.4, macOS arm64    | `bun:sqlite`, the SQLite of the system | does not load: that build has no extension loading |
| Bun 1.4.4, macOS arm64    | `bun:sqlite` after `setCustomSQLite`   | loads (Homebrew SQLite 3.55.0)                     |
| Bun 1.4.4, macOS arm64    | `node:sqlite`                          | does not load                                      |
| Bun 1.4.4, macOS arm64    | `better-sqlite3` 13.2.0                | loads                                              |
| Bun 1.4.4, Linux arm64    | `bun:sqlite`                           | loads                                              |
| Bun 1.4.4, Linux arm64    | `node:sqlite`, `better-sqlite3` 13.2.0 | load                                               |
| Node 22.23.3, macOS arm64 | `node:sqlite` with `allowExtension`    | loads                                              |
| Node 22.23.3, macOS arm64 | `better-sqlite3` 13.2.0                | loads                                              |
| Node 22.13.0, Linux arm64 | `node:sqlite` with `allowExtension`    | loads                                              |
| Node 22.13.0, Linux arm64 | `better-sqlite3` 13.2.0                | the process ended with a segmentation fault        |

Not run: Windows, and macOS on x64. Linux x64 is what the CI of this repository runs the store on, with `bun:sqlite` and `node:sqlite`.

**The choice:** the SQLite that comes with the runtime, so the only native file to install is the extension. `better-sqlite3` is not used.

**Bun on macOS** takes one step of yours, before any database is open in the process, because it loads the SQLite of the system:

```ts
import { Database } from "bun:sqlite";

// brew install sqlite
Database.setCustomSQLite("/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib");
```

## What an install does

`sqlite-vec` is an optional peer dependency: you install it, and it is loaded when a store is first used. Read from its package (0.1.9): it declares no install script, and the extension arrives built, in one optional package per system (`sqlite-vec-darwin-arm64`, `sqlite-vec-linux-x64` and so on). This package declares no install script either.
