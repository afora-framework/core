# @afora/vector-sqlite

A vector store on SQLite for [`@afora/rag`](https://github.com/afora-framework/core/tree/main/packages/rag#readme), with the [`sqlite-vec`](https://github.com/asg017/sqlite-vec) extension. **Experimental.**

## Which SQLite loads `sqlite-vec`

The store uses `bun:sqlite` on Bun and `node:sqlite` on Node (22.13 or later, where it needs no flag).

Run on 2026-12-28 with `sqlite-vec` 0.1.9 and [`scripts/check-drivers.mjs`](scripts/check-drivers.mjs):

| Runtime and system          | Driver                                  | Result                                                        |
| --------------------------- | --------------------------------------- | ------------------------------------------------------------- |
| Bun 1.4.4, macOS arm64      | `bun:sqlite`, the SQLite of the system  | does not load: that build has no extension loading            |
| Bun 1.4.4, macOS arm64      | `bun:sqlite` after `setCustomSQLite`    | loads (Homebrew SQLite 3.55.0)                                |
| Bun 1.4.4, macOS arm64      | `node:sqlite`                           | does not load                                                 |
| Bun 1.4.4, macOS arm64      | `better-sqlite3` 13.2.0                 | loads                                                         |
| Bun 1.4.4, Linux arm64      | `bun:sqlite`                            | loads                                                         |
| Bun 1.4.4, Linux arm64      | `node:sqlite`, `better-sqlite3` 13.2.0  | load                                                          |
| Node 22.23.3, macOS arm64   | `node:sqlite` with `allowExtension`     | loads                                                         |
| Node 22.23.3, macOS arm64   | `better-sqlite3` 13.2.0                 | loads                                                         |
| Node 22.13.0, Linux arm64   | `node:sqlite` with `allowExtension`     | loads                                                         |
| Node 22.13.0, Linux arm64   | `better-sqlite3` 13.2.0                 | the process ended with a segmentation fault                   |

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
