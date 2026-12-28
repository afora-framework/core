# Audit log

An audit log answers who changed what, and when. With `audit: true`, a repository leaves an entry for each write of its entity: who made it, through which operation, and which keys changed. The entry is stored in the transaction of the change, [where the provider has one](#with-the-change-or-not-at-all), and nothing in afora can change it.

It is experimental: the repository and its entity come from `@afora/core/experimental`, whose exports may change in any release (see [API tiers](api-tiers.md)).

## Declaring it

Mark the repository, and say where the application keeps the entries:

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { AuditEntry, auditEntriesOf } from "@afora/core/experimental";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, body: ctx.text })),
	{ name: "Post", change: ["title", "body"] },
) {}

const Posts = repositoryOf({
	entity: Post,
	actions: ["findById", "create", "update"],
	audit: true,
});
const AuditEntries = auditEntriesOf();

const Blog = commandOf({
	name: "Blog",
	transaction: true,
	useCases: (ctx) => ({
		update: ctx.update(Posts),
		history: ctx.auditOf(AuditEntries, {
			entity: Post,
			access: { scopes: ["audit:read"] },
			route: { method: "get", path: "/posts/{id}/history" },
		}),
		log: ctx.auditLog(AuditEntries, {
			access: { scopes: ["audit:read"] },
			route: { method: "get", path: "/audit" },
		}),
	}),
});

