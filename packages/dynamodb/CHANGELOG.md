# Changelog

## 27.2.0-beta.7 — 2026-12-28

- `where`, `orderBy` and declared indexes on one language of a localized field, `title.pt` (#677).

## 27.2.0-beta.6 — 2026-12-27

- A repository with an index with `search` is refused when it is declared: DynamoDB finds no word inside a text (#662).
- `app.migrate`, an `update` and a `remove` delete the marker of a key that was unique and is encrypted by now, and `app.migrate` the keys of an index no longer declared, in the rows of an entity with encrypted keys. It leaves every other attribute of the item, and one that has the name of an index and no key of afora in it.

## 27.2.0-beta.5 — 2026-12-25

- `capabilities.operators` lists `gt`, `gte`, `lt` and `lte`: a range of the `orderBy` of the index that serves a query is a `BETWEEN` on the sort key of its GSI. Beside `id` or a unique key a range filters what they find. Anywhere else it is refused with `InvalidRepositoryQuery`, since it would read the whole partition (#659).
- A range is read through a declared index ordered by its key, also when another index matches more keys by equality (#659).
- `startsWith` in a `where`, regardless of case and accents, through an index declared with `startsWith`, whose sort key holds the folded text. A search of a table with items from before the index is refused until `app.migrate` writes them. `contains` is refused with `InvalidRepositoryQuery` before a request is sent. See [Text](README.md#text) (#660).
- `or` and `not` in a `where` filter what `id`, a unique key or a declared index finds. Alone they are refused with `InvalidRepositoryQuery` before a request is sent, and so are both with `indexes: false` unless beside `id` or a unique key: `explain` gives such a query as a `scan` (#661).
- The provider has `ping()`, for readiness checks: a `GetItem` of a key no item has (#680).

## 27.2.0-beta.4 — 2026-12-22

- `include` is refused over this provider, which has no `capabilities.groups`: the children of many parents would take a query for each (#355).
- `patch`: `capabilities.patch` is `true`. One conditional `UpdateItem`, then the keys of the GSIs; a conflict on that second write repeats only it. A patch cannot change a unique key (#608).

## 27.2.0-beta.3 — 2026-12-22

- Sequences (#353): `capabilities.sequences` is `true`. The numbers are unique and increasing, kept in items of the same table; a create that fails may leave a gap. `migrateTable` copies the counters. See [Sequences](README.md#sequences).

## 27.2.0-beta.2 — 2026-12-21

- `remove` reads `expectedVersion`: a hard delete of a versioned entity with the version it expects removes the item only at that version, in the condition of the write, and throws `RepositoryConcurrencyConflict` otherwise (#371).

## 27.2.0-beta.1 — 2026-12-19

### Added

- Repositories with a `scope` (#352): `capabilities.scopes` is `true`. Their unique keys hold inside each tenant, with markers that include it, and `update`, `remove` and `increment` refuse the row of another tenant with `TenantMismatch`, checked in the condition of the write. Repositories without a scope write the same items as before. See [Tenants](README.md#tenants).
- A repository that has data and becomes scoped needs `app.migrate({ mode: "apply" })`, which moves its markers. Until then its writes and its reads by a unique key throw `InvalidRepositoryDeclaration`; two rows of one tenant with the same value throw the new `DynamoDbDuplicateInTenant`. See [Scoping a repository that has data](README.md#scoping-a-repository-that-has-data).
- A repository without the scope over the same entity reads the rows, and is refused their writes.
- The layout of the declared indexes is kept by entity and indexes, so a scoped repository, which gives each call a context of its own, does not make it again.

### Changed

- A page of `findMany` or `findCursor` whose filter few rows match asks for more items in each request, up to 1,000, instead of a few at a time: 10 requests instead of 250 for one row in 5,000.
- A write accepts the marker of a unique value the row itself already holds.

## 27.1.0-rc.4 — 2026-12-26

A candidate of 27.1.0, with no changes since 27.1.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.3 — 2026-12-23

### Fixed

- `increment` no longer adds its deltas twice when the write of the index keys that follows conflicts with another transaction (#524). Once the increment is applied only the index write is repeated, from a fresh read of the row; if it still fails, `increment` resolves with the incremented value and warns (`dynamodb.indexes`) that `app.migrate` repairs the index keys.
- The backfill of `app.migrate` writes an item only while it is still the one that was read, in the condition of the write. Numbers are compared with every digit stored, of which an `increment` with decimals may leave more than JavaScript reads.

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

- Declared `indexes` are served from the GSIs of the table, `gsi1` to `gsi5` by position (#260). `capabilities.indexes` is `true`; the option `indexes` names the GSIs, or is `false` for a table without them. An item holds `gsiNpk` and `gsiNsk` for each index whose `where` values it has; a read by an index is one `Query` on its GSI, and a cursor over it pages with `Limit` and `ExclusiveStartKey`. `migrate`, which `app.migrate({ mode: "apply" })` calls, writes those keys on the items written before an index was declared. A repository that declares more indexes than there are GSIs throws `InvalidRepositoryDeclaration` on first use. An index with a `sensitive` key in its `where` (#195) has a partition key holding the SHA-256 of its values instead of the values, and one ordered by a sensitive key is refused. See [Indexes](README.md#indexes).

- A table written by a hand-written provider is adopted in place (#261). The option `legacy: { entityPk, markerSk, markerPk? }` describes its keys (afora-cms: `E#<record name>`, markers `U#<record name>#<key>` by `String(value)`, `data` without `m`). Reads by id, by unique key, listings and counts see both layouts; writes go to the current keys and delete the legacy entity and markers in the same transaction; a value held by a legacy marker blocks an insert or an update, checked inside the transaction. `migrate`, which `app.migrate({ mode: "apply" })` calls with its plan, moves the legacy entities, deletes the legacy markers no entity holds, then writes the GSI keys. `provider.legacyRemaining(context)` counts the entities left, and `app.migrate` reports that count for each entity as `legacyRemaining` (with `@afora/core` 27.1). `migrateTable({ client, from, to, contexts, legacy })` copies a table to another one in the current layout, leaving the source as it was; it runs again without changes. See [Adopting a table written by hand](README.md#adopting-a-table-written-by-hand).

### Changed

- `selectRows` and `matchesQuery` are imported from `@afora/core/adapters`, where they are stable (#262); `@afora/core/experimental` keeps them, deprecated, for one release. Nothing changes for an application.

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

### Security

- **Breaking.** A missing value (`undefined` or `null`) in `where` matches no row, also inside `in`, and the table is not read for it. See the [root CHANGELOG](../../CHANGELOG.md). (SEC-46)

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

- The provider does not advertise `capabilities.generatedIds`: a repository with `create` of an entity declared with `Serial` throws `UnsupportedIdentity` when it is declared. The README says so.

### Added

- First version (#33). `dynamoDbProvider({ table, client, logger?, retry? })`, an `IRepositoryProvider` v2 on one DynamoDB table (`pk` / `sk`), started from the provider of afora-cms: entities at `E#<repository name>`, unique keys other than `id` enforced by marker items (`U#<repository name>#<key>`) written in the same transaction as the entity.
- Items are keyed by `context.name`, so two repositories never share items (the contract case "keeps tables of different contexts apart" passes) and the rows of a previous name stay readable under it.
- Marker values are encoded as JSON with sorted keys, so `1` and `"1"` do not collide and structured values are compared by structure.
- `update` and `remove` condition on the markers the item holds and retry when another write came first; a failed existence condition is `RepositoryEntityNotFound`, a failed marker condition `RepositoryUniqueViolation`.
- A write of more than 100 items is rejected with `DynamoDbLimitExceeded`; keys left unprocessed by `BatchGetItem` and conflicting transactions are retried with exponential backoff, up to `retry.attempts` (`DynamoDbRetriesExhausted`).
- Filtering, ordering and paging with `selectRows` of `@afora/core/experimental`, so expiry and dates order as in `inMemoryProvider`.
- `findMany` ordered by `id` ascending with a `limit` (the walk of `app.migrate`, cursors by `id`) queries the partition from the `after` id with `Limit` and goes on until `limit` rows match, instead of reading the whole partition for every page.
- `capabilities`: `keyset`, `versioning` (a conditional `Put` on `data.version`), `atomic` (one `UpdateItem`; inserts or replaces an expired item with `create`) and `expiry`. No `transactions`.
- `migrate` is a no-op: `$v` and any other key are stored in the item data as they are.
- `providers`, the `@afora/codegen` catalog entry `{ name: "dynamodb", module: "@afora/dynamodb", export: "dynamoDbProvider" }`.
- Verified by `providerContract` on DynamoDB Local (in CI as a service container), and by repository-level and unit tests.
