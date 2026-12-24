# From a hand-written application to the current core

Your application upgraded through every release of afora, and it still carries code it wrote before afora had the feature. An upgrade says what breaks (the Migration section of the [changelog](../../CHANGELOG.md)), not what you can now delete. This page covers six things an application often wrote by hand: what you probably wrote, what replaces it, the smallest example, how to move without downtime, and what to delete afterwards.

| You probably wrote                                                       | What replaces it                                                       |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [A DynamoDB provider](#a-dynamodb-provider)                              | `@afora/dynamodb`, with `legacy` or `migrateTable` to adopt your table |
| [An `update` that overwrites](#an-update-that-overwrites)                | `versioned: true` and `RepositoryConcurrencyConflict`                  |
| [Listings that read everything](#listings-that-read-everything)          | `indexes`, `explain` and `scans: "warn" \| "reject"`                   |
| [Clients passed beside the application](#clients-beside-the-application) | `serviceOf`, `services` and `ServiceOf<typeof App, "name">`            |
| [Renames applied on read](#renames-applied-on-read)                      | `renamedFrom`, `fill`, `schemaVersion`, `upgrade` and `app.migrate`    |
| [An OpenAPI document and MCP tools](#an-openapi-document-and-mcp-tools)  | a `route` on each use case, `@afora/hono` and `@afora/mcp`             |

**Finding candidates.** `afora_project` of `@afora/mcp` reads your application, or its `afora.json`, and gives [advice](../../packages/mcp/README.md#advice) for three of these rows. The advice is never an error:

- `scans_allowed`: a repository with a listing action, no `indexes` and the default `scans: "allow"`. See [Listings that read everything](#listings-that-read-everything).
- `update_not_versioned`: a repository with `update` whose entity is not `versioned`. See [An update that overwrites](#an-update-that-overwrites).
- `use_case_wraps_client`: a use case written by hand that depends on an environment and on no repository, use case or service. See [Clients beside the application](#clients-beside-the-application).

The rules see only what is declared. `scans_allowed` does not know whether your provider serves indexes from storage, and a use case with no dependency at all is never advised, even when it imports a client at module level.

Each section can be done on its own, in any order.

## A DynamoDB provider

**What you probably wrote.** An `IRepositoryProvider` of your own over one table: entities under a key of your choosing, marker items for unique values, and every listing read as a `Query` on the whole partition.

```text
findMany(context, query)  -> Query pk = "E#Entry", every page, then filter in memory
insert(context, data)     -> TransactWriteItems: the entity + "U#Entry#slug" markers
```

**What replaces it.** [`@afora/dynamodb`](../../packages/dynamodb/README.md). It passes `providerContract` against DynamoDB Local, enforces unique keys with markers in one transaction, checks expected versions, increments atomically and, from 27.1, serves declared `indexes` from the GSIs of the table instead of reading the partition.

Your table holds items under your keys, not the package's. The option `legacy` describes your layout, and the provider reads both layouts and moves your items to its own while the application runs:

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
		entityPk: (context) => `E#${recordNameOf(context.entity)}`, // where your entities are
		markerSk: (value) => String(value), // how your markers encode a value
	},
});
```

**Moving without downtime.**

1. Deploy the new provider with `legacy` in place of your old one, so no instance runs the old provider once the rollout ends. Reads see both layouts. Writes go to the new keys and delete the legacy items in the same transaction. A unique value stays unique across both layouts, because each write checks both markers.
2. Run `app.migrate({ mode: "apply" })` right after the deploy. It moves the entities left in the legacy layout, deletes their legacy markers and writes the GSI keys. You can run it again: nothing is moved twice. A legacy item an old instance wrote during the rollout is read, and moved by the next run.
3. While legacy items remain, a read by an index or a page in id order reads both partitions whole. That is why step 2 comes right after the deploy, not later.
4. `app.migrate` reports `legacyRemaining` for each entity. Once it is 0 for every repository, remove `legacy`.

If you can stop writes or switch tables, `migrateTable({ client, from, to, contexts, legacy })` copies the entities to a new table in the current layout instead, and leaves the source as it was.

The old provider may have let in a duplicate, two entities with one unique value. The move refuses such an entity with `RepositoryUniqueViolation` rather than choose for you. Resolve those duplicates by hand.

**What to delete after.** Your provider, its marker encoding, its retry loop and its tests, then the `legacy` option once `legacyRemaining` is 0.

If you keep a provider of your own for another store, `selectRows`, `matchesQuery`, `sameValue` and `prepareQuery` apply the query rules of `inMemoryProvider` for you (filter, order, page, expiry). In 27.1 they come from `@afora/core/adapters` and follow the compatibility policy. See [A custom provider](custom-provider.md) and [Testing a provider](../repositories.md#testing-a-provider).

Full doc: [@afora/dynamodb](../../packages/dynamodb/README.md), in particular [Indexes](../../packages/dynamodb/README.md#indexes) and [Adopting a table written by hand](../../packages/dynamodb/README.md#adopting-a-table-written-by-hand).

## An update that overwrites

**What you probably wrote.** A read, a change and an `update`, with nothing between two writers. When two requests load the same entity, the second write silently replaces the first. Some applications add a `updatedAt` comparison by hand, outside the transaction.

```text
const doc = await Docs.findById(id);
await Docs.update(doc.change.title(title)); // the last writer wins
```

**What replaces it.** `versioned: true` on the entity. It adds a `version`, 1 when created. `update` writes only when the stored version is still the one the entity was read with, and otherwise throws `RepositoryConcurrencyConflict`, which an output answers with 409.

```ts
import {
	blueprintOf,
	entityOf,
	RepositoryConcurrencyConflict,
	repositoryOf,
} from "@afora/core";

class Doc extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		name: "Doc",
		change: ["title"],
		versioned: true,
	},
) {}

const Docs = repositoryOf({
	entity: Doc,
	actions: ["findById", "create", "update"],
});

// Read again and retry a few times, or let the 409 reach the caller.
export async function retitle(
	id: Parameters<typeof Docs.findById>[0],
	title: string,
	attempts = 3,
) {
	for (let attempt = 1; ; attempt++) {
		const doc = await Docs.findById(id);
		if (!doc) return undefined;
		try {
			return await Docs.update(doc.change.title(title));
		} catch (error) {
			if (!(error instanceof RepositoryConcurrencyConflict)) throw error;
			if (attempt >= attempts) throw error;
		}
	}
}
```

**Moving without downtime.** The provider must check versions (`capabilities.versioning`): `inMemoryProvider`, `@afora/drizzle` and `@afora/dynamodb` do. A provider that does not makes the first write throw `InvalidRepositoryDeclaration`, so you see it in your first test, not in production. Rows stored before the flag hold no `version`: an entity read from one has version 1, and the providers match a stored row without a version to that 1 on its first write (only to 1, and only while no other write came first), so nothing needs a migration and two writers of the same old row still conflict. The first `update` stores version 2. See [Turning it on for stored rows](../entities.md#turning-versioned-on-for-stored-rows).

**What to delete after.** Comparisons of `updatedAt` written by hand, and locks taken around a read and a write.

Full doc: [Versioned entities](../entities.md#versioned-entities) and Concurrency in [Repositories](../repositories.md).

## Listings that read everything

**What you probably wrote.** A listing that reads every row of an entity and filters in memory, or a query helper per access pattern beside the repository. Nothing tells you when a new listing falls back to reading everything.

```text
const all = await Entries.findMany();
const published = all.filter((e) => e.type === "post" && e.status === "published");
```

**What replaces it.** `indexes` declares the access patterns of a repository, by name. Every read is planned before the provider is called, and `explain` gives the plan without reading. `scans` says what to do with a query no key or index serves: `"warn"` logs `repository-scan` and runs it, and `"reject"` throws `InvalidRepositoryQuery` before the provider is called.

```ts
import { blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		type: ctx.slug,
		status: ctx.enumOf(["draft", "published"]),
		publishedAt: ctx.optional.dateTime,
		title: ctx.text,
	})),
	{ name: "Entry" },
) {}

const Entries = repositoryOf({
	entity: Entry,
	actions: ["findCursor", "explain"],
	indexes: {
		byTypeStatus: { where: ["type", "status"], orderBy: "publishedAt" },
	},
	scans: "warn", // "reject" once the log is quiet
});

await Entries.explain({ where: { type: "post", status: "published" } }); // { access: "index", index: "byTypeStatus" }
await Entries.explain({ where: { title: "Hello" } }); // { access: "scan" }

// The call site does not change: this query reads through byTypeStatus.
await Entries.findCursor({
	where: { type: "post", status: "published" },
	orderBy: [{ key: "publishedAt", direction: "desc" }],
});
```

**Moving without downtime.**

1. Declare the indexes and set `scans: "warn"`. Nothing is refused. Each `repository-scan` log names the repository, the method and the keys of the query, never the values.
2. Give the store its indexes: for SQL, the indexes of your schema (see [@afora/drizzle](../../packages/drizzle/README.md)); for `@afora/dynamodb` (27.1), the GSIs of the table, then `app.migrate({ mode: "apply" })` to write the keys of the items stored before.
3. Once the log stays quiet, set `scans: "reject"`. The plan is made by the core, so your in-memory tests refuse the same queries as production.

**What to delete after.** The filters in memory and the query helpers each access pattern needed.

Full doc: [Indexes](../repositories.md#indexes) and [Query cost](../repositories.md#query-cost).

## Clients beside the application

**What you probably wrote.** One of two things. A use case registered only so that `main.ts` could replace it with the real client. Or a client created at module level and imported by each use case, so that a test patches the module.

```text
class SendEmail extends useCaseOf({ ... }) {
	execute() { throw new Error("replaced in main.ts"); }
}
// main.ts
app.run(Invite, input, { replace: [[SendEmail, realSendEmail]] });
```

**What replaces it.** A service. `serviceOf` gives it a name and a type. A use case declares it among its `dependencies`, and the application gives its value per call with `services`:

```ts
import { applicationOf, blueprintOf, serviceOf, useCaseOf } from "@afora/core";

interface Mailer {
	send(to: string, subject: string): Promise<void>;
}
const Mail = serviceOf<Mailer>("mailer");

declare function smtpMailer(): Mailer; // your client, as it is
const memoryMailer = (sent: string[]): Mailer => ({
	send: async (to) => {
		sent.push(to);
	},
});

class Invite extends useCaseOf({
	name: "Invite",
	blueprint: blueprintOf((ctx) => ({ email: ctx.email })),
	response: blueprintOf((ctx) => ({ sent: ctx.boolean })),
	dependencies: { mailer: Mail },
}) {
	override async execute({ mailer = this.dependencies.mailer } = {}) {
		await mailer.send(this.input.email, "You are invited");
		return { sent: true };
	}
}

export const App = applicationOf({
	name: "team",
	useCases: { Invite },
	services: { mailer: () => smtpMailer() }, // once per call
});

// In a test, without an application:
const sent: string[] = [];
await new Invite({ email: "ana@example.com" }).execute({
	mailer: memoryMailer(sent),
});
```

The factory gets the scope of the call: its context, the principal, the logger, `environment(Env)` and the native request. A use case declared apart from the factories, such as one of an application that extends a package, types the service from the application that gives it: in 27.1, `ServiceOf<typeof App, "mailer">` is what the factory makes, and a name the application does not give is a type error.

**Moving without downtime.** This changes code, not data, so it ships in one deploy. Move one client at a time: declare the service, give its factory in `services`, and replace the import or the placeholder use case in the use cases that call it. An application whose use case declares a service missing from `services` throws `UnregisteredUseCaseDependency` at declaration, so a client you forget fails at start, not at the first request.

**What to delete after.** The placeholder use cases and their `replace` in `main.ts`, the client singletons, and the module patches in your tests.

Full doc: [Services](../use-cases.md#services) and [Run and replace](../use-cases.md#run-and-replace).

## Renames applied on read

**What you probably wrote.** A function between the store and the entity that renames old keys and fills missing ones, run on every read. Or rows the entity no longer accepts, which make a whole `findMany` fail with `InvalidRepositoryData`.

```text
function normalize(row) {
	return { ...row, title: row.title ?? row.name, locale: row.locale ?? "pt" };
}
```

**What replaces it.** The entity declares how its stored shape changed. `renamedFrom` moves a key, `fill` gives a key to the rows that lack it, and `upgrade` steps convert what a key-by-key rule cannot, between two values of `schemaVersion`. `app.migrate` rewrites the stored rows for good.

```ts
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";

class Entry extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text.with({ renamedFrom: "name" }),
		slug: ctx.slug,
		locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
	})),
	{
		name: "Entry",
		schemaVersion: 2,
		upgrade: {
			2: (data) => ({ ...data, slug: data.path }), // v1 -> v2
		},
	},
) {}

