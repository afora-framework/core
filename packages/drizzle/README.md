# @afora/drizzle

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

A repository provider for [`@afora/core`](../../README.md) on [Drizzle ORM](https://orm.drizzle.team). It implements the provider v2 contract (queries with `where` equality and `in`, `orderBy`, `limit` / `offset`, `withDeleted`, `count`, unique keys, transactions) and passes the `providerContract` kit of `@afora/core/testing` on SQLite (`bun:sqlite`), Postgres (PGlite), MySQL 8.4 and MariaDB 11.8. The contract and the kit are described in [docs/repositories.md](../../docs/repositories.md) and [Testing a provider](../../docs/repositories.md#testing-a-provider).

```bash
bun add @afora/core typebox drizzle-orm @afora/drizzle
# or: npm install @afora/core typebox drizzle-orm @afora/drizzle
```

`@afora/core` and `drizzle-orm` (`^0.45.4`) are peer dependencies. SQLite and Postgres databases are supported, with any Drizzle driver. [MySQL and MariaDB](#mysql-and-mariadb) are supported too, experimental, through `drizzle-orm/mysql2` over a pool.

## Example

`user.ts`, the entity:

<!-- docs:code file: user.ts -->
```ts
import { blueprintOf, entityOf } from "@afora/core";

export class User extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		email: ctx.email,
		age: ctx.optionalOf(ctx.integer),
		address: ctx.optionalOf(blueprintOf((c) => ({ city: c.string }))),
	})),
	{ name: "User", unique: ["email"] },
) {}
```

`schema.ts`, its table, derived from it (drizzle-kit reads this file as any other schema):

<!-- docs:code file: schema.ts -->
```ts
import { drizzleTableOf } from "@afora/drizzle";
import { User } from "./user";

export const users = drizzleTableOf(User, {
	dialect: "sqlite",
	name: "users",
	indexes: { byAge: { where: ["age"], orderBy: "name" } },
});
export const tables = { User: users };
```

`db.ts`:

<!-- docs:code file: db.ts -->
```ts
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";

export const db = drizzle(new Database("app.db"));
```

`app.ts`:

<!-- docs:code file: app.ts -->
```ts
import { applicationOf, repositoryOf } from "@afora/core";
import { drizzleProvider } from "@afora/drizzle";
import { db } from "./db";
import { tables } from "./schema";
import { User } from "./user";

const provider = drizzleProvider({ db, tables });
export const Users = repositoryOf({
	entity: User,
	provider,
	deletion: "soft",
	indexes: { byAge: { where: ["age"], orderBy: "name" } },
	actions: [
		"create",
		"findById",
		"findByEmail",
		"findMany",
		"findPage",
		"update",
		"delete",
	],
});

export const App = applicationOf({
	name: "app",
	provider,
	entities: { User },
	repositories: { Users },
});

// Once the application binds it, the repository is reached through it.
const users = App.repositories.Users;
await users.create(
	new User({ name: "Ana", email: "ana@example.com", age: 30 }),
);
await users.findPage({
	where: { age: { in: [30, 31] } },
	orderBy: [{ key: "name" }],
	limit: 20,
});
```

`findCursor` works too: the provider reads by cursor (`capabilities.keyset`), turning the position into a keyset condition (`WHERE (name, id) > (...)`, written out with the null order and collation of `orderBy`) instead of an `OFFSET`, so a deep page costs the same as the first when the order keys are indexed. A value of a cursor that Postgres refuses, which can happen for an entity with `upgrade` steps, is `InvalidRepositoryCursor` (400). Between a `BEGIN` and its `COMMIT`, Postgres takes no query after the refusal, so the error of the database stays.

A read with [`include`](../../docs/repositories.md#include) works too (`capabilities.groups`): the children of all the parents are one `SELECT`, with `ROW_NUMBER() OVER (PARTITION BY <parent> ORDER BY ...)` when it has a `limit`, and `GROUP BY` for a `count`. An index on the key of the parent serves both.

`tables` maps a repository to its Drizzle table: by the name of the repository (`UserRepository`) and, failing that, by the name of the entity (`User`). Without more, both come from the name of the entity class, which a bundler that minifies (without `keepNames`) changes, so the table is no longer found. Declare the name to make it independent of the class: `class User extends entityOf(blueprint, { name: "User" }) {}` (`@afora/core` 0.0.6 or later; `@afora/codegen` generates it). Create the schema with `drizzle-kit`, your own migrations, or [`createTables`](#the-first-run-of-a-project). The provider never changes it unless you opt in to `migrations` (see [Schema evolution](#schema-evolution)).

## Mapping rules

`drizzleTableOf(Entity, { dialect })` builds a table that follows every rule below, for `"sqlite"`, `"postgres"` or `"mysql"` ([experimental](#mysql-and-mariadb)) from the same entity (see [Tables from entities](#tables-from-entities)). A table written by hand works too, as long as it follows them.

- Column property names must equal the entity keys (`createdAt`, not `created_at`; the SQL name is free). The table needs an `id` column; `createdAt`, `updatedAt` and `deletedAt` are columns like the others, and `deletedAt` makes `withDeleted` and soft deletion work; an entity declared with `expires: { after }` also needs an `expiresAt` column. A stored key with no column throws `InvalidRepositoryDeclaration`.
- Missing values (`undefined`) are `NULL`, so make optional keys nullable. An update replaces the whole row.
- Nested records and lists are stored in JSON columns (`text({ mode: "json" })` on SQLite, `jsonb` on Postgres; not `json`, which has no equality). Nested entities are stored by id and loaded through `relations`. Filtering a structure compares the serialized JSON, so key order matters on SQLite.
- On Postgres a JSON column is read as its text and parsed once by the provider, whatever the driver does, so the text `"7"` stays a text. Before this, a text that is JSON by itself (`"7"`, `"1e3"`, `"true"`) was read as that JSON, and an `update` of the entity stored it so. A row changed that way cannot be told from one that always held a number: look for them with `jsonb_typeof("ownerId") <> 'string'` where only texts were written.
- Bun SQL stores a JSON value as a JSON string that holds it, which the provider undoes when it reads through Bun SQL. Another driver reads the string. Before you change from Bun SQL to another one, rewrite each JSON column once: `UPDATE t SET c = (c #>> '{}')::jsonb WHERE jsonb_typeof(c) = 'string'`.
- Dates and timestamps: a stored date is an ISO 8601 string. Use a `text` column, or a timestamp with `{ mode: "date" }` (converted both ways; on Postgres use `withTimezone: true`). A Postgres `timestamp` in `mode: "string"` returns a non-ISO string that the entity rejects.
- Booleans and numbers use the driver's column types (`integer({ mode: "boolean" })` on SQLite).

## Tables from entities

`drizzleTableOf(Entity, options)` gives the Drizzle table of an entity (`sqliteTable`, `pgTable` or `mysqlTable`), so the blueprint is the one description of the data:

| Key of the entity                                  | SQLite                                 | Postgres                        |
| -------------------------------------------------- | -------------------------------------- | ------------------------------- |
| `id` (UUID v7, `Uuid`, `Key`)                      | `text` primary key                     | `text` primary key              |
| `id` with `Serial`                                 | `integer` primary key, `AUTOINCREMENT` | `bigint` primary key, identity  |
| `createdAt`, `updatedAt`, `deletedAt`, `expiresAt` | `text` (`createdAt` `NOT NULL`)        | `text` (`createdAt` `NOT NULL`) |
| `version` (`versioned: true`)                      | `integer NOT NULL`                     | `bigint NOT NULL`               |
| a string, a date, an enum of strings               | `text`                                 | `text`                          |
| an integer                                         | `integer`                              | `bigint` (`mode: "number"`)     |
| a number                                           | `real`                                 | `double precision`              |
| a boolean                                          | `integer({ mode: "boolean" })`         | `boolean`                       |
| a nested record, a list, a variant, any JSON       | `text({ mode: "json" })`               | `jsonb`                         |
| a nested entity                                    | the column of its id                   | the column of its id            |
| the schema version (`schemaVersion`)               | `integer` named `schema_version`       | `bigint` named `schema_version` |

A key is `NOT NULL` unless it is optional, and a unique key is `.unique()`. Each column is named as its key; the table is named after the entity in snake_case (`BlogPost`: `blog_post`) unless `name` says otherwise.

- `dialect`: `"sqlite"`, `"postgres"` or `"mysql"` ([experimental](#mysql-and-mariadb)). The same entity gives each, for an application that runs SQLite in development and another in production.
- `scope`: the `scope` key of the repository, for unique keys unique within the tenant (see [Scoped repositories](#scoped-repositories)).
- `indexes`: the `indexes` of the repository, each one an index named `<table>_<name in snake_case>` on its `where` keys, then its `orderBy` key (see [Indexes](#indexes)). On Postgres an index with an `orderBy` ends as the query reads it, so that it serves the order without a sort: see [An index with an `orderBy` on Postgres](#an-index-with-an-orderby-on-postgres).
- `overrides`: by key, `{ name }` for the SQL name of the derived column, or a Drizzle column of your own, for an existing database (`createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull()`). The keys of the table stay those of the entity.
- `schemaVersionColumn`: the SQL name of the schema version column, as given to `drizzleProvider`.

A key whose value is not JSON (a property of a `bigint`, say) has no column of its own: `drizzleTableOf` throws `InvalidRepositoryDeclaration` unless `overrides` gives it one, and so does an override or an index that names a key the entity does not have.

## Queries

- `where`: equality (`eq`) and `{ in: [...] }`, ANDed across keys. An empty `in` matches nothing, and so does a missing value (`undefined` or `null`, never read as `IS NULL`); one inside `in` is left out of the list. On Postgres a number beyond the range of its integer column finds no row either, also as an id, and in a cursor every row is on one side of it.
- `orderBy`: ascending puts missing values first and descending last (`NULLS FIRST` / `NULLS LAST`). Strings compare by code point: SQLite's default `BINARY` collation does, and on Postgres the provider adds `COLLATE "C"` to `text`, `varchar` and `char` columns. Ties keep insertion order: by `rowid` on SQLite (the table must not be `WITHOUT ROWID`) and, on Postgres, which has no stable physical order, by `id`, which is creation order for UUID v7 ids (the default `Id`).
- [`aggregate`](../../docs/repositories.md#aggregate) is one `SELECT ... GROUP BY` (`capabilities.aggregates`): numbers are added as `numeric` on Postgres and in whole parts on SQLite, so no sum is rounded, and the offsets of a time zone are sent with the query, so both databases put a row in the same period.
- `limit` / `offset`, `withDeleted` (rows with `deletedAt IS NULL` unless true) and `count` (ignores order and pagination) as in the contract.
- Records that expire (`capabilities.expiry`): for an entity declared with `expires` (`@afora/core` with records that expire), reads add `"<key>" IS NULL OR "<key>" > now`, on `expiresAt` (`expires: { after }`) or the key of `expires: { at }`, unless `withExpired` is true. The table needs that column: a `text` column compares ISO 8601 text, which orders as time when every value is UTC (`toISOString()`, as the entity writes them); a timestamp column compares as a date. Expired rows stay in the table and keep their unique values: purge them with a scheduled `DELETE ... WHERE "expiresAt" <= now()` of your own, and index the column if tables grow.

## Indexes

A repository's `indexes` (see [Indexes](../../docs/repositories.md#indexes)) reach the provider as `context.indexes`, and the index that serves a query as `query.index`. The provider takes them and gives the same rows: the SQL is the same, and the database picks its own index for the `WHERE` and `ORDER BY`. It does not create them: a table of `drizzleTableOf` declares them with its `indexes` option, given the same `indexes` as the repository. A table written by hand declares the matching SQL index next to it, with the `where` keys first and the `orderBy` key last:

```ts
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const users = sqliteTable(
	"users",
	{
		id: text("id").primaryKey(),
		createdAt: text("createdAt").notNull(),
		updatedAt: text("updatedAt"),
		deletedAt: text("deletedAt"),
		name: text("name").notNull(),
		email: text("email").notNull().unique(),
		age: integer("age"),
		address: text("address", { mode: "json" }),
	},
	// indexes: { byAge: { where: ["age"], orderBy: "name" } }
	(table) => [index("users_by_age").on(table.age, table.name)],
);
```

A [range](../../docs/repositories.md#ranges) (`gt`, `gte`, `lt`, `lte`) is a comparison in the `WHERE`, and `capabilities.operators` lists the four, with `not` and `or`. Texts compare by code point, with `COLLATE "C"` on Postgres and `COLLATE BINARY` on SQLite: on a Postgres database whose collation is another one, only an index created with `COLLATE "C"` serves the range of a text column. A column that maps a date to `timestamp` compares by time, not by text. [`or` and `not`](../../docs/repositories.md#or-and-not) are an `OR` and a `NOT`; the condition of a tenant stays beside the `OR`, and a `NULL` is in no `not`.

With soft deletion, a partial index (``.where(sql`"deletedAt" IS NULL`)``) keeps the deleted rows out of it. `capabilities.indexes` stays unset: the provider does not serve indexes itself, and `providerContract` checks with `{ indexes: true }` that an indexed query answers as the scan does.

### Text

The keys a repository searches with [`text`](../../docs/repositories.md#text) have their folded text in a column of their own, which `drizzleTableOf` declares with the same option:

<!-- docs:code skip: the options of a table and a repository declared above -->
```ts
const text = ["name"] as const;
const indexes = { byName: { where: ["team"], startsWith: "name" } } as const;

const users = drizzleTableOf(User, { dialect: "postgres", text, indexes });
const Users = repositoryOf({ entity: User, provider, text, indexes, actions: ["findMany"] });
```

- **The column** is `<column>_folded`, a `text` that may be null. A table written by hand has it by that name, `nameFolded: text("name_folded")`, and says so to the provider: `drizzleProvider({ db, tables: { User: users }, text: { User: ["name"] } })`. Without that option a column with such a name is yours, and is never written. The provider writes it with every value it writes (`create`, `update`, `patch`, `increment`, `restore`), for every repository over the table, and never gives it back. A table without one is written as before.
- **The indexes.** One with `startsWith` is over the folded column, with `COLLATE "C"` on Postgres. A small partial index over the rows that lack the folded text, `<table>_<column>_folded_pending`, keeps the check below cheap. On Postgres an entry of an index holds up to about 2,700 bytes, so leave a key with longer texts out of `startsWith`: the write fails, and so does the fill of `app.migrate`, which names the row.
- **Existing tables.** With `migrations`, `app.migrate({ mode: "apply" })` adds the columns and the indexes a table lacks, also when its plan is in the journal already, then fills the rows, a page at a time, deleted and expired ones and those of every tenant included. The columns are committed first and the indexes built after, so reads wait only for the first; a run that stops halfway goes on in the next one. Building an index blocks the writes of the table on Postgres until it is done: for a big one, use `{ file }` and [build it `CONCURRENTLY`](#an-index-with-an-orderby-on-postgres). In the fill, a row is written only while it holds the value that was read, so the application may go on writing. With `{ file }` the DDL goes to the file, and the run after it is applied fills the rows. With `drizzle-kit` alone, apply its migration, then run `app.migrate`, which fills them without `migrations` too.
- **Until then** a search throws `InvalidRepositoryQuery` that names `app.migrate`. The provider looks for a row with a value and no folded text on the first search of each key, and no more once what is committed has none. A provider over a schema per tenant looks in the first one it searches, so migrate every schema before the application searches.
- **SQL of your own**, and an instance of a version without `text` still running during a deploy, change a value and not its folded text. A search then goes by the old value and nothing tells. Write both (`foldText` of `@afora/core/adapters`), or run `app.migrate({ mode: "apply" })` after it, which compares every row and repairs those that differ. Do the same when `text` comes back to a table that had it before.
- **In SQL** `startsWith` is a range of the column and `contains` is `strpos` on Postgres and `instr` on SQLite. No pattern is written, so no character of a search has a meaning of its own.

### Full-text search

An index with [`search`](../../docs/repositories.md#full-text-search) (experimental, `capabilities.search`), or the one of the formula `searchable`, is given to `drizzleTableOf` as the others are:

<!-- docs:code skip: the options of a table and a repository declared above -->
```ts
const indexes = {
	words: { where: [], search: ["title", "body"], language: "english" },
} as const;

const posts = drizzleTableOf(Post, { dialect: "postgres", indexes });
const Posts = repositoryOf({ entity: Post, provider, indexes, actions: ["search"] });
```

- **The columns.** Each key has its words in `<column>_words`, a `text` that may be null, which the provider writes with every value and never gives back. A row takes up to about 160,000 characters of words, shared evenly by the keys. A small partial index, `<table>_<column>_words_pending`, finds the rows that lack them. A table written by hand cannot have the search: use `drizzleTableOf`. When the table already has a column with that name that is no text, or that takes no null, `app.migrate` refuses and writes nothing: rename yours.
- **On Postgres** a GIN index, `<table>_search_<digest>`, is over the `tsvector` of the columns, with the configuration of the `language`, or `simple` without one. The words go to it without accents, so a stem that depends on an accent may differ from that of the word as it is written.
- **On SQLite** an FTS5 table of that name follows the table by three triggers, with a table of row numbers, `<name>_ids`. The database needs FTS5, which Bun, Node and libsql have. It finds the rows; their order comes from the words of each row alone, never from the other rows. `createTables` and `app.migrate` make them. drizzle-kit does not know them: with `drizzle-kit push`, leave them out with `tablesFilter: ["!*_search_*"]`, and make them with `app.migrate`.
- **Existing tables** are filled as for [`text`](#text): `app.migrate({ mode: "apply" })` adds the columns and the index, then the words, and until then a search throws `InvalidRepositoryQuery`. Building the GIN index blocks the writes of the table: for a big one, use `{ file }` and build it `CONCURRENTLY`.
- **Other keys or another language** make another index, with another digest. `app.migrate` creates it and drops the old one. Until then a search throws `InvalidRepositoryQuery`.
- **A search you take out** is dropped by the next `app.migrate({ mode: "apply" })`: its index or FTS5 table, and the index of the rows to fill. The `<column>_words` columns stay, no longer written, but for a key that is [encrypted](../../docs/entities.md#a-table-that-already-has-the-values-in-clear) by now: those that afora made are emptied, and [what may be another column is told](../../docs/entities.md#a-table-that-already-has-the-values-in-clear). The index of the rows to fill stays for such a key. Drop them with a migration of your own if the search is not to come back. To declare the search again, run `app.migrate({ mode: "apply" })`, which works out the words anew. If no `app.migrate` ran while the search was out, set those columns to null first: nothing tells which words are old. Tables shared by several providers must declare the same search in each.
- **SQL of your own** changes a value and not its words, as with `text`. Run `app.migrate({ mode: "apply" })` after it.

### An index with an `orderBy` on Postgres

On Postgres, `drizzleTableOf` declares an index with an `orderBy` as the provider orders: `("team", "name" COLLATE "C" ASC NULLS FIRST, "id" COLLATE "C")`, the `where` keys first, then the `orderBy` key ascending with missing values first, then the `id` that breaks ties. `COLLATE "C"` is on `text`, `varchar` and `char` columns only; a number or a date has no collation (`"rank" NULLS FIRST`). The `id` is never missing, so it says nothing about missing values, and an index whose `orderBy` is the `id` is `("team", "id" COLLATE "C")`. SQLite is unchanged (its default collation is already bytewise and it reads `rowid`), and MySQL has no expression in this order: see [MySQL and MariaDB](#mysql-and-mariadb).

What such an index serves, for a query with equality on every `where` key of it:

| Query | What Postgres does |
|---|---|
| `orderBy` ascending, in `findMany`, `findPage` or `findCursor` | Reads the index forwards, with no sort |
| `orderBy` descending | Reads it backwards, and sorts only the rows tied on the key, one group at a time, since the `id` of a tie is ascending |
| `orderBy` descending, then `{ key: "id", direction: "desc" }` | Reads it backwards, with no sort: prefer it when many rows share a value or have none |
| A range or an `exact` start of the key | Reads that part of the index alone |
| A cursor far from the start | Sorts nothing, but reads and leaves out the rows before the position, so a later page costs more than an earlier one. A range of the key, beside the cursor, bounds what is read |

It does not serve the order of a query with `in` on a `where` key, nor one whose second order is a key other than the `id`: Postgres then sorts what it read, whole or by group. An order by a text `id` alone does not use the primary key, whatever the collation of the database; for walks over a big table, declare `{ where: [], orderBy: "id" }`. A `Serial` id is served by the primary key.

Indexes created by 27.1 or earlier were `("team", "name")`, which Postgres cannot use for that order. `migrate` creates, compares and drops only the indexes of unique keys and, when they are missing, creates those over [folded text](#text), so an existing database keeps the old one, and the rows it gives are the same: only the sort stays. To move to the new one, let `drizzle-kit generate` write the change (it shows the old index dropped and the new one created under the same name) or write it yourself. `CREATE INDEX CONCURRENTLY` does not block writes while it builds, and the old one can be dropped after. If you use `drizzle-kit generate`, put these statements in the generated migration in place of its `CREATE INDEX` and `DROP INDEX`, and run it outside a transaction: `CONCURRENTLY` cannot run inside one, so the runner of that migration must not wrap it. `drizzle-kit push` drops and creates the index at once, which blocks writes meanwhile, and does not see a change of collation alone, as in an index whose `orderBy` is the `id`. A build that fails leaves an invalid index with the new name: drop it and start again.

<!-- docs:code skip: SQL for a Postgres database that already has the table -->
```sql
CREATE INDEX CONCURRENTLY "users_by_team_new" ON "users" ("team", "name" COLLATE "C" ASC NULLS FIRST, "id" COLLATE "C");
DROP INDEX CONCURRENTLY "users_by_team";
ALTER INDEX "users_by_team_new" RENAME TO "users_by_team";
```

A table written by hand declares the same index with `.op()` for the collated columns, which `drizzle-kit push` reads back as the same index; one written with `sql` is dropped and created again on each push:

<!-- docs:code skip: the index of a table written by hand -->
```ts
(table) => [
	index("users_by_team").on(
		table.team,
		table.name.asc().nullsFirst().op('COLLATE "C" ASC NULLS FIRST'),
		table.id.op('COLLATE "C"'),
	),
],
```

## Unique keys

`context.unique` (`id` and the entity's `unique` keys) is checked before every `insert` and `update` with a query, so a violation is reported as `RepositoryUniqueViolation` with `details.key` even without a unique index, and soft-deleted rows keep occupying their values. The check does not close the race between concurrent writers: also declare unique indexes. The provider translates the database's unique errors (SQLite `UNIQUE constraint failed`, Postgres `23505`, including a driver error's `cause`) into the same exception, naming the key from the column. `update` and `remove` of an unknown id throw `RepositoryEntityNotFound`.

## Scoped repositories

A repository declared with `scope` keeps the tenants apart (see [Tenants](../../docs/repositories.md#tenants)); this provider advertises `capabilities.scopes`. Over SQL:

- **Unique keys are unique within the tenant.** `drizzleTableOf(Entity, { dialect, scope: "tenantId" })` declares each unique key other than the id and the scope key as a unique index on `(tenantId, key)` (`<table>_<tenant column>_<column>_unique`), instead of `.unique()` on the column. The id stays unique in the whole table. A table written by hand declares the same index with `uniqueIndex(...).on(table.tenantId, table.email)` and no `.unique()` on the key. A clash raises `RepositoryUniqueViolation` with `details.key` the plain key (`email`), whatever the driver reports for the composite index. `migrate` adds the composite index for a new unique key of a scoped repository, and needs the scope column to exist.
- **The tenant is checked in the write.** `update`, `remove` and `increment` carry the tenant of the call in the `WHERE` of their statement (also in the `DO UPDATE` of an `increment` with `create`), so a change made meanwhile cannot slip between a read and the write. A row of another tenant throws `TenantMismatch` and nothing is written; a missing id stays `RepositoryEntityNotFound`; the tenant is checked before the expected version, and also for soft-deleted and expired rows.
- **A tenant is compared as the value it is.** A SQL engine may coerce `"1"` to `1`; a tenant of another type than its column matches nothing, in a write or in a read.
- **The tenant column must compare exactly.** Use `text`, `varchar` or an integer. A column that compares more loosely than `===` (`COLLATE NOCASE`, `citext`) matches the rows of several tenants. `citext` is refused when the repository is used, if the Drizzle table declares the column as `citext`. Whatever the table declares, each write reads the row and refuses another tenant, and reads and `count` compare a text tenant byte for byte (a `uuid` tenant by value, whatever its case); still, use an exact column. `char(n)` (padded), `uuid` (case) and `bigint` in `bigint` mode return values that differ from the one of the call, so they refuse the tenant's own rows on `update`: do not use them as a tenant.
- **A table with a unique key of its own is refused.** A scoped repository over a table where a key of its `unique` (other than the id and the scope key) is unique alone (`.unique()`, a unique index or constraint on that column) throws `InvalidRepositoryDeclaration`: the key would hold across tenants. A table made by `drizzleTableOf` for one scope is refused by a repository of another scope that has unique keys, and a `.unique()` override of a scoped key is refused; an unscoped repository over a scoped table stays allowed.
- **Reads** are narrowed by their `where`, as the repository builds it.

A repository without `scope` has the same indexes and the same SQL as before.

### Moving an existing table to a scoped repository

1. Add the tenant column, nullable at first: `ALTER TABLE notes ADD COLUMN "tenantId" text`.
2. Fill it for every row (`UPDATE notes SET "tenantId" = ...`), then make it `NOT NULL` if the entity requires it.
3. Create the composite index: `CREATE UNIQUE INDEX CONCURRENTLY "notes_tenantId_email_unique" ON notes ("tenantId", email)` (without `CONCURRENTLY` on SQLite; on Postgres it cannot run between `BEGIN` and `COMMIT`).
4. Drop the old index or constraint on the key alone (`ALTER TABLE notes DROP CONSTRAINT notes_email_unique` or `DROP INDEX`), once the composite one exists: until then, a value taken in another tenant is still refused. On SQLite a `UNIQUE` written inside `CREATE TABLE` cannot be dropped: rebuild the table (create the new one, copy the rows, drop the old, rename).
5. Declare the repository with `scope`, and `scope: "tenantId"` in `drizzleTableOf`.

`migrate` does not do this for you: a change of scope is not a change of the entity schema.

## Driver errors

Any other error of the database (a `CHECK`, `NOT NULL` or foreign key constraint, a type or a length, a transaction that cannot commit, or a closed connection of a Postgres driver) is thrown as an `UnexpectedError` of the repository layer, as `@afora/core` names an error that is not an exception. Its message is the database's own first line (`new row for relation "user" violates check constraint "user_age_check"`, `NOT NULL constraint failed: user.name`), cut at the first quote that does not follow a name of the schema (`relation`, `constraint`, `column`, `table`, `type`...), since that quote starts a value: `invalid input syntax for type integer: "…`. Its `details` are the `operation` (`insert`, `update`, `findMany`, `transaction`, `migrate`, `journal`...) and the `code` (the SQLSTATE on Postgres, `errno` on Bun SQL), `constraint`, `table` and `column` the driver gives (`constraint_name`, `table_name` and `column_name` on postgres-js); a failed migration also names its DDL `statement`, in `details` and in the message (cut to 300 characters there), as it holds no value of a row; a `DEFAULT` of the schema can appear in it. The SQL, the bound parameters and the Postgres `detail` (`Failing row contains (...)`, `Key (...)=(...)`) are left out of the error and of its `cause`, a copy holding the same message, the `code` and the stack frames of the driver error: they can hold the values of a row, sensitive ones included, and the error reaches the log of the application. A message that a trigger or a function of your own raises is kept as written up to its first quote: a value it gives without quotes cannot be told apart, so keep values out of such messages. An error thrown by the work of a transaction, and an error that names neither a query nor a driver `code` or `errno`, pass as they are: a bug, or the error of a closed `bun:sqlite` database, which holds no values.

## Versions, increment and patch

`capabilities.versioning`, `capabilities.atomic` and `capabilities.patch` are true.

- A versioned entity (`entityOf(blueprint, { versioned: true })`) needs an integer `version` column. `update` with an expected version runs `UPDATE ... WHERE id = ? AND version = ?` with `RETURNING`: no row while the id exists is a `RepositoryConcurrencyConflict` (with the stored version as `actual`). The check and the write are one statement, so it holds across connections. MySQL and MariaDB have no `RETURNING`: there the row is locked, checked and then written by its id, in one transaction.
- On SQLite and Postgres, `increment` runs `UPDATE ... SET views = coalesce(views, 0) + ?, updatedAt = ? WHERE id = ? AND deletedAt IS NULL RETURNING *`, and with `create`, `INSERT ... ON CONFLICT (id) DO UPDATE SET ...` with the same `SET` (on SQLite and Postgres alike), so two calls creating the same id both count. On Postgres, for an entity with another unique key, the plain `UPDATE` goes first, then `INSERT ... ON CONFLICT DO NOTHING`, then the upsert, since the upsert covers the index of `id` alone. A counter that exists takes one statement, and one that does not takes two, or three when another call creates it meanwhile. Postgres refuses that insert on a table with a unique constraint declared `DEFERRABLE` (a table `drizzleTableOf` describes has none): there, create the row first and call `increment` without `create`. A soft-deleted row is not incremented: without `create` it is `RepositoryEntityNotFound`, with it `RepositoryUniqueViolation` on `id`. For an entity that expires, an expired row is not incremented either: the `UPDATE` adds the expiry condition, and the upsert's `SET` replaces every column with the inserted row (`CASE WHEN <alive> THEN ... ELSE excluded.<column> END`). On MySQL and MariaDB, which have neither `RETURNING` nor `ON CONFLICT`, `increment` locks the row, writes it and reads it back as one step, and with `create` inserts it when it is not there; a call that finds the id taken starts over ([inside your own `tx`](#mysql-and-mariadb) it cannot).
- `patch` runs one `UPDATE ... SET status = ?, updatedAt = ? WHERE id = ? AND status = ? AND deletedAt IS NULL RETURNING *`, with the tenant, the expiry and every condition of `where` in it. No row is `undefined`. A `set` with a unique key reads first, as `update` does, to tell which value is taken. On MySQL and MariaDB the row that matches is locked, written by its id and read back.
- [`patchMany`, `incrementMany` and `deleteMany`](../../docs/repositories.md#writes-over-many-rows) are whole or undone, also when they go past the limit (`capabilities.many`). On Postgres a `SELECT id ... ORDER BY id LIMIT n + 1 FOR NO KEY UPDATE` holds the rows (`FOR UPDATE` to delete), then one `UPDATE` or `DELETE` by id writes each 5,000. On SQLite it is one statement. On MySQL and MariaDB a `SELECT ... FOR UPDATE` holds the rows, then they are written by id. On D1 and `neon-http`, which cannot undo a statement, a repository with one of these actions is refused.

## Ids the database assigns

`capabilities.generatedIds` is true, on every dialect. An entity declared with `entityOf(blueprint, { id: Serial })` ([Entities](../../docs/entities.md#ids-the-database-assigns)) is inserted without its `id`, and the one the database assigned is set on the entity by `create`: `INSERT ... RETURNING id` gives it on SQLite and Postgres, the `insertId` of the insert on MySQL and MariaDB, where the column is `AUTO_INCREMENT` (`drizzleTableOf` declares a `bigint`). The `id` column must assign it: `integer("id").primaryKey({ autoIncrement: true })` on SQLite (`INTEGER PRIMARY KEY AUTOINCREMENT`; without `AUTOINCREMENT` SQLite may give the id of a deleted row again), and `serial("id").primaryKey()` or `integer("id").primaryKey().generatedAlwaysAsIdentity()` on Postgres. A `bigint` (or `bigserial`) id comes back as a number up to `Number.MAX_SAFE_INTEGER`; one above it is refused with `UnsupportedIdentity` instead of rounded to another id. `update`, soft deletion and `restore` never set the `id` column, so a `GENERATED ALWAYS` identity column works. `create` refuses a new entity given an id of its own (`UnsupportedIdentity`): it would leave the sequence behind. Integer ids order and page by cursor as numbers.

```ts
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const tickets = sqliteTable("tickets", {
	id: integer("id").primaryKey({ autoIncrement: true }),
	createdAt: text("createdAt").notNull(),
	updatedAt: text("updatedAt"),
	deletedAt: text("deletedAt"),
	title: text("title").notNull(),
});
```

## Sequences

`capabilities.sequences` is true. An entity with a [`ctx.sequence`](../../docs/repositories.md#sequences) keeps the last number of each parent in a table of its own, `afora_sequences`, which the database must have. `drizzleSequencesTable(dialect)` gives it as any other Drizzle table: export it from the module drizzle-kit reads, and give it to the provider.

```ts
import { blueprintOf, entityOf } from "@afora/core";
import { drizzleSequencesTable, drizzleTableOf } from "@afora/drizzle";

class Deploy extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		number: ctx.sequence({ per: "projectId" }),
	})),
	{ name: "Deploy" },
) {}

export const deploy = drizzleTableOf(Deploy, {
	dialect: "postgres",
	indexes: { byNumber: { where: ["projectId", "number"] } },
});
export const aforaSequences = drizzleSequencesTable("postgres");

// drizzleProvider({ db, tables })
export const tables = { Deploy: deploy, afora_sequences: aforaSequences };
```

One table serves every entity. It has two columns, `counter` (`text`, the primary key) and `value` (`bigint` on Postgres, `integer` on SQLite, not null). With the option `migrations`, `app.migrate` creates it, or writes its DDL, when it migrates an entity with a sequence and the database has none, also with [`createTables`](#the-first-run-of-a-project); codegen writes it in the generated `schema.ts`. A `create` without it throws `InvalidRepositoryDeclaration`, which names the table. The key of the sequence is a nullable integer column (`bigint` on Postgres), as rows from before the sequence have no number.

- **How a number is taken.** `create` adds 1 to the counter and inserts the row as one unit, so what refuses the row gives the number back. On Postgres the row of the counter stays locked until the commit: another `create` under the same parent waits, and one under another parent does not.
- **Parents in another order.** Work that creates under A then B, and work that creates under B then A, wait for each other, and Postgres ends one with a deadlock error (`40P01`). Create in one order, by the key of the parent for instance, or run the work again.
- **In `REPEATABLE READ` or `SERIALIZABLE`** a `create` that waited for another of the same parent fails with `40001` once that one commits, as any update of the same row does: run the work again. In `READ COMMITTED`, the default, it goes on with the next number.
- **Started together** (`Promise.all`) in one command, a `create` with a sequence runs alone on the connection, and the other operations wait for it.
- **The first number** of a parent is one above the highest stored. That query reads the rows of the parent once: an index on the keys, as above, makes it short.
- **The counters are named by the SQL table**, so renaming it starts them again from the highest number stored, and the number of a last row that was removed could then be given again.
- An asynchronous driver needs `db.transaction`. One without it (D1, `neon-http`) cannot create an entity with a sequence.

## Transactions

`capabilities.transactions` is true. `provider.transaction(run)` uses `db.transaction`, and a nested one a savepoint. Synchronous SQLite drivers (`bun:sqlite`, `better-sqlite3`) cannot run an asynchronous `db.transaction` callback, so there the provider issues `BEGIN` / `SAVEPOINT` itself, and as there is one connection a transaction and the operations outside of it wait for each other: `BEGIN` waits for the ones that are running, and those asked for later wait for the end. Do not await one of them inside the transaction (a call to `app.repositories` or `app.commands` from a use case of a command with `transaction: true`, in place of `this.dependencies`): it waits for the transaction, which waits for it. Once the transaction has done nothing for 5 seconds, such a call throws `InvalidRepositoryDeclaration`, so the transaction rolls back and the other calls go on; one that is not awaited runs when the transaction ends, and is refused in the same way when the transaction is idle for that long first. The turns belong to the client, so two providers over one client (one `db`, or two `drizzle()` of the same client) wait for each other too. What such work asks of the other provider does not wait: it runs with it, one of the other's own as a savepoint, and is undone with it. On a runtime without `AsyncLocalStorage` each provider keeps turns of its own: use one per client there, and nothing refuses such a call. The scoped provider throws once its callback ends. Use it with `commandOf({ transaction: true })`. `drizzleProvider({ db, tables, transactions: "eager" })` takes the connection before the work runs, for a call that must not start without one; the default is below. On a synchronous SQLite driver the option changes nothing: there is one connection, and `BEGIN` is sent at once.

**When the connection is taken.** An asynchronous driver (Postgres, libsql) takes it at the first query and holds it from there until the commit or the rollback:

- What the use case does before that query (validation, a call to a service) holds no connection. Without a query, no `BEGIN` is sent.
- What it does after it does hold one: a use case that reads, then calls a service, then writes keeps its connection during the call. Call the service first when you can.
- A nested one makes its savepoint at its own first query.
- While a nested one has its savepoint, the other operations of the transaction around it, and the other transactions nested there, wait until it ends, so its rollback undoes only what it wrote. Two `try` steps started together so run one after the other. What the work of the nested one asks of the transaction around it does not wait: it runs in the nested one, and is undone with it. The provider knows whose work asks through `AsyncLocalStorage`; on a runtime without it (a browser, Workers without `nodejs_compat`) such an operation waits forever, so use only the provider the nested one is given.
- Do not await, inside a nested transaction, a promise that work beside it started: a memo or a batch loader shared by both, or another transaction nested in the same one. When that work has an operation that is waiting for the nested one to end, neither ends, on any runtime, and nothing rejects. Await it before the nested one begins, or read again through the provider the nested one is given; do not share a loader between the two.
- A database that cannot be reached is an error of the first query. When the connection is lost, the call rejects and nothing is stored, also when the work caught the error.
- An operation that the work started and did not wait for ends before the commit. A nested one still open by then is rejected and rolled back. This and the previous item hold on a synchronous SQLite driver too.
- On Postgres a statement that fails aborts its transaction, also when the work catches the error: the call rejects with that error, whatever the driver says of the commit. Put what may fail in a nested one (a `try` step) to go on after it.

The provider sets no isolation level, except on [MySQL and MariaDB](#mysql-and-mariadb): each one runs at the default of the database. On a synchronous SQLite driver transactions run one at a time, so a use case that reads and then writes on what it read (seats sold against a capacity) cannot interleave with another call. On Postgres (read committed) two transactions can read the same count and both write, so a limit there needs a lock or a unique key (one row per seat). An asynchronous SQLite driver (libsql) goes through `db.transaction`, and the provider does not run its transactions one at a time, so a unique key holds a limit there.

**Locks.** `findById(id, { lock: true })` and any `findBy<Key>` read `FOR UPDATE` on Postgres: other calls that lock the row wait for the commit or the rollback, then read it as it was left. On synchronous SQLite it is the plain read. Calls that lock two rows in opposite orders may end with `RepositoryDeadlock`. `capabilities.locks` is `false` on an asynchronous SQLite driver and on `neon-http`, `xata-http`, `pg-proxy`, `durable-sqlite` and `prisma/pg`, which hold nothing from one query to the next: they refuse a lock. See [Lock a row](../../docs/repositories.md#lock-a-row).

**Two processes on one SQLite file.** Turns are taken within one client, and what `lock` gives holds within it too: it does not hold the row against another process, or another client, on the same file. SQLite itself keeps them apart. When one of them writes after a command read and before it writes, the command fails with `database is locked` (an `UnexpectedError`), whatever `busy_timeout` says: waiting could not help, as what the command read is no longer current. Nothing of it is stored, so the call can be repeated. `busy_timeout` does help a write that only waits for its turn, so set it. It helps the backfill of `app.migrate` too, which takes the write lock before it reads (`BEGIN IMMEDIATE`): without it, either fails at once while the other process writes.

## MySQL and MariaDB

Experimental. Both are the dialect `"mysql"`: `drizzleTableOf(User, { dialect: "mysql" })`, `drizzleSequencesTable("mysql")`, `drizzleCatalogOf("mysql")`. `create-afora` makes a project with it: `--template drizzle --database mysql`.

```bash
bun add @afora/drizzle drizzle-orm mysql2
```

<!-- docs:code skip: needs a server -->
```ts
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2/promise";

const db = drizzle(createPool(process.env.DATABASE_URL as string));
const provider = drizzleProvider({ db, tables: { User: users } });
```

The behavior this README describes for Postgres holds on MySQL too, except where this section says otherwise; the SQL it quotes elsewhere is that of SQLite and Postgres.

**What it takes.** MySQL 8.0.21 or MariaDB 11.4.5 at least, and a `mysql2` pool: a single connection, a `tx` given as `db`, PlanetScale, TiDB and the proxy driver are refused with `InvalidRepositoryDeclaration`. The session is checked at the first operation, once for each provider, on the connection it uses: `sql_mode` strict (`STRICT_TRANS_TABLES` or `STRICT_ALL_TABLES`) and without `NO_BACKSLASH_ESCAPES` or `PAD_CHAR_TO_FULL_LENGTH`, `character_set_client` `utf8mb4`, `autocommit` on. Set them for every connection of the pool. A column of an `id`, a unique key, the `scope` or the counters of a sequence must compare byte for byte (`utf8mb4_0900_bin`, a `_nopad_bin` collation or a binary type), or two values that differ would be one.

**Columns of `drizzleTableOf`.** Texts are `utf8mb4` with `utf8mb4_0900_bin`: case, accents and trailing spaces tell two values apart.

| Key of the entity | MySQL and MariaDB |
| --- | --- |
| `id`, a unique key, the scope, a key of `indexes` | `varchar(n)`: its `maxLength` up to 768 characters, else 255. Keys of one index share 3072 bytes (4 a character), and one that would take under 255 is refused |
| an `enumOf` | `varchar(255)`, or as long as its longest value |
| another string with a `maxLength` of 255 or less | `varchar(n)` |
| any other string, an encrypted one included | `longtext` |
| a date and time | `datetime(3)`, stored in UTC and read back with milliseconds: an offset is normalized and finer digits are cut |
| a date | `varchar(10)` |
| an integer, a number, a boolean | `bigint`, `double`, `boolean` |
| JSON | `json` (a checked `longtext` on MariaDB) |

A table written by hand follows the same rules. A write is refused (`InvalidRepositoryQuery`) where the column would store something else: a text that ends in a space in a `char` column, which drops it, and a number with a fraction in an integer column, which rounds it (for a `customType`, what its `toDriver` gives is what is judged; a delta of `increment` is judged as it is). Also, a date and time is `datetime` with `fsp: 3` or more: a `timestamp` column, or a `datetime` that keeps fewer than 3 digits, would round or move a value and is refused with `InvalidRepositoryDeclaration`, also when no key of the entity uses it. The error gives the statement that changes it; its `MODIFY` also drops the `DEFAULT` and `ON UPDATE` of the column, so write again those it has. A text column of its own with another collation is still compared byte for byte, also in ranges, orders, groups and cursors: its index serves `=` and `in`, and no range, order or group over it uses one. The collations are read from the database once for each table. A text longer than its column is refused before the statement with `InvalidRepositoryQuery`, whose `details.issues` name the key, so an output answers 400. A row may hold 65,535 bytes, so a table with many long `varchar` columns cannot be made: give some a shorter `maxLength`, or none and no index.

**Queries.** `capabilities.search` is `false`: there is no full-text search, and an index with `search`, or on a language of a localized field, is refused. Ties of an order are broken by `id`. A value of `where`, of a cursor or of an `id` that is not of the kind of its column, a date outside the years 0000 to 9999 included, matches nothing, since MySQL would turn one into the other; a write refuses it with `InvalidRepositoryQuery`. MariaDB sorts only the first 1024 bytes of a value, so there an order, a group or a cursor takes a text of 256 characters at most (in `drizzleTableOf`, give it a `maxLength` of 255 or less), an `id` walked by `app.migrate` too, and `max_sort_length` must be 1024 or more, also a language of a localized field; MySQL takes any. On MySQL, a sorted read over rows with JSON of hundreds of kilobytes can fail with error 1038 when no index serves the order: declare the index. A sum of numbers that are not integers takes values from 1e-13 to under 1e34 in size, and zero, and is refused past that, as it would not be exact. A pool with `decimalNumbers: true` does not change the sums, which are read as text.

**Isolation and locks.** The provider writes at `read committed`, and nests with savepoints. MySQL has one strength of `for update`, so a lock, and a claim of a delivery or of an idempotency key, also makes an insert that refers to the row by a foreign key wait. A deadlock is `RepositoryDeadlock`; a lock wait timeout is an `UnexpectedError`. Either loses all of it: later operations reject with the same error, and nothing is stored. Run the whole command again, or give the `call` a `retry: { times: 2, when: ["RepositoryDeadlock"] }`. A connection lost during a commit leaves unknown whether it was written, and deliveries are at least once: make handlers idempotent.

**Writes of one key at once** can deadlock on their own in InnoDB, when the row they found taken is rolled back or deleted. An operation that is not part of a larger one, the keyed `enqueue` included, is then made again by itself, up to 5 times. Inside a `call` that commits as a whole it is not: it ends in `RepositoryDeadlock`, as above. A `$defaultFn` or `$onUpdateFn` of a table written by hand is called again with the operation.

**`increment` with `create` inside the caller's own `tx`.** When several callers create the same row at once, some end in `RepositoryDeadlock` and have to be run again. With 50 callers on one new row, 20 times: 329 to 419 of 1000 on MySQL 8.4, 74 to 108 on MariaDB 11.8. Outside one the provider starts over by itself, and every call counts. Where a counter is contended, call `increment` outside it.

**Unique keys** are told by the name of the index in the error of the server. Keep the names `drizzleTableOf` gives, or those of the table you write. Names longer than 64 characters that afora makes end in a digest. Table names are compared without case, as servers on macOS and Windows do.

**Schema changes.** MySQL commits each statement of DDL by itself, so `app.migrate` is not atomic: it runs one statement at a time under a lock of the database, which another process waits for up to 3600 seconds, and a run that stops goes on in the next one. A new table gets its unique keys and indexes inside `CREATE TABLE`, so a later run does not add an index that is missing there. A unique key that is new over a column that is `longtext` (MySQL makes none, MariaDB one of hashes) is refused with the statement that changes the column first.

**Renaming a key that has a copy of its text** (`text`, also under a `startsWith`) with drizzle-kit: MySQL does not rename a column that a generated one reads, so the migration it writes fails half way (MariaDB runs it). Before you apply it, edit the file, here for `title` renamed to `subject` on `note`:

1. Put first: ``DROP INDEX `note_title_folded_pending` ON `note`;`` and ``ALTER TABLE `note` DROP COLUMN `title_folded_pending`;``, each followed by `--> statement-breakpoint`.
2. Remove the `RENAME COLUMN` of `title_folded_pending`, and the `DROP INDEX` and `DROP COLUMN` of the old or renamed pending column.

The rest stays, the `ADD` of the new pending column and its index included. `app.migrate` renames such a key by itself.

## The first run of a project

A new database has no tables. With `createTables: true`, beside `migrations`, `app.migrate` creates the ones that are missing, from the Drizzle tables the provider has:

<!-- docs:code file: first-run.ts -->
```ts
import { Database } from "bun:sqlite";
import { applicationOf, repositoryOf } from "@afora/core";
import { drizzleProvider } from "@afora/drizzle";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { tables } from "./schema";
import { User } from "./user";

/** The application over the SQLite file at `path`, or over `:memory:`. */
export async function openApp(path: string) {
	const provider = drizzleProvider({
		db: drizzle(new Database(path)),
		tables,
		migrations: "apply",
		createTables: true,
	});
	const app = applicationOf({
		name: "app",
		entities: { User },
		repositories: {
			Users: repositoryOf({
				entity: User,
				provider,
				actions: ["create", "findByEmail"],
			}),
		},
	});
	await app.migrate({ mode: "apply" });
	return app;
}
```

The first run needs no `afora.lock.json`: call it before `app.start()`, or as a step of the deploy. **From the first change of an entity on, it needs the lock** of the shape the tables have, which says what changed. It is the `afora.lock.json` that `afora schema lock` wrote for the version in production, before the entities changed. Take it from the history, and give it to `app.migrate`:

```sh
git show v1.4.0:afora.lock.json > production.lock.json   # the lock of the version in production
```

`app.migrate({ mode: "apply", lock })` then adds the new column. Without the lock, or with one written after the change, the plan does not have it: `migrate` throws `InvalidRepositoryDeclaration` with the columns the table lacks, and changes nothing. The lock records the keys of the blueprint: the `version` of an entity that becomes `versioned` and the `expiresAt` of one that gets `expires` need a migration of your own. When two entities share one table and one of them adds a column, migrate that one first, with `entities: ["Dog"]` beside the `lock`; when each adds its own, add the columns with a migration of your own. See [From commit to production](../../docs/schema-evolution.md#from-commit-to-production). A test opens a database of its own in the same way:

```ts
import { expect, test } from "bun:test";
import { openApp } from "./first-run";
import { User } from "./user";

test("finds a user by email", async () => {
	const app = await openApp(":memory:");
	const { Users } = app.repositories;
	await Users.create(new User({ name: "Ana", email: "ana@example.com" }));
	expect((await Users.findByEmail("ana@example.com"))?.name).toBe("Ana");
});
```

A project generated from `afora.json` sets the same options there, and the tables of `delivery` and `idempotency` are created with the others:

```json
{
	"provider": {
		"use": "drizzle",
		"options": {
			"db": { "import": "./db.ts#db" },
			"migrations": "apply",
			"createTables": true
		}
	}
}
```

- **What is created.** The table of each entity `app.migrate` goes through, that of each previous name of the entity (`previousNames`) the provider has, and the tables of the provider that their foreign keys point to. Each has the columns with their defaults, the primary key, the unique keys (on `(tenant, key)` for a scoped repository), the checks, the foreign keys and the indexes that Drizzle declares, under the names drizzle-kit gives them, in one transaction. A unique key of the entity that its Drizzle table does not declare gets its unique index in the same transaction.
- **What is not touched.** A table that exists is never dropped, recreated or compared with its declaration, so running it again changes nothing. An index added to `indexes` later is not created on it: use drizzle-kit, or a migration of your own.
- **With `migrations: { file }`** the same DDL goes to the file, and `app.migrate` defers the backfill, as below.
- **With a lock older than the entities**, a new database gets the current shape at once: the changes of the plan are not applied to a table that was just created. A missing table is created also when the journal has the last plan of its entity, and that plan is not run again on the tables that exist.
- **What is refused**, before a table of that entity is created (those of the entities before it stay): a Postgres table that is not in the current schema but is found through the `search_path`, a table in a schema of its own (`pgSchema`), with a column of an enum type (`pgEnum`) or with row level security, and with `"apply"` a foreign key to a table that is missing and that the provider does not have. Create those with drizzle-kit. A type of an extension (`citext`) needs the extension installed.
- **Two processes** that start at once on a new database both end with the tables. On SQLite, set a `busy_timeout` (`PRAGMA busy_timeout = 5000`), or the second one fails while the first writes, and has to run again.
- `app.migrate({ mode: "check" })` only reads, so it fails while a table is missing.

`createTables` without `migrations` throws `InvalidRepositoryDeclaration`.

## Schema evolution

`drizzleProvider({ db, tables, migrations })` opts in to `migrate(context, plan)`, which `app.migrate` of `@afora/core` calls with the structural changes of an entity (a `SchemaPlan`) before its backfill. Without `migrations` the provider has no `migrate` and never changes the schema.

- `migrations: "apply"` runs the DDL on `db`, in one transaction per entity (on synchronous SQLite it waits for the one that is open), and `migrate` returns nothing, so `app.migrate` goes on with the backfill.
- `migrations: { file: "drizzle/0007_afora.sql" }` writes it to that file instead, in the format of drizzle-kit (statements split by `--> statement-breakpoint`), and leaves the database alone. `migrate` then returns `{ deferred: true }`, so `app.migrate` skips the backfill of that entity: the new columns do not exist yet. Make the file a migration drizzle-kit knows with `drizzle-kit generate --custom --name=afora`, then point `file` at it; after `app.migrate` writes it, apply it with `drizzle-kit migrate`, then run `app.migrate({ mode: "apply", lock })` again: the table is up to date, so nothing is written (the file is left as it is), `migrate` returns nothing and the backfill runs.
- The file holds one run of `app.migrate`: it calls `migrate` once per entity, so the plans of the entities of one run go to the file one after the other, and a plan for an entity the run has seen already is the start of the next run, which writes the file over instead of adding to it. A run that writes nothing leaves the file alone. Point `file` at a new path for each migration you keep (drizzle-kit records the files it applied).
- **The journal.** With `migrations: "apply"` the provider also has a `journal`: `app.migrate` records each plan it applied (entity, the plan as JSON, its SHA-256 checksum, the time, its position among the plans of the entity) in a table of its own, `afora_migrations`, which the provider creates with `CREATE TABLE IF NOT EXISTS` on first use, the same on SQLite and Postgres; on Postgres it is that of the current schema, so one provider can migrate a schema per tenant by its `search_path`. A later run with the same plan, while it is the last one applied to the entity, finds it there and skips `migrate` (the report says `alreadyApplied: true`), in this process or another one over the same database. The table has a fixed shape, as it cannot migrate itself through the plans it records; leave it out of your drizzle-kit schema. With `{ file }` there is no journal: drizzle-kit keeps the history of the files it applied.

The DDL comes from the Drizzle table, which already holds the new shape (update `schema.ts` first), compared with the columns the table has (`PRAGMA table_xinfo` on SQLite, `information_schema.columns` in the current schema on Postgres):

| Change of the plan                 | DDL                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `added-required`, `added-optional` | `ALTER TABLE ... ADD COLUMN` with the SQL type of its Drizzle column (which must exist). Nullable, unless the column is `notNull()` with a `default(...)`, a value or `sql`, which fills the stored rows: `NOT NULL DEFAULT ...`. SQLite takes only a constant one here. A new key that is unique also gets its unique index, unless its column has a default, the same in every row stored: the report says so. |
| `renamed` (`from`)                 | `ALTER TABLE ... RENAME COLUMN "<old column>" TO "<column>"`. The old column is the one the table has named as the old key (`fullName`), by the `casing` of the database, or as its snake_case (`full_name`), and that no other key uses. With neither, `"apply"` throws `InvalidRepositoryDeclaration` and changes nothing (the values would be lost), and a file gets an `ADD COLUMN` of the new column with a comment saying the values must be moved by a migration of your own. |
| `removed`                          | `ALTER TABLE ... DROP COLUMN`, only when `plan.destructive` (`app.migrate({ destructive: true })`), of the column named as the key (`taxId`). The columns that keep its [folded text](#text) and its [words](#full-text-search) at that time go with it, and so do the indexes over any of them. One with another SQL name (`tax_id`, also when the `casing` gives it) is kept, since a guess could drop another column, and so is one that another key uses: the `notes` of the report say so, and you drop it with a migration of your own. |
| `unique-added`, `unique-removed`   | `CREATE UNIQUE INDEX IF NOT EXISTS "<table>_<column>_unique"`, unless the table has a unique index on that column (on the tenant and it, within a scope), and `DROP INDEX` (or `DROP CONSTRAINT` on Postgres, where drizzle-kit declares `.unique()` as one) of those on it whose name ends that way. A partial index and one on an expression are yours: they do not stand for the key, and are kept, as is one with a name of your own, which the report says. |
| `context.schema` is set            | The schema version column (below), when the table lacks it.                                                                                                                                                                                                                                                                                                                                                            |

**Names.** A column that declares no name of its own (`t.text()`) has the one the `casing` of the database gives it, here as in every query. An index is told by its table and its columns, not by its name alone: when another one has the name (`user` with `account_email` and `user_account` with `email` give the same, and Postgres keeps only the first 63 bytes), the new index is `<table>_<column>_<digest>_unique`, and the index of another table is never dropped. When that name is taken too, `migrate` throws `InvalidRepositoryDeclaration`.

**A partial index in the place of a unique key.** When you made one by hand under the usual name (`... WHERE "deletedAt" IS NULL`) and deleted rows repeat a value, `migrate` fails on its `CREATE UNIQUE INDEX` and changes nothing, since a unique key holds among deleted rows too: delete those rows for good or give them other values, then run it again.

What the table has already is skipped, so `migrate` can run again. Nested keys (`a.b`) live in JSON columns, and type changes, tightened constraints and entity renames are about the data: the upgrade on read and the backfill handle them, and a file lists them as comments. A missing table (without [`createTables`](#the-first-run-of-a-project)), a column of the Drizzle table that the table lacks and no change of the plan adds, or an added key without a Drizzle column, throws `InvalidRepositoryDeclaration`.

An application that starts without `migrate`, or a provider without `migrations`, compares nothing: a read or a write of a table that lacks a column fails with the [error of the driver](#driver-errors), on SQLite as on Postgres.

**The schema version.** An entity declared with `schemaVersion` stores its version under `$v` (`context.schema.key`). The provider maps that key to a column named `schema_version` (by SQL name or table key; another one with `schemaVersionColumn`), so rows round-trip it: declare `schemaVersion: integer("schema_version")` in the table. Writing `$v` to a table without it throws `InvalidRepositoryDeclaration`, and a row with `NULL` is read without `$v` (version 1 for the core).

## Codegen and extraction

The package exports the catalog entry for `@afora/codegen`, and declares it in the `"afora"` field of its package.json, which `afora check`, `afora generate` and the MCP server read in the packages a project depends on: a project that lists `@afora/drizzle` validates `{ "use": "drizzle" }` with no flag ([Catalogs](../../docs/cli.md#catalogs)). `drizzleCatalogOf`, for the tables, is given with `--providers`, which replaces the found entry:

```ts
export const providers = [
	{ name: "drizzle", module: "@afora/drizzle", export: "drizzleProvider" },
];
```

so with a module of the project that re-exports it (`export { providers } from "@afora/drizzle";` in `providers.ts`; the CLI reads `--providers` as a file), `afora generate --providers ./providers.ts` accepts, as does `afora generate` with `@afora/drizzle` in the dependencies,

```json
{
	"provider": {
		"use": "drizzle",
		"options": {
			"db": { "import": "./db.ts#db" },
			"tables": { "import": "./schema.ts#tables" }
		}
	}
}
```

and generates `drizzleProvider({ db, tables })`.

`drizzleCatalogOf({ dialect })` gives the same entry with the tables generated from the spec too (`export const providers = drizzleCatalogOf({ dialect: "sqlite" });` in `providers.ts`). For each entity whose repository is stored through the provider, codegen writes a call of `drizzleTableOf` with the `indexes` of the repository:

- with one dialect, in `schema.ts` of the output directory, which exports the tables and `tables`, by entity name; a provider without a `tables` option is given it, so `"options": { "db": { "import": "./db.ts#db" } }` is enough;
- with both (`dialect: ["sqlite", "postgres"]`), in `schema.sqlite.ts` and `schema.pg.ts`, one for each drizzle-kit config; the provider needs a `tables` option of your own that picks the tables of the database it connects to (`afora-codegen check` says so).

An entity with a [sequence](#sequences) adds the table of the counters, as `afora_sequences` of `tables`.

A spec that gives `tables` with the plain `providers` entry keeps its hand-written `schema.ts`: nothing is generated over it.

A Drizzle provider is an opaque provider: `db` and `tables` are not JSON, so `drizzleProvider` does not register a descriptor, and `extractSpec` needs an import mapping for it (`--import provider=./db.ts#provider`) instead of guessing options.

## Tests

`bun run test:drizzle` runs `providerContract` against in-memory `bun:sqlite` and PGlite, over tables written by hand and over tables of `drizzleTableOf` (with `migrations: "apply"`, so the journal too), plus a test for each rule of `drizzleTableOf` and repository-level tests (relations, soft deletion, `findPage`, `findCursor`, a command with a transaction, records that expire over a Postgres timestamp). The cases of [sequences](#sequences) over two connections of a Postgres server run when `AFORA_POSTGRES_URL` names one. The MySQL and MariaDB tests against a server run when `AFORA_MYSQL_URL` and `AFORA_MARIADB_URL` name one, as in CI.
