# Schema evolution

Every read parses the stored row against the current blueprint, so a blueprint change meets the rows written before it: a new required key is `required`, a removed one `undeclared_key`, and one stale row fails the whole `findMany` with `InvalidRepositoryData`. Schema evolution is what an entity declares so that its old rows are still read, and how they are rewritten for good.

Some changes need nothing, some need a declaration, and none deletes data unless asked:

| Blueprint change                                                             | Class                                     | What afora does                                                                              |
| ---------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------- |
| New optional key                                                             | Automatic                                 | Nothing                                                                                      |
| New required key with a `fill`                                               | Automatic                                 | Fills it on read                                                                             |
| Required key made optional                                                   | Automatic                                 | Nothing                                                                                      |
| Constraint loosened (an enum gains a value, a larger `max`, a smaller `min`) | Automatic                                 | Nothing                                                                                      |
| Metadata (`description`, `sensitive`, `change`...)                           | Automatic                                 | Nothing                                                                                      |
| Key removed                                                                  | Automatic on read, destructive on rewrite | Left out on read; `app.migrate` removes it from the rows only with `destructive: true`       |
| New required key without a `fill`                                            | Declared                                  | Needs a `fill` or an `upgrade` step                                                          |
| Key renamed                                                                  | Declared                                  | `renamedFrom: "old"`; without it, it reads as a removal plus an addition                     |
| Type changed, key split or merged, reference retargeted                      | Declared                                  | Needs an `upgrade` step                                                                      |
| Constraint tightened (an enum loses a value, a smaller `max`, made required) | Declared, then checked                    | An `upgrade` step or a `fill`; `app.migrate({ mode: "check" })` lists the rows that break it |
| New unique key                                                               | Checked                                   | `app.migrate({ mode: "check" })` before it is enforced                                       |
| Key encrypted, or a new encryption key                                       | Declared                                  | `encrypted`, with `acceptPlain` while rows are in clear; `app.migrate` rewrites the rows ([Encrypted keys](entities.md#encrypted-keys)) |
| Entity renamed (`name`)                                                      | Declared                                  | `previousNames: ["Old"]`; `app.migrate` moves the rows; without it `start({ lock })` fails   |

The [API keys](auth.md#api-keys) of an entity that is renamed this way still work (revoke one that must end, instead of deleting it, until the rename is [finished](#appmigrate)), and their callers have a new subject, `apiKey:<Entity>:<id>`.

Nested blueprints, records and the items of lists follow the same rules, key by key.

## fill and renamedFrom

Two options of `.with()` (and of `ctx.<property>(options)`) describe a key to the rows stored before it:

```ts
import { blueprintOf, entityOf } from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text.with({ renamedFrom: "name" }),
		locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
	})),
	{ name: "Entry" },
) {}
```

- `fill` is the value a key gets when a stored row lacks it (`undefined`; a stored `null` is kept). Unlike `default`, which is only the [demo value](properties.md), it fills real data, on read and in a backfill. An object is copied for each row.
- `renamedFrom` is the key that held the value before: when a row lacks the key and has the old one, the value moves.

Both are kept in the property's lineage, so `app.describe()` and `afora.json` carry them.

## schemaVersion and upgrade

A change that a `fill` cannot express (a type changed, a key split, a value computed from others) is an `upgrade` step between two versions of the entity:

```ts
import { blueprintOf, entityOf } from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text.with({ renamedFrom: "name" }),
		slug: ctx.slug,
		tags: ctx.listOf(ctx.slug),
		locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
	})),
	{
		name: "Entry",
		schemaVersion: 3,
		upgrade: {
			2: (data) => ({ ...data, slug: data.path }), // v1 -> v2
			3: (data) => ({ ...data, tags: String(data.tags ?? "").split(",") }), // v2 -> v3
		},
	},
) {}
```

- `schemaVersion` is a positive integer, 1 when absent. It is not `versioned`, which is [optimistic concurrency](entities.md#versioned-entities).
- With `schemaVersion`, every write stores it in the row under `SCHEMA_VERSION_KEY` (`"$v"`), and reads strip it before parsing. A row without it is version 1. The key is never a key of the entity; an entity with `schemaVersion` cannot declare `$v` (`ReservedEntityKey`), any other can.
- `upgrade[n]` takes the stored data of version `n - 1` (frozen, without `$v`) and gives that of version `n`. Steps are optional: a version with nothing to convert has none.
- Invalid options throw `InvalidEntitySchemaVersion` when the entity is declared: a `schemaVersion` that is not a positive integer, a step that is not a function or reaches a version outside `2..schemaVersion`, a previous name that is not an identifier or is the entity's own. An entity without `name` is named by its class, which `entityOf` does not know yet: a previous name equal to it throws when its repository is declared (`repositoryOf`), and `app.migrate` never reads the entity's own name as a previous one.

## What a read does

For an entity that declares `schemaVersion`, `previousNames`, or a key with `fill` or `renamedFrom` (at any depth), every row a repository reads, its own and those of the entities it holds through relations, is brought up before it is parsed:

1. `$v` is taken out; a row without it is version 1. A version that is not a positive integer, or one above `schemaVersion` (written by newer code), throws `InvalidRepositoryData` caused by `InvalidStoredSchemaVersion`.
2. Each `upgrade` step runs, from the stored version + 1 up to `schemaVersion`.
3. The automatic steps of the current blueprint run, recursively: each `renamedFrom` moves its key, each missing key with a `fill` gets it, and the keys the blueprint no longer declares are left out.

The steps run first because each one is written against the shape of the version it upgrades from: run after the automatic steps, `upgrade[2]` above would find `path` already dropped and `slug` filled. The automatic steps hold for the current blueprint whatever the version, so running them last also covers a `fill` or a rename added without a new version.

Every other entity is read as before, at no cost: whether an entity needs this is worked out once and cached.

Writes store the current shape (and `$v`), so the rows converge as they are written. Until then:

- A query filters and orders on the stored rows: `where: { locale: "pt" }` does not match an old row that lacks `locale`, nor `where: { title }` one that still has `name`. Run the backfill before relying on such queries.
- [`aggregate`](repositories.md#aggregate) adds up the stored rows: one that lacks a key with a `fill`, or still holds it under its old name, is left out of a sum, an average, a minimum, a maximum and a `countDistinct` of that key, and is in the group without a value when it is in `by`, with no error. Run `app.migrate({ mode: "apply" })` first.
- [`patchMany`, `incrementMany` and `deleteMany`](repositories.md#writes-over-many-rows) pick the stored rows too, and refuse to write a key with `renamedFrom`. `incrementMany` adds to 0 in a row that lacks a key with a `fill`. Run the backfill first.
- Each read of an old row repeats the steps. On large lists, run the backfill.
- `patch` brings a row up the same way when it stores, or asks for in `where`, a key with `renamedFrom`, before `where` is checked: the row may be rewritten though the patch then matches nothing. An entity with `upgrade` steps cannot have it.
- `increment` of a key with `renamedFrom` reads the row first and, when it still holds the old key, writes it brought up (at the version read, for a versioned entity) before the provider adds the delta, so the delta adds to the old value instead of to 0. For an entity that is not `versioned`, a write of the same row between that read and that write can be lost. Once the backfill has rewritten the rows, none holds the old key and nothing is brought up here.

## app.migrate

`app.migrate` rewrites the stored rows in the current shape, walking each provider directly (by `after` when it reads by cursor, else by `offset`), deleted and expired rows included:

<!-- docs:code continue -->
```ts
import { applicationOf, inMemoryProvider, repositoryOf } from "@afora/core";
import type { SchemaLock } from "@afora/core/adapters";

const Entries = repositoryOf({ entity: Entry, actions: ["findById"] });
const app = applicationOf({
	name: "cms",
	entities: { Entry },
	repositories: { Entries },
	provider: inMemoryProvider(),
});
const lock: SchemaLock = await Bun.file("afora.lock.json").json();

const report = await app.migrate({
	entities: ["Entry"], // every entity with a repository by default
	mode: "check", // or "apply"
	destructive: false, // removing keys, and the rows of a previous name, needs true
	pageSize: 100,
	lock, // of the shape the store has, for the plan of provider.migrate
});
report.entities.Entry;
// { scanned, upToDate, upgraded, removalPending, invalid: [{ id, issues }], movedFromPreviousNames, removedKeys, deferred, alreadyApplied, notes?, legacyRemaining?, textFilled? }
```

- When a table lacks the column of a key afora added to one of its entities (`trace` of [`Delivery`](tracing.md#across-a-queue)), `check` of `@afora/drizzle` reads none of its rows: its report counts 0 and `notes` names the column. Any other missing column is an error of the read.
- `check` only reads: it counts what `apply` would do and lists in `invalid` the rows the entity rejects once brought up (a tightened constraint, a duplicate the upgrade cannot fix, a missing reference), each with its issues.
- `apply` first gives each provider the plan of its entity (`provider.migrate(context, plan)`, see below), then rewrites the rows below `schemaVersion` or with a `fill` or `renamedFrom` pending. It writes the brought-up data as it is (`updatedAt` and `version` are left alone), with `$v`. Invalid rows are left as they are. The application may keep writing meanwhile, [with some limits](#while-the-application-writes). When the provider defers the plan (`{ deferred: true }`, see below), the rows of that entity are not walked: its report has `deferred: true` and every count at 0; run `app.migrate` again once the plan is applied.
- A provider with a `journal` (`inMemoryProvider`, `@afora/drizzle` with `migrations: "apply"`) records each plan it applied, and a later run skips it. A plan with changes is identified by its checksum, the SHA-256 of `{ from, plan }` as canonical JSON (keys sorted), where `plan` is `{ entity, changes, destructive }` and `from` the entry of the lock the plan was diffed from (the entity under its name or a previous name; `null` when the lock has none), so the same changes from another starting shape are another plan, and the checksum is the same on every run and runtime. `apply` asks the journal whether that checksum is the last plan recorded for the entity, and when it is, `provider.migrate` is not called and the report has `alreadyApplied: true`; the rows are still walked, as the backfill is idempotent. A plan applied and not deferred is recorded once its backfill ends, as `{ entity, plan, checksum, appliedAt }` (`MigrationJournalEntry`), and becomes the last of its entity. Only the last one counts: a key added, then dropped, then added back from the same shape makes a plan with the checksum of the first one, which is applied again since another plan was recorded after it. `check`, a plan without changes (no `lock`, or nothing changed) and a deferred plan never touch the journal, and a provider without one gets the plan on every run, as before.
- A provider that adopted a table written by another one (`@afora/dynamodb` with its `legacy` option) says how many rows are still in the old layout with a method `legacyRemaining(context)` (not a member of `IRepositoryProvider`: a provider has it only when it adopts a layout), and the report gives it as `legacyRemaining`: in `check`, the rows `apply` would move; in `apply`, those left once `provider.migrate` moved them (0 when the move is done). It is absent for a provider without it.
- A provider that keeps the folded text of the keys a repository [searches](repositories.md#text) writes that of the rows that lack it, or have that of another value, and the report counts them as `textFilled`; in `check`, those `apply` would write. It is absent when the provider keeps none.
- Keys the blueprint no longer declares stay in the rows unless `destructive: true`: such a row counts in `removalPending`, and `removedKeys` lists their paths (`meta.old`, `blocks[].stale`). A row beside which a text that may be of an [encrypted value](entities.md#a-table-that-already-has-the-values-in-clear) was left counts there too, and `notes` names its column.
- With `previousNames`, the rows stored under each previous name are read with a context made for it (`context.name` is `<Old>Repository`, `context.entity` a subclass whose record name is `Old`) and inserted under the current name, unless a row with the id is already there. They are removed from the old name only with `destructive: true`. **Until then a row deleted for good comes back:** the one under the old name is still there, and the next `apply` inserts it again. A row deleted softly does not, since its row is there. So finish a rename with one `apply` with `destructive: true` before the application deletes rows, and then remove the name from `previousNames`. For an entity with the plugin `teamMember`, `teamInvitation` or `apiKey`, whose rows say what someone may do, `apply` without `destructive: true` is refused before anything is written (`InvalidSchemaMigration`) while rows are under a previous name; `check` says so in its `notes`.
- `apply` refuses, before any write, to move the rows of an entity of the application: one that has a name another lists in `previousNames`, both with a repository on the same provider (`InvalidSchemaMigration`). In a rename, remove the old entity from the application, migrate, then remove the name from `previousNames`; if they are two entities, remove the name from `previousNames`. `check` does not refuse it, counts those rows in `movedFromPreviousNames`, and says so in its `notes`. It compares the provider objects: two wrappers over one store are not seen as the same provider. An `afora.json` that tells the provider is the same gets the warning `previous_name_in_use`.
- It is idempotent and resumable: a row already brought up counts as `upToDate`, a row already moved is not moved again (the ids of each page of a previous name are looked up under the current one in one `findMany`), so a run stopped halfway is run again.
- `migrate` does not need the application to be started, but a provider of `providerFrom` only exists once it is.
- Invalid options, or an entity without a repository, throw `InvalidSchemaMigration`.

### While the application writes

A key in the [`text`](repositories.md#text) of a repository keeps its folded text beside it, and one of a [full-text search](repositories.md#full-text-search) its words. An instance of the version before them, still running during a deploy, changes the value and not what is beside it, and a search then goes by the old one. Run `app.migrate({ mode: "apply" })` again once the last of those instances stops.

`apply` writes a row only while it is still the row it read. One that changed in between (an `increment`, an `update`, a soft delete) is read again, brought up and tried again, and one deleted for good is skipped, so neither is undone. A row that changes 100 times in a row before it can be written ends the run with `InvalidSchemaMigration`, which names it; run it again. A row already in shape takes no query of its own, and one to rewrite on Postgres takes a transaction, so a backfill there takes a little over twice as long as one that only writes, and more while other calls keep the database busy: 2 to 6 times as long in our measurements, with 4 to 7 of them writing without a pause. Run a large one in a quiet hour.

How a changed row is told depends on the provider:

| Provider | How |
| --- | --- |
| Any with `capabilities.versioning`, for a `versioned` entity | By the version it was read at, 1 for a row stored without one. A provider of yours must take a missing version as that 1, or the run ends with `InvalidSchemaMigration` |
| `inMemoryProvider`, `@afora/dynamodb` | The write itself expects the row that was read |
| `@afora/drizzle` on Postgres and synchronous SQLite, and any other with `capabilities.transactions` and `capabilities.locks` | A transaction for each row to rewrite, which locks it and compares it first |
| Any other: `@afora/drizzle` on an asynchronous SQLite driver (libsql) or on a driver that runs no transaction (`neon-http`, `xata-http`, `pg-proxy`, `durable-sqlite`, `prisma/pg`), a provider of yours without locks | It is not: a write between the read of the page and the rewrite of the row is lost |

On a provider of the last line, make the entity [`versioned`](entities.md#turning-versioned-on-for-stored-rows) or stop the writes while `apply` runs. A provider wrapped with [`wrapProvider`](repositories.md#wrapping-a-provider) keeps its line. What stays unseen:

- **The first `increment` of a row stored without a version, on a provider of the last line.** It leaves the row at version 1, the one it was read as, so it can be lost. An `update` leaves version 2 and is seen. Stop the writes for the first run after the entity becomes `versioned`.
- **Rows that move from a previous name**, on any provider: stop the code that writes under the old name first.
- **Items of a [legacy layout](../packages/dynamodb/README.md#adopting-a-table-written-by-hand) on DynamoDB**, which move before the backfill: stop the old provider first.
- **The move to a `scope` on DynamoDB**, which rewrites the items before the backfill: [stop those instances first](../packages/dynamodb/README.md#scoping-a-repository-that-has-data).

## The lock

`schemaLockOf(app.describe())` is the stored shape of every entity, normalized so that equivalent applications give equal JSON: per entity its `schemaVersion`, `previousNames`, unique keys, the versions its `upgrade` has a step to, and its fields (each with its JSON Schema, `optional`, `unique`, `fill`, `renamedFrom`, and the fields of a nested blueprint or record; a reference to an entity is `{ "type": "string", "entity": "User" }`). The identity keys and the keys of record plugins are left out. Committed as `afora.lock.json`, it is what the stores hold.

`diffSchemas(lock, current)` gives the changes from the lock to the code, each `{ entity, key?, change, class, satisfied, destructive, from?, detail? }`, ordered by entity and key:

- `change`: `added-required`, `added-optional`, `removed`, `renamed`, `type-changed`, `tightened`, `loosened`, `made-optional`, `made-required`, `metadata`, `unique-added`, `unique-removed`, `entity-added`, `entity-removed`, `entity-renamed`.
- `class`: `automatic`, `declared` or `check`, as in the table above.
- `satisfied`: whether the code declares what the change needs: a `fill`, a `renamedFrom`, a `previousNames`, or an `upgrade` step to a version above the lock's. Always `true` when `automatic`.
- `destructive`: whether applying it deletes stored data: a removed key, a renamed or removed entity.

`app.start({ lock })` throws `SchemaLockMismatch` (`details.problems`) when an entity of the lock is no longer named and no entity lists it in `previousNames` (renamed without it, its rows would no longer be read), or when an entity's `schemaVersion` is lower than the lock's. `schemaLockProblemsOf(lock, current)` gives the same problems without starting.

The same file holds, under `formulas`, the version of each [formula](formulas.md#versions) that was accepted, which `schema lock` keeps as it is.

The `@afora/codegen` CLI writes and checks the lock: `afora-codegen schema lock` and `afora-codegen schema check`, for CI. See [its README](../packages/codegen/README.md).

## From commit to production

The pieces above, in the order a change goes through them. The example renames `fullName` to `name` and adds a required `locale`:

1. **Change the code.** Edit the blueprint and declare what the change needs: `renamedFrom: "fullName"` on `name`, a `fill` on `locale` (or an `upgrade` step and a higher `schemaVersion` when the change is not a key-by-key one). From this commit on, every read brings an old row up in memory, so the new code works before any row is rewritten.
2. **Check it before merging.** `afora-codegen schema check src/app.ts#App` (with `bunx --bun`) fails CI when a change declares nothing, and prints the stub to add. Once the code declares what it needs, `afora-codegen schema lock src/app.ts#App` writes the new `afora.lock.json`; commit it with the change.
3. **Look first.** Against the store of production, `app.migrate({ mode: "check", lock })` reads every row and reports how many would be upgraded, and in `invalid` the rows the new shape rejects (a tightened constraint, a duplicate under a new unique key), each with its issues. Fix those rows, or the declaration, before going on. In a SQL store the code reads the columns it declares, so while one is missing the check fails and names it: run this step once the columns are there, after step 4, or first on a copy of the database.
4. **Change the store's structure, before or with the deploy.** On [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb) `app.migrate` is not atomic: each statement commits, and a run that stops goes on in the next. For SQL, the columns must exist before the new code writes: run `app.migrate({ mode: "apply", lock })` with `drizzleProvider({ migrations: "apply" })`, which adds and renames them, as a step of the deploy that runs before the new code serves; or write the SQL with `migrations: { file }` and apply it with drizzle-kit in your usual migration step ([`@afora/drizzle`](../packages/drizzle/README.md#schema-evolution)). A document store (in memory, DynamoDB) needs nothing here.
5. **Deploy.** With the lock of step 2, `await app.start({ lock })` refuses to start with `SchemaLockMismatch` when the code and the committed lock disagree on something a read cannot handle (an entity renamed without `previousNames`, a `schemaVersion` that went down).
6. **Rewrite the rows.** `app.migrate({ mode: "apply", lock })`, from a one-off job or a deploy hook; with `migrations: "apply"`, the run of step 4 already did it. It is idempotent and resumable, so a run stopped halfway is run again. Until it runs, nothing breaks: reads keep bringing rows up. The application may serve meanwhile, except on a provider that cannot tell a row changed ([While the application writes](#while-the-application-writes)).
7. **Remove what is gone, later.** The old keys (`fullName`) stay in the rows until a run with `destructive: true`, which you run once you no longer need the old values.

**Which lock.** The `lock` of `app.migrate` is that of the version in production, whose shape the store has: the `afora.lock.json` of the previous release, not the one step 2 wrote, from which nothing changed. Take it from the history, with the tag or the commit in production:

```bash
git show v1.4.0:afora.lock.json > production.lock.json
```

With the new lock the plan is empty, and `@afora/drizzle` refuses a table that lacks a column.

## While two versions of afora run

A deploy that replaces instances one at a time runs two versions of afora on one database for a while. What is tested, on SQLite, Postgres and DynamoDB Local, is the published 27.1.0-rc.4 beside the current source, with the same application on both. Each reads and writes the accounts and entities of the other, a unique value is taken once, a stale versioned update conflicts, and a refresh token or a cursor given by one is taken by the other. That is what is held to from one minor to the next; betas are not run beside each other.

Turn on what only the new version has (sessions, queues, idempotency keys) in a later deploy, once no instance of the old one is left.

The changes an application ships in the same deploy follow their own rules:

- **A key added in a SQL database** can roll: run `app.migrate` of the new version first, which adds the column (nullable, also for a required key with a `fill`), then replace the instances. The old version does not read the column, and its updates keep what it holds.
- **A key added in DynamoDB cannot.** An item is read whole, and a version that does not declare the key refuses the row that holds it (`InvalidRepositoryData`). Deploy a version that declares the key, optional, and writes nothing to it; once every instance has it, deploy the one that writes it, and only then run `app.migrate` with a `fill`.
- **A new value of an enum, or a type made wider, cannot,** on any store: the old version rejects a row that holds what its entity does not allow. Deploy the version that accepts it first, and the one that writes it after.
- **A renamed column cannot.** The old version no longer finds it. Stop the old instances before `app.migrate`, or add the new key beside the old one and remove the old one in a later deploy.
- **A `scope` added on DynamoDB cannot:** see [Tenants](../packages/dynamodb/README.md#tenants).

**Going back** follows the same rules, the other way around: once a row holds a key or a value the earlier version does not declare, that version refuses it (on DynamoDB for a key, on every store for a value). Roll back to a version that declares it, or repair the rows first.

A row, a token or a cursor written by an earlier version of the same major is read by a later one: rows recorded by 27.0.0 and 27.1.0-rc.4 are part of the test suite of afora.

## Providers

A provider needs nothing new to support schema evolution: the core brings rows up, and the backfill uses `findMany`, `update`, `insert` and `remove` (and `findOne`, to read a row again, and for `increment` or `patch` of a renamed key). A provider that stores rows as documents keeps `$v` as any key; one with a fixed set of columns needs a column for it, or maps `context.schema.key` to one of its own.

- `context.schema` (`RepositorySchema`), for an entity with `schemaVersion`: `{ version, key, previousNames }`.
- `provider.migrate?(context, plan)` is optional. `app.migrate({ mode: "apply" })` calls it before the backfill of each entity, with `{ entity, changes, destructive }`: the changes of `diffSchemas` from the given `lock`, or none without one. A provider with a structural schema (SQL) turns them into DDL; it applies destructive changes only when `plan.destructive`. Document stores leave it out. `@afora/drizzle` with `createTables: true` also creates here the tables a new database lacks, with or without a `lock`. It gives nothing once the plan is applied, or `{ deferred: true }` (`ProviderMigrationResult`) when it only wrote it for later (`@afora/drizzle` with `migrations: { file }`): the store does not have the new shape yet, so `app.migrate` skips the backfill of the entity instead of writing rows a column is missing for. Either way it may give `notes`, one sentence for each thing of the plan it left undone, which the report of the entity has as `notes`. Its third argument, `related`, has the name, the entity, the unique keys and the scope of one repository for each entity of the application, for a provider that creates the table of one with that of another.
- `provider.journal?` (`MigrationJournal`) is optional too: `applied(entity, checksum)` gives whether the plan is the last one recorded for the entity, (it also takes the `context` of the repository, for a provider that has to be given a recorded plan again, to restore what the store lost), and `record(entry)` records one as the last (recording the last one again changes nothing; recording one recorded before another makes it the last again). Keep it where the data is, so it moves with the store: `inMemoryProvider` keeps it in memory (emptied by `clear()`, and by `clear(entity)` for that entity), `@afora/drizzle` in a table of its own. A journal of a fixed shape cannot be migrated through the plans it records.
- `inMemoryProvider` keys the table of an entity that declares a name (`name`, or a `static recordName`) by that name, as a database names its tables, so a context made for a previous name reads its old rows; the table of an entity without one stays keyed by its class.
- The [provider contract](repositories.md#testing-a-provider) has schema evolution cases, and journal cases for a provider with a `journal`.