export const App = applicationOf({
	name: "blog",
	entities: { Post, AuditEntry },
	repositories: { Posts, AuditEntries },
	commands: { Blog },
	outputs: { Api: outputOf({ name: "Api", commands: [Blog] }) },
	provider: inMemoryProvider(),
	audit: { repository: AuditEntries, retention: { days: 365 } },
});
```

In `afora.json`, both are keys: see [An audit log](afora-json.md#an-audit-log). An application that extends another one inherits its `audit`.

These are refused when the application is declared:

- a repository with `audit: true` in an application without `audit`;
- an audited repository on another provider than the log, since the two are stored together;
- another repository that writes the same entity without `audit: true`: its writes would leave no entry. Only declared actions are seen: a method of your own that writes through `this.provider`, in a repository without `audit: true`, leaves none, so put it in the audited one;
- an audited repository with a [`scope`](repositories.md#tenants), and a log that does not keep the same tenants apart;
- an audited repository whose scope key is a number: the log keeps tenants apart by a text.

A repository without `audit: true`, and an application without `audit`, work as before, with no extra read or write.

## What an entry holds

| Key                    | Holds                                                                                                                             |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `entity`, `entityId`   | The name of the entity, and its id as text.                                                                                       |
| `action`               | `create`, `update`, `delete` or `restore`. A soft delete is a `delete`.                                                           |
| `operation`, `useCase` | What was called, as `"Blog.update"`, and the use case that wrote. Neither for a write outside of one.                             |
| `actor`                | `caller`, `anonymous` (a request without a principal) or `system` (a job, a script, a call inside the process).                   |
| `principal`, `scopes`  | The `subject` of the caller, and the scopes it held, those of the tenant of the row included. No token, claim or email.           |
| `name`                 | The name a script gave, see [Writes of a script](#writes-of-a-script).                                                            |
| `tenant`               | The tenant of the row, as text; empty when its repository has no `scope`.                                                         |
| `changes`              | One item for each key that changed: `{ key, before?, after?, by?, hidden?, tooLarge? }`.                                           |
| `previous`             | How the values before the write are known, see [What is known of the values before](#what-is-known-of-the-values-before).          |
| `createdAt`            | When.                                                                                                                             |

The keys afora keeps by itself (`id`, `createdAt`, `updatedAt`, `deletedAt`, the version, the date of `expires`) are not in `changes`. An update that changes no key leaves no entry, when the row was locked. Where it was only `read`, another write may have come in between, so there is an entry with the keys that were written and their `after`, and `previous` is `none`.

### What is sensitive

A sensitive or [encrypted](entities.md#encrypted-keys) key is told as changed and never with a value, neither before nor after, nor a digest or its length:

```json
{ "key": "profile", "after": { "city": "Recife" }, "hidden": ["profile.document"] }
```

`hidden` has the paths. This holds at any depth, in a nested record, a variant or a list; a list of sensitive values is hidden whole, and in a list of objects only their sensitive keys are, so the other keys and the number of items show. A key the entity does not declare, found inside a stored value, is hidden too.

afora knows what is sensitive by its declaration. A secret kept in a plain `ctx.string` is in the log as any other text.

`tenant` and `entityId` are always shown, also when the entity marks the key they come from as sensitive: the log is read by them.

**A key made sensitive later** is hidden from then on in the entries already kept, when `auditOf`, `auditLog` or the repository of the log reads them: the present declaration of the entity decides. Its old values stay in the table. Remove them there, with SQL of your own, if they must be gone. A key that was renamed is hidden as the one it became (`renamedFrom`), and the entries told under a previous name of the entity (`previousNames`) are read by its present declaration, unless another entity has the name now. `auditOf` gives them too. A key that was removed since is shown as it was told.

### Large values

An entry holds up to 128 KB of values, before and after together, as JSON in UTF-8. Past that, the largest are left out, one key at a time, until the rest fits. A value nested more than 24 levels deep is left out too. The key is still told as changed, with a mark:

```json
{ "key": "body", "tooLarge": true }
```

So the size of a value never keeps a change out of the log.

## Which writes leave one

Every write through the repository, whoever makes it: a use case, a step of `afora.json`, a formula, a job, a subscription, a script.

| Write                                        | Entry                                                                                                          |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `create`, `update`, `patch`                  | One, with the values before and after.                                                                         |
| `delete`, soft or not, and `restore`         | One. A physical delete gives the last values; a soft one and `restore` have empty `changes`.                   |
| `increment`                                  | One, with `after` and `by`, and no `before`. One that creates the row is a `create`.                           |
| `patchMany`, `incrementMany`, `deleteMany`   | One for each row, up to 1,000 rows. Past that, `RepositoryLimitExceeded` (409), and nothing is written.        |
| The children a `cascade` deletes             | One each, when their own repository has `audit: true`.                                                         |

These are not changes somebody made, and leave none:

- **`app.migrate` and the reading of [older rows](repositories.md#reading-older-rows).** They write what a row already meant in its current shape.
- **A row that expires,** and one purged from the table by you.
- **SQL of your own,** or anything else that does not go through the repository.

## What is known of the values before

An audited write reads the row first, unless it is a `create` or an `increment`. `previous` tells how sure the values before are:

| `previous` | Means                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `held`     | The row was locked when it was read, or it was created by this write. The values are those the write replaced.                                                |
| `read`     | The row was read just before, without a lock: another write may have come in between. A key that it changed may be missing.                                    |
| `none`     | It was not read, as for an `increment`, or could not be. `before` is left out: it does not mean the key was empty.                                             |

In one transaction, the writes of audited entities run one at a time, also when a use case starts them together, so each entry tells what the one before it left. A write that runs at the same time as one of a transaction opened inside the same one says `read`.

A write over many rows reads and locks them, then writes only those. If one is gone by then, the write is undone with a `RepositoryConcurrencyConflict` (409).

## With the change, or not at all

| Where the write runs                                                                          | The change and its entry                                          |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| In a command with `transaction: true`                                                         | Both are kept, or neither. A call that is rolled back leaves none. |
| Outside of one, on a provider that runs transactions: memory, `@afora/drizzle` with most drivers | The same, in a transaction of their own for each write.           |
| On a provider that does not run one for a single write: `@afora/dynamodb`, and the drivers of Drizzle below | The entry is stored right after the change, and can be lost.      |

In a transaction, an entry that cannot be stored undoes the whole call, also when the use case catches the error.

The drivers of `@afora/drizzle` that run no transaction are Cloudflare D1, Durable Objects (`durable-sqlite`), `neon-http`, `pg-proxy`, `xata-http`, and Prisma on Postgres and SQLite.

In the last case, a process that stops between the two leaves the change without its entry. If storing the entry fails, the call fails and the change stays. The writes over many rows, which need a transaction, are refused there.

Entries are not sent through the [outbox](recipes/outbox.md): they are in the same store as the change, so they need no delivery. The events of the entity do not carry them either.

## Reading it

Two [standard use cases](std-use-cases.md) read the log, the last entry first, and answer `{ items, limit, next }`:

- `ctx.auditOf(AuditEntries, { entity: Post, access })`: the history of one entity. Input `{ id, limit?, after? }`.
- `ctx.auditLog(AuditEntries, { access })`: every entry. Input `{ principal?, entity?, operation?, action?, createdAt?, limit?, after? }`, where `createdAt` takes `gt`, `gte`, `lt` and `lte`. In a query string: `GET /audit?entity=Post&createdAt.gte=2027-01-01T00:00:00Z`.

Both give the entries the last first, by `createdAt` and then by `id`: of two written in the same millisecond, the later one comes first, with the ids afora gives.

`after` takes the `next` of the page before. `limit` goes up to `maxLimit`, 100 by default.

**Access to the log is access to the values.** An entry shows every key of the entity that is not sensitive, also those the operations of a caller leave out. So `access` is required in both, and a public one is refused, as in any other standard use case over a repository of `AuditEntry`. Give the log a scope of its own, held by those who may read the whole entity. To show less, write a use case that reads `AuditEntries` and answers only some keys.

In code, `AuditEntries` has `findById`, `findMany`, `findCursor`, `count` and `explain`. It has no method that writes, in its types or at run time. A repository of `AuditEntry` that declares a write is refused, and a method of your own that calls its provider to write gets `AuditLogAppendOnly`. Who can write to the database can still change the table: give the application a database user that may only insert and select there, if you need more.

## Tenants

When the audited repositories have a [`scope`](repositories.md#tenants), give the log the same context key:

<!-- docs:code context
import { auditEntriesOf } from "@afora/core/experimental";
-->
```ts
const AuditEntries = auditEntriesOf({ tenant: "projectId" });
```

Each entry carries the tenant of the row it tells of. A call reads the entries of its own tenant only, and needs `projectId` in its context, as for the other repositories. An audited repository without a scope leaves entries whose tenant is empty, which no tenant reads.

For a screen of the operator, over every tenant, register a second `auditEntriesOf()` without `tenant`, and give the use cases that read it an access no customer has.

## Writes of a script

A write outside of a call has the actor `system`. `auditedAs` gives it a name:

<!-- docs:code continue -->
```ts
import { auditedAs } from "@afora/core/experimental";

