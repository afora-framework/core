# Repositories

`repositoryOf` makes a repository of an entity with the methods you choose: `findBy<Key>` for a unique key (`id`, a key in `options.unique`, or one holding a `unique` property such as `Slug`), giving the entity or `undefined`; `findManyBy<Key>` for any key that is not unique, giving a list (a unique key has `findBy<Key>` instead, so `findManyByEmail` is rejected by type and at declaration); `create`, `update`, `delete`, `restore` (with soft deletion), `increment`, `count`, the queries `findMany`, `exists`, `findPage` and `findCursor`, `forEachPage`, which walks the pages of a cursor query and can stop and resume, and `explain` (see [Query cost](#query-cost)). Every method is async.

```ts
import {
	blueprintOf,
	entityOf,
	environmentOf,
	repositoryOf,
	RepositoryOf,
} from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		email: ctx.email,
		slug: ctx.slug,
		age: ctx.optional.integer,
		active: ctx.optional.boolean,
	})),
	{ unique: ["email"] },
) {}

const Users = repositoryOf({
	entity: User,
	actions: [
		"findById",
		"findByEmail",
		"findBySlug",
		"findManyByName",
		"findMany",
		"exists",
		"findPage",
		"findCursor",
		"create",
		"update",
		"delete",
		"count",
	],
});

const user = await Users.create({
	name: "Ana",
	email: "ana@example.com",
	slug: "ana",
});
await Users.findByEmail("ana@example.com"); // User | undefined
await Users.findManyByName("Ana"); // User[]
// repositoryOf({ entity: User, actions: ["findByName"] }) does not compile, and throws: name is not unique
```

**Queries.** `findMany`, `exists`, `findPage` and `count` take a typed `RepositoryQuery<Entity>`: `where`, `orderBy`, `limit`, `offset`, `withDeleted` and `withExpired` (see [Records that expire](#records-that-expire)). `where` maps entity keys to a value (equality), to `{ in: [...] }` (membership, an empty list matches nothing) or to a [range](#ranges); conditions on several keys are ANDed. A missing value (`undefined` or `null`) matches no entity, on every provider: a query whose `where` gives one to a key gives `[]`, `false`, `0` or an empty page without calling the provider, and one inside `in` is left out of the list. To find the entities that lack a value, list them with a query that does not name the key and filter them. Values are normalized before they reach the provider: a record becomes its plain data and an entity its id, also inside `in`. `orderBy` is a list of `{ key, direction?: "asc" | "desc" }` on scalar fields (default `asc`): missing values come first when ascending and last when descending, strings sort by code point, numbers numerically, ties keep their order. An order tells the values it goes by, masked or not, so do not serve one by a key in `options.sensitive`: the standard `list` and the `find` steps refuse it, and `findMany` and `findPage` called from code leave it to you. Declared [indexes](#indexes) make some of them cheap, and [Query cost](#query-cost) says how each is read. A query with unknown keys or options, an invalid direction, an unorderable field or a negative, fractional or nonfinite `limit`/`offset`, and a text with a NUL in a value of `where`, throws `InvalidRepositoryQuery` before the provider is called. `findBy<Key>` and `findManyBy<Key>` take one value: a missing one (`undefined` or `null`) matches no entity, so they give `undefined` and `[]` without calling the provider, and `{ in: [...] }` throws `InvalidRepositoryQuery` (use `findMany` for a membership).

<!-- docs:code continue -->
```ts
const adults = await Users.findMany({
	where: { age: { in: [18, 21] } },
	orderBy: [{ key: "name" }],
	limit: 20,
}); // User[]
await Users.exists({ where: { name: "Ana" } }); // boolean, honors offset and limit
const page = await Users.findPage({
	orderBy: [{ key: "name" }],
	limit: 10,
	offset: 20,
});
// { items: User[], total, limit, offset }: defaults 20 and 0; total ignores pagination
await Users.count({ where: { name: "Ana" } }); // ignores orderBy, limit and offset
```

**Cursors.** `findCursor` pages by position instead of by `offset`: it gives `{ items, limit, next }`, and the `next` of a page is the `after` of the following one, `undefined` on the last.

<!-- docs:code continue -->
```ts
const first = await Users.findCursor({
	where: { active: true },
	orderBy: [{ key: "name" }],
	limit: 50, // 20 by default, at least 1
});
const second = await Users.findCursor({
	where: { active: true },
	orderBy: [{ key: "name" }],
	limit: 50,
	after: first.next, // the next of the page before; the first page when left out
});
// second.items: User[], second.next: string | undefined
```

It reads a page with one provider call and no count, costs the same on the last page as on the first, and a row added or removed between two pages never repeats or skips another, which `offset` cannot promise. The query takes `where`, `orderBy`, `limit`, `withDeleted` and `withExpired`, which must stay the same from one page to the next; `offset` is rejected, and there is no `total` (use `count`). The `id` is added as the last order, so every row has one position even when the others tie.

A cursor is opaque text (base64url) that holds the values of the order keys of the last row. It is neither encrypted nor signed: whoever receives it can read those values, so a key in `options.sensitive` cannot order a cursor (`InvalidRepositoryQuery`), and a changed cursor only moves the position inside the same `where`. An `after` that is not a cursor of `findCursor`, that was made for another `orderBy`, or that holds a value of another type than its key throws `InvalidRepositoryCursor`, which an output answers with 400. For an entity with `upgrade` steps the type is not checked, since a row not yet migrated holds the values of its older version. The provider must read by cursor, `capabilities.keyset` (`inMemoryProvider` and `@afora/drizzle` do). The type says so: `findCursor` is left out of the repository when the type of the `provider` it declares cannot have `keyset: true` (no `capabilities`, or `keyset: false`); it stays with `keyset: true`, with a wide `boolean`, and without a `provider` (the default in-memory one reads by cursor). `inMemoryProvider()`, `providerOf` and `drizzleProvider` keep their capabilities as literal types for this. At run time, declaring `findCursor` with a provider without the capability throws `InvalidRepositoryDeclaration`, `app.start()` throws `InvalidApplicationDeclaration` when the provider it makes (`providerFrom`) lacks it and a repository declares `findCursor`, and a call that still reaches such a provider throws `InvalidRepositoryQuery`.

**Walking every page.** `forEachPage(query, fn, { until? })` reads the pages of a `findCursor` query one after the other and awaits `fn(items, { index, next })` on each, for bulk work: deleting a content type with its entries, rewriting rows after a rename, a cleanup, a migration. It gives `{ done, next?, pages, items }`: the pages `fn` ran on and their items, and `done: true` once the last page is done.

<!-- docs:code continue -->
```ts
class Entry extends entityOf(
	blueprintOf((ctx) => ({ type: ctx.id, title: ctx.text })),
) {}
const Entries = repositoryOf({
	entity: Entry,
	actions: ["findMany", "forEachPage", "delete"],
});
declare const typeId: string; // the content type whose entries go
declare const checkpoint: string | undefined; // the next saved by a run before

const result = await Entries.forEachPage(
	{ where: { type: typeId }, limit: 100, after: checkpoint },
	async (items) => {
		await Promise.all(items.map((entry) => Entries.delete(entry)));
	},
);
// { done: true, pages, items }
```

`until` stops the walk before the end: a deadline (a `Date` or epoch milliseconds) or a function that says when to stop. It is checked before each page is read, never while `fn` runs, so a page is never left half done by it. When it stops the walk, the result has `done: false` and `next`, the `after` to resume from: the `next` of the last page done, or the `after` it was given when it ran none (an `until` already passed runs no page; `next` is then `undefined` if the query had no `after`, which resumes from the start). Save it and call again with `after: next`; as with `findCursor`, rows added or removed between pages, or between two calls, are neither repeated nor skipped, and `fn` may delete or change the items it gets (only a change of the keys of `orderBy` moves a row). In a Lambda, leave a margin for the longest page:

<!-- docs:code continue -->
```ts
// Where you keep the checkpoint and how the job runs again are yours:
declare function loadCheckpoint(): Promise<string | undefined>;
declare function saveCheckpoint(next: string): Promise<void>;
declare function clearCheckpoint(): Promise<void>;
declare function scheduleAgain(): Promise<void>;
interface Context {
	getRemainingTimeInMillis(): number; // as in @types/aws-lambda
}

export async function handler(_event: unknown, context: Context) {
	const checkpoint = await loadCheckpoint(); // undefined the first time
	const result = await Entries.forEachPage(
		{ where: { type: typeId }, limit: 100, after: checkpoint },
		async (items, page) => {
			await Promise.all(items.map((entry) => Entries.delete(entry)));
			if (page.next) await saveCheckpoint(page.next); // done up to here
		},
		{ until: Date.now() + context.getRemainingTimeInMillis() - 10_000 },
	);
	if (result.done) await clearCheckpoint();
	else await scheduleAgain(); // resumes from the checkpoint saved
}
```

`fn` runs on one page at a time and only on pages with items (an empty repository gives `{ done: true, pages: 0, items: 0 }`); `index` counts the pages of this call from 0, and `next` is the cursor after the page (`undefined` on the last), to save once the page is done. An error of `fn` stops the walk and rejects through the repository like any other action (an `Exception` of the repository layer); resume from the last checkpoint you saved, which runs the failed page again. The query is checked as `findCursor` checks it, before the first page and even when `until` has already passed, and `forEachPage` needs `findMany` and a provider that reads by cursor. It reads with the same internal read as `findCursor`, so declaring `findCursor` is not needed. In a use case, the repository `fn` calls is the one `execute` gets, with its overrides. It is not a use case step: call it from a use case written in TypeScript.

`findPage` reads the items and the total with two provider calls, so they are not an atomic snapshot unless the provider runs them in a transaction. `findBy<Key>`, `findManyBy<Key>` and `count` are queries too. By default reads leave out deleted rows when `deletion` is `"soft"`; with `"hard"` (the default) they see every row that exists, as before. `withDeleted: true` includes soft-deleted rows, and never makes a deleted entity mutable again.

`create` takes an entity or the input that builds one. `delete` takes an entity or an id, calls `destroy()` (so `onDelete` is queued) and gives the entity; in an application, it also deletes or is refused by the children of the entity (see [Parents](#parents)). Entities read back are rebuilt from their stored value, with their identity, so they do not queue `onCreate` again. `update` and `delete` check that the entity they get is an instance of the repository's entity: `Posts.update(user)` throws `InvalidRepositoryEntity` (Repository layer) before the provider is called.

`repositoryOf({ entity, actions, deletion: "hard" | "soft" })` defaults to `"hard"`: deletion physically removes the stored row. With `"soft"`, deletion persists `deletedAt` through the provider's `update`. Finds and counts exclude these rows; unique values remain occupied. A relation pointing to a soft-deleted entity still loads it, deleted (`isDeleted` is true and it no longer changes): an order keeps its deleted product. Soft reads send `withDeleted: false` to the provider, and soft `delete` requires `update` instead of `remove`. `app.describe()` includes each repository's resolved `deletion` mode.

The `restore` action brings a soft-deleted entity back: `await Posts.restore(post)` (or its id) reads the row with deleted ones included, clears `deletedAt`, stamps `updatedAt` and saves it through the provider's `update`, which must therefore clear a value that is left out. The row is checked before it is written: one the entity rejects, or one that misses a relation, throws `InvalidRepositoryData` and stays deleted. It gives a new entity, alive; the deleted instance stays as it is. That entity queues the [`onRestore`](entities.md) events of the class (experimental), not those of `onUpdate`, and a restore of an entity that is not deleted queues none. Two restores of one row at the same time may both queue them without `versioned`, so what subscribes to them should be idempotent. An entity that is not deleted is given as it is stored, and an unknown id throws `RepositoryEntityNotFound`. For a versioned entity, `restore(post, { version })` restores only that version, and throws `RepositoryConcurrencyConflict` for another; `delete(post, { version })` does the same. Listing `restore` without `deletion: "soft"` throws `InvalidRepositoryDeclaration`.

**Concurrency.** `update` reads nothing: it writes the value the entity holds, so when two use cases load the same entity, change it and save it, the second write silently replaces the first. An entity declared with `versioned: true` (see [Entities](entities.md#versioned-entities)) prevents that with optimistic concurrency: it has a `version`, 1 when created, and `update` writes only when the stored `version` is still the one the entity was read with, storing the next one and moving the entity's `version` to it. When someone else wrote the entity in between, `update` throws `RepositoryConcurrencyConflict` (Repository layer, `details: { id, expected, actual? }`), which an output answers with 409; read the entity again and retry, or report the conflict.

<!-- docs:code continue -->
```ts
class Doc extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		change: ["title"],
		versioned: true,
	},
) {}
const Docs = repositoryOf({
	entity: Doc,
	actions: ["findById", "create", "update"],
});

const { id } = await Docs.create({ title: "Draft" });
const a = await Docs.findById(id); // version 1
const b = await Docs.findById(id); // version 1
await Docs.update(a!.change.title("A")); // stored as version 2; a.version is 2
await Docs.update(b!.change.title("B")); // throws RepositoryConcurrencyConflict
```

A soft `delete` and `restore` write through `update`, so they check and bump the version too, and so does `increment`. The provider must check versions, `capabilities.versioning` (`inMemoryProvider` and `@afora/drizzle` do): it gets `{ expectedVersion }` as the third argument of `update` and compares it in the same atomic step as the write. A versioned entity whose provider does not throws `InvalidRepositoryDeclaration` on its first write, not when declared, since the provider of an application may only be known once it starts. The check covers the time between the read and the write of one process; a version a client sends back (an HTTP `If-Match`) is an input of the standard use cases ([The version a change expects](std-use-cases.md#the-version-a-change-expects)); a use case written by hand compares it with the one it loads.

**Increment.** `increment(idOrEntity, deltas, options?)` adds numbers to keys of the stored entity in one atomic write, so concurrent calls lose nothing (an `update` would read, add and write, and two calls would lose one increment). It takes only keys of the entity's `change` list that hold a number, checked by type and at runtime (`InvalidRepositoryIncrement`, with an issue for each key, answered with 400), stamps `updatedAt`, bumps the `version` of a versioned entity, queues `onUpdate` and gives the entity as stored.

<!-- docs:code continue -->
```ts
class Counter extends entityOf(
	blueprintOf((ctx) => ({
		entry: ctx.string,
		views: ctx.integer,
		reads: ctx.integer,
	})),
	{ change: ["views", "reads"] },
) {}
const Counters = repositoryOf({
	entity: Counter,
	actions: ["increment", "findById"],
});

declare const counterId: string;

await Counters.increment(counterId, { views: 1, reads: 1 }); // Counter
// creates the counter when the id holds none: { entry: "home", views: 1, reads: 0 }
await Counters.increment(
	counterId,
	{ views: 1 },
	{ create: { entry: "home", reads: 0 } },
);
```

Without `create`, an id that holds no entity (or a soft-deleted one) throws `RepositoryEntityNotFound`. With `create`, the missing entity is built through the entity class from `create` and the given id, each delta added to its value (0 when left out), so it is validated, gets its identity (`version: 1`) and queues `onCreate`; the provider inserts it, and a concurrent call that inserted it first still gets its deltas added. A soft-deleted entity keeps its id, so `create` on one throws `RepositoryUniqueViolation`. On an entity that [expires](#records-that-expire), an expired record counts as absent: without `create` it is not found, and with it the record is replaced by a fresh one (new `createdAt` and `expiresAt`, `version: 1`, the deltas applied), which is how a rate-limit window starts again. A delta that the key could never hold, such as a fraction for an integer or a number that is not a multiple of an integer `multipleOf`, is refused before the write (`InvalidRepositoryIncrement`). The minimum, the maximum and a fractional `multipleOf` of a property are not limits `increment` enforces: the sum is validated when the entity is read back, not before it is stored, so a delta past them is written and the row is then refused when read. A command with a transaction undoes the write, except on `@afora/dynamodb`, which has none: there, check the bound before, or use [`incrementMany`](#writes-over-many-rows) with a `where`, which writes nothing past a bound. Fractions added many times also drift (`0.1` added to `0.2` gives `0.30000000000000004`), until the sum is no longer a multiple of the step: keep an amount as an integer number of its smallest unit, such as cents. The provider needs `increment`, which `repositoryOf` checks when the action is declared, and advertises it with `capabilities.atomic`.

**Patch.** `patch(idOrEntity, set, { where? })` stores some keys of the entity in one atomic write that does not read it first, and gives the entity as stored, or `undefined` when none matched. Two calls that patch different keys both count, and of many that ask for the same `where`, only the first gets the entity:

<!-- docs:code continue -->
```ts
class ApiKey extends entityOf(
	blueprintOf((ctx) => ({
		label: ctx.string,
		status: ctx.enumOf(["queued", "running"]),
		lastUsedAt: ctx.optional.dateTime,
	})),
	{ change: ["label", "status", "lastUsedAt"] },
) {}
const ApiKeys = repositoryOf({ entity: ApiKey, actions: ["patch"] });

declare const keyId: string;

await ApiKeys.patch(keyId, { lastUsedAt: new Date().toISOString() });
// ApiKey for the call that took it, undefined for the others
await ApiKeys.patch(
	keyId,
	{ status: "running" },
	{ where: { status: "queued" } },
);
```

- **`set`** takes the keys of the entity's `change` list, each checked by its property, with every issue at once (`InvalidRepositoryPatch`, answered with 400). A key given `undefined` is left out and keeps its value, `null` clears an optional key, and a `set` with nothing in it is refused.
- **`where`** takes what `findMany` takes, equality or `{ in }` (no [range](#ranges)), and `undefined` or `null` for a key that must have no value.
- **`undefined`** is the answer for an id that holds no entity, one that does not match `where`, a soft-deleted or [expired](#records-that-expire) one, and, by id, one of another [tenant](#tenants). Nothing is written, and nothing says which it was.
- **A key with `renamedFrom`**, in `set` or in `where`, reads the row first: one still stored under the old name is rewritten under the new one before `where` is checked, so the row may be written, with the same values, by a patch that gives `undefined`. `app.migrate` ends it ([Schema evolution](schema-evolution.md)).
- **The write** stamps `updatedAt`, bumps the `version` of a versioned entity (so an `update` with the old version conflicts) and, when an entity matched, queues `onUpdate` once with the entity as stored.
- **What it cannot do is refused when the repository is declared** (`InvalidRepositoryDeclaration`), since nothing of the stored entity is known before the write: an entity whose class has its own constructor, `onSet`, `onSetAll`, `set` or `change`, one with a record plugin that runs on a change, one with `upgrade` steps, and one with no change key. Use `findById`, `change` and `update` for them. A rule over several keys belongs in one of those members: `patch` checks each key alone. A constructor that only hands its arguments to `super` is none. The fields of a class compiled for a target below ES2022 become a constructor, so an entity with fields of its own is refused there: compile for ES2022 or later. What is not a member of the class is not seen: a hook written as a class field (`onSet = () => ...`), or put on the entity later. Write it as a method.
- **The provider** advertises `capabilities.patch`: `inMemoryProvider`, `@afora/drizzle` and `@afora/dynamodb` do. On DynamoDB, a patch cannot change a unique key.

**Providers.** A repository reads and writes through an `IRepositoryProvider` (v2), on plain unmasked values, each call getting a `context` with the `entity`, the repository `name`, its `unique` keys, `env` and, for an entity that expires, `expiry` (`{ key }`). Writing a provider is adapter work: `IRepositoryProvider`, `RepositoryContext`, `RepositoryData`, `ProviderQuery` and `ProviderCapabilities` are imported from `@afora/core/adapters` (see [API tiers](api-tiers.md)). A provider that filters, orders and pages rows itself (a document store) takes the rules of `inMemoryProvider` from the same entry: `selectRows`, `matchesQuery`, `sameValue` and `prepareQuery`. They were experimental in 0.0.9.

<!-- docs:code context
/* block */

// the shape above is the interface, both ways
const shape = (provider: IRepositoryProvider): Provider => provider;
const real = (provider: Provider): IRepositoryProvider => provider;
-->
```ts
import type {
	IRepositoryProvider,
	MigrationJournal,
	ProviderCapabilities,
	ProviderIncrementOptions,
	ProviderPatchOptions,
	ProviderMigrationResult,
	ProviderQuery,
	ProviderRemoveOptions,
	ProviderUpdateOptions,
	RepositoryContext,
	RepositoryData,
	SchemaPlan,
} from "@afora/core/adapters";
import type { IdValue } from "@afora/core";

// the shape of IRepositoryProvider (import the real one)
interface Provider<Environment = unknown> {
	findOne(
		context: RepositoryContext<Environment>,
		query?: ProviderQuery,
	): Promise<RepositoryData | undefined>; // first row after offset
	findMany(
		context: RepositoryContext<Environment>,
		query?: ProviderQuery,
	): Promise<readonly RepositoryData[]>;
	insert(
		context: RepositoryContext<Environment>,
		data: RepositoryData,
	): Promise<void | {
		readonly id: IdValue; // when it assigned one (capabilities.generatedIds)
		readonly sequences?: Readonly<Record<string, number>>; // the numbers it assigned (capabilities.sequences)
	}>;
	update(
		context: RepositoryContext<Environment>,
		data: RepositoryData,
		options?: ProviderUpdateOptions, // { expectedVersion?: number }, capabilities.versioning
	): Promise<void>;
	remove(
		context: RepositoryContext<Environment>,
		id: IdValue,
		options?: ProviderRemoveOptions, // { expectedVersion?: number }, capabilities.versioning
	): Promise<void>;
	count(
		context: RepositoryContext<Environment>,
		query?: ProviderQuery,
	): Promise<number>; // ignores orderBy, limit and offset
	increment?(
		// capabilities.atomic
		context: RepositoryContext<Environment>,
		id: IdValue,
		deltas: Readonly<Record<string, number>>,
		options?: ProviderIncrementOptions, // { set?, create?, now? }
	): Promise<RepositoryData>; // the row as stored
	patch?(
		// capabilities.patch
		context: RepositoryContext<Environment>,
		id: IdValue,
		set: RepositoryData,
		options?: ProviderPatchOptions, // { where?, absent?, clear?, versioned?, now? }
	): Promise<RepositoryData | undefined>; // the row as stored, or undefined when none matched
	readonly capabilities?: ProviderCapabilities; // e.g. { transactions: true, keyset: true, groups: true, indexes: true, versioning: true, atomic: true, patch: true, generatedIds: true, sequences: true, locks: true }
	transaction?<Result>(
		run: (provider: IRepositoryProvider<Environment>) => Promise<Result>,
	): Promise<Result>;
	close?(): void | Promise<void>; // called by app.stop()
	migrate?(
		context: RepositoryContext<Environment>,
		plan: SchemaPlan,
	): Promise<void | ProviderMigrationResult>; // see Schema evolution
	readonly journal?: MigrationJournal; // the plans app.migrate applied, see Schema evolution
}
```

`context.name` is `<entity name>Repository`, and a provider that keeps one table or collection for each entity keys it by that name or by `recordNameOf(context.entity)`, not by `context.entity.name`: the name of a class changes when the code is minified, and the name declared with `entityOf(blueprint, { name: "User" })` does not (see [Records](records.md)).

A provider that sets `capabilities.locks` honors `lock: true` of a `findOne` inside its `transaction`: it holds the row until the transaction ends, and gives it as it is once held. One that runs its transactions one at a time holds it already, and does the plain read. A provider without the capability is never given `lock`.

A provider that sets `capabilities.versioning` honors `options.expectedVersion` on `update`: it writes only when the stored `version` equals it, in the same atomic step, and throws `RepositoryConcurrencyConflict` otherwise (`RepositoryEntityNotFound` still for an unknown id). A hard `delete` with a version gives it to `remove` the same way; a provider whose `remove` does not read it removes the row whatever its version, as before. One that sets `capabilities.atomic` has `increment`: it adds each delta to its key (a missing value counts as 0) and stores `options.set` (the repository sends `updatedAt`) in one atomic write on a row that is not soft-deleted, and gives the row as stored; when the id holds none it inserts `options.create` as it is, or throws `RepositoryEntityNotFound` without it, and an insert that races with another one still adds the deltas. For an entity that expires (`context.expiry`), a row expired at `options.now` counts as absent, and `create` replaces it. A versioned entity's `version` is one of the deltas, so an increment makes a later `update` with the old version conflict.

One that sets `capabilities.patch` has `patch`: in one atomic write, it stores the values of `set`, removes the keys of `options.clear` and, with `options.versioned`, adds 1 to `version` (a row with none counts as 1), on the row of `id` that is not soft-deleted, not expired at `options.now`, of the tenant of `context.scope`, matches `options.where` and has no value for the keys of `options.absent`. It gives the row as stored, or `undefined`, with nothing written, when no row does: it never throws `RepositoryEntityNotFound` or `TenantMismatch`. The condition is part of the write, so of many calls that ask for the same value, one writes.

One that sets `capabilities.many` has `writeMany(context, query, write)`: in one atomic write, it stores the values of `write.set`, removes the keys of `write.clear`, adds `write.deltas` and, with `write.versioned`, 1 to `version`, or removes the rows with `write.remove`, on every row that `count` would count for `query`, and gives `{ count }`. When more than `write.limit` match it writes none and gives `undefined`, and when a sum would leave `write.bounds`, `{ count: 0, outside: [key] }` (`keyOutsideOf` of `@afora/core/adapters` tells it of a row). A row that a concurrent call changes is written only if it still matches.

A provider that sets `capabilities.generatedIds` assigns the ids of entities declared with `Serial` ([Entities](entities.md#ids-the-database-assigns)): `create` gives `insert` the row without `id`, and the provider stores it with the id the database assigns (an auto-increment, `serial` or identity column) and gives it back as `{ id }`, a number. Every other insert has an `id` and gives nothing. A repository with `create` over a provider without the capability throws `UnsupportedIdentity` (when declared, when an application binds it, or on `app.start()` for a provider made on start), and so does `create` when the provider gives no id.

A provider that sets `capabilities.keyset` also honors `after` on `findMany` (`ProviderQuery`): one value for each order of `orderBy`, those of the last row read, for which it gives only the rows strictly after that position in the same order (missing values first when ascending, last when descending). `count` ignores it. A provider without the capability is never given `after`. `providerContract` runs these cases when the capability is set.

A provider that sets `capabilities.groups` also honors `group` on `findMany` (`ProviderQuery`), which an [include](#include) gives. `{ key, limit }` gives at most `limit` rows of each value of `key`, the first ones in `orderBy`, over the rows that `where` matches; the answer is in `orderBy` as a whole. `{ key, count: true }` gives, in place of rows, `{ group, count }` for each value of `key` that has any. Both are one query. A provider without the capability is never given `group`.

A provider that sets `capabilities.expiry` leaves expired rows out of `findOne`, `findMany` (with `after` too) and `count`: when `context.expiry` is set and `withExpired` is not `true`, it gives only the rows whose `context.expiry.key` is missing (or `null`) or later than `query.now`. The repository gives `now` (an ISO 8601 string, from the clock of the entity) and `withExpired` only for an entity that expires; a provider called without `now` uses the current time. Dates are stored as ISO 8601 strings, which compare as text when they are all UTC (`toISOString()`), as the ones `std` makes. Unique keys still count expired rows. `providerContract` runs these cases when the capability is set.

The bare `RepositoryQuery` uses string keys and stored values. Equality and `in` are mandatory, and a missing value (`undefined` or `null`) in `where`, also inside `in`, matches no row. A provider that serves [ranges](#ranges) lists their operators in `capabilities.operators` (`"gt"`, `"gte"`, `"lt"`, `"lte"`) and reads them with `parseWhere(context.entity, query.where)`, from `@afora/core/adapters`, or leaves its rows to `selectRows` and `rowMatcherOf`; the repository refuses the others. The same list says whether it serves [`or` and `not`](#or-and-not) (`"or"`, `"not"`) and a [text](#text) (`"startsWith"`, `"contains"`); `context.text` has the keys whose folded text the repository searches. A provider excludes rows with `deletedAt !== undefined` unless `withDeleted` is `true`, and, with `capabilities.expiry`, expired rows unless `withExpired` is `true`. A provider enforces `context.unique` (`RepositoryUniqueViolation`) and rejects an unknown id on `update` and `remove` (`RepositoryEntityNotFound`). Relations load with `findMany(context, { where: { id: { in: ids } } })` (the v1 `findIn` and the key/value signatures are gone). By default each repository gets its own `inMemoryProvider()`; repositories given the same provider share the table of their entity, which it keys by the name the entity declares (`name`, or a `static recordName`), as a database names its tables, and by the entity class for an entity without one (two such entities with the same class name keep separate tables). The optional `migrate(context, plan)` applies the structural part of a schema change before `app.migrate` rewrites the rows (see [Schema evolution](schema-evolution.md#providers)). A provider of `providersOf` (`provider: Providers.audit`) is resolved by each application to its own instance (see [Named providers](applications.md#named-providers)). `repositoryOf` checks that the provider has the methods its actions call.

`transaction(run)` is optional: `run` gets a scoped provider whose writes commit when it resolves and roll back when it rejects; the scoped provider must not be used after `run` ends. `inMemoryProvider()` runs transactions one at a time, each on an isolated snapshot, so a use case that reads and then writes on what it read cannot interleave with another call of a command with `transaction: true`; it makes other operations wait for the active one (so a rollback never discards unrelated writes), treats nested transactions through the scoped provider as savepoints (the operations of the scope around one wait until it ends, so its work must use only the provider it is given; one that nobody waited for is rejected when the one around it ends first), and clones data on write and read. A call made from inside a transaction to the provider outside it (a replacement that reads `app.repositories`, say) waits for that transaction: once the transaction has done nothing for 5 seconds, the call throws `InvalidRepositoryDeclaration`, awaited or not, and writes nothing. One whose transaction ends before that runs after it. On a runtime without `AsyncLocalStorage` it waits.

`clear()` empties an `inMemoryProvider()` once no transaction is running: every table, with the `Serial` ids and the [sequences](#sequences) starting again at 1. `clear(entity)` empties the table and the counters of one entity, named as the provider keys it (the name it declares, its class name without one) or by its class. It is for tests that share one provider across a block (`beforeEach(() => provider.clear())`); the provider of a transaction has none, and a provider made by `spyProvider` or `wrapProvider` forwards it. A test of an application gets a new provider per test from `testApplicationOf` instead (see [Testing](testing.md#an-application-and-its-api)).

`providerOf({ name, options = {}, create })` calls `create(options)` once and returns that provider unchanged, keeping an immutable JSON description out of band; `providerDescriptionOf(provider)` (from `@afora/core/adapters`) gives `{ kind: "provider", name, options }`, or `{ kind: "opaque" }` for a provider made without it. Empty names, non-JSON or cyclic options and non-providers throw `InvalidRepositoryDeclaration`. `app.describe()` reports `provider` for an application with an explicit provider and for each repository that declared its own; omitted providers stay omitted.

**Environments.** `environmentOf(blueprint)` reads the declared variables from `process.env` (or `{ source }`), validates them on the first `load()` and keeps the value; a missing or rejected variable throws `InvalidEnvironment`. Pass one, or a list (merged in order), as `environmentDependencies`: the provider gets them as `context.env`, read on the first call, not on declaration.

<!-- docs:code continue -->
```ts
import type { IRepositoryProvider } from "@afora/core/adapters";

class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
declare const postgres: IRepositoryProvider; // a provider of yours

const Database = environmentOf(
	blueprintOf((ctx) => ({ DATABASE_URL: ctx.url })),
);
const Posts = repositoryOf({
	entity: Post,
	actions: ["findById"],
	provider: postgres,
	environmentDependencies: [Database],
});
```

A variable is converted when its property does not take a string: to `true` or `false` (from `"true"` and `"false"`) for a boolean, and to a number for a number, e.g. `PORT: ctx.integer` reads `"3000"` as `3000`, and `DEBUG: ctx.boolean` reads `"true"` as `true`. A property that takes a string keeps the variable as is, so `"10"` stays a string for `ctx.string`. A value that does not convert is left for the blueprint to reject.

**References.** An entity a record holds (as a field, in a list, in a blueprint, or in a record that is not an entity) is stored as its id, not as a copy, and loaded back when the record is read, so it is always current. List the repositories that load them in `relations`: one for each entity class held, at any depth (the class itself, or a subclass). A missing, extra, duplicated or invalid relation throws `InvalidRepositoryDeclaration`. A stored id with no entity throws `InvalidRepositoryData`, caused by `RepositoryEntityNotFound`, even in an optional field. Reads load by batch (one `findMany` with `in` for each relation, under the deletion policy of the related repository), and the same id is the same instance within a read. Writes do not cascade: the entity is not saved, so persist it through its own repository first. Its id is checked to exist: `create`, `update`, a soft `delete` and the entity `increment` creates throw `RepositoryEntityNotFound`, and store nothing, for an id its relation does not hold (read in one `findMany` with `in` for each relation, as reads load them, so a soft-deleted or expired entity can still be referenced). Entities loaded this way do not queue `onCreate` again, and a use case collects the events of an entity only when it goes through that entity's own repository. `findBy<Key>` and `findManyBy<Key>` take the entity or its id (a list of them for a list field).

<!-- docs:code continue -->
```ts
class PasswordRecovery extends entityOf(
	blueprintOf((ctx) => ({ user: User, token: ctx.string })),
	{ unique: ["token"] },
) {}

const Recoveries = repositoryOf({
	entity: PasswordRecovery,
	actions: ["findByToken", "findManyByUser", "create"],
	relations: [Users], // stored as { user: "<id>", token: "..." }
});

await Recoveries.findManyByUser(user); // or findManyByUser(user.id)
```

**In applications.** An application with a `provider` (or a provider of `providersOf`) binds each repository it registers: `app.repositories.X`, and the use cases and commands of the application, read and write through it. From then on, the repository declared at module level throws `RepositoryUsedOutsideApplication` (layer `repository`) on every method, instead of reading another store: use `app.repositories.X`, run its use cases with `app.run` (or `app.useCase`), or give the repository of the application to `execute`. What it exposes besides its methods (`entity`, `actions`) still works, and so does a repository that no application with a provider registered, as in tests and scripts. While an application of `testApplicationOf(app, { strict: true })` runs, a write through such a repository throws `RepositoryWrittenOutsideApplication` instead (see [Testing](testing.md#an-application-and-its-api)).

<!-- docs:code continue -->
```ts
import { applicationOf, inMemoryProvider } from "@afora/core";

const provider = inMemoryProvider();
const app = applicationOf({
	name: "blog",
	entities: { User },
	repositories: { Users },
	provider,
});
await app.repositories.Users.findById(user.id); // through the provider of the application
await Users.findById(user.id); // throws RepositoryUsedOutsideApplication
```

**Extending.** `RepositoryOf(repository)` is the class of a repository, to extend. Its instances share the entity, actions, provider and environment of the repository, and can use the protected `provider`, `context`, `env`, `dataOf(entity)`, and the async `hydrate(data)` and `hydrateMany(list)`, which also load the entities a stored value holds. `create`, `update`, `delete` and `count` are overridden as methods. `findBy<Key>` and `findManyBy<Key>` are named after the entity's keys, so TypeScript types them as properties: override them with a field that holds a `function`. Read through its `this`, and hand on every argument: in a use case `this` has the transaction and the tenant of the call, which an arrow function that calls `super` does not get.

<!-- docs:code continue -->
```ts
const UsersBase = RepositoryOf(Users);

class UsersRepository extends UsersBase {
	override findByEmail = async function (
		this: UsersRepository,
		...[email, options]: Parameters<typeof Users.findByEmail>
	) {
		const { findByEmail } = UsersBase.prototype;
		return findByEmail.call(this, email.trim().toLowerCase(), options);
	};

	override async create(...args: Parameters<typeof Users.create>) {
		const user = await super.create(...args);
		// ...
		return user;
	}

	async countAll() {
		return this.provider.count(this.context);
	}
}
```

As a type, `RepositoryOf<typeof User, ["findById", "create"]>` is the repository with those methods.

To name a repository you already declared, give its declaration to `RepositoryInstance`: `RepositoryInstance<typeof Users>` is the type of `app.repositories.Users` and of a use case dependency, so a helper that takes a repository stays in step with the actions it declares.

<!-- docs:code context
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Setting extends entityOf(
	blueprintOf((ctx) => ({ key: ctx.slug, value: ctx.text })),
	{ unique: ["key"] },
) {}
const SettingsRepo = repositoryOf({
	entity: Setting,
	actions: ["findByKey", "create"],
});
-->
```ts
import type { RepositoryInstance } from "@afora/core";

async function currentSettings(
	settings: RepositoryInstance<typeof SettingsRepo>,
) {
	return settings.findByKey("platform");
}
```

**In use cases.** A repository (or an instance of a class extending one) and an environment are dependencies of a use case, next to other use cases. The use case gets the repository's methods, usable only during execution; the events of the entities they take and give move to the use case. In a class extending a repository, the methods call each other through the use case too (`this.create` inside `revokeAllOf`): their events move to it, and what `execute` replaces is replaced there as well. Only the events of entities of the repository's own class move; the entities it holds (`post.author`) leave theirs to their own repository. Two limits: `#private` members do not work in the methods the use case calls, and an arrow field calling `this.other` does not go through the use case (`super.other` does); a repository used by importing it is not tracked. It gets an environment's variables. `execute` replaces some methods of a repository with an object, and an environment with variables its blueprint accepts.

<!-- docs:code continue -->
```ts
import { useCaseOf } from "@afora/core";

const UserInput = blueprintOf((ctx) => ({
	name: ctx.string,
	email: ctx.email,
	slug: ctx.slug,
}));
const UserResponse = blueprintOf(() => ({ user: User }));

class Register extends useCaseOf({
	name: "Register",
	blueprint: UserInput,
	response: UserResponse,
	dependencies: { users: Users, database: Database },
}) {
	override async execute({ users = this.dependencies.users } = {}) {
		return { user: await users.create(this.input) };
	}
}
```

## Lock a row

`findById` and `findBy<Key>` take `{ lock: true }`: the row is held until the transaction of the command ends. Another call that locks the same row waits for it, then reads the row as it was left. That is how a use case that counts and then writes keeps a limit without a unique key: it locks the row the limit belongs to before it counts.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	ExceptionLayers,
	exceptionOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "@afora/core";

class Event extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, capacity: ctx.integer })),
) {}
class Ticket extends entityOf(blueprintOf((ctx) => ({ eventId: ctx.string }))) {}
const EventSoldOut = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "EventSoldOut",
	message: "The event is sold out.",
});

const provider = inMemoryProvider();
const Events = repositoryOf({ entity: Event, actions: ["findById", "create"], provider });
const Tickets = repositoryOf({ entity: Ticket, actions: ["count", "create"], provider });

class BuyTicket extends useCaseOf({
	name: "BuyTicket",
	blueprint: blueprintOf((ctx) => ({ eventId: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
	dependencies: { events: Events, tickets: Tickets },
}) {
	override async execute({
		events = this.dependencies.events,
		tickets = this.dependencies.tickets,
	} = {}) {
		const { eventId } = this.input;
		const event = await events.findById(eventId, { lock: true });
		const sold = await tickets.count({ where: { eventId } });
		if (!event || sold >= event.capacity) {
			throw new EventSoldOut({ source: "BuyTicket" });
		}
		return { id: (await tickets.create({ eventId })).id };
	}
}

const Sales = commandOf({
	name: "Sales",
	transaction: true,
	useCases: { buy: BuyTicket },
});
```

In [steps](use-cases.md) it is `{ find: "events.findById", args: ["$input.eventId"], lock: true, as: "event" }`.

- **Every use case that changes what the limit counts must lock the same row.** The lock stops other locks and writes of that row, not a plain read of it, nor the insert of a ticket by code that never locks the event.
- **It needs a command with `transaction: true`.** `commandOf` refuses one without it when a use case of steps locks, and so does a [job](jobs.md) that runs such a use case with no command. In code the read itself throws `InvalidRepositoryQuery` when it runs outside one.
- **The provider must have `capabilities.locks`.** `@afora/drizzle` reads `FOR UPDATE` on Postgres, MySQL and MariaDB. In memory and on synchronous SQLite transactions run one at a time, so it is the plain read. On SQLite that holds within one database client: a second process on the same file is not held, and a command that reads and then writes may fail there with `database is locked`, whatever `busy_timeout` says. Nothing of it is stored, and the call can be repeated ([`@afora/drizzle`](../packages/drizzle/README.md#transactions)). DynamoDB, asynchronous SQLite drivers (libsql) and drivers that run no transaction (`neon-http`, `xata-http`, `pg-proxy`, `durable-sqlite`, `prisma/pg`) have no locks: a use case of steps is refused when it is declared, when an application binds the provider, or on `app.start()` for one made on start, and code throws `InvalidRepositoryDeclaration` when it reads.
- **An [override](#repositories) of `findBy<Key>` hands the options on** and reads through its `this`, as in the example of **Extending**. A use case whose read gives an entity that was not locked throws `InvalidRepositoryQuery`, so a lock an override left out is never ignored.
- **Only one row.** `findManyBy<Key>`, `findMany` and the others take no `lock`. A row that does not exist gives `undefined`, and nothing is held. The rows of its [relations](#repositories) are read, not locked: lock each one you decide on through its own repository.
- **In a [scoped repository](#tenants)** the read matches the tenant as any other, so the row of another tenant is neither given nor held.
- **Two calls that lock two rows in opposite orders** wait for each other, and Postgres ends one with `RepositoryDeadlock`. Lock rows in one order, or run the call again. A `retry` of the step that failed keeps the locks of the steps before it, so it waits in the same way: put the locks in a use case of their own, and give the `call` of it `retry: { times: 2, when: ["RepositoryDeadlock"] }`, which releases them first ([Errors and retries](use-cases.md#errors-and-retries)).
- The second parameter makes `ids.map(users.findById)` a type error: write `ids.map((id) => users.findById(id))`.

## Parents

A repository can name the parents of its entities: by the key of its entity that holds the id of the parent, the repository of the parent and what a delete of the parent does to them. Once an application registers both, the `delete` of the parent repository walks its children:

```ts
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";

class Course extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}
class Module extends entityOf(
	blueprintOf((ctx) => ({ courseId: ctx.string, title: ctx.string })),
) {}
class Lesson extends entityOf(
	blueprintOf((ctx) => ({ moduleId: ctx.string, title: ctx.string })),
) {}

const Courses = repositoryOf({ entity: Course, actions: ["create", "delete"] });
const Modules = repositoryOf({
	entity: Module,
	actions: ["create", "findMany"],
	deletion: "soft",
	parents: { courseId: { repository: Courses, onDelete: "cascade" } },
});
const Lessons = repositoryOf({
	entity: Lesson,
	actions: ["create", "findMany"],
	parents: { moduleId: { repository: Modules, onDelete: "cascade" } },
});

const School = applicationOf({
	name: "school",
	provider: inMemoryProvider(),
	entities: { Course, Module, Lesson },
	repositories: { Courses, Modules, Lessons },
});

const course = await School.repositories.Courses.create({ title: "Algebra" });
await School.repositories.Courses.delete(course); // its modules (soft) and their lessons (hard) go with it
```

- `onDelete: "cascade"` deletes the children with the parent, and theirs in turn, at any depth. Each child is deleted as its own repository deletes: soft-deleted (`deletedAt` set) when it declares `deletion: "soft"`, removed otherwise, whatever the parent does. A child already soft-deleted is left as it is. A child reached through two parents is deleted once, and an expired one is deleted too.
- `onDelete: "restrict"` refuses the delete while any child is left: it throws `RepositoryDeleteRestricted` (Repository layer; an output answers it with 409), with `details.child` (the repository holding them), `details.key` and `details.id` (the parent they hold). A soft-deleted or expired child does not hold its parent back. A restriction below a cascade counts too: deleting a course whose modules cascade is refused when a module still has lessons that restrict.
- The delete reads first and writes after: every child is read, level by level (one `findMany` with `in` for each child repository and level, `findOne` for a restriction), and every restriction checked before anything is written; then the children are deleted, the deepest first, and the parent last. The `onDelete` events of the children are queued on the parent, after its own, so a use case publishes them with it.
- The key holding the parent is a key of the entity with a single value, the id of the parent (an `Id`, a string, an integer...), not an entity, a record or a list (an entity held as a field is a reference, stored by its id, which a delete does not follow), nor an identity key. It may be optional: an entity without a parent is no one's child.
- The parents cannot form a cycle: a parent repository whose entity, or the entity of any repository above it, is the entity of the child throws `InvalidRepositoryDeclaration`, as do an unknown key, a key that does not hold a single value, a `repository` not made by `repositoryOf` and an `onDelete` other than `"cascade"` and `"restrict"`. A tree of one entity (a category with a `parentId`) is not covered: delete its branches in a use case written by hand.
- The children are found through the application: its `delete` knows the registered repositories that declare it their parent, and only those. A registered child whose parent repository is not registered throws `UnregisteredRepositoryDependency`. A declaration called outside an application deletes only its own entity.
- Within a command with `transaction: true`, the whole delete is one transaction: a failure anywhere rolls back the parent and every child. The children are then reached by the transaction of the command, so they need the provider of the parent; a child on another provider makes the command throw `InvalidCommandDeclaration` (`A transaction needs every repository to share one provider`). Without a transaction the restrictions are still checked before any write, but the writes run one after another, so a failure midway leaves the ones already done.
- The children of a repository with a `scope` follow its tenant: see [Tenants](#tenants).
- The cascade does not check who owns the children, as a foreign-key cascade does not: every child holding the parent is deleted (or restricts the delete), whoever owns it. An `owner` on the `delete` use case checks the parent only.
- `restore` brings back only the entity it is given: the children a soft delete reached stay deleted, to be restored one by one (and a child its own repository removed for good is gone).
- `describe()` gives the parents of each repository that declares some, `parents: { courseId: { repository: "Courses", onDelete: "cascade" } }`, so a child left out of a cascade can be seen; an `afora.json` writes them as `repositories.<Name>.parents` (see [afora.json](afora-json.md#parents)).

## Include

A read that gives entities takes `include`, which loads with each one the children of a repository whose [`parents`](#parents) name the repository read, their number, or values added up over them. Experimental.

<!-- docs:code skip: repositories declared elsewhere -->
```ts
const project = await Projects.findById(id, {
	include: {
		languages: { repository: Languages, orderBy: [{ key: "code" }], limit: 20 },
		versions: { repository: Versions, count: true },
	},
});
project?.entity.name; // the project, as findById gives it without include
project?.languages; // Language[]
project?.versions; // number
```

The result is `{ entity, <include>: ... }` in place of the entity: a list of those for `findManyBy<Key>` and `findMany`, and the `items` of a `findPage` or a `findCursor`. A `findBy<Key>` that finds nothing still gives `undefined`. The entity itself never gets another key, so the name of an include cannot be `entity`.

| Option       | What it does                                                                                                                             |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `repository` | The repository of the children. Its `parents` name the repository read, or one of the same entity.                                       |
| `where`      | Only the children that match, as in `findMany`. It cannot hold the key of the parent.                                                    |
| `orderBy`    | The order of the children of each parent.                                                                                                |
| `limit`      | At most this many children of each parent, not of all of them.                                                                           |
| `count`      | `true` gives the number of children in place of the list. It takes `where`, and neither `orderBy` nor `limit`.                           |
| `give`       | What to give of the children of each parent in place of them, as `give` of [`aggregate`](#aggregate). It takes `where`, and neither `count`, `orderBy` nor `limit`.                        |
| `by`         | The key that holds the parent. Only needed when the children name the same parent by more than one key, such as `fromId` and `toId`.     |

- Each include is one query, whatever the number of parents: a list of 50 projects with two includes is three queries. No parent found, no query.
- That query has the id of each parent as a parameter, and a driver limits how many a statement takes: 65,535 on Postgres. Read a very long list in pages, with `findPage` or `findCursor`, rather than with one `findMany`.
- The children are read as their own repository reads them: those of another [tenant](#tenants), soft-deleted and [expired](#records-that-expire) ones are left out, also of the count, and `scans: "reject"` and its [indexes](#indexes) hold. The key of the parent counts as a key of `where`, so an index on it serves the include.
- An include reads the children of any parent the read gave. It does not check who owns them, as no read does.
- Inside a use case, name the children with the dependency (`repository: this.dependencies.languages`): they are then read in the transaction, with the tenant of the call.
- With [`lock: true`](#lock-a-row) beside `include`, `findBy<Key>` holds the row of the parent, not those of its children.
- What is not possible throws `InvalidRepositoryQuery` before anything is read: a repository whose `parents` do not name the one read, an unknown key or option.
- The provider reads the children of many parents in one query, `capabilities.groups` (`inMemoryProvider` and `@afora/drizzle` do; `@afora/dynamodb` does not). Over one that does not, an include throws `InvalidRepositoryDeclaration`, never a query per parent. For the `include` of a [step](use-cases.md#children-with-a-find) this is checked when the application is declared, or on `app.start()` for a provider made then.
- To answer with some keys of the entity and of its children, declare a [view](use-cases.md#a-view-as-the-response) of the result.
- A class that replaces a read hands on the options too, `super.findById(id, options)` and not `super.findById(id)`. One that drops them drops the `include` too, and the caller gets the entity alone.
- A test that replaces the read of the parent gives the whole answer, `{ entity, languages: [] }`.

**Sums of the children.** With `give`, `{ entity, lines }` holds values and no child: `lines: { total: 90, n: 3 }`. A count is always there, 0 for no child; a sum, an average, a minimum or a maximum is absent for none. It is one query for all the parents, with the rules of [`aggregate`](#aggregate): sensitive keys are refused, and money is never added across currencies. Two parents may each have a currency of their own; one parent with two fails the whole read, not only its row. It needs `capabilities.aggregates`, not `capabilities.groups`. To answer with some of it, see [a view of an aggregate](views.md#a-view-of-an-aggregate).

<!-- docs:code skip: repositories declared elsewhere -->
```ts
const found = await Orders.findById(id, {
	include: {
		lines: { repository: Lines, give: { total: { sum: "price" }, n: "count" } },
	},
});
found?.lines; // { total?: number; n: number }
```

## Tenants

When the rows of a repository belong to many tenants (customers, projects, sites), `scope` keeps them apart. It names the key of the entity that holds the tenant, and the key of the context of the call that gives it. Every use case that depends on the repository then reads and writes the rows of its own tenant, whether it is written by hand, with steps or made from a standard use case. An application with one tenant does not need it, and for rows that belong to one caller there is `owner` ([Access](auth.md)).

```ts
import { blueprintOf, entityOf, repositoryOf, useCaseOf } from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({ projectId: ctx.string, slug: ctx.string })),
	{ unique: ["slug"] },
) {}

const Entries = repositoryOf({
	entity: Entry,
	actions: ["create", "findBySlug", "findMany", "update", "delete"],
	scope: { key: "projectId", context: "projectId" },
});

class AddEntry extends useCaseOf({
	name: "AddEntry",
	blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
	response: blueprintOf(() => ({ entry: Entry })),
	context: blueprintOf((ctx) => ({ projectId: ctx.string })),
	dependencies: { entries: Entries },
}) {
	override async execute() {
		// projectId comes from the context; "home" is free in every other project.
		const entry = await this.dependencies.entries.create(this.input);
		return { entry };
	}
}

await AddEntry.run({ slug: "home" }, { context: { projectId: "p1" } });
```

- **Reads** match `key = context value`, `findById` included: the row of another tenant is not found. So do `findBy<Key>`, `findManyBy<Key>`, `findMany`, `exists`, `count`, `findPage`, `findCursor` and `forEachPage`. A `where` that names the key only narrows: another tenant gives nothing.
- **`create`** fills the key when the input leaves it out (its type makes it optional) and throws `TenantMismatch` for a different value. So does the `create` of `increment`.
- **`update`, `delete`, `restore` and `increment`** throw `TenantMismatch` for a row of another tenant, by entity or by id, and change nothing. A refused `delete` touches none of the children of the row. An `update` never moves a row: both the value written and the row stored must be of the tenant. The provider checks the stored row in the write itself. `TenantMismatch` (Repository layer) is a bug of the caller, and an output answers it with 500: look an id of a request up with `findById` first, as the standard use cases do, and answer that it is not found.
- **`patch`** never writes the row of another tenant: by id it gives `undefined`, as for an id that does not exist, and with an entity of another tenant it throws `TenantMismatch`. Its `set` cannot name the key of the scope.
- **Unique keys** hold inside each tenant, so `findBy<Key>` and the unique check need no composite key. `id` stays unique in the whole table.
- **Relations** load inside the tenant: an entity cannot hold one of another tenant (`RepositoryEntityNotFound`, as for an id that does not exist).
- **The use case** must declare the context key, as a required key: one that depends on a scoped repository, on a repository that holds one in its `relations`, or on a use case that does, throws `InvalidUseCaseDeclaration` without it. The [standard use cases](std-use-cases.md) declare it themselves, and their inputs do not take the key; their `restore` needs the action `exists`. The value is compared as it is, so give the context key the property of the entity key.
- **Outside a call** (a declaration, `app.repositories.Entries`) there is no tenant, and every method but `explain` throws `RepositoryScopeRequired` instead of reading every row. So does a call whose value is an empty text, or one a database may not store as it is (a lone surrogate, a NUL). Seed and inspect through a use case.
- **Methods written by hand**, `this.provider` and `this.context` in a class that extends [`RepositoryOf`](#repositories), calls through `this`, use cases that call use cases, transactions and repositories given in `execute` or `replace` keep the tenant of the call. That `this.provider` has the reads, the writes, `transaction` and `capabilities`, and reading any other member of the provider (`migrate`, `close`, those of its class) throws, as they reach the rows of every tenant: work meant for all of them uses the provider by the reference it was declared with, which nothing keeps apart.
- **A repository given in place** of a scoped one, in `execute`, `replace` or `app.with`, must have the same scope, its relations too; another one throws `InvalidUseCaseDependencies` (`InvalidApplicationDeclaration` in `app.with`). A fake, an object of methods, is taken as it is and answers what it was written to answer, and so does a function given in place of a use case.
- **A cascade** ([Parents](#parents)) from a parent scoped by the same context key reaches the children of its tenant. A parent the tenants share is not deleted while another tenant has children under it: the delete throws `TenantMismatch` with `onDelete: "cascade"` and `RepositoryDeleteRestricted` with `"restrict"`. Deleting the tenant itself (the key of the scope is the key of the parent) scopes the cascade by its id when the call has no tenant.
- **`app.migrate`** works over the rows of every tenant, and each keeps its own. When an entity has repositories with and without a scope, it goes through a scoped one; with scopes of different keys it throws `InvalidSchemaMigration`. To scope a repository that already has rows, give them the key first (`fill`, `renamedFrom` or an `upgrade` step, then `app.migrate`): a row without it belongs to no tenant, so no read gives it.
- **Expired records** are left out inside the tenant, and an expired row of another tenant is still of that tenant: `increment` does not replace it. Purging is up to the database, over every tenant.
- **Indexes**: the key of the scope is a condition of every query, so start the indexes with it, `{ where: ["projectId", "type"] }`; `explain` counts it too. Without an index, a `findMany` with no `where` is a scan.

`scope.key` is a required key of the entity holding a text or a number, not an identity key. Anything else throws `InvalidRepositoryDeclaration`, and so does a provider that does not say it keeps tenants apart (`capabilities.scopes`), when the repository is declared, when an application binds it, or when the application starts, for a provider made on start (`providerFrom`). `inMemoryProvider`, `@afora/drizzle` and `@afora/dynamodb` have it. An `afora.json` writes it as `repositories.<Name>.scope` (see [afora.json](afora-json.md#tenants)).

A provider gets the tenant as `context.scope`, `{ key, value }`, and needs two things for `capabilities.scopes`: each key of `context.unique` but `id` is unique together with `scope.key`, and `update`, `remove` and `increment` throw `TenantMismatch` when the stored row has another `value`, checked in the write. Without `value` the work is over every tenant (`app.migrate`): only the unique keys apply. Reads need nothing, as `query.where` holds the condition; a provider must not add it, since a repository reads the row a write names by its `id` to refuse it. Compare the values by type as well: `"1"` and `1` are two tenants, even where the database would convert one to the other.

## Sequences

A sequence is a number that `create` assigns, counted inside a parent: the deploys of a project are 1, 2, 3, and so are those of the next one. Declare it in the entity with `ctx.sequence({ per })`, where `per` is the key that holds the parent:

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Deploy extends entityOf(
	blueprintOf((ctx) => ({
		projectId: ctx.string,
		number: ctx.sequence({ per: "projectId" }),
	})),
	{ name: "Deploy" },
) {}

const Deploys = repositoryOf({
	entity: Deploy,
	actions: ["create", "findById"],
});

(await Deploys.create({ projectId: "site" })).number; // 1
(await Deploys.create({ projectId: "site" })).number; // 2
(await Deploys.create({ projectId: "docs" })).number; // 1
```

- **What it is counted by.** The value of `per`, and, in a repository with a [`scope`](#tenants), the tenant too: two tenants never share a counter, and none can tell from its numbers how many rows another has. Without `per`, the numbers are counted in the tenant, or in the whole repository when it has no scope. An entity may have several sequences.
- **Only `create` gives it.** The number is `undefined` until then, and `toJSON()` leaves it out. A number given to `create` throws `UnsupportedSequence`, and the standard `create`, `register` and `update` do not take the key, nor accept it in `values` or `computed`. OpenAPI leaves it out of the inputs and shows it as `readOnly` in the responses. The `onCreate` events of the entity wait for it, as they do for a [`Serial` id](entities.md#ids-the-database-assigns).
- **It never changes**, and neither does the key of `per`: `set` throws `ImmutableEntityKey` for both, and so does an `update` with an entity built again with another value, for which the repository reads the stored row first. The `create` option of `increment` is refused (`UnsupportedSequence`).
- **Concurrent creates** get different numbers, also from several processes. In memory and with `@afora/drizzle` they are consecutive: a create that is refused, or whose transaction rolls back, gives its number back. To hold that, two transactions that create under the same parent run one after the other from the first `create` to the commit, so keep them short. With `@afora/dynamodb` they are unique and increasing, but a `create` that fails after it took its number leaves a gap.
- **A deleted row** keeps its number, even the last one removed for good: it is not given again, as the counter is stored apart from the rows.
- **Rows that are already there.** The first number of each parent follows the highest one stored in the key, deleted and expired rows included, so a number the application used to compute itself goes on. Rows without a number keep none and read `undefined`: fill them before the first `create` if they need one, and deploy the new version to every instance before the old one stops writing numbers of its own.
- **An entity renamed** with `previousNames`: run `app.migrate` before the first `create`. It moves the rows with their numbers, and the next ones follow the highest of them; a `create` that comes first does not see those rows, and counts from 1 again.
- **A key renamed** with `renamedFrom`, the sequence or the one of `per`: the count follows the highest number stored under either name. It is a new counter, so the number of a last row that was removed before the rename may be given again.
- **Another `per`** starts new counters, after the highest number stored for each value of the new key. Changing it back goes on with the old counters where they stopped, which do not know the numbers given in between and may repeat them.
- **Unique.** The number repeats from one parent to the next, so it cannot be in `unique` unless `per` is left out or is the key of the `scope`: `findByNumber` then finds it inside the tenant. Anything else throws `InvalidRepositoryDeclaration`. For another parent, look it up with `findMany({ where: { projectId, number } })` and an [index](#indexes).
- **Two repositories of one entity**, such as one with a `scope` for the tenants and one without for an admin, must count by the same keys, or each would have its own counters and a number could repeat. With `per` set to the key of the scope they share them: `ctx.sequence({ per: "tenantId" })`. Otherwise `applicationOf` throws `InvalidRepositoryDeclaration` when both have `create` over one provider, as it does for two different scope keys. It only sees the repositories of the application and of those it extends: one used outside of it, or in another application over the same database, is not checked.
- **A rolled back `create`.** The entity keeps the number it was given. Build a new one to try again.

`per` is a required key of the same blueprint, holding a text, a number or an entity (counted by its id), not sensitive nor in `change`, and a sequence is neither in `change` nor inside a list, a nested blueprint, a record or a record plugin. Anything else throws `InvalidSequence` when the entity is declared.

The counters live where the rows do. In memory they go with the provider, and `clear()` starts them again. With Drizzle they are a table the database must have, `afora_sequences` ([the package README](../packages/drizzle/README.md#sequences) says how to create it). In DynamoDB they are items of the same table ([Sequences](../packages/dynamodb/README.md#sequences)).

A provider assigns the numbers when it sets `capabilities.sequences`; a repository with `create` over another one throws `UnsupportedSequence` when it is declared, when an application binds it, or on `app.start()` for a provider made on start. `insert` gets the sequences in `context.sequences` (`{ number: { per: "projectId" } }`, with the old names in `renamedFrom` when a key was renamed) and gives back `{ id, sequences: { number: 3 } }`; `sequenceCounterOf(context, key, data)`, from `@afora/core/adapters`, names the counter a row takes its number from and the values the rows of that counter share, and `sequenceNumberOf(value)` reads a stored number, which a database may give as a `bigint` or as text. A row that comes with a number, as `app.migrate` moves it from a previous name, keeps it, and the next ones are higher. An `afora.json` declares the field as `{ "sequence": { "per": "projectId" } }` ([afora.json](afora-json.md#sequences)).

## Ranges

A key that has an order takes a range in `where`: `gt` (after), `gte` (the value or after it), `lt` (before) and `lte` (the value or before it). A range has at most one lower and one upper end.

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Invoice extends entityOf(
	blueprintOf((ctx) => ({ status: ctx.string, total: ctx.integer })),
) {}
const Invoices = repositoryOf({
	entity: Invoice,
	actions: ["findMany", "count"],
	indexes: { byDate: { where: ["status"], orderBy: "createdAt" } },
});

await Invoices.count({ where: { total: { gte: 100, lt: 500 } } });
// Reads through byDate, from its first row in the range.
await Invoices.findMany({
	where: { status: "open", createdAt: { gte: "2027-01-01T00:00:00Z" } },
	orderBy: [{ key: "createdAt" }],
});
```

- **Which keys.** Numbers, money of one currency, dates, dates with a time and texts. A boolean, an enum, a list, a blueprint, a JSON value, money of several currencies, an entity and a sensitive key take none: a range of one throws `InvalidRepositoryQuery` before the provider is called, and so does an end of another type or an operator that does not exist.
- **How they compare.** Numbers by value and texts by code point, as `orderBy` sorts them, so `"Z"` is before `"a"`. An end needs the type of the key, not its `min` or `max`: `{ gt: 0 }` is fine for a key whose `min` is 1.
- **Dates with a time.** An end is a date and time in ISO 8601 with its offset, or a `Date`, and is compared in the form afora writes, UTC with milliseconds (`2027-01-01T00:00:00.000Z`). Stored values compare as the text they are: the keys afora fills, such as `createdAt`, have that form, but a value stored in another one (`2027-01-01T00:00:00-03:00`, or without milliseconds) is ordered by its text, which may not be its time. Store `new Date(value).toISOString()` in a key you read by range. A `timestamp` column of Postgres compares by time whatever the form.
- **Missing values.** An entity without a value for the key is in no range. An end given as `undefined` or `null` matches nothing, as a missing value does everywhere in `where`: it is not a range open on that side. Leave the end out for that.
- **Never pass an unvalidated object to `where`.** An object given for a key that holds a scalar is an operator, so `findMany({ where: { token: body.token } })` lets whoever writes `body` choose how the rows are matched. Give each value its type first, with the input of a use case or the blueprint of an environment. The steps of a use case do it for you: only the operators written in the step are operators, and a reference or an `{ expr }` that gives an object for such a key is invalid input (a 400), in a branch of an `or` and in a `not` too. `{ in: [...] }` with a list of values is taken, except as the value of a `not`. A `where` that is itself one reference, `{ where: "$where" }`, is taken as it is.
- **An object is a value** for a key that holds one: `{ where: { data: { gt: 1 } } }` on a JSON key finds the entities whose `data` equals `{ gt: 1 }`.
- **Providers** say which operators they serve in `capabilities.operators`. A query with another one is refused before anything is read. A provider that never filters rows by them, and needs an index ordered by the key, says `capabilities.indexedOperators: true` too: the index of a query with a range is then one ordered by its key, the branches of an `or` are not read one by one, and [`explain`](#query-cost) gives a scan when there is none. `inMemoryProvider` and `@afora/drizzle` serve the four on any key; `@afora/dynamodb` serves them on the `orderBy` of the [index](#indexes) that serves the query, or beside `id` or a unique key.

A range, like `or` and `not` below, is a condition of queries only: `findBy<Key>` and `findManyBy<Key>` take one value, and the `where` of a `patch` takes equality and `in`.

## Or and not

The keys of a `where` hold together. `or` takes a list of conditions of which at least one holds, beside those keys, and `{ not }` leaves out a value, or each one of a list:

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({
		authorId: ctx.string,
		public: ctx.boolean,
		status: ctx.enumOf(["draft", "published", "archived"]),
	})),
) {}
const Posts = repositoryOf({
	entity: Post,
	actions: ["findMany", "explain"],
	indexes: {
		byAuthor: { where: ["authorId"] },
		byPublic: { where: ["public"] },
	},
});

// Those of the caller and the public ones, archived ones apart.
await Posts.findMany({
	where: {
		or: [{ authorId: "a" }, { public: true }],
		status: { not: "archived" },
	},
});
await Posts.findMany({ where: { status: { not: { in: ["draft", "archived"] } } } });
```

- **`or` has one level.** A branch takes what a `where` does (values, `in`, ranges, `not`) but another `or`. An entity that meets two branches comes once, in the order of the query. A list with no branches matches nothing, and an empty branch, which would match every entity, throws `InvalidRepositoryQuery`.
- **`not` takes a key with one plain value**: a text, a number, a boolean, an enum or a date, sensitive ones included. It goes with no other operator on the same key. A value of another type would leave nothing out, so it throws `InvalidRepositoryQuery`, as an end of a [range](#ranges) does; a date with a time is given as in a range, and leaves out the values stored in the form afora writes and those stored in the very form it was given.
- **Missing values match nothing**, under `not` too: an entity without a value for the key is not in `{ not: "a" }`, and neither is any entity in `{ not: undefined }` or in `{ not: { in: ["a", undefined] } }`. There is no condition for "has no value" yet, so filter for it in your code.
- **What a repository keeps out stays out.** The [tenant](#tenants), soft deletion and [expiry](#records-that-expire) hold beside the `or`, whatever its branches say.
- **A key named `or`** of an entity is that key, and the repository of that entity has no such operator.
- **Providers** list `"or"` and `"not"` in `capabilities.operators`, and a query with one that is missing is refused before anything is read. `inMemoryProvider` and `@afora/drizzle` serve both. `@afora/dynamodb` serves them beside `id`, a unique key or the other conditions of an [index](#indexes), whose items they filter.

An `or` reads through an index when each branch does, together with the keys beside it: see [Query cost](#query-cost). `not` never chooses one.

## Text

`{ startsWith }` and `{ contains }` find a text by its start or by any part of it, regardless of case and accents: `"sao"` finds `"São Paulo"`. The keys to search are declared in `text`:

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class City extends entityOf(
	blueprintOf((ctx) => ({ country: ctx.string, name: ctx.string })),
	{ name: "City" },
) {}
const Cities = repositoryOf({
	entity: City,
	actions: ["findMany"],
	text: ["name"],
	indexes: { byName: { where: ["country"], startsWith: "name" } },
});

await Cities.findMany({ where: { country: "BR", name: { startsWith: "sao" } } });
await Cities.findMany({ where: { name: { contains: "PAULO" } } });
// The text as it is stored, which needs no declaration.
await Cities.findMany({ where: { name: { startsWith: "São", exact: true } } });
```

- **What is the same.** The comparison is afora's own, `foldText` of `@afora/core/adapters`, and gives the same answer on every provider: lower case, without the accents of Latin, Greek and Cyrillic letters, with `ß` as `ss`, `ø` as `o` and `æ` as `ae`. Marks that tell letters apart stay (`"が"` is not `"か"`), and so do spaces and signs. A search is for that text and nothing else: `%`, `_` and `\` are characters as any other, and there is no ranking nor tolerance for typing errors.
- **What a search takes.** From 1 to 200 characters. An empty text, and one with nothing but accents, would match every entity, so they throw `InvalidRepositoryQuery`; `undefined` and `null` match nothing, and so does an entity without a value. It goes with no other operator on the same key.
- **What can be searched.** `text` takes keys that hold a text. A sensitive key is refused, with `exact` too, since a search tells its value a letter at a time. A search of a key that is not in `text` throws `InvalidRepositoryQuery`, on `inMemoryProvider` too, unless it is `exact`.
- **What is stored.** A provider with a database keeps the folded text beside the value, in every write it makes, and no entity, page or event has it. `@afora/drizzle` keeps it in a column `<column>_folded` ([its README](../packages/drizzle/README.md#text)), and `@afora/dynamodb` in the sort key of the index ([its README](../packages/dynamodb/README.md#text)).
- **Rows stored before `text` was declared** have no folded text. A search that would miss them throws `InvalidRepositoryQuery` until `app.migrate({ mode: "apply" })` has filled them, and the report counts them as `textFilled`. Run it again whenever something else than this version of the application wrote the values: SQL of your own, or an instance of the previous version that was still running during the deploy, or this one while `text` was turned off and then on again. A value changed that way keeps the folded text of the one before, which afora cannot see until then. When a key is renamed with `renamedFrom`, `app.migrate` gives that column the name of the new key, or drops it when the new key is not in `text`. A rename that an earlier 27.2 beta applied left that column behind, with the text: drop `<old column>_folded` (and `<old column>_words`, of full text) with SQL of your own, after its index `<table>_<old key in snake_case>_folded_pending` (`..._words_pending`).
- **In a list.** The option [`search`](std-use-cases.md#search) of the standard `list` gives the caller a `q`.
- **Cost.** An index with `startsWith` serves the start of a text (see [Indexes](#indexes)). Nothing serves `contains`, nor `exact` without an index ordered by the key: they read every entity the other conditions leave, so give one that an index serves, such as the tenant.
- **Providers** list `"startsWith"` and `"contains"` in `capabilities.operators`. `inMemoryProvider` and `@afora/drizzle` serve both. `@afora/dynamodb` serves `startsWith` through an index declared for it, or beside `id` or a unique key, and never `contains`.

## Full-text search

`search` (experimental) finds the entities that hold every word of a text, in any of the keys an index names, those that answer it best first. The formula [`searchable`](formulas.md#searchable) gives the index and a use case with its route; this is what they stand on:

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Article extends entityOf(
	blueprintOf((ctx) => ({
		section: ctx.string,
		title: ctx.string,
		body: ctx.optional.string,
	})),
) {}

const Articles = repositoryOf({
	entity: Article,
	actions: ["create", "search"],
	indexes: {
		words: { where: [], search: ["title", "body"], language: "portuguese" },
	},
});

const page = await Articles.search("pao de queijo", {
	where: { section: "food" },
	limit: 10,
	excerpts: true,
});
page.items; // those with the three words, "Pão de queijo" among them
page.excerpts; // [{ id, key: "title", text: "Pão de queijo", marks: [{ start: 0, end: 3 }, ...] }]
```

- **What it reads** is what `findPage` would: `where` with its operators, `limit`, `offset`, `withDeleted` and `withExpired` hold, and so do the [tenant](#tenants), soft deletion and expiry. There is no `orderBy`, no cursor and no `include`.
- **What a word is.** A run of letters and digits, compared without case and accents, as [`text`](#text) does. Punctuation and symbols only separate words, so nothing in the text is an operator: `"a AND b*"` looks for the words `a`, `and` and `b`. A text may have up to 200 characters; a longer one throws `InvalidRepositoryQuery`, and one without a letter or a digit finds nothing.
- **What holds on every provider.** An entity that holds every word as written is found, one that lacks a word is not, equal answers come in the order of their ids, and the pages do not overlap while nothing is written. How well an entity answers is the measure of each engine, so the order may differ from one to another. It counts the words of that entity alone, never those of others, so the order tells nothing of what the search leaves out, such as the entities of another tenant.
- **`language`** is for Postgres: a word is also found by its stem (`runs` finds `running`), and the words too common in the language are left out. SQLite and the memory compare whole words, whatever it says. The languages are those of the type `SearchLanguage`.
- **Excerpts** are plain text, a part of the value as it is stored, with the positions of the words found, for `text.slice(start, end)`. They are not HTML: escape the text before you put it in a page. They mark words as they were typed, so one found only by its stem has no mark, and gives no excerpt when it is the only one.
- **What can be searched.** One index with `search` in a repository, with an empty `where` and 1 to 8 keys that hold a text. A sensitive key is refused.
- **Every write keeps it,** in its own transaction: a change that is rolled back leaves the search as it was.
- **Rows stored before the index** are not in it. A search that would miss them throws `InvalidRepositoryQuery` until `app.migrate({ mode: "apply" })` has filled them.
- **Providers** say `capabilities.search`. `inMemoryProvider` reads every row. `@afora/drizzle` has an [index on Postgres and on SQLite](../packages/drizzle/README.md#full-text-search). Another one, as `@afora/dynamodb`, is refused when the repository is declared or, when it is only made as the application starts, by `start`.

In a use case it is a [step](use-cases.md#full-text-search-in-a-step), or the standard [`search`](std-use-cases.md#full-text-search).

## Aggregate

`aggregate` (experimental) counts and adds up the entities that match, by group, without reading them into the application:

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Order extends entityOf(
	blueprintOf((ctx) => ({
		shop: ctx.string,
		status: ctx.string,
		total: ctx.money({ currency: "BRL" }),
		paidAt: ctx.dateTime,
	})),
) {}
const Orders = repositoryOf({ entity: Order, actions: ["create", "aggregate"] });

await Orders.aggregate({
	where: { status: "paid", paidAt: { gte: "2027-01-01T00:00:00Z" } },
	by: ["shop", { key: "paidAt", every: "day", zone: "America/Sao_Paulo" }],
	give: { orders: "count", revenue: { sum: "total" }, biggest: { max: "total" } },
});
// [{ shop: "centro", paidAt: "2027-01-03", orders: 12, revenue: 184000, biggest: 39000 }, ...]
```

It reads the rows `findMany` would: the tenant, soft deletion and expiry apply, and `where` takes every operator (`withDeleted` and `withExpired` too). It reads them as they are stored, where `findMany` brings an old row up to the current shape: a row that still has a key under its old name (`renamedFrom`), or lacks one with a `fill`, has no value for it here, so a sum leaves it out. After such a change run `app.migrate({ mode: "apply" })` before you rely on the numbers ([Schema evolution](schema-evolution.md#appmigrate)). The answer is a list of plain values, typed by `by` and `give`, in the order of its groups.

| `give`                 | gives, of each group                                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `"count"`              | how many entities it has                                                                                      |
| `{ sum: key }`         | the sum of a key that holds a number or an amount of money                                                    |
| `{ avg: key }`         | the average. Of money, in minor units, rounded to the nearest one, a half away from zero                      |
| `{ min }`, `{ max }`   | the smallest and the largest number, amount, text (by code point) or date                                     |
| `{ countDistinct }`    | how many values a key that holds a scalar has                                                                 |

**Groups.** `by` takes a key that holds a scalar, or a date with the period it falls in: `every` is `"hour"`, `"day"`, `"week"` (from Monday), `"month"` or `"year"`, given as `"2027-01-03"` for a day or a week, `"2027-01"`, `"2027"`, and `"2027-01-03T15:00:00-03:00"` for an hour, with its offset, so the hour that repeats when daylight saving ends is two groups. `zone` is the name of a time zone, `"UTC"` when it is left out; a key of dates without a time takes none. Without `by` there is one group, given even when nothing matches.

**Money is never added across currencies.** For `ctx.money({ currency: ["BRL", "USD"] })`, a sum, an average, a minimum or a maximum is `{ amount, currency }`, and a group that holds two currencies throws `InvalidRepositoryQuery`. Group by the currency to have each: `by: [{ currency: "total" }]` gives it as `currency`.

**Sums are exact.** The provider adds decimals and not floats, so 0.1 and 0.2 are 0.3, over the values that are stored in the current shape. A sum of integers that a number does not hold exactly throws `InvalidRepositoryQuery`.

**Missing values.** They count for nothing but `"count"`. The entities without a value for a key of `by` are a group of their own, the first, which lacks that key; and a sum, an average, a minimum or a maximum of no value is left out of its row.

**Dates and times are compared as they are stored.** `min`, `max`, `countDistinct` and a group by a plain key read the text of a date-time, as [ranges](#ranges) do: two spellings of one instant are two values, so store them in UTC (`toISOString()`), as afora does. A group of one row gives the value of that row, so grouping by a key that tells rows apart shows each of them.

**Limits.** Past `maxGroups` groups, 1,000 by default and 10,000 at most, the query throws `InvalidRepositoryQuery`: what it gives is never cut. It limits the answer, not what is read: narrow the `where` for that. `by` takes up to 8 groups and `give` up to 32 values. A sensitive key is refused in both, and so is one that holds an entity: declare the key of its id to group by it.

It needs a provider with `capabilities.aggregates`: `inMemoryProvider` and `@afora/drizzle`, which sends one statement. Another one, as `@afora/dynamodb`, is refused when the repository is declared: keep the number in an entity that [`increment`](use-cases.md#counters) changes. A date stored in a form afora does not write may fall in the wrong period, as it may be left out of a [range](#ranges).

In a use case it is the standard use case [`report`](std-use-cases.md#report), or a [step](use-cases.md#aggregates-in-a-step), and the response of the use case is what OpenAPI and the clients describe.

## Writes over many rows

`patchMany`, `incrementMany` and `deleteMany` (experimental) write every entity that matches a `where`, in one atomic write, without reading them into the application:

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Task extends entityOf(
	blueprintOf((ctx) => ({
		listId: ctx.string,
		status: ctx.string,
		position: ctx.integer,
	})),
	{ change: ["status", "position"] },
) {}
const Tasks = repositoryOf({
	entity: Task,
	actions: ["patchMany", "incrementMany", "deleteMany"],
});
const listId = "019b0000-0000-7000-8000-000000000001";

await Tasks.patchMany({ where: { listId, status: "open" }, set: { status: "done" }, limit: 500 });
// { count: 12 }
await Tasks.incrementMany({ where: { listId, position: { gte: 3 } }, by: { position: 1 }, limit: 500 });
await Tasks.deleteMany({ where: { listId }, limit: 500 });
```

- **`limit` is required**: the most entities the write may reach, from 1 to 10,000. When more match, it throws `RepositoryLimitExceeded` and none is written; an output answers 409. It is not a page: a call never writes the first 500 and leaves the rest. This holds under concurrency too: an entity another call changes meanwhile is written only if it still matches.
- **`where` is required**, with at least one condition, and takes what `findMany` does ([ranges](#ranges), [`or` and `not`](#or-and-not), [text](#text)). An empty one is refused (`InvalidRepositoryQuery`), and a value that is missing matches nothing, so a variable left `undefined` never widens a write.
- **What is reached** is what `findMany` would give: the entities of the tenant, not soft-deleted and not expired. There is no option to reach the others. The `where` compares the rows as they are stored, and an amount is added to the stored value (0 when there is none): after a key gets a `fill` or a new name, run `app.migrate({ mode: "apply" })` before such a write ([Schema evolution](schema-evolution.md#appmigrate)).
- **What is written** follows the rules of the write of one entity. `set` and `by` take the keys of the `change` list, checked as [`patch`](#repositories) and `increment` check them; `updatedAt` is set and the `version` of a versioned entity goes up by one, so an `update` made from an earlier read conflicts. `deleteMany` deletes softly in a repository with `deletion: "soft"`. A unique key is refused, since every entity would get the same value, and so is a key with `renamedFrom`.
- **A sum stays in the bounds of its key.** When `incrementMany` would take one entity below the `min` or above the `max` of a key (or the exclusive ones), past the integers a number holds exactly, or past what its column stores, it throws `InvalidRepositoryIncrement` and writes none. So a stock with `min: 0` never goes below it, also when many calls take from it at once. It takes a key only when every sum in those bounds is a value of it: with an integer `multipleOf`, `by` must be a multiple too, and a key with a fractional `multipleOf`, another constraint (`enum`, `const`) or a handler of its own is refused (`InvalidRepositoryQuery`; `invalid_change_key` in a step): write each entity, or keep an amount in its smallest unit, as [`moneyOf`](properties.md) does.
- **No event is made, so none is skipped in silence**: a repository of an entity with `onUpdate` cannot have `patchMany` nor `incrementMany`, and one with `onDelete` cannot have `deleteMany`. The same holds for an entity whose class would run code on a change (as for `patch`) or in `destroy` or `onDestroy`, and an application refuses `deleteMany` for a repository that others name in [`parents`](#parents), whose children it would leave behind. What is not a member of the class is not seen: write `onDestroy` as a method, not as a class field (`onDestroy = () => ...`). For them, read with `findMany` and write each in a transaction.
- **Several of them in one command** hold together only with `transaction: true`. Write the rows in one order, such as by `id`: two commands that take them in opposite orders can end in `RepositoryDeadlock`, which keeps nothing of either transaction it ends, so run all of it again.
- **The provider** advertises `capabilities.many`: `inMemoryProvider` and `@afora/drizzle` over a database with transactions do. Another one is refused when the repository is declared, or when the application starts. `@afora/dynamodb` has no atomic write over a query: read a page with `findMany` and a `limit`, and write each entity, which is not atomic as a whole.

In a use case each is a [step](use-cases.md#writes-over-many-rows).

In a repository with `audit: true`, they leave [one entry for each row](audit.md#which-writes-leave-one), and write 1,000 at most.

## Indexes

`indexes` declares the access patterns of a repository, by name: the keys a query matches by equality (`where`) and, optionally, the key it reads in order of (`orderBy`), which it also serves a [range](#ranges) of. `where` may be empty when there is an `orderBy`, for an index that serves ranges alone: `{ where: [], orderBy: "createdAt" }`. In the place of `orderBy`, `startsWith` names a key of [`text`](#text) whose start the index finds: `{ where: ["country"], startsWith: "name" }`. The keys are typed by the entity.

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		type: ctx.slug,
		status: ctx.enumOf(["draft", "published"]),
		publishedAt: ctx.optional.dateTime,
		ownerSub: ctx.string,
		title: ctx.text,
	})),
) {}

const Entries = repositoryOf({
	entity: Entry,
	actions: ["findMany", "findCursor", "explain"],
	indexes: {
		byTypeStatus: { where: ["type", "status"], orderBy: "publishedAt" },
		byOwner: { where: ["ownerSub"] },
	},
});

// Nothing changes at the call site: this query reads through byTypeStatus.
await Entries.findCursor({
	where: { type: "post", status: "published" },
	orderBy: [{ key: "publishedAt", direction: "desc" }],
});
```

A query uses an index when every `where` key of the index holds a condition by equality (not `in`) and, when the query has an `orderBy`, its first order is the `orderBy` of the index (in either direction). One with an empty `where` needs a range of its `orderBy`: reading every row in order is a scan. One with `startsWith` needs that condition of its key, and gives no order but that of the key. Other conditions are filtered within it. When several match, the one with the most keys wins; on a tie, one whose `orderBy` the query gives a range of, then the first declared. A sensitive key may be in `where`, so a deterministic hash of a personal identifier can be looked up by equality and still stay out of `toJSON`, logs and responses; it cannot be the `orderBy` of an index, as it cannot order a cursor. The value never leaves the repository: exceptions (`RepositoryUniqueViolation`, `InvalidRepositoryQuery`), `explain`, scan logs and cursors name keys, not values. A key that is not a key of the entity, a sensitive `orderBy`, an `orderBy` that is not scalar (a blueprint, a list or a record), a key listed twice and two indexes on the same keys and order throw `InvalidRepositoryDeclaration`.

The provider gets every index, normalized and frozen, as `context.indexes` (to create a GSI or an SQL index), and the name of the one that serves a query as `query.index` (`ProviderQuery`) on `findOne`, `findMany` and `count`. A provider that serves declared indexes from storage says `capabilities.indexes: true`; one that does not can ignore `query.index`, as the rows must be the same either way. `inMemoryProvider` ignores it, `@afora/drizzle` leaves it to the SQL indexes of the schema (on Postgres, [what one with an `orderBy` serves without a sort](../packages/drizzle/README.md#an-index-with-an-orderby-on-postgres)), and `@afora/dynamodb` serves each index from a GSI of its table, with a `Query` that pages in DynamoDB (see their READMEs). `app.describe()` gives `indexes` for each repository.

## Query cost

Every read is planned before the provider is called: `{ access: "id" | "unique" | "index" | "scan", index? }`. A condition on `id` or on another unique key, by equality or `in` (a batch of key lookups), is `id` or `unique`; a query an index serves is `index`; the rest, a query with no conditions included, is a `scan`, which reads every row of the entity. The `explain` action gives the plan of a query without reading anything; it takes the query of `findMany` or of `findCursor`:

<!-- docs:code continue -->
```ts
await Entries.explain({ where: { ownerSub: "a" } }); // { access: "index", index: "byOwner" }
await Entries.explain({ where: { title: "Hello" } }); // { access: "scan" }
```

The keys beside an [`or`](#or-and-not) are planned first. When they reach no index, each branch is planned with them: one that scans makes the query a `scan`, and otherwise `branches` has the plan of each one, in order, and `access` is that of the costliest (`index`, then `unique`, then `id`).

`scans` says what a repository does with a scan: `"allow"` (the default) runs it, `"warn"` logs `repository-scan` (`warn`, with `repository`, `method`, `where` and `orderBy`, the keys of the query) on the logger of the application that bound it, or of the call, and runs it, and `"reject"` throws `InvalidRepositoryQuery` before the provider is called, with `details` `{ reason, scan: true, repository, method, where, orderBy }`. It applies to `findMany`, `findManyBy<Key>`, `exists`, `findPage`, `findCursor` and `count` (whose order is ignored). The plan is made by the core, so the in-memory provider of the tests rejects the same queries as the provider of production: a test that runs a query a strict repository would reject fails.

<!-- docs:code continue -->
```ts
const StrictEntries = repositoryOf({
	entity: Entry,
	actions: ["findMany"],
	indexes: { byOwner: { where: ["ownerSub"] } },
	scans: "reject",
});
await StrictEntries.findMany({ where: { ownerSub: "a" } }); // reads through byOwner
await StrictEntries.findMany({ where: { title: "Hello" } }); // throws InvalidRepositoryQuery
```

`app.describe()` gives `scans` for each repository.

## Records that expire

For an entity declared with [`expires`](entities.md#records-that-expire), every read (`findMany`, `count`, `exists`, `findPage`, `findCursor`, `findBy<Key>`, `findManyBy<Key>`, and the read of `delete` and `restore` given an id) leaves out the records whose date (`expiresAt`, or the key of `at`) is at or before now, by the clock of the entity; a record without a date never expires. `withExpired: true` includes them.

<!-- docs:code continue -->
```ts
class AuditEvent extends entityOf(
	blueprintOf((ctx) => ({ action: ctx.string })),
	{ expires: { after: { days: 400 } } },
) {}
const AuditEvents = repositoryOf({
	entity: AuditEvent,
	actions: ["create", "findMany", "count"],
});
await AuditEvents.count(); // the events of the last 400 days
await AuditEvents.count({ withExpired: true }); // every stored event
```

- Unique keys still count expired records, as they count soft-deleted ones: a new record cannot take the unique value of an expired one until the row is removed.
- A relation pointing to an expired entity still loads it (relations read with `withDeleted` and `withExpired`): a reference is data, not a missing id.
- Writes do not look at the date: `update` and `delete` of an expired entity you hold work as for any other, but `delete(id)` and `restore(id)` read the row first, so an expired one is not found (`RepositoryEntityNotFound`).
- The provider must leave expired records out, `capabilities.expiry` (`inMemoryProvider` and `@afora/drizzle` do); otherwise every read throws `InvalidRepositoryQuery`. Writes work without it.
- Records are only left out, not removed: purge them in the database (a TTL, a scheduled `DELETE`).

The keys of [idempotent operations](idempotency.md) are records of this kind, in a repository of their own.

## Reading older rows

Every read parses the stored rows against the current blueprint. For an entity that declares `schemaVersion`, `previousNames`, or a key with `fill` or `renamedFrom`, the repository first brings each row up to the current shape: its `upgrade` steps from the stored version (`$v`, 1 when absent), then the renames, fills and keys no longer declared, at any depth; the rows of related entities too. Writes store the current shape and `$v`. `app.migrate({ mode: "check" | "apply" })` rewrites the stored rows for good and moves those of previous names. See [Schema evolution](schema-evolution.md).

## Wrapping a provider

`wrapProvider(provider, { around })` gives a provider that runs `around` around each operation of `provider`, for logs, traces or spies, without writing a provider by hand. `around({ operation, context, args }, next)` gets the operation, its `RepositoryContext` and the arguments after it; `next()` calls the provider and gives what it gives, which `around` returns (or replaces). An error of `next()` rejects the operation unless `around` catches it.

```ts
import { inMemoryProvider, recordNameOf, wrapProvider } from "@afora/core";

declare const tracer: {
	startSpan(name: string): { end(status: "ok" | "error"): void };
};

const traced = wrapProvider(inMemoryProvider(), {
	async around({ operation, context }, next) {
		const span = tracer.startSpan(
			`provider ${recordNameOf(context.entity)}.${operation}`,
		);
		try {
			const result = await next();
			span.end("ok");
			return result;
		} catch (error) {
			span.end("error");
			throw error;
		}
	},
});
```

- The result is typed as `provider` (an `InMemoryProvider` stays one), with no cast. It is a plain frozen object with the same members, not an instance of the class of `provider` (`instanceof` is false), and the members other than the operations are bound to `provider` when it is wrapped.
- `around` must give what `next()` gives: `next()` is typed with the result of the operation (`ProviderResults`), so forgetting `return` is a type error. Replacing the result takes a cast, `value as Awaited<ReturnType<typeof next>>`, and the value must be what the operation gives (a list for `findMany`, a number for `count`).
- `operation` is a `ProviderOperation`: `findOne`, `findMany`, `insert`, `update`, `remove`, `count`, `increment`, `patch`, `writeMany`, `aggregate` or `migrate`, the operations that take a context. `args` is typed by operation, so a `switch` on it is exhaustive and narrows `args` (`remove` gives `[id]`). They are a `ProviderCall`; the interceptor is a `ProviderInterceptor`.
- It has the operations `provider` has and no other: `increment`, `patch`, `migrate`, `transaction` and `close` stay absent when it has none, so what a repository accepts does not change.
- `capabilities` is read from `provider` on each access, and its other members (methods bound to it, values) are kept. A provider of `providerOf` keeps its name and options.
- A provider of `providersOf` (`Providers.main`) cannot be wrapped (`InvalidRepositoryDeclaration`): only an application binds it. Wrap the provider before giving it to `providersOf`, or the one `providerFrom`'s `create` gives.
- The provider a `transaction` gives is wrapped with the same interceptor, so the operations run inside it go through `around` too. `transaction` itself and `close` take no context and are forwarded as they are.
- Wraps compose, the last one outermost: in `wrapProvider(wrapProvider(dynamo, logs), spans)`, `spans` runs first and its `next()` runs `logs`.

## Testing a provider

`@afora/core/testing` has a contract test kit for `IRepositoryProvider` implementations. It does not import a test runner: pass the `describe`, `it` and `expect` of yours, and a factory of fresh, empty providers (called once per case).

```ts
import { describe, expect, it } from "bun:test"; // or vitest, jest
import type { IRepositoryProvider } from "@afora/core/adapters";
import { providerContract } from "@afora/core/testing";

declare function myProvider(): IRepositoryProvider; // the provider under test

providerContract({ describe, it, expect }, () => myProvider());
```

It checks `insert`, `findOne`, `findMany`, `update` (which also clears a value that is left out, as `restore` needs), `remove` and `count`; `RepositoryUniqueViolation` (soft-deleted rows keep their unique values) and `RepositoryEntityNotFound`; `where` equality, `in` and AND, and that a missing value matches no row; when the provider advertises the four operators of a [range](#ranges) in `capabilities.operators` (or with `{ operators: [...] }`), each at its ends, with missing values, texts, dates and a cursor, on the columns `group`, `n` and `age` (integers), `name` and `expiresAt`, and that a range it cannot serve is refused; when it advertises `"or"` or `"not"` there, those operators, with missing values, a cursor and the rows of another tenant, soft-deleted and expired; when it advertises `"startsWith"` or `"contains"`, those operators over `name`, with accents, upper case and signs, or that a table without the folded text refuses them; `orderBy`, `limit` and `offset`; `withDeleted`; that returned data is a copy; when the provider advertises `capabilities.transactions` (or with `{ transactions: true }`), commit, rollback, scoped-provider lifetime and nested savepoints, and with `capabilities.locks` too, that concurrent transactions which lock one row keep a limit; when it advertises `capabilities.keyset` (or with `{ keyset: true }`), `after`; when it advertises `capabilities.groups` (or with `{ groups: true }`), `group`; when it advertises `capabilities.indexes` (or with `{ indexes: true }`), that a query given `index` (with `context.indexes`) answers what the same query without it does, on `findMany`, `count` and `findOne`; and, with `capabilities.expiry` (or `{ expiry: true }`), that `findOne`, `findMany`, `count` and reads after a position leave out rows whose `expiresAt` is at or before `now` (its table needs an `expiresAt` column), that a row without one never expires, that `withExpired` gives them back and that unique keys still count them. Likewise, `capabilities.versioning` (`{ versioning: true }`) runs the cases of `expectedVersion` (a stale version conflicts, two updates with the same one give exactly one conflict, no `expectedVersion` changes nothing), and `capabilities.atomic` (`{ atomic: true }`) those of `increment` (concurrent increments sum up, a missing id with and without `create`, concurrent creates, soft-deleted rows, and an increment of `version` making an update with the old one conflict), and `capabilities.patch` (`{ patch: true }`) those of `patch` (keys stored and cleared, `where` and keys with no value, concurrent patches of different keys and from one value to another, the version, soft-deleted, expired and other tenants' rows, a rollback; `{ patchUniqueKeys: false }` for a provider whose patch refuses a unique key), and `capabilities.many` those of `writeMany` (each kind of write, the limit, the bounds, concurrent calls, soft-deleted, expired and other tenants' rows, a rollback). The rows of these cases use the columns `version` and `visits` (numbers). `capabilities.scopes` (`{ scopes: true }`) runs the cases of [tenants](#tenants) (a unique value in two tenants, and the writes of another tenant's row refused, in a transaction and with concurrent inserts too) on an entity named `ScopedAccounts`, whose table has the columns `tenantId`, `email` (unique with `tenantId`), `name`, `visits`, `version`, `deletedAt` and `expiresAt`. `capabilities.sequences` (`{ sequences: true }`) runs the cases of [sequences](#sequences) (numbers by parent and by tenant, concurrent inserts, a removed row, rows from before the sequence, a row that comes with its number, and a rollback when the provider has transactions) on an entity named `NumberedAccounts`, whose table has the columns `tenantId`, `parentId`, `name`, `deletedAt` and an integer `number`, beside the counters of the provider. `capabilities.generatedIds` (`{ generatedIds: true }`) runs the cases of assigned ids (an insert without `id` gives a positive integer, increasing, that finds the row; unique keys still hold; integer ids order, and page after a position, as numbers) on an entity named `Serials`, whose table has an integer `id` the database assigns and the columns `email` (unique) and `name`.

The schema evolution cases (on by default; `{ schemaEvolution: false }` skips them) use only the basic methods, through repositories and `app.migrate`: a row of an older shape read back with its `fill` and `renamedFrom` applied, the backfill in `check` (which writes nothing) and in `apply` (idempotent), and the rows of a previous name moved and then removed with `destructive`. Their entity is named `Accounts` (its previous name `One`; the context of a repository is named `<Name>Repository`, so a provider that finds tables by name finds them under either), with the keys `email`, `name`, `age`, `visits`, `n` and `active` (a boolean). The cases that store the schema version key `$v` (an entity with `schemaVersion`) also run unless `{ schemaVersionKey: false }`, for a provider with no column for it. A provider with a `journal` (or with `{ journal: true }`) runs the journal cases: a plan is applied once recorded, by entity and checksum, only the last plan recorded for an entity counts as applied, and `app.migrate` with a `lock` records an applied plan of `Accounts` and skips it on the next run (`alreadyApplied: true`), while the same changes with `destructive` are another plan. Give each case an empty journal, as the factory gives an empty store.
