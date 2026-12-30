# @afora/dynamodb

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

A repository provider for [`@afora/core`](../../README.md) on one [DynamoDB](https://aws.amazon.com/dynamodb/) table. It implements the provider v2 contract (queries with `where` equality, `in` [ranges](#ranges) and [`startsWith`](#text), `orderBy`, `limit` / `offset`, `withDeleted`, `count`, unique keys) plus reads by cursor, declared indexes served from GSIs, expected versions, atomic increments, records that expire and [tenants](#tenants), and passes the `providerContract` kit of `@afora/core/testing` against DynamoDB Local. The contract and the kit are described in [docs/repositories.md](../../docs/repositories.md) and [Testing a provider](../../docs/repositories.md#testing-a-provider).

```bash
bun add @afora/core typebox @afora/dynamodb @aws-sdk/client-dynamodb @aws-sdk/lib-dynamodb
# or: npm install @afora/core typebox @afora/dynamodb @aws-sdk/client-dynamodb @aws-sdk/lib-dynamodb
```

`@afora/core` (with the query helpers of `@afora/core/adapters`), `@aws-sdk/client-dynamodb` and `@aws-sdk/lib-dynamodb` (`^3.1164.0`) are peer dependencies.

## Example

```ts
import {
	applicationOf,
	blueprintOf,
	entityOf,
	environmentOf,
	providerFrom,
	repositoryOf,
} from "@afora/core";
import { dynamoDbProvider } from "@afora/dynamodb";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";

class Entry extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.string, title: ctx.string })),
	{ name: "Entry", unique: ["slug"] },
) {}

const Entries = repositoryOf({
	entity: Entry,
	actions: ["create", "findBySlug", "findCursor", "update", "delete"],
});

const Env = environmentOf(blueprintOf((ctx) => ({ TABLE_NAME: ctx.string })));

export const App = applicationOf({
	name: "cms",
	environments: { Env },
	repositories: { Entries },
	provider: providerFrom(Env, (env) =>
		dynamoDbProvider({ table: env.TABLE_NAME, client: new DynamoDBClient({}) }),
	),
});
```

`dynamoDbProvider({ table, client, logger?, retry?, indexes? })`:

- `table`: the name of the table (below).
- `client`: a `DynamoDBClient`, or a `DynamoDBDocumentClient` made from one. A plain client is wrapped with `removeUndefinedValues`; the provider also leaves `undefined` out itself, so a document client of your own works as it is.
- `logger`: an object with `debug` and `warn` (an application's `ILogger` fits). Retries are told as `debug` `dynamodb.retry`, errors that are not afora's own as `warn` `dynamodb.error` (`{ operation, repository, error, message }`); the error is still thrown. An index write of `increment` that fails once the increment was applied is `warn` `dynamodb.indexes` (the same fields, and a `hint`), and the error is not thrown. Nothing is logged without it.
- `retry`: `{ attempts, baseDelayMs }`, 10 and 25 ms by default: how often a request DynamoDB refuses for now is sent again, with an exponential backoff (full jitter, capped at 2 s).
- `indexes`: the GSIs that serve declared indexes, by position, `["gsi1", "gsi2", "gsi3", "gsi4", "gsi5"]` by default; `false` for a table without them. See [Indexes](#indexes).

## Single-table layout

One table, with two string keys, `pk` (partition) and `sk` (sort), holds every repository:

| Item   | `pk`                        | `sk`               | Attributes                                                                  |
| ------ | --------------------------- | ------------------ | --------------------------------------------------------------------------- |
| Entity | `E#<repository name>`       | the id             | `data` (the stored value), `m`, `gsiNpk` and `gsiNsk` ([Indexes](#indexes)) |
| Marker | `U#<repository name>#<key>` | the value, encoded | `id` (of the entity holding the value)                                      |
| Counter | `S#<JSON of the repository name and the counter>` | `n` | `n`, the last number ([Sequences](#sequences)) |

The markers of a repository with a `scope` have another `pk`, with the tenant in it: see [Tenants](#tenants).

- **Keyed by the repository name** (`context.name`, `EntryRepository`), which comes from the `name` option of `entityOf` and so stays the same under minification and across Lambda containers: declare it. Two repositories never share items.
- **Unique keys other than `id`** are enforced with marker items, written in the same `TransactWriteItems` as the entity with `attribute_not_exists(pk)`. A failed marker condition is a `RepositoryUniqueViolation` on that key, a failed entity condition on insert one on `id`. An `update` moves the markers of the values that changed, and `remove` deletes them. The marker of a key that was unique and is [encrypted](../../docs/entities.md#encrypted-keys) by now is deleted by the next `update` or `remove` of its row, or by `app.migrate`.
- **Encoded values**: the sort key of a marker is the JSON of the value with object keys sorted, so `1` (`1`) and `"1"` (`"1"`) are different values, and `{ a, b }` and `{ b, a }` the same one, as the contract compares them. A marker key holds up to 1024 bytes: a longer unique value throws `DynamoDbLimitExceeded`.
- **`m`**, on the entity, lists the markers it holds. `update` and `remove` condition on it, so they move the markers of the values the item still holds; when another write came first, they read again and retry.
- `update` of an unknown id and a failed existence condition are `RepositoryEntityNotFound`.

### Reads

A read gets its candidates the cheapest way: by `id` (`BatchGetItem`), through the markers of a unique key in `where`, or by querying the partition of the repository (`Query` on `pk`, every page). Then `where`, `withDeleted`, expiry, `orderBy`, `after`, `offset` and `limit` apply in memory with the same rules as `inMemoryProvider` (`selectRows` of `@afora/core/adapters`): numbers numerically, strings by code point, dates as dates, missing values first when ascending. Reads are strongly consistent. `BatchGetItem` keys left unprocessed are asked for again with backoff, up to `retry.attempts` times (then `DynamoDbRetriesExhausted`).

One read pages in DynamoDB instead: `findMany` with a `limit`, ordered by `id` ascending (or not ordered, without `after`), with no `offset` and no `where` on `id` or a unique key, which is how the backfill of `app.migrate` and a cursor by `id` read. It queries the partition from the `after` id (`sk > :after`) with `Limit`, applies `withDeleted`, expiry and `where` in memory, and queries on (`ExclusiveStartKey`) until `limit` rows match or the partition ends, so a walk reads about each item once instead of the whole partition per page. When few items match, each request asks for more than the one before it, up to 1,000 items.

A read through a declared index queries its GSI instead of the partition (see [Indexes](#indexes)). Without one, this suits repositories of thousands of items, not millions: every other read without an id or a unique key reads the whole partition.

### Capabilities

- `keyset`: `findCursor` works (`after` is applied in memory, or by `ExclusiveStartKey` on a partition or a GSI).
- `indexes`: declared indexes are served from GSIs, unless the option `indexes` is `false`. See [Indexes](#indexes).
- `versioning`: `update` with an expected version conditions the `Put` on `data.version`; a stale one is `RepositoryConcurrencyConflict`.
- `atomic`: `increment` is one `UpdateItem` (`SET data.views = if_not_exists(data.views, 0) + :d`), conditioned on the item existing, not soft-deleted and not expired. With `create`, a missing id is inserted (a concurrent insert of the same id gets the deltas added instead), an expired item is replaced, and a soft-deleted one is `RepositoryUniqueViolation` on `id`. An increment cannot change a unique key (`InvalidRepositoryQuery`). With declared indexes, the GSI keys of the item are written by a second request once the increment is applied: a conflict on it repeats that request only, never the increment, and if it still fails the call resolves with the incremented value, warns through `logger` (`dynamodb.indexes`) and leaves the keys for `app.migrate` to repair. The AWS SDK itself sends a request again (3 attempts by default) after a timeout or a connection reset (`ECONNRESET`, `ETIMEDOUT`...), so an `UpdateItem` whose response was lost can be applied twice: an increment is not exactly-once against the network.
- `patch`: one `UpdateItem` with every condition in it: the item exists, is not soft-deleted, not expired, of the tenant, and matches `where`. An item that does not is `undefined`. The keys of the GSIs follow in a second write: a conflict there repeats only that write, and when it keeps failing the patch stands, `dynamodb.indexes` is logged and `app.migrate` repairs the keys. A patch cannot change a unique key, whose marker is another item (`InvalidRepositoryQuery`): give the accounts of [`changeEmail`](../../docs/auth.md#a-verified-email) the action `update` too.
- `expiry`: reads leave out records whose date is at or before `query.now`, unless `withExpired`. Expired items stay in the table and keep their unique values; the `UpdateItem` of `increment` compares the dates as strings, so keep them in UTC ISO 8601 (`toISOString()`, as the entity writes them).
- `scopes`: a repository can declare a `scope`, which keeps its tenants apart. See [Tenants](#tenants).
- `sequences`: `create` assigns the numbers of a `ctx.sequence`. See [Sequences](#sequences).
- `transactions` is **not** a capability: DynamoDB writes up to 100 items at once, without reads in between, so `commandOf({ transaction: true })` cannot run on it.
- `groups` is **not** a capability: the children of many parents are a query for each here, so a read with [`include`](../../docs/repositories.md#include) throws `InvalidRepositoryDeclaration`, and a step with it is refused when the application is declared or starts. Read the children with a query of their own, over an index that starts with the key of the parent.
- `aggregates` is **not** a capability: DynamoDB adds up no rows, so a repository with the action [`aggregate`](../../docs/repositories.md#aggregate) throws `InvalidRepositoryDeclaration` when it is declared, before any request. Keep the number where it is read, in an entity of its own that `increment` changes as the rows are written: one with an id of its own by day, with `{ orders: 1, revenue: order.total }` and `create` for the first of the day.
- `search` is **not** a capability: DynamoDB finds no word inside a text, so a repository with an index with [`search`](../../docs/repositories.md#full-text-search), as the formula `searchable` gives, throws `InvalidRepositoryDeclaration` when it is declared, before any request. Search in a service of its own.
- `many` is **not** a capability: DynamoDB writes by key, and a transaction holds 100 items and no query, so a repository with the action [`patchMany`, `incrementMany` or `deleteMany`](../../docs/repositories.md#writes-over-many-rows) throws `InvalidRepositoryDeclaration` when it is declared, before any request. Read a page with `findMany` and a `limit`, and `patch`, `increment` or `delete` each entity: each write is atomic, and the page as a whole is not.
- `generatedIds` is **not** a capability: DynamoDB has no auto-increment, so an entity declared with `Serial` ids cannot be created through it (`repositoryOf` with `create` throws `UnsupportedIdentity`). Use UUIDs (the default), `Uuid` or a natural `Key`.

## Tenants

A repository declared with `scope: { key, context }` (see [Tenants](../../docs/repositories.md#tenants)) holds its unique keys inside each tenant, and refuses to write a row of another one:

- **Markers by tenant.** The `pk` of a marker is `T#` and the JSON of the repository name, the unique key, the key of the scope and the tenant, `T#["EntryRepository","slug","projectId","p1"]`; its `sk` is the encoded value, as ever. The JSON keeps the parts and their types apart whatever text they hold (the tenant `1` is not `"1"`), and no marker of a repository without a scope starts with `T#`. The item of the entity holds the tenant in `m` too, `["projectId","p1",{"slug":"\"home\""}]`. Its `pk` does not change: `id` stays unique in the whole table. Nothing changes in the items of a repository without a scope.
- **Writes.** `update`, `remove` and `increment` have the tenant of the call in the condition of the write itself (`data.<key> = :tenant`), so a row that changes tenant after it was read is not written. `TenantMismatch` comes before a version conflict, and covers soft-deleted and expired rows.
- **`increment` does not move markers.** It changes the item alone, so it can change neither a unique key nor the key of the scope (`InvalidRepositoryQuery`), and a row whose markers are still to be moved keeps them as they are.
- **Reads** by a unique key find the marker by the tenant in `where`, which a scoped repository always gives. Without a tenant (a read of the provider over all of them), they read the partition.
- **Indexes.** Start them with the key of the scope, `{ where: ["projectId", "type"] }`, so that each tenant has its own partition of the GSI. Without an index, a listing reads the items of every tenant in the partition of the repository and leaves out those of the others.
- **The limit.** The repository name, the two keys and the tenant share the 2048 bytes of a partition key; past it, the write throws `DynamoDbLimitExceeded`.

### A repository without the scope over the same entity

An application can declare a second repository of the entity with no `scope`, for work over every tenant. On DynamoDB it is for reading:

- It reads the rows by id, by listing, by index and by `count`. Its `findBy<Key>`, and any read whose `where` names a unique key, does not find them, as it looks for markers without a tenant.
- Its `update`, `delete` and `increment` of a row written with a scope throw `InvalidRepositoryDeclaration`, and write nothing: they would lose the marker of its tenant. Write through the scoped repository.
- Do not give it `create`. A row it creates holds its unique values in the whole table, not in its tenant, so the scoped repository finds it by them only after `app.migrate`, and its next instance refuses calls until then.

For the same reason a scope cannot be taken back in place: two tenants may hold one value. To do it, copy the rows with `migrateTable` ([below](#adopting-a-table-written-by-hand)), which throws for a value held twice.

### Scoping a repository that has data

The rows written before the `scope` hold markers without a tenant, at `U#<repository name>#<key>`. `app.migrate({ mode: "apply" })` moves them to the tenant of each row, with no change of shape needed:

1. Declare the `scope`. If the key is new in the entity, give the rows their value with its `fill`, `renamedFrom` or an `upgrade` step.
2. Stop the instances of the previous version, which would write markers without a tenant again.
3. Run `app.migrate({ mode: "apply" })` from the new version, then let it take requests. It can run again if it stops halfway, and changes nothing once it is done.

- **Until then, calls are refused.** Before its first write and its first read by a unique key, a scoped repository looks for markers without a tenant, and throws `InvalidRepositoryDeclaration` while there are any. Reads by id, listings and counts work. This costs one `Query` with `Limit: 1` for each unique key (but `id` and the key of the scope), all at once, once for each provider instance and repository: a partition found empty is not asked for again. `app.migrate` itself is not stopped.
- **A row without the tenant** is not moved, and is reported as `invalid` by `app.migrate`. Its markers stop the repository until it has one: give it with an `upgrade` step.
- **Two rows of one tenant with the same value** (a row created before the move by an application that did not check) throw `DynamoDbDuplicateInTenant`, with the key and the two ids, never the value. Change or remove one, then run it again.
- **A row written back** by an instance of the previous version, after the move, has its markers repaired by its next `update`, or by `app.migrate`.
- **A large table** costs one transaction for each row moved. With a `logger`, `dynamodb.scope` gives how many were.

Changing the key of the scope of a repository with data needs the same steps, since every row has to be rewritten. Here only writes are refused (`InvalidRepositoryDeclaration`, for each row of the previous scope): a `findBy<Key>` does not find the rows still to be moved, and a `create` can take their values. So run `app.migrate` before the application takes requests.

To switch to a new table instead, give `migrateTable` ([below](#adopting-a-table-written-by-hand)) the contexts with their scope, `{ entity, name, unique, scope: { key: "projectId" }, env: {} }`: it writes every row with the markers of its tenant, and leaves the old table as it was. The rows must have the key of the scope first.

With the option [`legacy`](#adopting-a-table-written-by-hand), a legacy marker has no tenant, so it holds its value in every one until its entity is moved. `app.migrate` moves both at once.

## Sequences

An entity with a [`ctx.sequence`](../../docs/repositories.md#sequences) keeps the last number of each parent (and tenant) in an item of the same table, in a partition of its own, so nothing has to be created. `create` adds 1 to it with one `UpdateItem`, then writes the entity.

- **Unique and increasing, not always consecutive.** The number is taken before the entity is written. A `create` that fails after that (a unique value already held, a lost connection, a request the SDK sends twice) leaves a gap, and never repeats a number.
- **The first `create`** of a repository reads its partition once, to start each counter after the highest number stored, and leaves an item that says so. Later ones, from any process, read nothing: a new parent starts at 1. Until that item is there, a version of the application that computes its own numbers must no longer be writing them.
- **A counter is one item**, so creates under one parent are bound by what DynamoDB writes to one item, about 1,000 a second. The values it is counted by make its partition key: past 2048 bytes, `create` throws `DynamoDbLimitExceeded`.
- `migrateTable` copies the counters of a context that has `sequences`, with a `Scan` of the table it reads.

## Indexes

A repository declares its access patterns with `indexes` (see [Indexes](../../docs/repositories.md#indexes)); the provider serves them from the GSIs of the table:

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		type: ctx.string,
		status: ctx.string,
		publishedAt: ctx.optionalOf(ctx.string),
		ownerSub: ctx.string,
	})),
	{ name: "Entry" },
) {}

const Entries = repositoryOf({
	entity: Entry,
	actions: ["findMany", "findCursor"],
	indexes: {
		byTypeStatus: { where: ["type", "status"], orderBy: "publishedAt" }, // gsi1
		byOwner: { where: ["ownerSub"] }, // gsi2
	},
});
```

- **By position.** The first index a repository declares is served by `gsi1`, the second by `gsi2`, and so on. The GSIs are shared by every repository, as the table is: a new index, or a new repository, needs no change to the table.
- **Keys on the entity item.** Each `Put` writes, for each index whose `where` values the entity has, `gsiNpk = I#<repository name>#<index>#<where values, encoded>` and `gsiNsk` = the `orderBy` value, encoded so that it sorts as `orderBy` does (numbers by value, strings by code point, a missing value first), then the id; the id alone without an `orderBy`. An entity with a missing `where` value is left out of that index, since no query matches a missing value. No marker or extra item is written.
- **Reads.** A read that `explain` plans as `index` is one `Query` on the GSI, never on the partition; `count` and `findOne` too. With an order the GSI holds (the `orderBy` of the index, then `id` the same way), `findMany` with a `limit` and `findCursor` page in DynamoDB: `Limit`, `ScanIndexForward` from the direction, `ExclusiveStartKey` from `after`. The other conditions, soft delete and expiry are applied to each page, which is read on until it is full, so a cursor reads about each item once. Any other order reads the partition of the index and orders it in memory.
- **Sensitive keys.** An index may name a `sensitive` key in its `where` (see [Indexes](../../docs/repositories.md#indexes)). Its partition key then holds `#` and the SHA-256 (hex) of the encoded `where` values instead of the values: equality still finds the entity, and the value stays out of the key attributes, which DynamoDB shows in more places than the item (the console, CloudWatch Contributor Insights, stream keys). The item's `data`, and the copy the GSI projects, still hold the value, as any stored value. A sensitive key cannot be the `orderBy` of an index, since the sort key would hold it: `repositoryOf` refuses it, and so does the provider. A hash of a low-entropy value can be reversed by trying every value, so store such a value as a keyed hash in the first place. The marker of a unique sensitive key keeps its encoded value as the sort key, as in 27.0.
- **Consistency.** A GSI is eventually consistent: a write shows in an index read a moment later. Reads by id and by unique key stay strongly consistent.
- **The cap.** A repository declares at most as many indexes as there are GSIs, five by default. One more throws `InvalidRepositoryDeclaration` on its first read or write.
- **The option.** `indexes: ["byA", "byB"]` names the GSIs, by position (keys `byApk`, `byAsk`...); the number of names is the cap. `indexes: false` is for a table without GSIs: reads by an index query the partition as before, nothing is written for them, and `capabilities.indexes` is `false`.
- **Costs.** Each GSI an item is in costs a write of its own on every `Put` that changes its keys, and the storage of a copy of the item (projection `ALL`). A read costs what it reads in its index partition, not in the whole repository.

### Ranges

A [range](../../docs/repositories.md#ranges) (`gt`, `gte`, `lt`, `lte`) is served where the table can answer it:

- **On the `orderBy` of the index that serves the query**, as a `BETWEEN` on the sort key of the GSI, so only the items in the range are read. An index with an empty `where` serves ranges alone, `{ where: [], orderBy: "createdAt" }`: all its items share one partition key of the GSI, which takes up to 1,000 writes a second.
- **Beside `id` or a unique key**, on any key: the range filters the items they find.

Any other range throws `InvalidRepositoryQuery` before a request is sent, with the index to declare in its message. That includes a range of a second key beside an index: read the range of the index and filter the rest in your code.

### Or and not

[`or` and `not`](../../docs/repositories.md#or-and-not) filter the items that `id`, a unique key or a declared index finds by the other conditions, so a page may read more items than it gives. Alone they throw `InvalidRepositoryQuery` before a request is sent: the branches of an `or` are not read one by one, so make one query for each and merge them in your code.

### Text

[`startsWith`](../../docs/repositories.md#text) is served by an index declared for it, `{ where: ["country"], startsWith: "name" }`: the sort key of its GSI holds the start of the folded text (200 characters), then the id. A search reads the items whose text starts so, in the partition of the `where` values, and orders and pages them in memory; one of few letters over many items reads them all. With `exact: true` it is a range of the `orderBy` of an index. Beside `id` or a unique key it filters what they find. Anything else, and `contains` anywhere, throws `InvalidRepositoryQuery` before a request is sent.

An item written before the index was declared would be missed, so the first search of a table reads the partition of the repository until it finds one, and throws `InvalidRepositoryQuery` that names `app.migrate`. When there is none, or once `app.migrate({ mode: "apply" })` has written them, an item of its own says so (`S#["<repository name>",["text",...]]`), and no search reads the partition again. So run `app.migrate` after declaring the index, and again after the last instance of a version without it has stopped, or when it comes back after a version without it.

### Backfill

Items written before an index was declared, or by a provider with `indexes: false`, have no GSI keys. `app.migrate({ mode: "apply" })` calls the provider's `migrate`, which reads the partition of each repository once and writes the missing or stale keys with one `UpdateItem` per item that needs it, conditioned on the indexed values it read. Run it after declaring an index, before reading through it. An `update` of an item writes its keys as well.

## Limits

- **100 items per write**: an entity and the markers of its unique keys are written in one transaction, so an entity with more than 99 present unique values throws `DynamoDbLimitExceeded` (it is never split, since the parts would not be atomic).
- **400 KB per item**, DynamoDB's own limit, for the stored value.
- **1024 bytes per sort key**: an id, an encoded unique value, or the encoded order value and the id of an index. A partition key of an index (the repository, the index and its `where` values) holds up to 2048 bytes. Past either, the write throws `DynamoDbLimitExceeded`.
- **As many indexes per repository as GSIs**: five by default.

## Schema evolution

DynamoDB has no schema to change, so `migrate` only writes the keys of declared indexes ([Backfill](#backfill)) and moves the items of a [legacy layout](#adopting-a-table-written-by-hand), and a change of an entity relies on the upgrade on read and the backfill of `app.migrate` (see [Schema evolution, issue #28](https://github.com/afora-framework/core/issues/28)):

- The schema version key (`$v`, `context.schema.key`) and any other key of the stored value are kept as they are in `data`, so rows round-trip it.
- An entity renamed with `previousNames: ["Post"]` reads its old rows from the partition of the old repository name (`E#PostRepository`), since every item is keyed by `context.name`; the backfill writes them under the new name.
- The backfill writes an item only while it is still the one it read, in the condition of the write, so the application may keep writing meanwhile. See [While the application writes](../../docs/schema-evolution.md#while-the-application-writes).

## Adopting a table written by hand

An application that wrote its own DynamoDB provider before this package may hold its entities and markers under other keys. afora-cms is one: its entities are at `E#<record name>` (`E#Entry`), its markers at `U#<record name>#<key>` with the value as `String(value)`, and its entity items have `data` without `m`. The option `legacy` (type `DynamoDbLegacyLayout`) describes that layout, and the provider reads it and moves it while the application runs:

<!-- docs:code context
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
declare const client: DynamoDBClient;
-->
```ts
import { recordNameOf } from "@afora/core";
import { dynamoDbProvider } from "@afora/dynamodb";

const provider = dynamoDbProvider({
	table: "cms",
	client,
	legacy: {
		entityPk: (context) => `E#${recordNameOf(context.entity)}`,
		markerSk: (value) => String(value),
		// markerPk: (context, key) => ..., by default `U#<name>#<key>` for an entityPk of `E#<name>`
	},
});
```

- **Reads** see both layouts. By id, the current key is read, then the legacy one, then the current one again when neither held it (another instance may move the entity between the two reads); by a unique key or a list of ids, the current and the legacy keys are read in one `BatchGetItem`, and the current key of a value found at neither is read again, for the same reason; a listing or a `count` reads the legacy partition, then the current one, so an entity moved meanwhile is in one or the other, an id found in both keeping its current item. While the legacy partition holds an entity, a read by a declared index and a page in id order read both partitions whole, since legacy items have no GSI keys: one `Query` with `Limit: 1` says so before each read. That costs what the whole repository costs to read, on every such read, until the move ends: run `app.migrate({ mode: "apply" })` right after deploying the option, and drop the option once it is done, which also drops the `Query` before each read.
- **Writes** go to the current keys. An `insert` checks, in its transaction, that neither the legacy entity of its id nor the legacy marker of any of its unique values exists (`ConditionCheck`), so a value held in either layout is a `RepositoryUniqueViolation`. An `update` of a legacy entity writes the current entity and its markers and deletes the legacy entity and its markers in one transaction, conditioned on the legacy entity being as it was read; an `update` that takes a new unique value checks its legacy marker too. `remove` deletes a legacy entity and its legacy markers. `increment` moves a legacy entity first.
- **Uniqueness holds during the move.** Each write that takes a value conditions on both its current marker and its legacy marker inside one transaction, and a move deletes the legacy marker in the same transaction that writes the current one, so two writes of one value cannot both pass, whichever layout holds it. A legacy marker is deleted only when it is absent or names the entity moved: a duplicate the old provider let in (two entities with one value) is refused with `RepositoryUniqueViolation` instead of taking the value from the entity its marker names. Resolve such duplicates by hand.
- **`app.migrate({ mode: "apply" })` moves the rest.** Its call of `migrate` moves every entity left in the legacy partition of each repository, then deletes the legacy markers whose entity is no longer there (moved, removed, or left behind by a race of the old provider), then writes the GSI keys of the [Backfill](#backfill). Moved items get their GSI keys as they are written. Run it again at any time: what is moved is not moved twice.
- **Counting.** `provider.legacyRemaining(context)` gives how many entities of a repository are still in the legacy layout; it exists only with the option. `app.migrate` reports it for each entity as `legacyRemaining` (with `@afora/core` 27.1 or later): in `check`, what `apply` would move; in `apply`, what is left once the move ran, 0 when it is done.
- **When to drop the option.** Once `legacyRemaining` gives 0 for every repository and no instance of the old provider writes to the table, remove `legacy`: reads stop looking at the legacy keys. Stop the old provider before deploying the option; a legacy item written after the move is read but not moved until `app.migrate` runs again.

To copy instead of moving in place, for an application that can stop writes or switch to a new table, `migrateTable` copies the entities of the given repositories from one table to another in the current layout, with their markers and GSI keys, and leaves the source as it was:

<!-- docs:code context
import { blueprintOf, entityOf } from "@afora/core";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
declare const client: DynamoDBClient;
class Entry extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.string })),
	{ name: "Entry", unique: ["slug"] },
) {}
-->
```ts
import { recordNameOf } from "@afora/core";
import { migrateTable } from "@afora/dynamodb";

const report = await migrateTable({
	client,
	from: "cms",
	to: "cms-v2",
	contexts: [
		{ entity: Entry, name: "EntryRepository", unique: ["id", "slug"], env: {} },
	],
	legacy: {
		entityPk: (context) => `E#${recordNameOf(context.entity)}`,
		markerSk: String,
	},
});
// report.repositories.EntryRepository: { copied: 2, existing: 0 } (MigrateTableReport)
```

A context is what a repository gives its provider: the entity, the repository name, its unique keys and its `indexes`. Each entity is written as `insert` writes it, so a unique value two source entities share throws `RepositoryUniqueViolation`; an entity the target already holds is left as it is, so running it again changes nothing.

## The table

`PAY_PER_REQUEST`, string `pk` and `sk`, and the five GSIs of [Indexes](#indexes) (leave them out, with `indexes: false`, if no repository declares an index). With the AWS CDK:

<!-- docs:code skip: needs aws-cdk-lib (about 150 MB) for this one block; the CloudFormation below declares the same table -->
```ts
import { RemovalPolicy } from "aws-cdk-lib";
import { AttributeType, Billing, TableV2 } from "aws-cdk-lib/aws-dynamodb";

const table = new TableV2(this, "Table", {
	partitionKey: { name: "pk", type: AttributeType.STRING },
	sortKey: { name: "sk", type: AttributeType.STRING },
	billing: Billing.onDemand(),
	pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
	removalPolicy: RemovalPolicy.RETAIN,
	globalSecondaryIndexes: [1, 2, 3, 4, 5].map((n) => ({
		indexName: `gsi${n}`,
		partitionKey: { name: `gsi${n}pk`, type: AttributeType.STRING },
		sortKey: { name: `gsi${n}sk`, type: AttributeType.STRING },
	})), // projection ALL, the default
});
table.grantReadWriteData(handler); // GetItem, BatchGetItem, Query, PutItem, UpdateItem, DeleteItem, TransactWriteItems
handler.addEnvironment("TABLE_NAME", table.tableName);
```

With CloudFormation:

```yaml
Resources:
  Table:
    Type: AWS::DynamoDB::Table
    DeletionPolicy: Retain
    UpdateReplacePolicy: Retain
    Properties:
      BillingMode: PAY_PER_REQUEST
      AttributeDefinitions:
        - { AttributeName: pk, AttributeType: S }
        - { AttributeName: sk, AttributeType: S }
        - { AttributeName: gsi1pk, AttributeType: S }
        - { AttributeName: gsi1sk, AttributeType: S }
        # ... gsi2pk, gsi2sk up to gsi5pk, gsi5sk
      KeySchema:
        - { AttributeName: pk, KeyType: HASH }
        - { AttributeName: sk, KeyType: RANGE }
      GlobalSecondaryIndexes:
        - IndexName: gsi1
          KeySchema:
            - { AttributeName: gsi1pk, KeyType: HASH }
            - { AttributeName: gsi1sk, KeyType: RANGE }
          Projection: { ProjectionType: ALL }
        # ... gsi2 up to gsi5, the same way
      PointInTimeRecoverySpecification:
        PointInTimeRecoveryEnabled: true
```

The provider needs `dynamodb:GetItem`, `BatchGetItem`, `Query`, `PutItem`, `UpdateItem`, `DeleteItem` and `TransactWriteItems` on the table, and `Query` on its indexes (`<table arn>/index/*`; `grantReadWriteData` covers both).

## Codegen and extraction

The package exports the catalog entry for `@afora/codegen`, and declares it in the `"afora"` field of its package.json, which `afora check`, `afora generate` and the MCP server read in the packages a project depends on ([Catalogs](../../docs/cli.md#catalogs)):

```ts
export const providers = [
	{ name: "dynamodb", module: "@afora/dynamodb", export: "dynamoDbProvider" },
];
```

`client` is not JSON, so `dynamoDbProvider` is an opaque provider: give it to codegen as an import (`{ "import": "./provider.ts#provider" }`), and to `extractSpec` as an import mapping.

## Tests

`bun run test:dynamodb` runs `providerContract` against DynamoDB Local, with a fresh table per case, plus repository-level tests and unit tests of the encoding, the error mapping and the retries. The contract also runs on a DynamoDB in memory that evaluates the expressions the provider writes. Without `DYNAMODB_ENDPOINT`, the tests that need DynamoDB Local are skipped with a message:

```bash
docker run --rm -p 127.0.0.1:8000:8000 amazon/dynamodb-local
DYNAMODB_ENDPOINT=http://localhost:8000 bun run test:dynamodb
```

## Later

- The expiry of records as DynamoDB TTL (a number attribute in seconds), so expired items are purged.
- Paging the partition query by `limit` for orders other than `id` (it needs a GSI on the order key).