const posts = auditedAs(App.repositories.Posts, "import-2027-01");
await posts.create(new Post({ title: "Hello", body: "..." }));
```

`operation` and `useCase` are left out, and `name` is `import-2027-01`. An operation run without a request, as `App.commands.Blog.run(...)`, is `system` too, with its operation. So is a job: its entry names its use case, not who enqueued it.

## How long it is kept

For good, unless `audit` has a `retention`, from one day to 100 years. An entry past it is no longer read. As for other [records that expire](repositories.md#records-that-expire), the row stays in the table until you delete it: delete those whose `keptUntil` has passed. A new `retention` holds for the entries written from then on.

The log holds personal data when the entity does. Deleting a row does not delete its history: set a `retention` with that in mind.

## The table

`AuditEntry` is an entity, and its table is created and migrated like that of any other. A table you declare takes the indexes of the log, `AuditIndexes`, or `TenantAuditIndexes` with `tenant`:

```ts
import { AuditEntry, AuditIndexes } from "@afora/core/experimental";
import { drizzleTableOf } from "@afora/drizzle";

const auditEntries = drizzleTableOf(AuditEntry, {
	dialect: "postgres",
	indexes: AuditIndexes,
});
```

An audited write costs one more insert, and one more read unless it is a `create` or an `increment`. A write over many rows costs an insert for each row.

In a test, `testApplicationOf` gives the application a store of its own, log included. `app.with` does not replace the log, nor an audited repository by one that is not. `auditContract`, from `@afora/core/experimental`, runs these cases over a provider of your own. The in-memory provider and Drizzle (SQLite and Postgres) run it in their tests, and DynamoDB without the cases of a transaction.
