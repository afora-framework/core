# Changelog

## Unreleased

- `app.migrate` adds the column `trace` to a table of `Delivery` made before the key, with or without a `lock` (#670).
- `app.migrate({ mode: "check" })` reports a missing `trace` column, and `apply` goes on when another process added one first (#670).
- MySQL 8.0.21 and MariaDB 11.4.5, experimental: `dialect: "mysql"` in `drizzleTableOf`, `drizzleSequencesTable` and `drizzleCatalogOf`, and a `mysql2` pool as `db`. The dialect is in the one entry, as the provider is made synchronously: minified, the package goes from about 152 to 190 KB, and with its dependencies from 322 to 418 KB, for every dialect. See [MySQL and MariaDB](README.md#mysql-and-mariadb) (#681).
- On MySQL and MariaDB an operation outside a transaction is made again, up to 5 times, when the database ends it to break a deadlock (#681).
- On MySQL and MariaDB a write is refused where the column would store something else: a text that ends in a space in a `char` column, and a fraction in an integer column (#681).

## 27.2.0-beta.7 — 2026-12-28

- `where`, `orderBy` and `indexes` on one language of a localized field, `title.pt`, on SQLite and Postgres, as expression indexes (#677).

## 27.2.0-beta.6 — 2026-12-27

- `capabilities.many` is `false` on Cloudflare D1 and on Prisma over SQLite, which run no transaction, so a repository with a write over many rows is refused at declaration. It failed at the write before (#367).
- `drizzleTableOf` makes the column of an `encrypted` key a text, whatever it holds, and refuses one in an index (#197).
- `app.migrate` empties the columns `<column>_folded` and `<column>_words` of a key that is encrypted by now, when afora made them or they hold the text of the value of the row. Any other column with such a name is left, and named in `notes` when it may hold a copy. `migrations: "apply"` drops the search over it, also when no other key is searched.
- `app.migrate` refuses a table of `drizzleTableOf` whose column for a folded text or for words is there already and is no text that may be null.
- Full-text search, experimental: `capabilities.search` is `true`. `drizzleTableOf` takes an index with `search`, with the words of each key in `<column>_words`, a GIN index on Postgres and an FTS5 table with triggers on SQLite. The order comes from the words of each row alone. `createTables` and `app.migrate` make them, and `app.migrate` fills the rows stored before. A table with no such index is as it was. See [Full-text search](README.md#full-text-search) (#662).
- Postgres: an order by the `id`, which every cursor ends with, is sent without `NULLS FIRST` or `NULLS LAST`, so an index with an `orderBy`, or the primary key of a `Serial` id, serves a cursor with no sort ascending, and descending when the `id` is descending too. The rows and their order are the same (#500).
- Postgres: the index `drizzleTableOf` declares for an `orderBy` that is the `id` has no `NULLS FIRST`. `drizzle-kit generate` writes the change for an existing table, and `app.migrate` leaves the index as it is: see [An index with an `orderBy` on Postgres](README.md#an-index-with-an-orderby-on-postgres), which now says what such an index serves (#500).

## 27.2.0-beta.5 — 2026-12-25

- A cursor with a value of another type than its key, and a NUL in a value of a `where`, are refused by the repository and no longer reach the database. A value of a cursor that Postgres refuses is `InvalidRepositoryCursor` too, outside a transaction.
- `aggregate`: `capabilities.aggregates` is `true`. One statement counts and adds up by group, by period of a time zone and by currency, with exact sums, on Postgres and SQLite (#663).
- `patchMany`, `incrementMany` and `deleteMany`: `capabilities.many` is `true` for a database with transactions. The write is undone when more rows match than its limit (#664).
- Postgres: calls of `increment` with `create` that make the same row at once are all counted when the entity has another unique key too. Some were refused with `RepositoryUniqueViolation` before. Such a call sends an `UPDATE` first, which is all a counter that exists needs, then an `INSERT ... ON CONFLICT DO NOTHING`, then the upsert. On a table with a `DEFERRABLE` unique constraint, written by hand, Postgres refuses that insert: create the row before the `increment` (#691).
- `capabilities.operators` lists `gt`, `gte`, `lt` and `lte`: a range in a `where` is a comparison in SQL, on Postgres and SQLite. Texts compare by code point (`COLLATE "C"` on Postgres, `BINARY` on SQLite), whatever the collation of the column (#659).
- `or` and `not` in a `where` are an `OR` and a `NOT` in SQL, with the condition of a tenant beside the `OR` (#661).
- `startsWith` and `contains` in a `where`, regardless of case and accents, over a column `<column>_folded` that every write keeps. `drizzleTableOf` takes `text`, and an index with `startsWith`. `app.migrate` adds the columns and indexes a table lacks and fills the rows, through `fillText`, and a search is refused until no row lacks its folded text. A table without `text` is declared and written as before. For a table written by hand, the option `text` of `drizzleProvider` names the keys: a column is never written for its name alone. See [Text](README.md#text) (#660).
- An integer column of Postgres takes a fraction in a `where` by equality: no row has it, where the query failed before (#661).
- `drizzleTableOf` makes the index of a repository index with an empty `where` and an `orderBy` (#659).
- The provider has `ping()`, for readiness checks (#680).
- On a synchronous SQLite driver, a call of the provider inside its own transaction that waits for it throws `InvalidRepositoryDeclaration` once the transaction has done nothing for 5 seconds. It never ended before, nor did any other call.

## 27.2.0-beta.4 — 2026-12-22

- Postgres: a number out of the range of a `smallint`, `integer`, `bigint` or serial column, in a `where` or as the id of a read, an `update`, an `increment`, a `patch` or a `remove`, finds no row, and one in a cursor (`after`) has every row on one side. The query failed before.
- A repository whose `scope` key is a JSON column (an `OwnerId`) finds the rows of its tenant, on Postgres and SQLite.
- Synchronous SQLite: when a transaction ends, a nested one still open is rejected and rolled back, and the operations nobody waited for end first, as on the other drivers.
- `capabilities.groups` is `true`: an `include` reads the children of many parents in one query on SQLite and Postgres, with a window function for a `limit` per parent (#355).
- `patch`: `capabilities.patch` is `true`. One conditional `UPDATE ... RETURNING`, on SQLite and Postgres (#608).
- A transaction takes its connection at its first query on asynchronous drivers, and one without a query sends no `BEGIN`. A nested one makes its savepoint at its own first query. `transactions: "eager"` begins before anything runs, as before. Synchronous SQLite does not change (#604).
- An operation that the work of a transaction started and did not wait for now ends before the commit or the rollback. Once the connection of a transaction is lost, its next operations fail with the same error and send nothing (#604).
- A nested transaction that is still open when the one around it ends is rejected with "The transaction has ended", and rolls back before the commit or the rollback of that one, on asynchronous drivers (#604).
- `capabilities.locks` is `true` on Postgres, where a read with `lock: true` is `FOR UPDATE`, and on synchronous SQLite, where it is the plain read. It is `false` on asynchronous SQLite drivers and on those that run no transaction (`neon-http`, `xata-http`, `pg-proxy`, `durable-sqlite`, `prisma/pg`) (#606).
- A deadlock on Postgres is thrown as `RepositoryDeadlock` of `@afora/core` (#606).
- The backfill of `app.migrate` rewrites each row in a transaction that holds it (`FOR NO KEY UPDATE` on Postgres) and compares it with the row that was read, on Postgres and synchronous SQLite. On SQLite that transaction begins with `BEGIN IMMEDIATE`, so beside another process that writes the file it waits up to `busy_timeout`. An asynchronous SQLite driver, or one that runs no transaction, has no locks and rewrites as before: make the entity `versioned`, or stop the writes meanwhile ([what stays unseen](../../docs/schema-evolution.md#while-the-application-writes)).
- `migrate`, `createTables` and the journal work on `sqlite-proxy`, whose rows are arrays: a table that exists is found with its columns and indexes, and a plan is applied once.
- SQLite: a `numeric` column with `mode: "bigint"` is read with all its digits, and a read by id costs less.
- A query over a table that lacks a column says to add it first, also in `app.migrate({ mode: "check" })`, which on SQLite could report rows as up to date before 27.2.0-beta.3.
- An `increment` with `create` on an entity that expires works with a `casing`.

## 27.2.0-beta.3 — 2026-12-22

- Sequences (#353): `capabilities.sequences` is `true`, with consecutive numbers across connections, also when a transaction rolls back. The counters are in the table `afora_sequences`, which `drizzleSequencesTable(dialect)` gives and a database whose entities have a sequence needs; `migrations` creates it, and `drizzleCatalogOf` has codegen write it. See [Sequences](README.md#sequences).
- `drizzleProvider({ migrations, createTables: true })` creates the tables the database lacks when `app.migrate` runs, from the Drizzle tables the provider has: columns with their defaults, primary key, unique keys (composite within a scope), checks, foreign keys and indexes, on SQLite and Postgres (#555). It works on the first run, with no lock, and with `migrations: { file }` the same DDL goes to the file. A table that exists is never dropped or recreated, and without the option nothing changes. See [The first run of a project](README.md#the-first-run-of-a-project).

### Fixed

- A table that `createTables` creates gets the unique index of each unique key of the entity, also of those its Drizzle table does not declare, and so does a unique key added to a table that exists. The index is made in the transaction that creates the table, also when another entity needed it for a foreign key.
- A unique index is told by its table and columns: one of the same name, on another table or after the 63 bytes Postgres keeps, no longer hides it, and is never dropped in its place. Names already in a database are kept. A partial index, or one on an expression, does not stand for a unique key, and is never dropped.
- An added column with an `sql` default, or a value its column stores in another form, gets the same default as in a new table.
- A destructive removal keeps a column that another key uses. When no column is named as the key, it drops none and says so in the `notes` of the report, where it reported success alone.
- `migrate` refuses a table that lacks a column its plan does not add, as with no `lock` after an entity changed, and names the columns and the command that writes the lock. It reported success before, and changed nothing.
- On SQLite, a read over a table that lacks a column is an error, as on Postgres. SQLite gave the name of the column as its value.
- On Postgres, the journal is that of the current schema, also when a provider moves to another `search_path`.
- A table whose name is longer than the 63 bytes Postgres keeps is found again.

See [Schema evolution](README.md#schema-evolution).

## 27.2.0-beta.2 — 2026-12-21

- A read of a scoped repository compares the tenant byte for byte, also over a column that compares more loosely (`COLLATE NOCASE`, `citext` declared as text), so a row of another tenant is not read; a `uuid` tenant is compared by value, as before. The README says that `citext` is refused when the Drizzle table declares the column as `citext`.
- `remove` reads `expectedVersion`: a hard delete of a versioned entity with the version it expects removes the row only at that version, in the same statement, and throws `RepositoryConcurrencyConflict` otherwise (#371).

## 27.2.0-beta.1 — 2026-12-19

### Added

- Repositories with a `scope` (#352): `capabilities.scopes` is `true`. A unique key is unique within the tenant (`drizzleTableOf({ scope })` and `migrate` declare a composite unique index; the id stays global). `update`, `remove` and `increment` check the tenant in their own statement and throw `TenantMismatch`, and a tenant of another type than its column matches nothing. Without a `scope`, indexes and SQL are unchanged. See [Scoped repositories](README.md#scoped-repositories).

### Fixed

- On Postgres, the index that `drizzleTableOf` declares for an `indexes` entry with `orderBy` matches the order the provider asks for: `COLLATE "C"` on text columns, `ASC NULLS FIRST`, then `id`. A `findMany` it serves sorts only the rows tied on the key when descending, and nothing when ascending. SQLite is unchanged. An existing database keeps its index until you recreate it: see [An index with an `orderBy` on Postgres](README.md#an-index-with-an-orderby-on-postgres).

## 27.1.0-rc.4 — 2026-12-26

- Postgres: calls of `increment` with `create` that make the same row at once are all counted when the entity has another unique key too. A row that is there takes one statement, as before; for a new one, an insert is tried before the upsert. A table with a `DEFERRABLE` unique constraint takes no new row this way.

## 27.1.0-rc.3 — 2026-12-23

- Operations of a transaction wait for a transaction nested in it to end, and so do the others nested there, so a rollback undoes only what the nested one wrote. What the work of the nested one asks of the scope around it runs in the nested one.
- Synchronous SQLite: `BEGIN` waits for the operations running outside of the transaction, which so stay out of it.
- Synchronous SQLite: two providers over one client take turns together, so what one writes stays out of a transaction of the other. What the work of a transaction asks of the other provider runs in that transaction. `migrate` and the journal take turns as well, so an open transaction that is undone leaves what they wrote, and a journal undone with its transaction is made again.
- When a transaction ends, a nested one still open is rejected with "The transaction has ended" and rolled back, and the operations nobody waited for end first.
- Postgres: a transaction that a failed statement aborted rejects with the error of that statement, also with a driver that does not report it at the commit (`pg`).
- Postgres: a number out of the range of a `smallint`, `integer`, `bigint` or serial column, in a `where` or as the id of a read, an `update`, an `increment` or a `remove`, finds no row, and one in a cursor (`after`) has every row on one side. The query failed before.
- The backfill of `app.migrate` rewrites each row in a transaction that holds it (`FOR NO KEY UPDATE` on Postgres) and compares it with the row that was read, on Postgres and synchronous SQLite. On SQLite that transaction begins with `BEGIN IMMEDIATE`, so beside another process that writes the file it waits up to `busy_timeout`. An asynchronous SQLite driver, and one that runs no transaction (`neon-http`, `xata-http`, `pg-proxy`, `prisma/pg`, `durable-sqlite`), rewrites as before: make the entity `versioned`, or stop the writes meanwhile ([what stays unseen](../../docs/schema-evolution.md#while-the-application-writes)).
- Postgres: a text in a JSON column that is JSON by itself (`"7"`, `"1e3"`, `"true"`), such as an `OwnerId` or a `ctx.json`, is read as that text. It came back as the number, the boolean or nothing, except on Bun SQL.
- `migrate` follows the `casing` of the database for the columns of added, renamed and unique keys, as queries do. A database that an earlier version changed with a `casing` needs a repair by hand: see the [root CHANGELOG](../../CHANGELOG.md).
- A destructive run keeps a column that the Drizzle table uses, also under another key than the one removed, and a renamed key never takes it.
- An added column with an `sql` default, or a value its column stores in another form (a date, a boolean, JSON), gets that default. It got the JSON of the expression, or the value in another form. On SQLite, a default that is not constant (`CURRENT_TIMESTAMP`) is refused by the database when the table has rows.
- `migrations: "apply"` refuses a table that lacks a column its plan does not add, as with no `lock` after an entity changed, and names the columns. It reported success before, and changed nothing.
- On SQLite, a read over a table that lacks a column is an error, as on Postgres. SQLite gave the name of the column as its value. So `app.migrate({ mode: "check" })` fails until the columns are added, where it could report rows as up to date; on both databases the error says to add the column first.
- `migrate` and its journal work on `sqlite-proxy`, whose rows are arrays: a column the table has is not added again, and a plan is applied once. A destructive removal there dropped nothing: drop such a column with a migration of your own.
- An `increment` with `create` on an entity that expires works with a `casing`, and a unique violation the database finds names the key, not its column.
- A new unique key gets its index also when another table, or another column, has one of the same name, and a key that is no longer unique never drops the index of another. Names already in a database are kept.

## 27.1.0-rc.2 — 2026-12-22

A candidate of 27.1.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.1 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.6. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.6 — 2026-12-15

A candidate of 27.1.0, with no changes since 27.1.0-beta.5. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

- The package.json has an `"afora"` field with the `providers` the package exports (#318), which `afora check`, `afora generate` and `@afora/mcp` read in the packages a project depends on: no catalog flag is needed for it. A test keeps the field equal to the export. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.2 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.1.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.1 — 2026-12-09

### Added

- `drizzleTableOf(Entity, { dialect, name, indexes, overrides, schemaVersionColumn })` gives the Drizzle table of an entity, `sqliteTable` for `"sqlite"` or `pgTable` for `"postgres"`, from the same entity, so the blueprint is the one description of the data. A key is `NOT NULL` unless it is optional, a unique key is `.unique()`, and each index of the repository is an index on its `where` keys, then its `orderBy` key. `overrides` gives a key the SQL name or the column of an existing database. A key whose value is not JSON, and an override or an index naming a key the entity lacks, throw `InvalidRepositoryDeclaration`. Types: `DrizzleTableOf`, `DrizzleTableOptions`, `DrizzleTableIndex`, `DrizzleColumnOverride` and `DrizzleDialect`. See [Tables from entities](README.md#tables-from-entities) (#157).
- `drizzleCatalogOf({ dialect })` is the provider entry of `afora-codegen --providers` with the tables generated from the spec: `schema.ts` for one dialect, given to the provider as its `tables`, or `schema.sqlite.ts` and `schema.pg.ts` for both. See [Codegen and extraction](README.md#codegen-and-extraction) (#157).
- With `migrations: "apply"` the provider has a `journal`: `app.migrate` records each plan it applied in a table of its own, `afora_migrations` (created with `CREATE TABLE IF NOT EXISTS` on first use, the same on SQLite and Postgres), and a later run, in this process or another over the same database, skips a plan that is still the last applied to its entity (`alreadyApplied: true`). Leave the table out of your drizzle-kit schema. With `{ file }` there is no journal: drizzle-kit keeps the history. See [Schema evolution](README.md#schema-evolution) and the [root CHANGELOG](../../CHANGELOG.md) (#157).

### Security

- A query refused by the database for a reason other than a unique key (a `CHECK`, `NOT NULL` or foreign key constraint, a type or length, a closed connection), in a read, a write, a transaction, a migration or the journal, throws an `UnexpectedError` of the repository layer that keeps only the database's own message, cut before the first value it quotes, and the `code`, `constraint`, `table` and `column` the driver names (a failed migration also names its DDL statement): never the SQL, the bound parameters or the Postgres `detail`, which can hold the values of a row, sensitive ones included. Unique violations are still `RepositoryUniqueViolation`. See [Driver errors](README.md#driver-errors) and the [root CHANGELOG](../../CHANGELOG.md). (SEC-57)

### Fixed

- A transaction of a synchronous SQLite driver that cannot begin no longer holds the operations that come after it.

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

### Security

- **Breaking.** A missing value (`undefined` or `null`) in `where` matches no row, also inside `in`, instead of being read as `IS NULL`. See the [root CHANGELOG](../../CHANGELOG.md). (SEC-46)

## 27.0.0-rc.5 — 2026-11-24

A candidate of 27.0.0, with no changes since 27.0.0-rc.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.4 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.3 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.2. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.2 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, with the API of 0.0.13; it needs `@afora/core >=27.0.0-rc.1`. See the [root CHANGELOG](../../CHANGELOG.md).

## 0.0.13 — 2026-11-16

### Ids the database assigns (#122)

- `capabilities.generatedIds` is true: an entity declared with `Serial` is inserted without its `id`, and `INSERT ... RETURNING id` gives back the one an auto-increment, `serial` or identity column assigned (a `bigint` as a number), which `create` sets on the entity. `insert` gives `{ id }` then, nothing otherwise. A `bigint` id above `Number.MAX_SAFE_INTEGER` is given back as text, which the entity refuses, instead of a rounded number.
- `update` (and so soft deletion and `restore`) no longer sets the `id` column, which never changes: a Postgres identity column `GENERATED ALWAYS` refuses it.

### Schema evolution (#28, phase 4)

- `migrations?: "apply" | { file }`, opt-in: with it the provider has `migrate(context, plan)`, which turns the structural changes of a `SchemaPlan` into DDL for SQLite and Postgres from the Drizzle table (`ADD COLUMN` of an added key, nullable unless its column is `notNull` with a plain default; `RENAME COLUMN` of a renamed one; `DROP COLUMN` of a removed one only when `plan.destructive`; a unique index of a new unique key; the schema version column) against the columns the table has, so it can run again. `"apply"` runs it in a transaction; `{ file }` writes a drizzle-kit compatible SQL migration file instead. Without the option there is no `migrate`, as before.
- With `{ file }`, `migrate` returns `{ deferred: true }` when it wrote statements, so `app.migrate` skips the backfill until the file is applied and `app.migrate` runs again; with `"apply"`, or nothing to write, it returns nothing. A plan for an entity the current run has seen already starts the file over, so a second `app.migrate` in the same process no longer adds to the first run's file.
- A renamed key whose column has another SQL name (`fullName` stored in `full_name`) is renamed from the column named as the old key or as its snake_case; with neither, `"apply"` throws `InvalidRepositoryDeclaration` instead of skipping the rename, and a file adds the new column with a comment.
- A removed unique key on Postgres also drops the constraint drizzle-kit creates for `.unique()` (`DROP CONSTRAINT IF EXISTS`, then `DROP INDEX IF EXISTS`).
- The `$v` key of an entity with `schemaVersion` (`context.schema.key`) is mapped to a `schema_version` column (`schemaVersionColumn` to name another) when the table has one, so rows round-trip it.

### Optimistic concurrency and atomic increment (#44, #34)

- `capabilities.versioning`: `update(context, data, { expectedVersion })` writes with `WHERE id = ? AND version = ?` and throws `RepositoryConcurrencyConflict` when no row matched while the id exists, so versioned entities of `@afora/core` work over it (a `version` column).
- `capabilities.atomic`: `increment(context, id, deltas, { set?, create? })` adds with `SET x = coalesce(x, 0) + ?` in one statement, and with `create` upserts with `INSERT ... ON CONFLICT (id) DO UPDATE`, on SQLite and Postgres. Soft-deleted rows are left alone.
- Needs the `@afora/core` that has versioned entities and `increment` for those actions; older versions are unaffected.

### Added

- Records that expire (#35): `capabilities.expiry`. For an entity declared with `expires`, reads add `"<key>" IS NULL OR "<key>" > now` unless `withExpired`, on a text (ISO 8601) or timestamp column; unique keys still count expired rows. Needs the `@afora/core` that has records that expire; older versions are unaffected.

## 0.0.1 — unreleased (draft: dated when it is published)

### Added

- First version. `drizzleProvider({ db, tables })`, an `IRepositoryProvider` v2 over Drizzle ORM (`drizzle-orm` `^0.45.4`) for SQLite (any driver) and Postgres (any driver): equality and `in` filters, `orderBy` (missing values first when ascending, last when descending; strings by code point), `limit` / `offset`, `withDeleted`, `count` without pagination, unique violations (`context.unique` checked before every write, and the database's own unique errors translated), `RepositoryEntityNotFound`, transactions (`db.transaction` with savepoints, or `BEGIN` / `SAVEPOINT` on synchronous SQLite drivers).
- `providers`, the `@afora/codegen` catalog entry `{ name: "drizzle", module: "@afora/drizzle", export: "drizzleProvider" }`.
- Reads by cursor: `capabilities.keyset`, so `findCursor` of a repository works over it. `after` becomes a keyset condition with the comparisons of `orderBy` (strings by code point, missing values first when ascending and last when descending), not an `OFFSET`. Needs `@afora/core` 0.0.6 or later for the action; older versions are unaffected.
- A table is found by the declared name of the entity (`entityOf(blueprint, { name: "User" })`, `@afora/core` 0.0.6 or later) before the name of its class, so `tables: { User: users }` keeps working when a bundler renames the class.
- Verified by `providerContract` on `bun:sqlite` and on PGlite, and by `repositoryOf` tests (relations, soft deletion, `findPage`, a `commandOf` with `transaction: true`).