const Entries = repositoryOf({ entity: Entry, actions: ["findById"] });
export const app = applicationOf({
	name: "cms",
	entities: { Entry },
	repositories: { Entries },
	provider: inMemoryProvider(),
});

const report = await app.migrate({ mode: "check" }); // reads only
report.entities.Entry; // { scanned, upToDate, upgraded, invalid: [{ id, issues }], ... }
```

**Moving without downtime.**

1. Declare the change. From this deploy on, every read brings an old row up in memory, so the new code works before any row is rewritten.
2. Run `app.migrate({ mode: "check" })` against production. It reports how many rows would be upgraded, and in `invalid` the rows the entity rejects, each with its issues. Fix those rows, or the declaration. In a SQL store, add or rename the columns first: the check reads them, and fails while one is missing.
3. Run `app.migrate({ mode: "apply" })` from a job or a deploy hook. It is idempotent and resumable. Until it runs, nothing breaks.
4. Later, once you no longer need the old values, run it with `destructive: true` to remove the old keys from the rows.

A query filters on the stored rows, so `where: { locale: "pt" }` does not match an old row that lacks `locale` until step 3 has run. For SQL, commit the lock (`afora-codegen schema lock`) and pass the one of the version in production to `app.migrate`, so the provider adds and renames the columns: see [From commit to production](../schema-evolution.md#from-commit-to-production).

**What to delete after.** The function that renamed keys on read, and its tests. Keep the `renamedFrom`, `fill` and `upgrade` declarations: they cost nothing once the rows are current, and they read any old row a backup brings back.

Full doc: [Schema evolution](../schema-evolution.md).

## An OpenAPI document and MCP tools

**What you probably wrote.** An `openapi.json` kept by hand beside the routes, and a list of MCP tools with their input schemas copied from the validators. Three descriptions of one input, which drift apart.

```text
openapi.json      paths./posts.get.parameters = [...]   // by hand
mcp-tools.ts      { name: "list_posts", inputSchema: {...} }   // by hand
routes.ts         app.get("/posts", validate(...), handler)
```

**What replaces it.** The use case says where it is served, next to its input, with `route`. An output serves its operations over HTTP with `@afora/hono`, which also serves the OpenAPI document of the same routes, and as MCP tools with `mcpTools` of `@afora/mcp`. The blueprint stays the only description of the input.

```ts
import { blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
import { hono } from "@afora/hono";
import { mcpTools } from "@afora/mcp";

class ListPosts extends useCaseOf({
	name: "ListPosts",
	description: "The titles of the published posts.",
	blueprint: blueprintOf((ctx) => ({ tag: ctx.optional.slug })),
	response: blueprintOf((ctx) => ({ titles: ctx.list.text })),
	route: { method: "get", path: "/posts" },
}) {
	override async execute() {
		return { titles: [] };
	}
}

const Posts = commandOf({ name: "Posts", useCases: { list: ListPosts } });

export const Api = outputOf({
	name: "Api",
	commands: [Posts],
	pipe: [
		hono({
			docs: {
				path: "/openapi.json",
				info: { title: "Blog", version: "1.0.0" },
			},
		}),
	],
});

export const Tools = outputOf({
	name: "Tools",
	commands: [Posts],
	pipe: [mcpTools({ name: "blog", version: "1.0.0" })],
});
```

`Api.build()` is a Hono app that serves `GET /posts` and `GET /openapi.json`. `Tools.build()` has one tool per operation, with the JSON Schema of the input; serve it over stdio, or over HTTP with `fetch` (or `mountMcp` on the Hono app). Sensitive values are masked in both, and a business error gets the status the output declares.

**Moving without downtime.** Paths and tool names can stay as they are, so clients do not see the move. Give each use case the `route` your hand-written router used. The `route` option of the sink overrides a method, path or status per operation, and `prefix` sets the tool names. Mount the new app beside the old router, move the routes one by one, and compare the generated document with your `openapi.json` before you remove each one.

**What to delete after.** The hand-written `openapi.json`, the tool definitions and their input schemas, and the router glue that parsed and validated each input.

Full doc: [Routes](../use-cases.md#routes), [Outputs](../outputs.md), [@afora/hono](../../packages/hono/README.md) and [@afora/mcp](../../packages/mcp/README.md).
