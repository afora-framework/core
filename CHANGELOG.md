# Changelog

## Unreleased

### What behaves differently from beta 7

- **A `restore` of a row the entity rejects, or that misses a relation, writes nothing:** it throws `InvalidRepositoryData` as before, and the row stays deleted. It was written alive first (#913).
- **`describe()` has one more key under the `events` of an entity, `onRestore`:** an addition to a descriptor, so a type that lists every such key has one more to list (#913).
- **The formula `retrievable` of `@afora/rag` is 1.1.0** and raises `retrievableRestored`. A command whose `publishEvents` has no `events` filter publishes it, and a live route of the entity follows its topic. In `afora.json`, `afora check` reports the new version and `afora upgrade-formula retrievable` records it (#913).
- **`applicationOf` refuses a filter of a `presentation` that no repository of its entity can serve** (each with `scans: "reject"`), with `InvalidApplicationDeclaration` and the message `validateSpec` already gave. It was accepted in code (#893).
- **On `inMemoryProvider`, a call that waits for the transaction it was made from is refused** with `InvalidRepositoryDeclaration` once that transaction has been idle for 5 seconds, as on SQLite. Awaited, such a call never ended before. Not awaited, a write that used to run after a transaction idle that long is now not made (#893).
- **A text with half a surrogate pair is refused** when a repository writes it (`InvalidRepositoryQuery`; `InvalidRepositoryPatch` and `InvalidRepositoryIncrement` for `patch` and `increment`) and in a `where`: SQL stored another character in its place. An id of that kind, given to `patch`, `increment`, `delete` or `restore`, is refused with `InvalidRepositoryQuery` before the provider is called, as `findById` does. An output answers 400, `import` reports it as an issue of its row, and a chat answer cut on one is kept with U+FFFD (#893).
- **Breaking. `delivery.queues` is removed:** the top level `queues` is the one place where a queue is declared (experimental). An application that gives it is refused on load, and an `afora.json` that has it is invalid (`unknown_key`). `app.describe().delivery.queues` is gone (read `describe().queues`), and so is `DeliverySpec.queues` of `@afora/codegen` (use `Spec.queues`). `DeliveryQueueSettings` is no longer exported: `QueueSettings` takes its place (#670).
- **Breaking. `TracedDelivery` and `tracedDeliveriesOf` are removed:** `Delivery` has the optional key `trace` (experimental), so **a delivery table on SQL needs the column before the new version runs** (#670).
- **The standard `create` and `teamCreate` obey `errors.conflict`,** a fix: the option was accepted and left aside. A repeated unique key now throws that exception, not `RepositoryUniqueViolation`. The report of `import` is unchanged. See Migration below.
- **`afora check` refuses an `access.context` key that nothing gives:** in a standard use case an output serves, in a command with no `context`, with no `owner` or scoped repository that fills it. Before, the application refused it only when the output was made. The MCP server also refuses a write that would leave such a spec, such as removing an `owner` and keeping its `access.context`.
- **`afora check` warns (`change_key_left_out`)** about a key in `change` that its plugin does not open to change. It is left out of the generated code, as before.
- **Breaking. `lambdaQueueHandler` moved to `@afora/lambda/queue`,** with `LambdaQueueHandler`, `QueueApp`, `SqsEvent` and `SqsBatchResponse`: `@afora/lambda` no longer exports them. They were in the 27.2 betas only, and stay experimental. See [what it takes to be stable](packages/lambda/README.md#what-it-takes-to-be-stable) (#680).
- **Breaking.** `VectorStore.ids` of `@afora/rag`, experimental, takes one object, `{ filter?, after?, limit }`. A store of your own with the old signature no longer type-checks and fails `vectorStoreContract`. Change it as said in Retrieval below (#404).

### What runs where

- [`docs/support.md`](docs/support.md) says which capability each provider has and which feature ran on each runtime, generated from the contract kits and the check of each runtime (`bun run docs:support`) (#692).
- `docs/support.md` has a table of storage (memory, local disk, S3 against MinIO), one of mail (memory, SMTP against Mailpit) and one of payments (memory; the gateways read "not run") (#692).
- `storageContract`, `mailContract`, `paymentGatewayContract` and `serviceContract` count, through the runner, each refusal and each independent value they check, so a case of refusals alone asserts (#692).
- `recordedRunner` in `@afora/core/testing`, experimental: it records how each case of a kit ended and how many assertions it made (#692).
- Cases of `providerContract` that stopped at a capability after asserting are now cases of their own, so a provider may see more of them. What they assert is the same (#692).
- `afora check --target <targets>` lists what `afora.json` declares that a provider or a runtime does not offer (`unsupported_on_target`), warns of what has no run, and reads the report a package publishes in `"afora": { "support": "./support.json" }` (#692).
- `providerContract`: a case of `startsWith`, `contains` or `search` that the provider refuses passes as before and asserts nothing, so a report does not count it as holding (#692).

### Repositories

- **`report`, a standard use case,** experimental: what `aggregate` gives of the entities the caller may list, `{ items }`, with `where`, `filter` and `owner` as `list`. See [Report](docs/std-use-cases.md#report) (#663).
- **An include takes `give`,** experimental: sums, counts and more of the children of each entity, in one query, also in a `find` step (#663).
- **A `find` step whose include has `count` and another key type-checks with `bun check`:** a reference to it was refused (#663).
- **`onRestore`, a new lifecycle option of an entity,** experimental: queued when the `restore` of a repository has written the row, not `onUpdate`. It is in `describe()`, in the events a formula gives, in subscriptions and in `afora.json` (#913).
- **`app.start` names the missing variables also when the error of an environment wraps `InvalidEnvironment`** (#893).
- **`@afora/drizzle` refuses a key named as a member of every object, such as `constructor`,** as a column the table does not have (#893).
- **A renamed key takes its folded text with it on SQLite and Postgres,** or the column is dropped when the new key declares none. Before, `app.migrate` left the old column, with its text, in the table (#893).

### Use cases

- **A `return` step takes a `readonly` list,** such as `"$page.items"` of a `findPage`, where the response has a list. The generated code did not type-check.

### `afora.json`

- `generate --out`, with or without `--check`, no longer fails with `formula_conflict` on a command with `resources` of formulas (#893).
- **A formula of a package takes a resource with `access: { "flag" }` alone;** it refused it with `InvalidFormula`.
- **Breaking. `formulaOf` (experimental) refuses a use case named `flag` or `verified`,** with `InvalidFormula`. Both are keys of `access`, so the access of a resource could not name such a use case. See Migration below.
- **`afora add` reads `access: { "flag" }` alone as one access for the whole resource,** and does not add entries by operation beside it.
- **`clear: "empty"` on the standard `update`,** experimental: an empty text clears an optional key, besides `null`. In `afora.json` it is an option of the use case (#357).
- **`check` knows the methods of a service the project declares,** experimental: `"methods": { "index": 1, "remove": [1, 2] }` beside `import`, so a `service` step naming another method, or with another number of `args`, is reported (`unknown_method`, `invalid_args`), in the specs that extend it too. In code, `serviceWithMethodsOf` of `@afora/core/experimental` declares them, and `describe()` gives them. A spec without `methods` generates the same code; earlier versions refuse one with them (#356).

### Command line

- **`afora models check` sees the `tools` of the formula `message`:** the alias it names must list `tools` (#491).

### Schedules

- **The `delivery-done` line of a tick holds the counts its job answered,** as `summary`: the finite numbers at the top of the answer, no text and no sensitive key. Nothing is stored (#198).

### Data and files

- **`@afora/drizzle` runs on MySQL and MariaDB,** experimental, from MySQL 8.0.21 and MariaDB 11.4.5 (CI runs 8.4 and 11.8): `dialect: "mysql"`, over a `mysql2` pool, with no full-text search, and with `app.migrate` not atomic. Inside a transaction of the caller, `increment` with `create` can end in `RepositoryDeadlock` under contention. The dialect is in the one entry, as the provider is made synchronously: minified, the package goes from about 152 to 190 KB, and with its dependencies from 322 to 418 KB, for every dialect. See [MySQL and MariaDB](packages/drizzle/README.md#mysql-and-mariadb) (#681).
- **On MySQL and MariaDB, a deadlock of writes of one key at once is tried again** where the write is one of its own, outside a transaction: an operation of the provider, and the insert of a delivery with a `key` (#681).
- **`create-afora --template drizzle --database mysql`** makes the project on MySQL or MariaDB (#681).
- **The details of `InvalidRepositoryQuery` take an optional `issues`,** which names the key of a text longer than its column (#681).
- **`s3Storage` is stable,** in a new entry of `@afora/storage`, `@afora/storage/s3`, with `s3StorageService` and `S3Credentials`. `@afora/storage/std` exports the same objects, and an `afora.json` generates the same code. `uploadUrl` and `stat` stay experimental. Its kit runs against MinIO in a CI job of its own. See [File storage](docs/storage.md#limits) (#485).
- **An empty `AWS_SESSION_TOKEN` is no token,** and the default endpoint of a `cn-` region is under `.amazonaws.com.cn` (#485).
- **`check` tells a step that calls `uploadUrl` or `stat` of an `s3Storage`,** as the experimental part `storage-uploads` (#485).
### Guarantees

- **Two new guarantees, stock and seats.** A stock with a `min` never goes below it when many take from it with `incrementMany` at once, and calls that join a team at once never take it past its seats. `guaranteeEntities` lists three more entities, so a provider with a table of its own for each adds them from it (#691).
- **[Guarantees](docs/guarantees.md) has a column for MySQL 8.4,** and `bun run docs:guarantees --all` needs `AFORA_MYSQL_URL` (#691).

### Retrieval

- **`vectorStoreContract` has one more case:** `search` and `ids` give a whole page of 1,000, and fewer only when no more items pass. A store that caps a page lower passed before and fails now (#404).
- **`lexicalRanker(...).rank` refuses a `limit` that is not a positive integer,** with `InvalidRetrieval` (#404).
- **`LexicalRanker`, the type of what `lexicalRanker` returns,** is exported from `@afora/rag/experimental` (#404).
- **The ports of retrieval stay experimental,** and `packages/maturity.json` says what each entry of `@afora/rag` still waits for. What `retrievable` writes to a vector store is in [Retrieval over entities](docs/rag.md#retrieval-over-entities), unchanged since 27.2.0-beta.7: no index is built again (#404).

#### Migration

`VectorStore.ids(filter, { after, limit })` → `ids({ filter, after, limit })`. `filter` is left out to list every id.

A store written for 27.2.0-beta.7 may fail only on the last page of `rebuild`, or, in JavaScript with default arguments, answer no id and leave the chunks of rows that are gone, with no error. Run `vectorStoreContract` on a store of your own, and upgrade `@afora/vector-sqlite` together with `@afora/rag` (#404).

### Mail and payments

- **`smtpMail` of `@afora/mail/smtp` is stable,** with no change to its exports or options. Its kit runs against Mailpit, with STARTTLS and with implicit TLS, in a required CI job. What it does not do, a send that may arrive twice among it, is in [Limits](docs/mail.md#limits) (#671).
- **`smtpMail` refuses more when the service is made,** with `InvalidMailOptions`: an option it does not take (in `tls` and `auth` too), an invalid `from`, a `tls` that is not an object and a `timeout` above 2147483647, which the catalog schema bounds too. See Migration below (#671).
- **`send` waits at most a second for the answer to `QUIT`,** after the message is accepted (#671).
- **The Stripe and API Pix adapters stay experimental:** they have not run against their services. A weekly workflow that will run them starts once it is on `main`, and skips them without the secrets (#671).

#### Migration

An application stops at start when it gives `smtpMail` an option it does not take, which was ignored, or a `from` that is not an address, which failed only for a message with no sender of its own. Remove the option, or correct the address (#671).

### The agent-built evaluation

- **The evaluation has three more applications** (a store, workspaces with seats, a back office), runs models of OpenRouter too, can make an afora run without formulas, and starts no run without a budget. No model has been run on any of this yet, so there is no result to read. See [the agent-built example](examples/agent-built/README.md#not-yet-run) (#699).

### Stored data

- **What earlier versions stored is tested.** Rows, tokens and cursors recorded by 27.0.0, 27.1.0-rc.4 and 27.2.0-beta.7 are read by each change to afora, and 27.1.0-rc.4 runs beside it on one database. What can and cannot be deployed while the previous version runs is in [While two versions of afora run](docs/schema-evolution.md#while-two-versions-of-afora-run): on DynamoDB, a key added by the application is not such a change (#696).

### Security

- `access: { secondFactor: true }`, experimental, asks that the caller signed in with a second factor, else a 403 `SecondFactorRequired`. `loginVerify` marks its tokens (the claim `afora_sf`), `refresh` keeps the mark, and a session made before this version counts as made without one. API keys have none, and passkeys are not part of it. `Principal` and `JwtSubject` take `secondFactor`, and `access.secondFactor` is in `afora.json`. Update `@afora/rag` and `@afora/ws` together with the core (#668).
- **A recipe parses what another API answers** before a use case trusts it, and gives a `502` when it does not fit. See [Parse what another API answers](docs/recipes/parse-another-api.md) (#274).
- **[Security](docs/security.md), a page on the OWASP API Security Top 10 (2023):** for each risk, what afora does, the test that shows it and what stays with the application (#277).
- **[Threat model](docs/threat-model.md), a page by surface:** what afora defends, the test behind each claim and whether it has a negative control, and what is left to the application, the operator and the platform. A check in CI holds that every test it cites exists (#698).

### Scope

- **[docs/scope.md](docs/scope.md) says what belongs in afora, what does not and what to do instead,** with the questions an addition answers. The feature request template asks them (#706).

### The entry for an agent

- **A large new spec written whole is answered with one line** that names `afora_from_contract` for next time, and `bash scripts/codex-session.sh` sets up a project from a checkout for a session in Codex (#463).

### Maturity

- **Every package and entry has a level,** experimental, stable or proven, in `packages/maturity.json`, shown in each README and in the list of packages. [VERSIONING.md](VERSIONING.md#maturity) states the conditions to move up (#695). Adding the levels changed none; `s3Storage` and `smtpMail`, above, are then promoted to stable.
- **`check` warns about the experimental parts a spec uses** (`experimental_part`), with the exit code unchanged. The new top-level `experimental` of an `afora.json` lists what the project accepts, and generates nothing (#695).

### Cloudflare Workers

- **`@afora/workers`, a new package, runs an application as a Cloudflare module worker,** experimental: `workerOf` starts it once per isolate and `workerBindingsOf` gives a service the `env` and `ctx` of its request. A failed start is a 500 that names, at most, the variables that are missing or rejected, and the next request tries again. See [Running on Cloudflare Workers](docs/recipes/cloudflare-workers.md) (#337).

### Ecosystem check

- **A package outside this repository can be listed in `ecosystem.json`,** and its tests then run against the next core, every week and on each release pull request. A failure that the published core does not have turns the check red; it blocks a release once the maintainers require `ecosystem / Ecosystem`. See [how a package is added](CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check) (#345).

### Support

- [VERSIONING.md](VERSIONING.md#supported-versions) says which lines get fixes, with a table written from this CHANGELOG, and SECURITY.md links it (#697).

### Project

- [GOVERNANCE.md](GOVERNANCE.md) says who decides, who owns each front and how someone becomes an owner or a maintainer (#701).
- A release reads the npm owners of every package: a prerelease warns, and a stable version is refused, until each one lists two publishers (#701).

### Reference application

- [`examples/memberships`](examples/memberships/README.md): a paid newsletter in one `afora.json`, with payments by webhook, jobs, schedules, subscriptions, the outbox and mail, twelve invariants in memory and on SQLite, and what it does not do (#344).
- **The memberships example is run under load:** `bun run load` checks that nothing is lost or done twice and holds budgets for held connections, delivery delay, stop, memory and the cost against three routes written by hand. It runs short in the CI and 30 minutes a week. The example also runs on Postgres. See [Under load](examples/memberships/README.md#under-load) (#694).
- **It runs in a container, on a local Docker:** an image and a `compose.yaml` with Postgres, `GET /health` and `GET /ready`, a stop on SIGTERM that answers the open requests, a script that replaces the running version and notes the upgrade, and a status page made from its traces with no personal data. It is not deployed anywhere (#693).

### Contributing

- **One command from a clone to green tests,** `bun run setup`, which CI runs on a clean clone with no cache (#702).
- **A pull request from outside the maintainers, not a draft and not a bot's, gets a first answer within 7 calendar days.** The kinds of work to start with are in [CONTRIBUTING.md](CONTRIBUTING.md#a-first-contribution), and the changelog template names contributors (#702).
- **[Built with afora](docs/built-with.md),** a page of applications in production, listed with consent, and the issue form "Add an application". No application is listed yet (#700).

### Deliveries and jobs

- **In an application generated from an `afora.json` with a `trace`, jobs and stored events are linked to their request,** since its `Delivery` has the key (#490).
- **`app.migrate({ mode: "check" })` reports a missing `trace` column** in `notes`, instead of the error of the driver, and two `apply` at once on `@afora/drizzle` both go on when one added the column first (#670).
- **Deliveries, queues, jobs, schedules, subscriptions and idempotency stay experimental;** `packages/maturity.json` says what each still waits for (#670).

### Migration

- **`delivery.queues`:** move each entry to the top level `queues` (`concurrency` keeps its meaning), in code and in `afora.json`.
- **`TracedDelivery` → `Delivery`, `tracedDeliveriesOf` → `deliveriesOf`.**
- **`lambdaQueueHandler`, `LambdaQueueHandler`, `QueueApp`, `SqsEvent`, `SqsBatchResponse`:** import them from `@afora/lambda/queue`, not `@afora/lambda`.
- **Every SQL application with deliveries or jobs, traced or not, adds the nullable text column `trace` to its delivery table before the new version runs.** With `@afora/drizzle` **27.2.0-beta.8 or later** and `migrations`, `app.migrate({ mode: "apply" })` adds it, with or without a `lock`; an earlier `@afora/drizzle` also works with this core, but does not add the column without a `lock`. A table written by hand, or migrated by drizzle-kit, gets it from your own migration (`ALTER TABLE delivery ADD COLUMN trace text`), and a table you declare in Drizzle declares it too.
- **While both versions run,** in memory and on `@afora/dynamodb`, a process of beta 7 leaves a row stored with a `trace` where it is, and logs `delivery-unreadable`.
- **To go back to beta 7:** SQL is fine, the column can stay. In memory and on `@afora/dynamodb`, drain the rows stored with a `trace` first: beta 7 does not run them, and an `enqueue` with the key of one throws.

**A queue is declared in one place.** Before and after:

```ts
import { applicationOf } from "@afora/core";
import { deliveriesOf } from "@afora/core/experimental";

const Deliveries = deliveriesOf();

// Before: delivery: { repository: Deliveries, queues: { emails: { concurrency: 2 } } }
export const App = applicationOf({
	name: "Shop",
	commands: {},
	repositories: { Deliveries },
	delivery: { repository: Deliveries },
	queues: { emails: { concurrency: 2 } },
});
```

**The traced delivery is the delivery.**

```ts
// Before: import { TracedDelivery, tracedDeliveriesOf } from "@afora/core/experimental";
import { Delivery, deliveriesOf } from "@afora/core/experimental";

export const Deliveries = deliveriesOf();
export const traceOf = (delivery: Delivery) => delivery.trace;
```

**The queue handler of Lambda has its own entry.**

```ts
// Before: import { lambdaHandler, lambdaQueueHandler } from "@afora/lambda";
import { lambdaHandler } from "@afora/lambda";
import { lambdaQueueHandler } from "@afora/lambda/queue";

export const entries = { lambdaHandler, lambdaQueueHandler };
```

**A use case of a formula is not named as a key of `access`.** Rename it:

```ts
import { formulaOf } from "@afora/core/experimental";

// Before: useCases: { flag: { plugin: "update" } }
export const reportable = formulaOf("reportable", {
	version: "1.0.0",
	useCases: { report: { plugin: "update" } },
});
```

**`errors.conflict` of `create`.** Code that caught `RepositoryUniqueViolation` around a `create` with the option catches the class it gave:

```ts
import { ExceptionLayers, exceptionOf } from "@afora/core";

export const TagTaken = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TagTaken",
	message: "The tag exists.",
});

// Before: error instanceof RepositoryUniqueViolation
export const isTaken = (error: unknown) => error instanceof TagTaken;
```

**`onRestore` in `describe()`.** A type that lists every key of the events of an entity takes the new one:

```ts
type Cycle = "onCreate" | "onUpdate" | "onDelete" | "onRestore" | "emits";

// Before: the same without "onRestore"
export const labels: Record<Cycle, string> = {
	onCreate: "created",
	onUpdate: "updated",
	onDelete: "deleted",
	onRestore: "restored",
	emits: "declared",
};
```

## 27.2.0-beta.7 — 2026-12-28

The seventh beta of 27.2 lets a use case call a language model, search by meaning and answer in parts, and adds chat threads, content, localized fields, images, feature flags, notifications, and a sitemap and feed. The new packages and features are experimental ([API tiers](docs/api-tiers.md)). The adapters of Anthropic and OpenRouter were not tested against the services, nor web push against a real browser. What behaves differently comes first.

### What behaves differently from beta 6

- **`httpProviderContract`, of `@afora/core/testing`, has new cases:** a sitemap and a feed, the documents of an output, and, with `streams: true`, answers in parts. A sink of your own may fail until it routes them (#675, #679).
- **`auditOf` and `auditLog` give two entries of the same millisecond the later one first.** They came the earlier first. A cursor (`after`) given by beta 6 is refused: read from the first page again (#367).
- **`signal` is a new member of a use case,** so a property or method of that name in a subclass of yours now clashes with it: rename it (#675).
- **`flags` is a new member of a use case that declares flags,** and a refusal of `access` may have `details.reason: "flag"` for the server: a `switch` over the reasons has one more case (#373).
- **An entity with the formula `ownable` refuses, when declared, a use case, job, subscription or view of another formula that does not carry the owner,** such as one of your own or those of `@afora/store`, `@afora/content` and the billing and meters of `@afora/payments`. A formula that holds the owner itself says `carriesOwner: true`, experimental (#655).

### Language models

- **`@afora/ai`, a new package, calls a language model from a use case,** experimental: models by an alias of your own, output checked against a blueprint, `stream`, and limits per call and per caller. See [Language models](docs/ai.md) (#370).
- **The operations of an application are tools of a model** (`modelTools`), with their `access`, validation and masking (#370).
- **`fakeModel` and `modelContract`, from `@afora/ai/testing`,** test a use case or an adapter without a provider (#370).
- **`anthropicModel`, from `@afora/ai/anthropic`, calls the models of Anthropic,** experimental, also as `"use": "anthropicModel"` in `afora.json`. It was tested against exchanges written from the documentation, not against the service. See [Anthropic](docs/ai.md#anthropic) (#492).
- **`openRouterModel`, from `@afora/ai/openrouter`, calls the models of many providers,** experimental, with fallbacks for an alias and, by default, no provider that collects data. It was tested against exchanges written from the documentation, not against the service. See [OpenRouter](docs/ai.md#openrouter) (#491).
- **`afora models check`** says which OpenRouter model ids of a spec do not exist, or lack tools or structured output it uses. See [`afora models check`](docs/cli.md#afora-models-check) (#491).
- **`operationToolsOf`, from `@afora/core/experimental`,** gives the operations as tools, as `mcpTools` serves them; `mcpTools` is built on it (#370).
- **A factory of a service gets `scope.startSpan`** in a traced application, experimental: a child span of the call, which the core ends if the service did not (#370).

### Retrieval

- **`@afora/rag`, a new package, finds the text that answers a query,** experimental: by words (BM25) and, with an embedder and a vector store, by vectors too. See [Retrieval](docs/rag.md) (#395).
- **Its parts are `hybridRetriever`, `lexicalRanker` and `inMemoryVectorStore`,** behind the ports `Embedder`, `VectorStore`, `Reranker` and `Retriever`, with `fakeEmbedder` for tests (#395).
- **A vector store keeps which embedder built it,** and another one is an error that says to rebuild the index (#395).
- **`vectorStoreContract` and `embedderContract`, from `@afora/rag/testing`,** check a store or an embedder of your own. See [the kits](docs/rag.md#checking-your-own-store-or-embedder) (#397).
- **The declarations of a project become chunks,** experimental, with `chunksOf` or, from an `afora.json`, `chunksOfSpec` of `@afora/codegen/chunks`, with no default, example, environment value or content of a sensitive key. See [Chunks of a project](docs/rag.md#chunks-of-a-project) (#396).
- **`@afora/embed-local`, a new package, embeds text on your machine or with Ollama,** experimental: `localEmbedder` and `ollamaEmbedder`. The local model is downloaded only when you ask. See [the package](packages/embed-local/README.md) (#398).
- **`@afora/vector-sqlite`, a new package, keeps vectors in a SQLite file,** experimental: `sqliteVectorStore`, on Bun and Node, with an exact search inside the filter. See [the package](packages/vector-sqlite/README.md) (#398).
- **`afora rag index` keeps an index of the chunks of a project,** experimental, and embeds only what changed. See [The index](docs/rag.md#the-index) (#400).
- **The formula `retrievable` and `retrieverOf` search the rows of an entity,** experimental, limited to what the caller may read, by owner and tenant. See [Retrieval over entities](docs/rag.md#retrieval-over-entities) (#402, #403).
- **A subscription of a formula may say `tenant: true`:** it runs in the tenant the event holds (#402).
- **`afora_search`, a tool of the MCP server, searches your project and the docs,** experimental: by words, and by meaning too with `--embedder`. See [search by meaning](packages/mcp/README.md#search-by-meaning) (#399).
- **`afora_search` ranks by words by default,** because that did better: over 40 questions about the docs, the answering page was among the first five for 33, against 29 for the hybrid with the local model. See [Search from an agent](docs/rag.md#search-from-an-agent) (#401).
- **`afora init` and `afora-codegen init` suggest `.afora/` for `.gitignore`** (#399).

### Answers in parts

- **A use case can answer in parts,** experimental: with `parts`, `execute` may be `async *execute()`, and each part is checked and masked. See [Answers in parts](docs/parts.md) (#675).
- **A call can be stopped:** `command.run` takes `onPart` and `signal`, and an aborted call is a `CallAborted`. The events of what it wrote are still delivered (#675).
- **The parts travel over HTTP and WebSocket,** as server-sent events to a request that asks for `text/event-stream`, and in `@afora/ws` under the id of the call (#675).
- **Clients and documents know the parts:** `clientOf` has `api.Name.parts`, the OpenAPI document and the served contracts describe them, and `afora.json` declares them (#675).
- **A use case plugin may answer in parts,** experimental: `compile` gives `parts` and `stream`, an async generator, in place of `steps` (#676).
- **Threads and messages are formulas,** experimental: `conversation` and `message`, from `@afora/ai/chat`, keep a thread per owner and tenant and answer each message in parts. See [Threads and messages](docs/chat.md) (#676).
- **The standard `update` takes `omit`,** as `create` does, for change keys its input does not take (#676).
- **A client that leaves a call of `mcpTools` aborts `this.signal`** of the use case, and `operationToolsOf` passes on the `signal` of its call (#676).
- **A sensitive option of a formula may be `{ env: "NAME" }`,** the only form `afora.json` takes for it. Extraction refuses one given as a literal (#676).
- **A sensitive `value` option of a formula reaches its use cases as a function,** so that `describe()` does not show the value (#676).
- **[`examples/chat`](examples/chat/README.md) is a chat in `afora.json`,** with two operations as tools (#676).

### Languages

- **A field can have one value per language,** experimental: `localizedPluginOf` and `ctx.localizedOf` declare it, and the standard `update` changes only the languages it is given. See [Localized fields](docs/localized.md) (#677).
- **A request can ask for one language** with `?lang=`, and with `Accept-Language` when the output sets `languages.negotiate` (#677).
- **`where`, `orderBy` and `indexes` take a path** such as `title.pt` (#677).
- **OpenAPI describes both shapes of such a response,** and `clientOf` takes `lang` and types the answer in one language (#677).
- **`afora.json` declares them** with `languages` and `{ "localized": ... }` (#677).

### Content

- **`@afora/content`, a new package, gives content as formulas,** experimental: `revisioned`, `scheduled`, `translated`, `previewable` and `tree`, in `afora.json` too. See [Content](docs/content.md) (#657).
- **No write of its formulas can be declared public,** and a draft is shown only by a signed link that ends (#657).
- **`revise` and `addPage` take the keys the standard `update` and `create` of the entity take,** its formulas included, and work for an authenticated caller of a tenant (#657, #677).
- **A key a formula alone writes, such as the image of `illustrated`, is not part of a revision:** `published` and `preview` read it from the entry, so replacing an image changes the published page at once (#678).
- **`orderPlace` of `@afora/store` takes from its input no key a formula of the order keeps out of `create`,** and fills the values a formula fills there (#656).
- **A route takes `cache: "no-store"`,** experimental, sent with every answer of it, refusals included (#657).

### Data and files

- **An entity can have an image,** experimental: `imageOf` or `ctx.image`, from `@afora/storage/images`, declares the field, and the formula `illustrated` gives `setImage` and `removeImage`. See [Images](docs/images.md) (#678).
- **A job makes the variants after the commit,** and rewrites the original without its metadata. The original that is kept is encoded again, with little loss, and the file sent is removed (#678).
- **`imageUrls` gives the addresses of an image,** signed or under a `publicUrl`. The objects of an image replaced, removed or of a deleted row are removed (#678).
- **`sharpImageProcessor` processes one image at a time** in a process, with `sharp` as an optional peer. `ImageProcessor` is the port for your own, with `memoryImageProcessor` and `imageProcessorContract` to test (#678).
- **A refused file is a 400 with an issue at `file`,** and a job that fails for good is logged (#678).
- **`afora.json` cannot declare images yet,** and says so (#678).

### Feature flags

- **`flagOf` declares a value read per call from rules,** experimental: by subject, scope, tenant, claim and percent. See [Feature flags](docs/flags.md) (#373).
- **An application lists its `flags` and a `flagProvider`,** and a use case reads `this.flags`, a step `$flags` (#373).
- **`inMemoryFlags` and `repositoryFlags` keep the rules,** and `flagProviderContract` checks a provider of your own (#373).
- **`access: { flag }` opens an operation only while the flag is on,** with the same 403 as any other refusal (#373).
- **A flag that cannot be read refuses the call** with a 503 (`FlagUnavailable`), and `accessChangesOf` counts losing a flag as weaker (#373).
- **An HTTP output serves the visible flags at `<contracts path>/flags`,** per caller and never cached. A flag that is not visible appears in nothing a client reads (#373).
- **`flags` is in `afora.json`,** in `describe()` and in `afora_project` (#373).

### Notifications

- **`@afora/notifications`, a new package, sends one notice over its channels,** experimental: `notificationOf` declares it, for mail, a box in the application, web push and SMS as an interface. See [Notifications](docs/notifications.md) (#372).
- **No template reads a sensitive key,** receivers choose what they get, and the outbox sends after the commit, retrying each channel on its own (#372).
- **`describe()` tells what a package declared a use case as** (`UseCaseDescription.declared`), set with `declareAs` of `@afora/core/experimental` (#372).

### Sites

- **A sitemap and a feed are sinks of an output,** experimental: `sitemap` and `feed` build them from the public listings, read with no principal. See [Sitemap and feed](docs/feeds.md) (#679).
- **The documents are cached and conditional,** with `ETag`, `Last-Modified` and `304`, and a large sitemap is divided behind an index (#679).
- **Hono, Express, Fastify and Elysia serve them** by the options `sitemap` and `feed`, and `StdStages` and `afora.json` have both stages (#679).

## 27.2.0-beta.6 — 2026-12-27

The sixth beta of 27.2 covers what a whole product needs, as declarations: a store and its orders, plans and seats for teams, sign-in with an identity provider, live queries and rooms, queues outside the database, an audit log, encrypted keys, files and a cache. Every new feature is experimental ([API tiers](docs/api-tiers.md)), and was tested against local servers, not against the hosted services of Google, AWS, Stripe or Redis. What behaves differently comes first.

### What behaves differently from beta 5

- **On Postgres, `drizzle-kit generate` writes a new index for one whose `orderBy` is the `id`,** in a table of `drizzleTableOf` made by 27.2.0-beta.5 or earlier: the old one is dropped and `("team", "id" COLLATE "C")` created under the same name. Until then a read in the order of that index sorts what it matches. Over a table made by 27.1 or earlier it writes one for every index with an `orderBy`, as since beta 1. `app.migrate` leaves them all as they are. To change them without blocking writes, follow [the steps](packages/drizzle/README.md#an-index-with-an-orderby-on-postgres) (#500).
- **`@afora/hono` and `@afora/express` match a fixed path before one with a parameter that would hide it,** as Elysia and Fastify already did. `GET /files/export`, declared after `GET /files/{id}`, was never reached: now it answers, with its own `access`, which may be public. The route with the parameter no longer gets that value, so an entity whose slug is `export` is not read there. Before you update, look for a fixed path declared after one with a parameter that matches it, and check its `access`. The order of the other routes is the same (#662).
- **A JWT whose payload is not valid UTF-8 is refused,** with a 401. It was read with replacement characters in its claims. The tokens afora signs are always valid UTF-8, so only one signed by another program can be concerned (#340).
- **`validateSpec` refuses `sessions` without `token.refresh`** in `login`, `loginVerify` and `emailLinkFinish`, and in `emailLinkFinish` a key of `create.values` that is the email, part of the identity (`id`, `createdAt`), or in neither the fields nor the plugins of the entity. The generated code already threw when it was loaded (#340).
- **`changePassword` and `passwordResetFinish` with `sessions` end the stored sessions before they store the password,** and once more after it. A failure between the two leaves no session open, so a person may have to sign in again though the password did not change.
- **`teamCreate` leaves out of its input the keys that the formulas of the entity leave out of `create`.** A request that sends one of them is a 400 (#658).
- **A use case that a formula makes with the plugin of a standard operation is named after its part,** `TopPost` for `top` made by `"list"`, so a resource can serve both. Give it `options.name` to keep another name (#654).

### A store

- **`@afora/store`, a new package, is a store as formulas,** experimental (#656). `sellable` and `stocked` are for a product, `cart` for its cart and `orderable` for its order, paid through `@afora/payments`. Buyers of the last unit at once get one order and 409s, a total is computed on the server and never read from a request, and a webhook sent twice marks an order paid once. See [A store](docs/store.md).
- **`examples/store` is a store with no use case written by hand,** driven over HTTP from an anonymous cart to a refund (#656).

### Plans and seats

- **`@afora/payments/plans` sells an application by the team,** experimental (#658). `planned` declares the plans of a tenant with their seats, limits and flags, and `seated` keeps a team within its seats. `billable` keeps its subscription as the gateway says it, with `subscribe`, `changePlan` and `manageBilling`, and `metered` counts uses by hour, day or month. See [Plans, seats and meters](docs/plans-and-seats.md).
- **A flag of a plan is a scope,** `plan:<flag>`, read from the tenant on each request. No API key can be given one: `apiKeyCreate` and `validateSpec` refuse it, and one stored in a key is dropped when the key is read. With `auth.team` a key has the scopes of the plan its team is on (#658).
- **A team can take a number of people.** `limitsTeam` lets a record plugin of the tenant say its seats, and scopes its members hold. Past the seats, `teamInvite` and `teamJoin` throw `TeamSeatsTaken`, a 409. Experimental. See [Seats and scopes of the team](docs/teams.md#seats-and-scopes-of-the-team) (#658).
- A payment gateway can declare `changeSubscription`, which moves a subscription to another plan. A `Subscription` that is `past_due` may say `retriesEnded`: the gateway tries its payment no more. The Stripe adapter says it of `unpaid` (#658).

### Accounts

- **Sign in with an identity provider,** experimental: `oauthStart` and `oauthCallback` run the code flow of OpenID Connect, or of OAuth 2.0 with a user info address, and answer as `login` does, with its sessions and second factor. PKCE, `state` and `nonce` are always on, and an account is found by the issuer and the subject, never by the email. `oauthLinkStart` and `oauthLink` add a provider to the account of whoever is signed in. See [An identity provider](docs/auth.md#an-identity-provider) (#340).
- The plugin `identity` keeps the providers of an account, and `provider` is data in `afora.json`. `passwordResetFinish` takes `identities` and removes them, and `changePassword` may too. A provider that fails is an `IdentityProviderFailed`, a 502 (#340).

### Real time

- **`redisHub({ client })`, from `@afora/ws/redis`, reaches the sockets of every process** (experimental). It is a `WsHub` over the publish and subscribe of Redis, with the client you already use and no Redis library as a dependency. While Redis is away, sockets keep their topics and events reach those of their own process; when it returns, no subscription is lost. See [More than one process](docs/real-time.md#6-more-than-one-process) (#673).
- **`hubContract`, from `@afora/ws/testing`, checks a `WsHub` of your own** (experimental). The README of `@afora/ws` has a hub over Bun's `server.publish` and one for a Durable Object, both checked with it (#673).
- **`sse`, from `@afora/ws`, adds a stream of server-sent events to an output** (experimental): `GET /events?topic=tasks/42` on Hono, Fastify, Express and Elysia, fed by the same hub as the sockets and behind the same access. It ends with the credentials of its caller, and with an outbox a client that reconnects gets what it missed ([Real time](docs/real-time.md#7-without-a-websocket-server-sent-events)) (#674).
- **A live query gives a client its answer again each time it changes** (experimental): `for await (const page of api.ListTasks.live(input))`, over the stream of `sse` or a WebSocket, with `live: true` on the stage and a link from `@afora/ws/client`. The server reads the query as that caller, with its access, owner and tenant, and signals when the answer changed. A `list` or `get` follows the topics its events are published to, and `live: { topics }` of `useCaseOf`, `contractOf` and `afora.json` names others. See [Live queries](docs/real-time.md#8-live-queries) (#369).
- **Rooms, with who is in them** (experimental): `roomsOf({ name, hub, rooms })`, from `@afora/ws`, declares rooms such as `docs/{id}`, which a caller joins over a WebSocket when an operation of yours answers them. Each member has a state that passes a blueprint, and the others see of the member only that state and the view you declare, neither with a sensitive or encrypted key. A socket or a process that dies is out within the declared time. See [Rooms and presence](docs/real-time.md#9-rooms-and-presence) (#672).
- **`sensitivePathOf`,** from `@afora/core/experimental`, is for a stage that sends what a blueprint describes: the path of its first sensitive or encrypted key, by a property or by the options of an entity (#672).
- **A transform can add a stream to the sink that serves HTTP** (experimental): the `stream` of `transformOf`, and `eventStreamFrame` to write one, from `@afora/core/experimental` (#674).

### Formulas

- **Full-text search is one declaration,** experimental (#662). `{ "use": "searchable", "keys": ["title", "body"], "language": "portuguese" }` gives an entity `GET /posts/search?q=`: what holds every word of the text, whatever the case and accents, the best answers first, with `excerpts` on request. Postgres, SQLite and the memory serve it, and `@afora/dynamodb` is refused when the repository is declared, as a sensitive key is. Over stored rows, run `app.migrate({ mode: "apply" })` first. See [`searchable`](docs/formulas.md#searchable).
- **A package exports formulas,** experimental (#654). An entity picks one from the catalog of the package in TypeScript, and an `afora.json` names it as a standard one, once the package is installed: `afora add`, `explain`, `eject`, `extract` and `afora_catalog` know it. What a formula is and requires is data in the `package.json`, so nothing of the package runs to read it. `check` and `add` hold that data to the rules of what is written by hand, and the access of each operation is written in the generated code. See [A package of formulas](docs/writing-a-package.md#a-package-of-formulas).
- To write such a package, `afora new package --kind formula` starts one that passes its kit, and `formulaEntriesOf` makes its data. `formulaOption` puts an option in a part without code, and a catalog has `recordPlugins` and `useCasePlugins` by name. `formulaContract` of `@afora/core/testing` checks the data against the code; it takes a formula that requires another beside it, the `access` its use cases ask for, and use cases that hold a row with `lock: true`. Experimental (#654, #656, #658).
- **Versions of a formula,** experimental (#689). `afora.lock.json` records what each applied formula gave, `afora check` refuses another version until it is accepted, and `afora upgrade-formula` shows what it changes, access that widens first, and accepts it. A formula the lock does not have is only a warning. The tools of `@afora/mcp` hold a spec to the same lock before they write or generate. See [Versions](docs/formulas.md#versions).
- A formula says what became of its keys with `drops` and `upgrade`, besides `renamedFrom` and `fill`, so stored rows stay readable. `formulaContract` refuses a breaking change in a minor, given the data of the last release in `previous`. `formulaChangesOf` gives what changes between two versions, a new default of an enum included, with `untold: true` when the older data did not tell the default (#689).
- **`afora remove <formula> --from <Entity>`** takes a formula out, experimental (#689). Its use cases and routes go; its keys and their data stay, unless `--drop-keys`. It says first what lets more through without the formula. In a database with columns, a migration of yours drops those of the keys that went. See [Taking a formula out](docs/formulas.md#taking-a-formula-out).
- **A part of a formula can be replaced, or have code around it,** experimental (#690). `{ use: ctx.publishable, replace: { publish: MyPublish } }` serves your use case in the place of the one of the formula, and `before` and `after` run a function or a use case around it, in its transaction. A replacement declares what the part does, or each difference is said in the entry; one with a wider access is marked in `describe()`, `afora explain` and `afora_project`. In `afora.json` too, for standard formulas and those of a package. See [Replacing a part](docs/formulas.md#replacing-a-part).
- `keeps` of `formulaOf` also takes the reason of each part, `{ login: "..." }`: such a part cannot be replaced. `authenticatable` protects `register`, `login`, `refresh` and `changePassword`, which can still be left out (#690).
- `accessChangesOf(before, after)`, experimental: whether an access lets more callers through than another, as `afora diff` and `afora upgrade-formula` tell it. What it cannot compare is `unknown`, never nothing (#689).
- `afora add` and `afora explain` show the options of each use case a formula gives, and `add` puts first those that give rights or write a value the caller does not choose (#687).

### Queues

- **A queue of jobs can live outside the database** (experimental). `queues: { emails: { backend: sqsQueue({ url }) } }` sends its jobs to Amazon SQS, and `app.queues` runs them; the use case, its input and `enqueue` do not change. A job of a transaction is stored with what the call writes and sent after the commit, with the same id. Queues without a `backend` stay in the database, as before. See [A queue outside the database](docs/jobs.md#a-queue-outside-the-database) (#488).
- **`@afora/sqs`, a new package,** experimental, speaks to SQS over `fetch`, with no AWS SDK. The credentials come from the environment or from a function, never from the declaration (#488).
- What a backend cannot do is refused: `maxAttempts`, `lease` and `backoff` on its jobs, a key it cannot keep unique and a delay beyond its longest, when the application is declared where that is known, and an input too large at `enqueue` (#488).
- `queueBackendOf` makes a backend of your own, and `queueContract` checks it with the cases the database and `sqsQueue` pass. `memoryQueue` is one for tests, and `testApplicationOf` puts it in the place of every backend (#488).
- `afora.json` takes the `backend` of a queue, `{ "use": "sqs", "options": { "url": "..." } }`, found through the new `queues` of the `"afora"` field of a package. It is checked, generated, extracted back and shown by `describe()` and `afora_project` (#488).
- **The messages another system puts in a queue run an operation** (experimental). `messages({ queue, operation, input })` is a sink, as the HTTP ones: it maps each message to the input, and the blueprint checks it. An invalid message goes to the dead messages at once, without its values in the log; any other failure is delivered again. An operation with an `access` is refused until the output says who its messages run as. See [Messages from another system](docs/queue-messages.md) (#489).
- An application whose `queues` all have a `backend`, and that only receives messages, needs no `delivery` (#489).
- `lambdaQueueHandler` of `@afora/lambda`, experimental, runs a batch of SQS and answers with the messages that failed, before the invocation ends (#489).

### Audit log

- **`audit: true` on a repository keeps who changed what,** experimental: each write of its entity leaves an entry with the operation, the caller, the tenant, the time, and the keys that changed with their values before and after. A sensitive or encrypted value is never in it, at any depth. It holds for every write through the repository, by a use case, a formula, a job or a script; a write over many rows leaves one entry for each, 1,000 at most. See [Audit log](docs/audit.md) (#367).
- **An entry is stored with its change, in one transaction,** so a call that is rolled back leaves none. On `@afora/dynamodb`, and on the drivers of `@afora/drizzle` that run no transaction, it is stored right after. `previous` tells how sure the values before are (#367).
- **afora has no method that changes an entry:** the repository of `auditEntriesOf()` has none, in its types and at run time. `audit: { repository, retention }` of `applicationOf` says where entries are kept and for how long; without a `retention`, for good (#367).
- The standard use cases `auditOf`, the history of one entity, and `auditLog`, filtered by principal, entity, operation, action and time, answer pages by a cursor. Both need an `access` that is not public, and with `tenant` a call reads the entries of its tenant only (#367).
- An entry holds up to 128 KB of values: past it, a key is told as changed with `tooLarge` and no value. The present declaration decides what is hidden when an entry is read, also for a key made sensitive later, and for an entity or a key that was renamed (#367).
- `auditedAs(repository, name)` names a script in the entries of what it writes, and `auditContract` checks a provider of your own (#367).

### Encrypted keys

- **`encrypted: ["document"]` of an entity stores those values encrypted,** experimental, in `entityOf` and in `afora.json`, whatever the provider, and gives them back to your code. They are `sensitive` too, and each is bound to its entity and key. They are refused where the store would have to read them: unique, indexes, `where`, `orderBy`, `text`, `aggregate`, `increment`. See [Encrypted keys](docs/entities.md#encrypted-keys) (#197).
- **`cipher` in `configure`, in `withRuntime` and in the `runtime` of an application,** experimental: AES-256-GCM of Web Crypto by default, with the keys of `AFORA_ENCRYPTION_KEYS`; `aesGcmCipher` of `@afora/core/experimental` takes them from anywhere else. `app.start()` fails when an entity has encrypted keys and there is no key (#197).
- **`acceptPlain` moves a table that has the values in clear,** and `app.migrate` encrypts its rows, also again after a new key. It empties what was kept to search or index those values by, too. A column that may be yours is left, and named in the `notes` of its report: `destructive` alone empties it. See [A table that already has the values in clear](docs/entities.md#a-table-that-already-has-the-values-in-clear) (#197).
- A use case that would match, order, add to or copy an encrypted key is refused when it is declared, by the core and by `validateSpec`, and so is encrypting a key that afora derives a unique key from. A use case plugin of yours states such keys with `requires.reads` and `requires.copies`, and a key with something sensitive further in is not copied either (#197).
- The secrets of a second factor are stored encrypted when the entity of the factors has `encrypted: ["secret", "pending"]` (#197).
- `providerContract` has the cases of encrypted keys; `encryption: false` leaves them out (#197).

### Data and files

- **`ctx.export` gives a listing as CSV or JSON Lines, and `ctx.import` creates entities from a file** (experimental), in `afora.json` too, with `exportRun`, `importRun` and `transferStatus` for the files a job handles. An export has the access, filters, scope and owner of the listing, declared columns, never a sensitive one, and cells a spreadsheet reads as text. Every imported row passes the rules of `create`, what its formulas add included, and an export holds what they add to the listing. Imports run in `all` or `valid` mode, with limits held while the file is read; a transfer is read only by who asked for it, and no output serves the runs of the jobs. See [Files](docs/std-use-cases.md#files-export-and-import) (#665).
- **A browser can send a file straight to the storage** (experimental). `uploadUrl(key, { contentType, bytes })` of `@afora/storage` signs one upload to S3 or a compatible service: the storage refuses another size or type, and never replaces an object already there. A signed upload is valid for an hour at most. It is tested against MinIO; for S3 and R2 it follows [their documentation](docs/storage.md#uploads-from-the-browser) (#487).
- `stat(key)` of `@afora/storage` gives the size and content type of an object without downloading it from S3 (experimental, #487).
- Both methods are optional in `StorageService`, so a storage written by hand keeps working and type-checking. What `storageOf` and the backends of the package give is a `StorageWithUploads`, which has them (#487).
- The recipe [Uploading from the browser straight to the storage](docs/recipes/direct-upload.md): the use cases, the browser, the CORS rules of the bucket, and a schedule that removes the uploads never finished (#487).
- **`@afora/cache`,** a new package, experimental: one contract for `get`, `set`, `delete`, `has` and `remember`, with JSON values that expire, `memoryCache`, `redisCache` over `fetch` or over your own client, the catalog entries `memoryCache` and `redisCache` for `afora.json`, and `cacheContract`. See [Cache](docs/cache.md) (#336).

### Presentation

- **`presentation` says how an entity, a blueprint or a use case is shown,** experimental: label, title, columns, search, filters, order and the labels of keys and enum values. It is an option of `entityOf` and `useCaseOf`, or given by `presented`, and works in `afora.json`. It is checked against the keys, and changes no validation, access or stored value. See [Presentation](docs/presentation.md) (#368).
- `describe()`, the served contracts of public use cases and `afora_project` give it, and `presentationOf` gives it with its defaults, without sensitive keys. Nothing inside a sensitive key is named, and a standard use case takes its label alone (#368).

### Repositories

- **`repositoryOf` takes the action `search`,** experimental, and an index `{ where: [], search: [keys], language? }`, which the formula `searchable` declares for you. `search(text, { where, limit, offset, excerpts })` keeps the tenant, soft deletion, expiry and conditions of a listing, and nothing in the text is an operator. Every write keeps the index in its own transaction. A `find` step and the standard use case `search` read it. See [Full-text search](docs/repositories.md#full-text-search) (#662).
- `@afora/drizzle` on Postgres: a `findCursor` or `forEachPage` served by an index with an `orderBy` reads its page from the index, where it sorted every row tied on the key. A cursor by a `Serial` id reads the primary key, where it sorted the table on each page. The rows and their order are the same (#500).

## 27.2.0-beta.5 — 2026-12-25

The fifth beta of 27.2. A behavior is one declaration: an entity that lists a formula, such as `publishable` or `ownable`, gets its keys, and the resource that serves it gets the use cases and the routes; a formula of your own can bring events too. `afora add --dry` shows what a formula gives before anything is written, and `afora eject` writes it out as declarations that are yours. Queries take ranges, `or` and `not`, and text without regard to case or accents; a repository counts and adds up by group, and writes many rows at once under a limit you must give. For applications with accounts, there are the forgotten password, the verified email, the sessions of a caller and a second factor with TOTP. An event can declare its payload and go out as a signed webhook, a new project comes with what it needs to run in a container, and `afora diff` tells whether a change to a spec opens an operation that was closed. The guarantees are now checked with calls at once and processes that stop, in memory and on SQLite, Postgres and DynamoDB Local, and a page lists the [known limits](docs/limits.md).

Formulas and their commands, `aggregate`, the writes over many rows, the new account features, the outgoing webhooks and the kit that checks the guarantees are experimental ([API tiers](docs/api-tiers.md)). It has everything of [27.1.0-rc.3](#2710-rc3--2026-12-23). It is a beta, to try out, and may still break from one beta to the next ([Channels](VERSIONING.md#channels)). What behaves differently comes first: some declarations and queries that were accepted are now refused, and the access token of a session has one more claim.

### What behaves differently from beta 4

- **`access` of `resourceOf` refuses an entry for an operation the resource does not have,** with formulas or without. Remove the entry, or correct its name (#652).
- **`create`, `register` and `apiKeyCreate` refuse `values` that give the owner key together with `owner`:** the value won over the caller, and the entity was not theirs. Take the key out of `values` (`UseCaseUnavailable`, and `invalid_generic_option` in `afora.json`) (#655).
- **A `where` refuses what is no condition for a key that holds a scalar.** `{ in: "text" }`, or `in` with anything else that is not a list, and an object that is no operator, `{}` included, throw `InvalidRepositoryQuery`; `{ in: undefined }` matches nothing. Give `in` a list, and any other condition a value of the type of the key (#659).
- **In the steps of a use case, only the operators written in the step are operators.** A reference or an `{ expr }` that gives an object for a key that holds a scalar, or an end that does not fit, is invalid input (a 400). `{ in: [...] }` from a reference is still a list. Write the operator in the step, and take only its value from the reference. Outside of steps, never pass an unvalidated object to `where` (#659).
- **`validateSpec` refuses a `json` compared with a key that holds scalars.** A `json` of the input, or something inside one, given to such a key in a `where` or a `findBy<Key>`, is a `type_mismatch`; a spec that did so was valid. Declare the input with the type of the key (#659).
- **`StdTokenOptions` is imported from `@afora/core`,** no longer from `@afora/core/experimental`. Change the import (#669).
- **The access token of a `login` with `sessions` carries the session in the claim `sid`,** and `token.claims` cannot name `sid` there: give a claim of yours another name. It names `gen`, `jti`, and `sid` without `sessions`, as before (#669).
- **In a command with `transaction: true`, a refresh token used again ends its session,** though the refresh is refused. The end of the session was rolled back with the refusal. The person signs in again, as without a transaction (#669).
- **An entity cannot list `subject` of the plugin `session` in its `change`.** Take it out of the list (#669).
- **Two entities of accounts cannot share one entity of sessions when their ids may be the same** (`Serial`, `Key` or an id strategy of your own). The second is refused at declaration, with `UseCaseUnavailable`, and `invalid_generic_option` in `afora.json`. Give them an entity each. Accounts with the default ids or `Uuid` may still share their sessions.
- **`Url.with({ hosts: "public" })` refuses names under `.svc`, `.lan` and `.corp`,** and so do the generated validators and the endpoints of webhooks. A field that holds hosts of your own network is declared without `hosts`; keep it for any URL a user gives.
- **`afora generate` and `afora client --from` refuse a remote document that comes compressed.** They ask for it without encoding, and `--max-bytes` bounds what is held on every runtime. Serve the document without compression to a request that asks for none (SEC-117).
- **`@afora/drizzle` on a synchronous SQLite driver refuses a call that waits for its own transaction.** A call of the provider inside its own transaction that waits for it, such as `app.repositories` or `app.commands` in a use case of a command with `transaction: true`, throws `InvalidRepositoryDeclaration` once the transaction has done nothing for 5 seconds. It never ended, and kept the connection from every other call. Use the repositories and use cases of `this.dependencies`. See [Transactions](packages/drizzle/README.md#transactions).
- **`increment` with `create` of `@afora/drizzle` on Postgres does not make a row in a table with a `DEFERRABLE` unique constraint,** one written by hand: Postgres refuses the insert it now sends. Create the row before the `increment` (#691).
- **A `switch` over the operations of a provider has two more cases.** `ProviderOperation` gains `"aggregate"` and `"writeMany"`: a `switch` over it that must be exhaustive needs both (#663, #664).
- **`InvalidEventPayload` and `RepositoryLimitExceeded` are new exports of `@afora/core`,** so a declaration of an `afora.json` or of a contract can no longer have one of these names (`reserved_name`). Rename it (#417, #664).
- **`useCases` is optional in the type `CommandSpec` of `@afora/codegen`,** since a command may have only `resources`. Code that reads it has to take `undefined` (#652).
- **`where` of the standard `list` takes only keys that hold a scalar,** as its docs say and as `filter` does. A key of type `json`, or another that holds an object, throws `UseCaseUnavailable` when the use case is declared, and `validateSpec` gives `invalid_generic_option`, for `filter` too. To match such a key, write the use case with steps.
- **A NUL in a value of a `where` is refused by a repository, whatever its provider,** in an equality, `in`, `not` and a range, as a search already refused it: `InvalidRepositoryQuery`, or a 400 when the input of a use case gives it. It was an error of the database on Postgres.

### Formulas

- **Formulas: one declaration gives an entity all a behavior needs.** `entityOf(blueprint, { formulas: (ctx) => [ctx.publishable] })` applies the record plugin, and `resourceOf` over a repository of the entity serves `publish` and `unpublish`, with their routes. A formula made by `formulaOf` holds record plugins, use cases with route and access, options of the standard operations, indexes, events, jobs, subscriptions and views; `{ use, without: ["unpublish"] }` leaves parts out. A use case a formula adds needs an access, from the formula or from `resourceOf`, and is refused without one. `names` of `resourceOf` calls an operation something else, for a command with two resources that have it. What a formula gives and something else already has is refused with `FormulaConflict`, which names the formula, and `app.describe()` says which formula gave each part. An application without formulas is described as before. Experimental. See [Formulas](docs/formulas.md) (#652).
- **A formula checks the entity it is applied to.** `requires` names the keys, with their kind, the record plugins and the unique keys an entity must have, and the `scope` or soft deletion of its repository; one that lacks something is refused with `FormulaRequirementMissing`. An option of type `"key"` or `"keys"` takes only keys of the entity of the kinds it lists, checked by TypeScript too. A formula that uses a sensitive key says why in `sensitive`, which `describe()` shows, or is refused with `FormulaSensitiveKey`. `check` reports the same in `afora.json`. Experimental. See [What it requires](docs/formulas.md#what-it-requires) (#653).
- **Standard formulas for the standard plugins.** Beside `publishable`: `archivable`, `taggable`, `ownable`, `authenticatable` and `softDeletable` give an entity the record plugin, the use cases and their routes, in TypeScript and in `afora.json`. `ownable` keeps every standard use case that changes the entity to its owner. What it keeps for the owner cannot be public. `authenticatable` takes the options of the token and the values of a new account, but for its email, its password and the proof of its email. The plugins and the use cases stay as they are. A formula may also add options to the standard use cases other formulas make. Experimental. See [Standard formulas](docs/formulas.md#standard-formulas) (#655).
- **See what a formula gives before it is applied, and after.** `afora add <formula> --to <Entity>` shows the keys, use cases, routes and who may call them, what stored rows lack and what else changes in the API, and writes `afora.json` once confirmed or with `--yes`; `--dry` never writes. What anyone may call, and what needs an access, comes first. `afora explain <Entity>` lists where each part comes from, and the generated code says it in a comment. The `origin` in `describe()` has the `option` that gave the part. Experimental (#687).
- **Write a formula out.** `afora eject <formula> --from <Entity>` replaces a formula in `afora.json` by the plugins, use cases and indexes it gave, and generates again; `--only publish` writes out one use case and keeps the rest. `describe()` is the same but for the origins. It names what a spec that extends this one no longer gets, and writes nothing when one in the same repository or workspace would not stay the same. Experimental (#688).
- `publishable` and `archivable` leave `publishedAt` and `archivedAt` out of the input of `create`, `register` and `apiKeyCreate`, and `taggable` leaves `tags` out of `register`: the use cases of the formula set them. `without: ["create"]` puts the date back. The `omit` of several formulas add up.
- A standard operation written by hand is compared with the options of every formula of the entity, and not only of the first.
- A standard operation written by hand has to give the very functions and classes a formula adds to it, not ones that only look alike.
- A resource that gives no access to several use cases of its formulas is refused once with all of them, also in `details.withoutAccess` of `InvalidFormula` (#687).
- A standard use case written by hand with `owner: { key: "ownerId", context }` has the owner `ownable` adds, and is accepted (#655).
- An application with a `provider` takes a command whose resource has options added by a formula: it was refused as written by hand (#655).
- **Formulas and resources in `afora.json`.** An entity takes `formulas` and a command takes `resources`, checked by `check`, generated as `formulas` and `resourceOf`, and extracted back unchanged. `afora_spec_read` with `derived: true` gives them apart from what can be written back. `useCases` may be left out of a command with `resources`. A spec with neither generates the same code. `@afora/core/experimental` has `formulaPlanOf`, `placeFormulas` and `withFormulaIndexes`, for tools that read what a formula gives. Experimental. See [Formulas and resources](docs/afora-json.md#formulas-and-resources) (#652).

### Guarantees

- [Known limits](docs/limits.md) has, by concept, what afora does not do or guarantee and what to do instead.
- [Guarantees by provider](docs/guarantees.md) says how each guarantee of afora ends in memory, on SQLite, on Postgres 17 and on DynamoDB, with calls at once and with processes that stop before a commit, after one or between two writes. The table is written by the run, and each check counts only when it finds a careless version of the same code broken. `guaranteesContract` and `runGuarantees`, of `@afora/core/testing`, run it over your provider, and `faultyProvider` stops a provider where a test asks. Experimental (#691).
- The list has the reset of a password, the change of an email, the end of every session of an account, the second factor, the tenant beside `or`, `not` and ranges, a walk by cursor and the webhooks sent through the outbox. A check may name the `operators` of `where` it needs, and one with calls at once makes them meet, with `crowd`, `between` or `meet`: when they did not overlap it is `blind` and does not count (#691).

### Repositories

- `where` takes a range on a key that has an order: `{ where: { createdAt: { gte: from, lt: to } } }`, with `gt`, `gte`, `lt` and `lte`, on `findMany`, `findPage`, `findCursor`, `forEachPage`, `count`, `exists`, `explain` and the `where` of an `include`. Numbers compare by value, texts by code point and dates with a time in the form afora writes. A missing value is in no range, and an end that is `undefined` or `null` matches nothing. A key without an order (a boolean, an enum, an object), a sensitive key and an end of another type throw `InvalidRepositoryQuery` before anything is read. A date with a time that was stored in another form than UTC with milliseconds is ordered by its text: see [Ranges](docs/repositories.md#ranges) (#659).
- `where` takes `or`, a list of conditions of which one holds beside the others, and `{ not }`, which leaves out a value or `{ in }`: `{ where: { or: [{ authorId }, { public: true }], status: { not: "archived" } } }`. A missing value matches nothing, under `not` too. The tenant, soft deletion and expiry hold beside the `or`. An `or` whose branches all reach an index is no scan, and `explain` gives the plan of each in `branches`. An entity with a key named `or` keeps it, without the operator. See [Or and not](docs/repositories.md#or-and-not) (#661).
- The values of a `not` are checked by the type of the key, as the ends of a range are: one of another type throws `InvalidRepositoryQuery`. In a step, what a reference gives to a `not` or to a branch of an `or` is a value, and never an operator (#661).
- `where` takes `{ startsWith }` and `{ contains }` on a key that holds a text, regardless of case and accents: `{ where: { name: { contains: "sao" } } }` finds `"São Paulo"`. `repositoryOf` declares the keys with `text: ["name"]`, and an index with `startsWith: "name"` serves the start of one; `exact: true` compares the text as stored and needs no declaration. The comparison is the same on every provider, and no character of a search is a pattern. A search has 1 to 200 characters, and a sensitive key takes none. Rows stored before `text` are refused, never missed, until `app.migrate({ mode: "apply" })` fills them, and the report has `textFilled`. A provider lists `"startsWith"` and `"contains"` in `capabilities.operators`, and `providerContract` checks them. `@afora/core/adapters` exports `foldText` and `prefixRangeOf`, experimental. See [Text](docs/repositories.md#text) (#660).
- An index serves a range of its `orderBy`, and may have an empty `where` for ranges alone: `{ where: [], orderBy: "createdAt" }` (#659).
- A provider lists the operators it serves in `capabilities.operators`, and the repository refuses the others before it calls it, so a provider written for an earlier version keeps its contract. `providerContract` checks the four when they are listed. `@afora/core/adapters` exports `parseWhere`, `rowMatcherOf` and `orderKindOf` for providers, experimental, and `selectRows` takes the entity as its last parameter (#659).
- `aggregate` (experimental) counts and adds up by group: `{ where, by: ["shop", { key: "paidAt", every: "day", zone }], give: { orders: "count", revenue: { sum: "total" } } }` gives a typed row for each, in memory and in one statement of `@afora/drizzle`. `give` takes `count`, `sum`, `avg`, `min`, `max` and `countDistinct`. Sums are exact, two currencies are never added, a sensitive key is refused, and past `maxGroups` groups the query is refused and not cut. The tenant, soft deletion and expiry apply. A provider without `capabilities.aggregates` is refused when the repository is declared. See [Aggregate](docs/repositories.md#aggregate) (#663).
- `patchMany({ where, set, limit })`, `incrementMany({ where, by, limit })` and `deleteMany({ where, limit })` (experimental) write every entity that matches in one atomic write, in memory and on `@afora/drizzle`, and give `{ count }`. `limit` is required: when more match, `RepositoryLimitExceeded` is thrown and none is written, under concurrency too, and `incrementMany` writes none when a sum would leave the `min` or `max` of its key (`InvalidRepositoryIncrement`). An empty `where` is refused, and a missing value matches nothing. The tenant, soft deletion, expiry, `updatedAt` and `version` apply. An entity whose events, children or own code would be left out is refused when it is declared, and so is a provider without `capabilities.many`, such as `@afora/dynamodb`. They are also steps of a use case. See [Writes over many rows](docs/repositories.md#writes-over-many-rows) (#664).
- `findCursor` checks each value of a cursor by the type of its key: one that does not fit is `InvalidRepositoryCursor`, a 400, on every provider. With `upgrade` steps the type is not checked, so a cursor over rows not yet migrated goes on.
- `capabilities.indexedOperators` says that a provider reads a range only through an index ordered by its key, as `@afora/dynamodb` does: queries are planned on such an index, and `explain` and `scans: "reject"` agree with the provider (#659).

### Standard use cases

- In the `filter` of `list`, two lower or two upper ends of one key, and a leap second, are a 400 that names the parameter.
- `list` takes `filter`, the keys a caller may leave out: `{ filter: ["status", { key: "createdAt", range: true }] }` gives the optional inputs `status`, `"createdAt.gte"`, `"createdAt.lt"` and the other two ends, which are query parameters as they are. A filter only narrows what `where`, `owner` and the scope give, and an input that is not declared is a 400 (#659). The contracts of an output and the clients made from them have the same keys; an older `@afora/codegen` refuses contracts with a range, so update it with the server.
- `list` takes `search`, the keys a text of the caller is searched in: `{ search: ["name"] }` gives the optional input `q`, which finds `"São Paulo"` with `sao`. The keys must be in the `text` of the repository. See [Search](docs/std-use-cases.md#search) (#660).

### `afora.json`

- The `where` of a `find` step takes ranges, and the standard `list` takes `filter`. `validateSpec` checks the key, the operator and the ends (`invalid_where`, `type_mismatch`), and `specWarnings` tells an end that is an optional key of the input, which matches nothing when it is left out (`optional_bound`) (#659). `specWarnings` also tells a `json` that comes from the context or from the result of a step, one in an `in`, and one that is a whole `where` or the whole `args` (`json_in_where`).
- The `where` of a `find` step, and of its `include`, takes `or` and `not`, checked by `validateSpec` (`invalid_where`) (#661).
- A `find` step reads `aggregate`, checked by `validateSpec` (`invalid_aggregate`, `unknown_key`), and what it gives has a type (#663).
- The steps `patchMany`, `incrementMany` and `deleteMany`, checked by `validateSpec` (`invalid_step`, `invalid_change_key`, `many_unavailable`): the keys of `where` and the `limit` are written in the step. `owner_not_declared` tells one that does not ask for the owner (#664). The owner, or what ties the rows to the caller, must be an equality (or an `in` whose items would each be one) beside the `or`, or in each of its branches; a `not` does not count (SEC-125).
- A repository takes `text`, an index `startsWith`, the `where` of a `find` step `startsWith` and `contains`, and the standard `list` the option `search`, all checked by `validateSpec` (`invalid_option`, `invalid_index`, `invalid_where`, `invalid_generic_option`) (#660).

### Events

- `eventOf(name, Entity, { payload, from, handler })` declares what an event carries: a blueprint, filled from the entity by key, by path or by a function. The payload is made and validated when the event is emitted, and one that does not fit throws `InvalidEventPayload`. `publishEvents` and `outboxEvents` send it as `payload`, with `entity: null`, and `$event` of a subscription reads it. `describe()`, `afora.json` and `afora_project` show it. An event without a payload is as before, and one stored before its payload was declared is still delivered. See [The payload of an event](docs/entities.md#the-payload-of-an-event) (#417).
- `webhookPublisher({ endpoints, secret })` sends the events of `outboxEvents` and `publishEvents` as webhooks signed by Standard Webhooks, or by HMAC-SHA256 in a header. With the outbox, each endpoint has a delivery of its own, tried again with the same id until it answers with a 2xx. Addresses that are not public, `http:` and redirects are refused. `WebhookEndpoint` and `webhookEndpointsOf` keep the endpoints your users register, each with a secret of its own, by tenant when they have one. Experimental. See [Webhooks](docs/commands.md#webhooks) (#335).
- `webhookPublisher` asks for answers without encoding, and does not read one that comes compressed: `maxBytes` bounds what is held of an answer on every runtime (SEC-117).
- `webhookEndpointsOf` reads the endpoints by id, so one that is turned off while an event is sent leaves out no other (SEC-119).
- In the recipe [Sending webhooks](docs/recipes/outgoing-webhooks.md), the shop of an order comes from the scope of its repository. An application that follows it should do the same: the key named in `tenant` must not come from the input of a call (SEC-118).

### Comparing two versions of an API (#273)

- `afora diff <old> <new>` and `afora-codegen diff`: what changed between two specs or two `describe()` outputs, and whether each change lets more callers through. `--fail-on weaker` fails a build on a weaker access, and on one that cannot be ranked. `diffApi` is exported by `@afora/codegen`. See [afora diff](docs/cli.md#afora-diff).
- `afora diff` tells an added formula in one line with what it gives. The entity, and the `resources` of a command, are not listed as changed for what the formula and its operations already say (#687). A formula on both sides whose record plugin changed is told on the entity.
- `afora diff` also reports a step with a condition that changed, a response field whose schema, options or being optional changed, and a new operation that reaches a use case through a job it enqueues or an event it raises; what differs and no rule ranks is `unknown`.
- The MCP tool `afora_diff` compares an older spec of the project with the current one.
- `afora diff` and `afora_diff` compare nothing when a spec that one of them extends, at any depth, is not valid, as when it is that spec itself (#687).

### Accounts

- **A forgotten password:** `passwordResetStart`, `passwordResetSend` and `passwordResetFinish` send a link to the address of an account and set a new password with it. The answer is the same for any address, a link works once and for a short time, only its digest is stored, and every session opened before ends. The entity of the accounts must be `versioned`. The entity of the links has the new record plugin `accountLink`. Experimental. See [A forgotten password](docs/auth.md#a-forgotten-password) (#666).
- `AccountEmailNotSent`, in `@afora/core/experimental`, is what the job of a password reset fails with when the mail service does (#666).
- **A verified email:** the record plugin `verifiable` adds the optional `emailVerifiedAt`, and `emailVerifyStart`, `emailVerifySend` and `emailVerifyFinish` set it with a link or a short code. `changeEmail` keeps the address of an account until the new one is verified, and counts wrong passwords by account. The entity of the accounts must be `versioned`. `register` takes `verify`, and `login` takes `verified`. An entity without the plugin has no new column. Experimental. See [A verified email](docs/auth.md#a-verified-email) (#667).
- `emailVerifyFinish`, and `passwordResetFinish` with `update`, answer the usual 401 when the account is deleted while the link is used, no longer `RepositoryEntityNotFound` (#691).
- `emailVerifyFinish` writes a new address with `update` when the repository has it, since a `patch` on DynamoDB cannot change a unique key: there, give the accounts of `changeEmail` that action (#691).
- `changePassword` takes `attempts: { max, window }`, which counts the wrong passwords given for an account and answers a 429 past `max`. Without it nothing changes. Experimental (#667).
- `access: { verified: true }` is for a caller whose email is verified; any other gets a 403, `EmailNotVerified`. The option `auth.verified` of the HTTP sinks names the repository of the accounts, and an authenticator may give `emailVerified`. Experimental (#667).
- **The sessions of a caller:** `sessionList` shows where an account is signed in, `sessionRevoke` ends one session and `sessionRevokeAll` ends them all, or all but the one that calls. None gives a token, and a session of another account is a 404. `device` of `login` and `emailLinkFinish` keeps the user agent, and the address if you ask for it, with the record plugin `sessionDevice`. Experimental. See [The sessions of a caller](docs/auth.md#the-sessions-of-a-caller) (#669).
- **The sessions of `login`, `refresh` and `logout` are stable:** the option `sessions`, the record plugin `session` and the option `token`. [Sessions that are stable](docs/api-tiers.md#sessions-that-are-stable) says what that covers, and [What behaves differently from beta 4](#what-behaves-differently-from-beta-4) what changed since they were experimental (#669).
- `changePassword` and `passwordResetFinish` take `sessions`, which ends every stored session of the account. Experimental (#669).
- `changeEmail`, and `changePassword` with `attempts`, need `owner`, since they count the wrong passwords of the account the input names (#669).
- **A second factor:** `totpStart`, `totpConfirm`, `totpStop` and `totpRecovery` keep the codes of an authenticator app (TOTP) and ten recovery codes for an account, in an entity with the new record plugin `secondFactor`. With the option `factors`, `login` and `emailLinkFinish` answer such an account a short-lived challenge and no token, session or account, and `loginVerify` takes it with a code. A use case that signs in to the entity without `factors` is refused at declaration. The secret is sensitive, and not encrypted in the database. Experimental. See [A second factor](docs/auth.md#a-second-factor) (#668).
- Two entities of accounts with one entity of second factors, also through two repositories, are refused at declaration (`UseCaseUnavailable`, and `invalid_generic_option` in `afora.json`). Give them an entity each.
- A password reset is compared with every use case that gives refresh tokens to the entity, those with the same name too, and all must have its `token.versionFrom`. A declaration that was refused no longer counts for the ones after it.
- `totpStart` without a code, when it needs one, is refused as before and no longer counts as a try.
- [Deleting an account](docs/auth.md#deleting-an-account) says what to delete with it.

### Running in a container (#680)

- `healthCheckOf` and `readinessCheckOf`, and `"generic": "health"` and `"ready"` in `afora.json`: `GET /health` says the process is up; `GET /ready` asks each provider of the application, with a time limit, and answers 503 with the names of those that did not answer, never an error, an address or a credential. Both are public by default. See [Health and readiness](docs/std-use-cases.md#health-and-readiness).
- `IRepositoryProvider` has an optional `ping()`, which `drizzleProvider` and `dynamoDbProvider` implement. `describe()` gives `probe` for a use case made by one of the two.
- The templates of `create-afora` have a `Dockerfile` (and `Dockerfile.node` for `memory` and `dynamodb`), a `.dockerignore`, `/health` and `/ready`, and end the open requests and stop the application on SIGTERM. `drizzle` has `bun run db:migrate`. See [Run in a container](docs/recipes/container.md).
- `afora env` lists the environment variables a spec declares, never their values.

## 27.2.0-beta.4 — 2026-12-22

The fourth beta of 27.2. Every use case of an application can be a list of steps in one `afora.json`: steps call services, go on after an error, count, change part of an entity and answer with a view, and [`examples/rental`](examples/rental/README.md) is a whole application made that way. Two features come ready to declare: API keys, for the programs that call your API, and teams, with members, roles and invitations by email. A use case can also limit how often it is called, and a transaction can hold a row until it ends. API keys, teams, limits, views, `include` and most of the new steps are experimental. It is a beta, to try out, and may still break from one beta to the next ([Channels](VERSIONING.md#channels)). What behaves differently comes first: some specs and declarations that were accepted are now refused, and some generated code changes.

### What behaves differently from beta 3

- **A use case written by hand that differs from its spec is refused when the application is declared.** For each use case whose `implementation` is an `import`, the generated `application.ts` compares the class with the spec: `route`, `access`, `input`, `response`, `context`, `errors`, `idempotent` and `limits`, and the options of its properties. A difference throws `InvalidApplicationDeclaration`, naming the use case and the keys; before, the class was served as it was and nothing said so. A class that extends its `<Name>Base` and overrides none of them passes. Any other passes when it means the same. The generated `application.ts` of these specs changes: run `afora-codegen generate` again. The code of every other spec stays as it was (#603). See [A class is checked against its spec](docs/afora-json.md#a-class-is-checked-against-its-spec).
- **`null` clears an optional key in the standard `update`.** `PATCH { "bio": null }` was a 400 and now stores the entity without `bio`; a key left out keeps its value, and `null` for a required key is still a 400 with an issue at that key, unless it is a `json`, which holds any JSON value. An optional key of type `json` that stored the `null` is now cleared by it. `before` and `after` see the `null` in the input, so the type of an optional key there gains `| null`: code that reads one may need a check. `resourceOf` does the same (#418).
- **OpenAPI, the contracts and the generated clients type those keys with `null`,** in the input of `update` only. The field of a contract has `clearable: true`, which an older `@afora/codegen` does not read: update it with the server (#418).
- **A transaction of `@afora/drizzle` takes its connection at its first query,** no longer before the use case runs, on every asynchronous driver. A command with `transaction: true` that validates or calls a service first holds no connection meanwhile, and one that runs no query sends no `BEGIN`. The connection is still held from the first query to the end. A database that cannot be reached is now an error at the first query, and none for a call without one. `drizzleProvider({ transactions: "eager" })` keeps the behavior of before (#604).
- **A nested transaction of `@afora/drizzle` that nobody waited for rolls back,** and rejects with "The transaction has ended", when the transaction around it ends. Wait for every nested transaction (#604).
- **Transactions of `@afora/drizzle` no longer share what they undo.** While a nested transaction is open (a `try` step, an attempt of `retry`), the other operations of the transaction around it wait until it ends, and on synchronous SQLite a transaction waits for the operations running outside of it. What the work of the nested one asks of the scope around it runs in the nested one. `providerContract` checks both, so a provider of yours that does not wait fails its new cases.
- **A transaction that Postgres aborted always rejects,** also when the work caught the error of the failed statement and the driver (`pg`) does not report it at the commit. Put what may fail in a `try` step to go on after it.
- **`now` is a reserved name in steps.** A step that binds it, with `as: "now"` or `item: "now"`, is refused when the use case is declared and by `validateSpec`, with `invalid_step_name`: `$now` is the time of the call. Bind another name (#609).
- **`{ expr: { ... } }` is a computed value in steps.** An object whose only key is `expr`, and which holds an object there, was a mapping. Data of that shape goes in `{ literal: ... }`. With other keys, or when `expr` holds a reference, a list or a `literal`, it is still a mapping (#609).
- **`findById` and `findBy<Key>` have a second parameter,** so TypeScript refuses `ids.map(users.findById)`: write `ids.map((id) => users.findById(id))`. At run time the index is ignored, as before (#606).
- **A deadlock on Postgres is a `RepositoryDeadlock`,** where it was an `UnexpectedError`: `catch` and `retry` of a step name it. One that named `UnexpectedError` for it names the new exception instead (#606).
- **A `switch` over the operations of a provider has one more case.** `ProviderOperation`, which `wrapProvider` gives its interceptor, gains `"patch"`. Only a wrapped provider that has `patch` is called with it (#608).
- **`strictSteps` refuses a `run` whose function has a parameter after the `args` that cannot take `{ context, dependencies }`,** which it gets there: with one arg, the `loud` of `(title: string, loud = false) => ...` was that object, and nothing said so. The type check of such a step, of the code generated from an `afora.json` too, now fails. Give the arg or wrap the function. What the function receives does not change (#610).
- **`check`, `generate` and the MCP server refuse an `afora.json` whose steps do not fit their types.** A path the result of a step lacks is `unknown_key`, a value of another type, or one that may be missing, is `type_mismatch`, and a `change` of a key that is not in the `change` list of its entity is `invalid_change_key`. The generated code of such a spec already failed its type check, or, for that `change` and for a list or an object in the place of another value, it compiled and the step failed on every call: a spec whose steps work does not change. The input and the response of a `call` to a standard use case, and the result of an `invoke`, are not read by `check`: the type check of the generated code tells what is wrong there (#295).
- **The `path` of an issue about a reference in a step is that of the reference:** `steps.0.args.1` or `steps.2.return.user`, where it ended at `args` or `return` (#295).
- **`ctx.<property>(options)` goes through the property's own `with`,** so what a property takes beyond the common options applies there too: `ctx.url({ protocols })` was ignored before. In TypeScript, write `ctx.url.with({ hosts: "public" })`, since the type of the call does not list the options of `Url` (#275).

### Steps

- `run` takes `returns`, the field of what its function gives: `{ run: "price", fn, args: ["$input.items"], params, returns: Price, as: "price" }`. The result is parsed by it, and one that does not match is `InvalidUseCaseStep` with `code: "invalid_result"`. In an `afora.json` it is `"returns": "Address[]"` or `{ "fields": {...} }`, and `check` knows what the steps after may read of it. Without it a `run` is as before. See [The types of the steps](docs/afora-json.md#the-types-of-the-steps) (#295).
- A `find` step takes `include`, by repository dependency: `{ find: "projects.findById", args: ["$input.id"], include: { languages: { limit: 20 }, versions: { count: true } }, as: "project" }`, then `$project.entity.name` and `$project.languages`. Experimental. See [Children with a find](docs/use-cases.md#children-with-a-find) (#355).
- `$now` is the time of the call: one ISO text in UTC for all its steps, those of an `each` included, from the clock of the application or of `withRuntime`. Experimental. See [Computed values](docs/use-cases.md#computed-values) (#609).
- A value of a step takes an expression inside `expr`: `{ change: "$task", key: "status", value: { expr: { coalesce: ["$input.status", "in_review"] } } }`. `strictSteps` types what it gives. Experimental (#609).
- The operator `concat` joins texts and numbers, and gives `undefined` when an operand is anything else, so an id is never made with a missing part. Experimental (#609).
- The step `increment` adds to number keys of a stored entity in one atomic write: `{ increment: "counters", id: "$counterId", by: { used: 1 }, create: { metric: "$input.metric" }, as: "counter" }`. Concurrent calls lose nothing, `create` makes the entity when the id holds none, and `as` binds it as stored. Experimental. See [Counters](docs/use-cases.md#counters) (#605).
- `try` holds a list of steps, and its `catch` the steps that follow an error: `{ try: [...], catch: [{ on: ["AddressRefused"], when, as: "error", steps: [...] }] }`. The first entry that is for the error runs, by its name, by a condition or by both, and any other error passes through. In a transaction, what the failed list wrote is undone with its events and its jobs before the `catch` runs, also after an earlier write, and the entities it changed are put back as they were, `version` and deletion included; without one, it all stays. The attempts of a `retry` in a transaction put the entities back too. `as` gives the name of the error and not its message. Its span has the name in `afora.step.handled`. Experimental. See [Steps after an error](docs/use-cases.md#steps-after-an-error) (#607).
- `service` calls a method of a service from the steps: `{ service: "search.index", args: ["$saved"], as: "indexed" }`. It is the call of a hand-written `execute`: the same scope, overrides and span, and `catch` and `retry` apply. `strictSteps` types the method, its `args` and its result. In an `afora.json` the dependency on the service is derived, and `check` reports an unknown method and a wrong number of `args` for a service whose catalog entry states its `methods`, as those of `@afora/mail`, `@afora/storage` and `@afora/payments` do. A transaction does not cover the call. Experimental. See [A call to a service](docs/use-cases.md#a-call-to-a-service) (#356).

### Repositories

- A read takes `include`, which loads with each entity the children of a repository whose `parents` name the one read, or their number: `Projects.findById(id, { include: { languages: { repository: Languages, limit: 20 }, versions: { repository: Versions, count: true } } })` gives `{ entity, languages, versions }`. Each include is one query, whatever the number of parents, and `limit` is per parent. Experimental. See [Include](docs/repositories.md#include) (#355).
- `ProviderQuery` has `group`, and `ProviderCapabilities` has `groups`: a provider that sets it reads the children of many parents in one query. The in-memory provider and `@afora/drizzle` do. `providerContract` has the cases (#355).
- `increment` refuses, before the write, a delta that the key could never hold: a fraction for an integer, or a number that is not a multiple of an integer `multipleOf`. It was stored, and the row could no longer be read. The error is `InvalidRepositoryIncrement`, answered with 400 (#605).

### Views

- `viewOf(Source, fields)` declares what a response shows of an entity, a record or a blueprint: each field is a path (`"$.author.name"`), another view of a value or of each item of a list, or what a function gives. The view is a blueprint, so the contract, OpenAPI and the client have its type; `present` makes it, and so does `{ return: { view: PostView, of: "$posts" } }` in steps, checked by `strictSteps`. Sensitive keys stay masked. Its source may be what a read with `include` gives. Experimental. See [A view as the response](docs/use-cases.md#a-view-as-the-response) (#354).
- `views` in `afora.json` declares the same, and `check` reports a path the source lacks with its place in the view. See [Views](docs/afora-json.md#views) (#354).
- `recordJsonOf` takes any value for a sensitive key that may hold an object or a list in one property, such as `ctx.json`, whose mask keeps its shape. It was described as text, so the JSON of such a record was refused by its own blueprint (#354).

### Changing part of an entity

- **`patch`, a repository action,** stores some keys in one atomic write that does not read the entity: `ApiKeys.patch(id, { lastUsedAt })`, or `Jobs.patch(id, { status: "running" }, { where: { status: "queued" } })`, which gives the entity to one of many concurrent calls and `undefined` to the others. It takes change keys, each checked by its property, bumps the version and `updatedAt`, raises `onUpdate` once when an entity matched, and never writes a row that is deleted, expired or of another tenant. An entity that checks or does something on a change is refused when the repository is declared. The provider advertises `capabilities.patch`: memory, Drizzle and DynamoDB do, and `providerContract` has its cases (#608). See [Repositories](docs/repositories.md#repositories).
- The step `patch`, experimental: `{ patch: "keys", id: "$context.keyId", set: { lastUsedAt: "$now" }, where: { status: "queued" }, as: "patched" }`, in TypeScript and in `afora.json` (#608).
- A `change` step takes several keys from one object: `{ change: "$project", from: "$input", keys: ["name", "tagline"], clear: "empty", trim: true, as: "changed" }`. A key left out keeps its value. `clear: "null"` or `"empty"` clears an optional key, in the form with `key` and `value` too, and is refused when it reaches only required keys. An input that empties a required key is a 400 at that key. It runs on the interpreter and on the step engine, `strictSteps` checks the keys, and `afora.json` validates it, generates it and extracts it back. The standard `update` clears a key with `null` alone, and has no such option: for a form that sends an emptied field as `""`, write the update in steps with `clear: "empty"` (#357).
- `clearableOf(field)` is an optional field of an input that takes `null` too, `{ "type": "text", "clearable": true }` in `afora.json`. A record or an entity refuses it (#418).

### A row held until the transaction ends

- `findById` and `findBy<Key>` take `{ lock: true }`, and so does a `find` step: the row is held until the transaction of the command ends, and other calls that lock it wait. A use case that counts and then writes keeps a limit on Postgres by locking the row the limit belongs to, with no unique key and no code. `@afora/drizzle` reads `FOR UPDATE` on Postgres; in memory and on synchronous SQLite, where transactions run one at a time, it is the plain read. It needs `transaction: true`, and a provider with the new `capabilities.locks`: DynamoDB, asynchronous SQLite drivers and drivers that run no transaction refuse it. See [Lock a row](docs/repositories.md#lock-a-row) (#606).
- `afora.json` takes `"lock": true` on a `find` step. The new issues are `invalid_lock` and `lock_without_transaction`, a derived command that holds a lock gets `"transaction": true`, and `read_then_write_without_transaction` names the lock (#606).
- An override of `findBy<Key>` that leaves the options out no longer goes unnoticed: a lock it dropped throws `InvalidRepositoryQuery`. The example of an override in the documentation reads through `this`, which has the transaction of the call (#606).
- `providerContract` checks, over a provider with `capabilities.locks`, that concurrent transactions which lock one row keep a limit (#606).

### Records and entities

- **`derive`, an option of `recordOf` and `entityOf`, fills a key when a new value leaves it out.** `{ derive: { slug: "title" } }` copies another key, or a path inside an object, and the copy goes through its own field. A function of the other keys works too, in TypeScript. The key becomes optional in the types of the input, in the standard `create` and `register`, in OpenAPI and in the generated client. What a repository reads is never derived. The copies are part of `afora.json` and of `describe()`. See [Derived keys](docs/records.md#derived-keys) (#416).
- A key that an entity derives from what the input gives counts as taken from the input: `register` and `create` refuse it when a token or a proven email is read from it, with `omit` too, and `validateSpec` says so. A key set by `values`, `computed` or `owner` is never derived (SEC-82). See [Derived keys](docs/records.md#derived-keys).
- `toOpenAPI(field, { input: true })` gives the schema of what is given: a derived key is not `required` (#416).

### Limits

- **`login` and `emailLinkStart` limit attempts,** experimental, with `attempts: { max, window, by }`: by email, by a context key that holds the address of the caller, or both. Past `max` in the window the answer is a 429 with `Retry-After`, the new exception `UseCaseLimitReached`, the same whether the email has an account or not, and without checking the password. Attempts made at the same time cannot pass `max`, and a sign-in that succeeds starts the count of its email again. A limit by email alone lets someone lock out another person: [Limiting attempts](docs/auth.md#limiting-attempts) says how to choose (#272, part of #560).
- **A use case says how many times it may be called,** experimental, with `limits: [{ max, per, window }]` beside `access`: per the subject, a claim, a key of the context, a key of the input, or several of them together. Every output checks them after the `access` and before the use case runs, with the same 429. A key that may have no value is refused at declaration, so that callers never share a count silently. See [Limiting calls](docs/auth.md#limiting-calls) (#276).
- **The counts live behind `LimitCounter`,** experimental: in the memory of each application by default (`memoryCounter`), or where `configure({ counter })`, the `runtime` of an application or `withRuntime` says, for instances that share a store. `limitCounterContract` checks one. When the counter fails, the attempt is refused. The keys carry the name of the application, so applications of different names that share a counter count apart (#272).
- **A 429 of afora has `code` and `retryAfter` in its problem,** in HTTP, MCP tools and WebSocket. The OpenAPI document lists the answer and its header, and `clientOf` gives both in the `details` of the exception (#272).
- `UseCaseLimitReached` is a new export of `@afora/core`, so a declaration of an `afora.json` or of a contract can no longer have that name (#272).

### Teams

- **`teamOf` declares who is in a tenant, and with which role,** experimental: the repositories, the scopes of each role, the one that owns and the scope that manages. `teamCreate` makes a tenant and its first owner, `teamRole` gives a member another role, and `teamRemove` removes one or lets the caller leave. See [Teams](docs/teams.md) (#643).
- A team always has an owner (`TeamNeedsOwner`, a 409), also when two leave at once, and nobody gives, changes or takes a role with a scope they lack. The role of the caller is read from the store in each call, while the row of the tenant is held, so the command needs `transaction: true` and a provider with `capabilities.locks`: `@afora/dynamodb` has none. On Postgres this holds at `read committed`, the default, and not at `repeatable read` or above. See [What holds when calls run at once](docs/teams.md#what-holds-when-calls-run-at-once).
- The record plugin `teamMember` gives an entity the keys of a member, which cannot be in its `change` list.
- **`auth.team: { repository }`** of the HTTP sinks gives a caller the scopes of their role in the tenant of the call, read from the members on each request, so a role taken away stops at the next one. Without a member there is no scope in the tenant, whatever the token says (#643).
- `auth.team` finds its repository also in a sink with no `auth.check` nor `auth.apiKey` (#643).
- `keys` of `teamOf`, and the option `team` of `apiKeyCreate`: `teamRemove` revokes the API keys the member made in the team, and `teamRole` those with a scope the new role lacks (#643).
- **Invitations,** with the settings `invitations` and `verified` of `teamOf` and the record plugin `teamInvitation`: `teamInvite` invites an email with a role, `teamInviteSend` sends the link in a job, `teamInvitations` lists those of the caller, and `teamJoin` accepts one, once, by its link or by a proven email. An invitation is refused while who sent it could not send it now, and ends when `teamRemove` removes them. See [Inviting](docs/teams.md#inviting) (#643).
- The `subject` and `text` of `teamInviteSend` may say the role, and keys of the team and of who invites: `{role}`, `{team.<key>}` and `{inviter.<key>}`. A value is one line and never becomes a link; a key that holds a URL is refused (#643).
- `auth.team` also reads the team of the call: one that was deleted gives nobody a scope. An `apiKeyCreate` with `team` refuses an account that is gone (#643).
- **A team keeps apart what rows left behind could join** (#643). `teamCreate` refuses an id that still has members, invitations or keys; an id is told by its case; `restore` is refused over an API key, and a deleted key no longer stops `teamRemove` and `teamRole`; `teamInvitations` gives pages (`limit`, `after` and `next`), so its repository of invitations needs `findCursor`, and leaves out deleted teams; a standard use case over an entity that holds a member or an invitation needs a relation scoped by its team; and `app.migrate` moves renamed members, invitations and API keys only with `destructive: true`.
- An `afora.json` declares them in `teams`, and `app.describe()` gives the teams its use cases name (#643).

### API keys

- **`apiKeyCreate` and `apiKeyRevoke`** are standard use cases, experimental, over an entity with the record plugin `apiKey`. The first answers `{ item, key }` once and stores a digest: a caller gives a key only scopes they hold, in the tenant of the call when the repository has a `scope`. `prefix`, `scopes` and `maxLife` are its options. See [API keys](docs/auth.md#api-keys) (#642).
- **`auth.apiKey: { repository, header?, tenant? }`** of the HTTP sinks takes those keys, alone or beside `auth.jwt`, which is now optional in `auth`. The caller is `apiKey:<Entity>:<id>`, with the scopes of the key, in its tenant when it has one. A key that is unknown, revoked or expired is a 401 on the next request. Code that reads `options.auth.jwt` of `HttpOptions` may need a check (#642).
- A key stops when its entity is deleted, whichever repository reads it (SEC-84), and when its row changes tenant (SEC-88). The keys of two entities are two callers, whatever their ids (SEC-85).
- Only `apiKeyCreate` makes an entity with the plugin `apiKey` (SEC-86), and no class of one lists the keys of the plugin in `change` (SEC-88). `auth.apiKey` refuses a `tenant` that is in `change`.
- `apiKeyRevoke` holds the row of a key that other calls write, in a command with `transaction: true` over a provider with locks, and tries more times elsewhere (SEC-87).
- A key still works after its entity (`previousNames`) or the key of its tenant (`renamedFrom`) is renamed (#642).
- `apiKeysOf({ repository, tenant? })` reads the keys in the other sinks, with `verify` and `authenticator`, as `jwtOf` has (#642).

### Also new

- A new example, [`examples/rental`](examples/rental/README.md): an equipment rental shop declared in one `afora.json`, whose use cases are all steps (#364).
- A new example, [`examples/team`](examples/team/README.md): a shared workspace of documents with roles of its own, invitations and API keys, declared in one `afora.json` (#642, #643).
- `checkedUseCase` in `@afora/core/experimental`: the comparison that generated code calls (#603).
- **A note for an access that may lack an owner.** `owner_not_declared` names a standard use case, or one of steps, that any authenticated caller can use on an entity with an owner, when nothing in the spec compares the two. `afora_project`, `afora_spec_validate`, the receipt and the command line give it; the spec stays valid. The `owner` option of a standard use case, a step that compares the owner with the caller, or `scopes` in the `access` silences it. In steps it reads `findById` and the writes by an id of the input (`increment`, `patch`, `delete` and `restore`), not a `findBy<Key>` nor a `findMany` (#271).
- `Url.with({ hosts: "public" })`, for a URL the server fetches: `localhost`, names with no dot or under `.local`, `.localdomain`, `.internal`, `.home.arpa` and `.service.arpa`, and loopback, link-local, private and reserved addresses, however written, are rejected with the new issue code `private_host`. It reads the text and does not resolve names. In `afora.json`, the `with` of `url` takes `hosts`, and `protocols` too (#275).

### Fixed

- The tools of the MCP server that write write nothing for a call that the client cancelled, or gave up on, while it waited for its turn. The type check of `afora_generate` and the run of `afora_probe` no longer hold the calls after them, and a `dryRun` does not wait. A type check of files that changed meanwhile keeps its diagnostics and says so in a `note`.
- A type check, an import of the application or a probe of the MCP server that times out ends then, also when a process it started is still running.
- `init` replaces the block of a file that names a marker within a line, in your own text: a marker counts when it is alone on its line. A block with another marker inside it is refused.
- `@afora/payments`: `stripe` takes a secret key with white space at its end, such as the line break of the file it was read from, and `apiPix` an access token of that kind, as `fetch` and 27.1 do. A line break inside is still refused, and the error does not hold the secret (SEC-75).
- `init` writes a file in place where its directory takes no new file, or where it cannot be renamed over, and the file it writes beside one that is there never has a more open mode.
- `@afora/drizzle` on Postgres: an id, a `where` value or a cursor beyond the range of its integer column, 64-bit ones included, is compared as a number no row holds: it finds none, in reads and as the id of `update`, `delete`, `increment` and `patch`. The query failed, with a 500. A value being written is still refused by the database.
- `app.migrate({ mode: "apply" })` rewrites a row only while it is still the row it read: one written in between is read again and brought up, and one deleted for good is skipped instead of ending the run. On a provider without row locks (libsql, a driver that runs no transaction, a provider of yours) this holds for `versioned` entities only, but for the first `increment` of a row stored without a version: see [While the application writes](docs/schema-evolution.md#while-the-application-writes).
- `@afora/drizzle` on SQLite: a `numeric` column with `mode: "bigint"` is read with all its digits, `app.migrate` works on `sqlite-proxy`, and a query over a table that lacks a column says to add it first. An `increment` with `create` on an entity that expires works with a `casing`.
- The guides say which lock `app.migrate` takes: that of the version in production, not the one just written ([From commit to production](docs/schema-evolution.md#from-commit-to-production)).
- `check` refuses, with `invalid_args`, an option other than `lock` in the `args` of a `find` by `findById` or `findBy<Key>`, such as `withDeleted`: the repository refused it on every call. Read a deleted row with `findMany` and a `where`.
- A `return` in `afora.json` that holds `{ "literal": { "view", "of" } }` is generated as the data it is, not as the view (#354).
- The views of a spec are checked in bounded time. One that gives more than 10,000 fields, with those of the records and blueprints in it, or more than 64 levels, is `invalid_view` at its field, and so is the first that takes the views the spec declares past 100,000 fields in all. An enum, the types of a file and the currencies of an amount count one field more for each 100 values. Give the paths of what it shows, or a nested view (SEC-104).
- A key a standard use case sets is never derived, also when the constructor of the entity builds another record that derives keys, and that record derives its own (SEC-99).
- An entity whose constructor or class field builds a record with `derive` is read back from its repository. The read failed, or left an optional derived key absent (#416).
- The options given to a clearable property with `.with` apply, and it stays clearable. TypeScript does not offer it: write `clearableOf(ctx.text.with({ max: 5 }))` (SEC-98).
- A view over a blueprint with a clearable object, list, record or variant takes the `null` it presents (#418).
- `sliceOf` keeps a clearable object, list or record clearable when it takes some of its keys (#418).
- **Under `strictSteps`, the id of another entity is taken where a step looks up or parses a text or a number.** `{ find: "teams.findById", args: ["$invite.teamId"] }` did not compile, since an `OwnerId` is `string | number`; it runs, and an id of another strategy finds nothing. The same holds for any reference of the type `string | number`. The `args` of `run`, `invoke` and `service` must fit as before (#610).
- `check` lets a `create` or a `build` leave out what the plugins `teamMember` and `teamInvitation` derive (`membership`, `invitation`), and refuses the id of another entity where TypeScript does: for a boolean, an enum, an entity, or inside an object given whole (#610).
- `guarantees` of the MCP server tells more of what a change to a spec loses: an entity a use case, an operation, a team, a job or the `relations` of a repository reached only by a `scope`, a call or an operation that runs a use case asking less of its caller (SEC-101); a check of a key set by a stored `build`, by a use case that is called, or picked by a condition (SEC-102); a 409 or a refusal that a `try` takes away (SEC-103); and one of two rows held with `lock`. The note `owner_not_declared` follows a `build` and a call too, and both read a spec whose use cases call each other many times in little time.
- An entity with the record plugin `emailLink` cannot list `email` in `change` (`InvalidRecordDeclaration`) (#560).
- `app.migrate({ mode: "apply" })` refuses, before any write, to move the rows of an entity of the application to another that lists its name in `previousNames`, when both have a repository on the same provider (`InvalidSchemaMigration`), and `check` says so in its `notes`. `specWarnings` tells it with the new warning `previous_name_in_use`, and the spec stays valid. In a rename, remove the old entity from the application, migrate, then remove the name; if they are two entities, remove the name from `previousNames` (#642).
- `app.start()` called while `app.stop()` is under way no longer waits for the `close` of the last provider, which may never end or may await that start: it waits for the deliveries under way, then makes a new provider when it is made on start (`providerFrom`). One given as an object is closed by the stop under way: await `app.stop()` before the start. `app.stop()` closes every provider, also when the `close` of one fails, and then throws that failure (#484).
- The `generation` of the record plugin `session` is sensitive: the standard `update` over the sessions no longer takes it as input, and responses mask it. An `update` over an entity with no other change key, and a `list` whose `where` names it, are refused when they are declared. In TypeScript, `generation` is among the sensitive keys of `SessionRecord` (SEC-109).
- Over HTTP, an operation with an `access` asks who calls before it reads the body, and answers 401 to a caller nobody knows: a body that was not valid JSON, or not a valid form, was a 400, 413 or 415. Scopes, the tenant and the owner are still checked after the body is read. Four cases read the body first: Fastify, whose own 413, 415 and 400 still come before; Elysia, for a body that is not `multipart/form-data`; a route of `webhooks`, whose signature covers the bytes; and an operation whose `invoke` a transform wraps or replaces (SEC-108).
- `login`, `refresh`, `emailLinkSend` and `emailLinkFinish` count an account that was softly deleted as absent, also when the repository they are given does not declare `deletion: "soft"`; `emailLinkFinish` makes no other account for its email (SEC-107).
- `teamRole` gives a member the new role while other calls write the same member: it holds the row when the repository of the members has `findById`, and tries more times when it does not (SEC-100).
- The OpenAPI document lists the 403 of an operation whose `limits` count per a key of the input or of the context, for public operations too: a blank value is refused with it (#276).
- `@afora/drizzle`: a repository with a `scope` over a key of any id, such as the `ownerId` of `ownable`, found no row of its tenant, since that key is stored as JSON. It now reads and writes them (#643).
- A property refined with `.with` no longer keeps an inherited demo value the new constraints reject: `Integer.with({ min: 1 }).demo()` gives `1`. The demo is the first example the property accepts or the closest valid number or text; a `default` is kept as given, and when no value is found the error asks for one (#381).
- Under `strictSteps`, `{ and: [{ exists: "$found" }, { eq: [...] }] }` says that `$found` is there, as an `and` of only `exists` did. So do `ensure: "exists"` for a path (`"$input.nick"`), an `exists` of an item of a list (`"$found.0"`) and a `cases` whose `absent` returns, for the steps after (#295).
- A standard use case keeps on its input what the entity declares `sensitive`: a job, a schedule, `limits` and `idempotent` refuse such a key as they do in a use case written by hand, and the password or the token that `login`, `changePassword`, `refresh` and `logout` take. The keys an input has of its own, as the `limit` of `list` or the `email` of `teamInvite`, are not the entity's. An `idempotent` `create` that takes a sensitive key now throws `InvalidUseCaseDeclaration` (SEC-96).
- A view masks what its source declares sensitive, and gives none of it to a function, also when the record that declares it comes after the view, and when its source is or holds another view. What `join` or `sliceOf` makes from a view keeps the fields the view had at that moment. An output checks the keys of `limits` again, for the same reason (SEC-97).
- The same classes count as one entity in what else a use case remembers of it: `register` and `create` refuse the key that `verified` of an email link names; the tenant that the API keys of an entity belong to is asked for; two classes that extend the same one cannot be the members, or the invitations, of two teams; and `logout` with `sessions` ends a session that a `login` over another of them opened, where it threw `UseCaseUnavailable` (SEC-110).
- The standard `list` takes a `limit` of 0 again, for an empty page with its `total`. The steps `@afora/codegen` writes for a list from an HTTP contract take it too.

## 27.2.0-beta.3 — 2026-12-22

The third beta of 27.2. Steps can decide: a condition made of several, a step that runs only when it holds, a list of steps chosen by a value or run per item, an error caught or tried again. An entity can number its rows inside a parent, `@afora/drizzle` creates the tables of a new database, `@afora/payments` starts subscriptions on a page of the gateway and follows them, a person can sign in with a link sent by email, and a request is one trace. An agent changes an `afora.json` with a patch, and is told which guarantees the change loses. The steps that decide, the email link, code mode, the trace across a queue, `recentTracer` and the Stripe adapter are experimental. It is a beta, to try out, and may still break from one beta to the next ([Channels](VERSIONING.md#channels)). What behaves differently comes first: most of it is in `@afora/payments`, and a few specs that were valid are now refused.

### What behaves differently from beta 2

- **The `default` of an enum fills the key in `create` and `register`.** In the input of these two standard use cases, a key whose enum declares a `default` is now optional: the entity gets the default when the input leaves it out, and a call that was a `400` succeeds. An optional enum gets its `default` too, where the key stayed absent. `before` and `after` see the input with the default in it, and the input types, OpenAPI, the contracts and the generated clients say the same. Nothing changes for the constructor of the entity, `update`, an enum without a `default`, a key the `path` of the `route` takes as a parameter, and the `default` of any other property or of `.with()`, which is the demo value (#554). See [What follows the properties](docs/std-use-cases.md#the-use-cases).
- **A job does not take its context from a key that is now optional.** One that runs a standard `create` or `register`, and whose `context` takes `"$input.<key>"` from such a key, is refused when the application is declared: the context needs a key that is always there (#554).
- **`afora.json` no longer takes a `default` for a given value** in the `context` of a job, and in the input of a schedule or of an `enqueue` step whose use case is written in the spec. Such a required key is `missing_job_context`, `missing_schedule_input` or `invalid_step` when nothing gives it, as the call would fail without it (#554).
- **A standard `refresh` whose `token` has no `refresh` is refused when the spec is validated,** with `invalid_generic_option` at `useCases.<Name>.options.token`. Before, only the type check of the generated code told it (#553).
- **The standard `list` refuses a `limit` and an `offset` under 0 as invalid input.** The answer is a 400, where it was a 500, and OpenAPI gives the `minimum` of both.
- **With a `trace`, some spans have another parent.** The span of a command that an output runs is a child of the span of the output, and a repository call made by a step is a child of the step. The use case of a job and the command of a subscription are children of the span of their delivery, where each started a trace of its own. The spans that existed keep their names and attributes. A use case gets each service as a view that starts the spans and calls the real one (#490).
- **The ids of a use case have bounds.** `useCaseIdsOf` of `@afora/codegen`, and the `ids` of `afora_project`, read at most 1,000 paths and 20,000 fields and variants per side, and 64 types one inside another. An answer that reached one has `truncated: true` (#525).
- **The subprocesses of the MCP server do not install packages.** Bun no longer installs one that is missing: it is an error (#468).
- **`migrate` of `@afora/drizzle` refuses a table that lacks a column its plan does not add,** as when an entity changed and no `lock` is given. It answered that the table was up to date. On SQLite, reading such a table is an error too, where the name of the column came back as its value.
- **A destructive removal in `@afora/drizzle` drops only a column named exactly as its key.** Any other is kept, and the `notes` of the report ask for its name.
- **`@afora/payments`: a `switch` over the events or the status of a subscription has more cases.** `PaymentEvent` gains `subscription.started`, `subscription.updated` and `subscription.payment_failed`, `Subscription["status"]` gains `"past_due"`, and `PaymentCapability` gains `"findSubscription"`, `"subscriptionCheckout"` and `"customerPortal"`. A `switch` that is exhaustive today stops type checking until it handles them. The Stripe adapter gives `past_due` where it gave `incomplete` for a subscription that is `past_due` or `unpaid` at Stripe, and gives events for webhooks it answered with none (#557, #558, #559).
- **`PaymentGateway` of `@afora/payments` has the members `findSubscription`, `subscriptionCheckout` and `customerPortal`.** An object written by hand as a `PaymentGateway` stops type checking until it has them. Gateways made by `paymentGatewayOf` and `paymentRouterOf` are not affected (#557, #558, #559).
- **`verifyWebhook` of the Stripe adapter leaves out events that are not of the application's own sales.** An event of the other mode than the secret key gives none, for payments, refunds and subscriptions. An event of a connected account gives none either, unless the adapter is made with the new option `connectedAccounts: true`: each of its events then has `account`, a new optional key of every `PaymentEvent`. An application that receives the events of connected accounts must add the option, and tell those events apart by `account`, since their `reference` was chosen by that account (SEC-74). See [Webhooks](docs/payments.md#webhooks).
- **`stripe` and `apiPix` refuse a secret that a header does not take,** with `InvalidPaymentDeclaration`, when they are made, and the error does not hold the secret (SEC-75). A line break at the end of the key of `stripe` was refused too until 27.2.0-beta.4.
- **A `card` charge refuses a `returnUrl` or a `cancelUrl` that hides where it goes,** with `InvalidPaymentRequest` before any call: one with a username or password, a backslash or a control character, `http:` or `https:` without the two slashes, and `javascript:` and `data:`. Other web addresses and the scheme of an app are taken as before. `subscriptionCheckout` and `customerPortal` take only `https:`, and `http:` for `localhost`, `127.0.0.1` and `[::1]` (#557, #558).
- **A Stripe subscription that is `incomplete_expired` is `cancelled`,** no longer `incomplete`: it is final (#559).
- **`subscribe` and `cancel` give more keys:** `currentPeriodEnd`, `cancelAtPeriodEnd` and `reference`, when the gateway has them. A use case that returns the subscription as it is, with a response blueprint of exactly `id`, `plan`, `customer` and `status`, is refused: pick the keys, or declare the new ones (#559).
- **`verifyWebhook` of the Stripe adapter makes a call for a failed invoice of a subscription.** It reads the subscription from Stripe, for 10 seconds at most, and throws `PaymentGatewayFailed` when it cannot, so that Stripe sends the webhook again. Every other event is still read with no call (#559).

### Steps that decide

All of it is experimental. Each form runs on the interpreter and on the step engine, and is validated, generated and extracted back in `afora.json`. `strictSteps` types the operands of an expression, `when`, `cases`, and the item and the list of `each`.

- `ensure` takes an expression in place of a kind: `{ ensure: { and: [{ eq: ["$entry.status", "published"] }, { not: "$canPublish" }] }, error }` (#358). It is a JSON tree with the operators `eq`, `ne`, `lt`, `lte`, `gt`, `gte`, `in`, `and`, `or`, `not`, `exists` and `coalesce`. It never throws over data, a missing path is `undefined`, and its depth and size are bounded. An invalid one, or a reference to what is not in scope, is refused at declaration with a JSON Pointer in `details.pointer`, and is the new issue code `invalid_expression` in `afora.json`. The types are `StepExpression`, `StepExpressionOperator` and `StepOperand`, in `@afora/core/experimental`. The values of the other steps take no expression. See [Expressions](docs/use-cases.md#expressions).
- Any step takes `when`, an expression: the step runs only if it is `true`, and a skipped one binds its `as` to `undefined` (#359). `{ when, return }` ends the use case early: the response is validated and the transaction is committed.
- `cases` runs one of its lists of steps, chosen by a value: `{ cases: "$existing", present: [...], absent: [...] }` or `{ cases: "$order.status", of: { paid: [...] }, default: [...] }` (#359). A name bound in a list is in scope after it only when every list that does not return binds it. An `InvalidUseCaseStep` inside a list has the `index` of the outer step, and where it is in `details.pointer`. `describe()` lists both forms. See [Conditions and cases](docs/use-cases.md#conditions-and-cases).
- `each` runs steps once per item of a list, in order and one at a time: `{ each: "$others", item: "other", steps: [...], collect: "$saved", limit: 100, as: "unset" }` (#360). `collect` and `as` give the list of what each run made, `limit` refuses a longer list before anything runs, and an error stops it with the index of the item in its `trace`. There is no concurrency. See [A step per item](docs/use-cases.md#a-step-per-item).
- A step that calls something takes `catch` and `retry` (#361). `{ run, fn, catch: { GitHubDirectoryError: GitHubUnavailable } }` throws a declared exception with the original as its `cause`. `retry: { times: 4, delay: 50, when: ["RepositoryUniqueViolation"] }` runs the step again for the exceptions it names, up to 10 times and 10 seconds apart. A failed attempt binds no name and leaves no event. In a transaction each attempt has a savepoint, and a `retry` after a write is refused (`retry_unavailable`; `retry_after_write` when an `afora.json` is validated). See [Errors and retries](docs/use-cases.md#errors-and-retries).
- The meaning of each operator is written as test vectors in JSON, in `tests/conformance/expressions/` (#358). See [Conformance](docs/conformance.md#expressions-of-steps).

### Sign in with a link sent by email

- **`emailLinkStart`, `emailLinkSend` and `emailLinkFinish`** are standard use cases, experimental, that sign a person in with a link sent to their email and give the tokens and sessions of `login`. The link works once, for 15 minutes by default, and only in the browser that asked for it: asking on a computer and opening it on a phone does not work. The answer of `emailLinkStart` is the same for any email, since a [job](docs/jobs.md) looks for the account and sends the link, so an application needs `delivery` and a mail service. Only digests are stored. See [A link sent by email](docs/auth.md#a-link-sent-by-email) (#560).
- The record plugin `emailLink` gives an entity the keys of the last link of an email, for the option `links`. That entity is `versioned: true` and requires no other key, so that each link is used once and an older one never replaces a newer one (#560).
- An entity that keeps a password, or whose email may change, needs the option `verified`: a link opens an account only when its email was proven. A `create` or a `register` that takes that key from its input is refused at declaration (#560).
- The routes of the email link are a `post` with the input in the body, and the `route` option of an output cannot change that (#560).
- Attempts are not limited yet: the page shows how an application limits them by email and by address until #272 and #276 (#560).
- `afora.json` declares the three, with `links`, `mail` and `job` by name, and `extractSpec` gives them back (#560).

### Reading a part of a spec

- `@afora/codegen` reads a spec as a graph: `specGraphOf(spec)` gives each declaration, job, queue, schedule, subscription, service and provider with what it refers to, and `sliceOf(graph, "BuyTicket", { depth })` one of them with what it needs. `BuyTicket` of `examples/agent-built` and what it refers to are 335 tokens, where the spec is 1,098 (#475).
- `afora_catalog` takes `about`: one entry and the cards that use it, in place of a section (#475).
- `afora_spec_read` takes `about`: one declaration with what it refers to, the names of what those need, and the issues of what it gives, in place of the whole spec (#468).

### Changing a spec without losing a guarantee

- `afora_spec_upsert` takes `ops`: a JSON Patch (RFC 6902) or a JSON Merge Patch (RFC 7396) of `afora.json`. The whole spec is validated and nothing of it is sent back. A path or a key that names a prototype is refused, and the operations, the patch and the spec it gives have limits. In code, it is `patchSpec(spec, patch)` of `@afora/codegen` (#468).
- Every write of a spec answers `guarantees: { lost, added }`: the access, the owner and the idempotency of each operation, how an output reads callers, the tenant of a repository, the transactions, the 409s (one a step now catches as another status included), the proven email, the sessions and the life of what a standard use case signs in with, and the masked fields that the spec no longer declares, or that it now does. With `ops`, a change that loses one is not written until `accept` lists it; the other writes report it and go through, as before (#468).
- `afora mcp --probe` adds the tool `afora_probe`, off by default: it generates the application of `afora.json`, runs it in memory in a subprocess and calls each HTTP operation, and returns only what does not hold: access, owners, undeclared input, 409s, masked values, limits under calls made at once (#468). It runs only code generated from the spec. See [Calling what was built](docs/building-with-an-agent.md#calling-what-was-built).

### Code mode

- Code mode takes the tools of the authoring server (experimental). `codeModeTool` of `@afora/mcp/experimental` takes any `{ tools, call }`, and `authoringTools(options)` gives the tools of `createServer` in that shape. In the code, a failure of a tool that the agent can act on is a `ToolError` of status 400 with its text, up to 4,000 characters; any other failure stays a 500 with no detail. Without `allowAnonymous`, a source runs code only for a call with `extra.principal`. The MCP server answers a client as before (#450, #451).

### Specs

- A `login` whose `token` has no `refresh`, beside a `refresh` of the same entity, gets the new warning `login_without_refresh_token` (#553).
- An `auth.check` whose repository lists its `actions` without `findById`, or that the spec does not declare, gets the new warning `auth_check_without_find_by_id`. Before, only the build of the output told it (#526).

### One trace per request

- With a `trace`, a request is followed through every layer (#490). There are new spans for the operation of an output (`output Api POST /posts`, or `output Live Chat.echo` for a sink that is not HTTP), each step of a use case made of steps (`step post (create)`), each call to a service (`service mail.send`) and each event handler (`event post.created`). A failed step is named, one that did not run ends as `skipped`, and one after a `return` has no span. The steps are traced the same on the interpreter and on `@esteira/core`, and `@afora/otel` gives the new spans with no change. No span has a value, and an application without a `trace` runs as before. See [Tracing](docs/tracing.md).
- `recentTracer()` of `@afora/core/experimental` keeps the last requests in memory, up to a limit, and gives each as text: the tree, with the outcome, the duration and why it failed. `afora dev --run "<command>" --trace` prints each request of an application that has no `trace`. See [The last requests, as text](docs/tracing.md#the-last-requests-as-text).
- A delivery can link to the request that stored it. Register `TracedDelivery` and `tracedDeliveriesOf()` (experimental) in the place of `Delivery` and `deliveriesOf()`, once the table has a `trace` column: the row keeps the identifier of the span that enqueued the job or stored the event, and the span of each attempt links to it. `Delivery` and its table are as they were. For it, `ITraceSpan` has an optional `id` and `ITracer.startSpan` an optional fourth argument, `link`; `@afora/otel` and `memoryTracer()` implement both. See [Across a queue](docs/tracing.md#across-a-queue).

### Sequences

- `ctx.sequence({ per: "projectId" })` (`sequenceOf`) is a number `create` assigns, counted from 1 inside each value of a key of the entity, and inside each tenant of a repository with a `scope` (#353). No input takes it and it never changes. Concurrent creates get different numbers: consecutive in memory and with `@afora/drizzle`, also when a transaction rolls back; unique and increasing with `@afora/dynamodb`, where a failed create may leave a gap. The number of a removed row is not given again, and the first one follows the highest already stored. See [Sequences](docs/repositories.md#sequences).
- A provider assigns the numbers with `capabilities.sequences`, and a repository with `create` over one without it is refused with the new `UnsupportedSequence`. `InvalidSequence` is a sequence declared wrong. `sequenceCounterOf` and `sequenceNumberOf` (`@afora/core/adapters`) help a provider of your own, and `providerContract` has the cases (#353).
- `afora.json` has the field `{ "sequence": { "per" } }`, validated (`invalid_sequence`), generated and extracted back (#353). See [Sequences in afora.json](docs/afora-json.md#sequences).
- Two repositories that create one entity over one provider with other scopes, and so would count a sequence apart, are refused by `applicationOf` (`InvalidRepositoryDeclaration`) and `validateSpec` (`invalid_sequence`). Counted `per` the key of the scope, they share the numbers (#353).
- Declaring an entity reads a blueprint it holds in several places once.

### Payments

- The optional capability `subscriptionCheckout({ plan, customer?, reference, returnUrl, cancelUrl?, quantity? })` opens a page of the gateway where someone subscribes for the first time, and the `reference` comes back in every event that carries the subscription (#557). In the Stripe adapter it is a Checkout Session. `subscribe` does not change. A customer the gateway does not know is the new `PaymentCustomerNotFound`. See [Starting a subscription](docs/payments.md#starting-a-subscription).
- `memoryGateway().completeCheckout(id)` subscribes as the payer would, and `paymentGatewayContract` covers the capability, with `completeCheckout` in its settings to check the plan and the reference (#557).
- The optional capability `customerPortal({ customer, returnUrl })` makes a link to the page where a customer changes the card or the plan, reads invoices and cancels (#558). In the Stripe adapter it is a billing portal session. The `returnUrl` is an absolute `https:` URL (`http:` on `localhost`, `127.0.0.1` and `[::1]` too), an unknown customer is `PaymentCustomerNotFound`, and no log line, span or exception holds the link. `memoryGateway({ customers })` names the customers it knows. See [Letting customers manage their billing](docs/payments.md#letting-customers-manage-their-billing).
- Subscription changes are events of `@afora/payments` (#559): `subscription.started`, `subscription.updated` and `subscription.payment_failed`, each with the normalized `subscription`. `subscription.cancelled` does not change.
- `Subscription` has `currentPeriodEnd`, `cancelAtPeriodEnd` and `reference`, all optional (#559).
- The optional capability `findSubscription(id)` reads a subscription as the gateway holds it now, so that a copy is right even when events arrive twice or out of order (#559). See [Keeping a copy of a subscription](docs/payments.md#keeping-a-copy-of-a-subscription).
- `memoryGateway().raise(type, id, change?)` moves a subscription and gives its event, to test a renewal and the days of grace with no network. `paymentGatewayContract` covers the new events and capability for a gateway that declares `findSubscription` (#559).

### Tables of a new database

- `@afora/drizzle`: `createTables: true`, beside `migrations`, creates the tables a new database lacks when `app.migrate` runs, with their unique keys, foreign keys and indexes, on SQLite and Postgres, or writes the same DDL to the file. A project generated from `afora.json` sets it in the options of its provider. A table that exists is never dropped or recreated (#555). The `applied` of a `MigrationJournal` is also given the `context` of the repository; one that takes two arguments works as before. See [The first run of a project](packages/drizzle/README.md#the-first-run-of-a-project).
- `@afora/drizzle`: `migrate` follows the `casing` of the database, gives every unique key its index, tells indexes of the same name apart by their table and columns, fills an added column with its `sql` default, never drops a column another key uses, and keeps one journal per Postgres schema. From the first change of an entity on, `app.migrate` needs the `lock` of the shape the tables have: without it, a table that lacks a column is refused, where it was reported as up to date, and on SQLite a read of such a table is an error. See its [CHANGELOG](packages/drizzle/CHANGELOG.md).
- **To repair:** a database that `app.migrate` changed through `@afora/drizzle` 27.1.0-rc.2 or earlier, or 27.2.0-beta.1 or beta.2, with `migrations: "apply"` or a file it wrote. The journal has the plan as applied, so `app.migrate` does not make the change again. Look first at what the table has (`PRAGMA table_info("user")` and `PRAGMA index_list("user")` on SQLite, `\d "user"` in `psql`), and run only the lines that apply: most databases need none.

  When the Drizzle instance has a `casing`, a column or a unique index may be under the name of the key instead of that of the column. On SQLite such an index lets the table take one row only. On Postgres there is no such index: a plan with a unique key failed and was undone whole, its columns included. For a key `taxId` of `user` that became unique, with `snake_case`:

  ```sql
  DROP INDEX IF EXISTS "user_taxId_unique";
  CREATE UNIQUE INDEX IF NOT EXISTS "user_tax_id_unique" ON "user" ("tax_id");
  ```

  For a key `nickName` that was added:

  ```sql
  ALTER TABLE "user" RENAME COLUMN "nickName" TO "nick_name";
  ```

  With or without a `casing`, the rows stored before a column with a default was added may hold that default in the wrong form. An `sql` default is a text that starts with `{"decoder"`. For a column `region` whose default is `'eu'`:

  ```sql
  UPDATE "user" SET "region" = 'eu' WHERE "region" LIKE '{"decoder"%';
  ```

  On SQLite alone, a `Date` in an `integer` column is an ISO text. For a column `since` with `mode: "timestamp"`, and one `seen_at` with `mode: "timestamp_ms"`:

  ```sql
  UPDATE "user" SET "since" = CAST(strftime('%s', "since") AS INTEGER) WHERE typeof("since") = 'text';
  UPDATE "user" SET "seen_at" = CAST(round((julianday("seen_at") - 2440587.5) * 86400000) AS INTEGER) WHERE typeof("seen_at") = 'text';
  ```

  And a string default of a JSON column is stored without its quotes. For a column `theme`:

  ```sql
  UPDATE "user" SET "theme" = json_quote("theme") WHERE NOT json_valid("theme");
  ```

  A default such as `"7"` or `"true"` is valid JSON without them, and is read as a number or a boolean: set it by hand.
- The report of `app.migrate` has `notes` for an entity when the provider left something of the plan undone, such as a removed key whose column it did not find. A provider gives them from `migrate`, as `{ notes }`; one that returns nothing, or `{ deferred: true }`, works as before.

### Types

- The types of a blueprint cost the editor less: each edit takes 5% to 9% fewer type instantiations than with the types before, in every measured case. No type changes what it gives.

## 27.2.0-beta.2 — 2026-12-21

The second beta of 27.2. Work can run later: as a job on a queue, on a schedule, or when an event is raised. A client can repeat a call with an idempotency key, and say with `If-Match` which version its change expects. Access can be checked per tenant, an output can refuse any operation that has no `access`, steps can run on the step engine `@esteira/core`, and the HTTP contract of a brief compiles into a draft of `afora.json`. Jobs, schedules, subscriptions, idempotency and the step engine are experimental. It is a beta, to try out, and may still break from one beta to the next ([Channels](VERSIONING.md#channels)). The code and the `afora.json` of a project on 27.1 or on beta 1 do not have to change; what behaves differently comes first, starting with the shorter default answers of the MCP tools.

### What behaves differently from beta 1

- **`afora_schema` answers an outline,** a line per key with its type and whether it may be left out, not a JSON Schema. With `kind: "useCase"` it is about 1,460 tokens where it was 7,800, and with no `kind`, the top-level keys in about 530 where it was 18,600. `full: true` gives the JSON Schema as before, and so does the resource `afora://spec/schema` (#466).
- **`afora_catalog` with no arguments answers the names by section,** about 730 tokens where it was 6,100. `section: "all"` gives the whole catalog as before; `section`, `name` and `section: "index"` do not change, and `catalogIssues` and `replaced` still come with every answer (#466).
- **`afora_docs` with `search` answers three pages,** with up to three sections and three excerpts of each, and names others in `more`: about 675 tokens for `owner` where it was 2,350. It no longer searches the changelog, which `name: "changelog"` still gives, and puts the long references after the pages about the term (#466).
- **A spec may get a note it did not have.** `use_case_not_served` tells a use case that is in no command when every output lists its `commands`, unless others call it and it has no `route`: such an output serves only those, so nothing serves the use case. A note never makes a spec invalid (#466).
- **`outboxEvents` stores the entity as it was written.** An event holds its entity as the repository call that collected the event left it, and no longer as it is when the use case ends: a change made after the write, which no store has, is not published. Two events of one call carry the same state. With a scoped repository, an event whose entity is no longer of the tenant of the call throws `TenantMismatch`, whose message says that storing the event was refused, and the call rolls back. An entity written by a repository without a scope is not refused because a scoped repository of its class exists. `publishEvents` and handlers, which run in memory after the call, still get the entity as it is then (#202).

### Jobs, queues and schedules

All of it is experimental, and the new exports come from `@afora/core/experimental`.

- `applicationOf({ jobs, queues })` declares use cases, or operations of a command, that run later on the deliveries of the application (#486). Each job has its queue, `maxAttempts`, `lease`, `backoff` and `context`, and each queue how many run at once in a process. `extends` inherits both, and `app.describe()` gives them. A queue, use case or operation that is not there, a job with a sensitive input, a missing `delivery` or a required context key nobody gives is refused when the application is declared. See [Jobs](docs/jobs.md).
- `jobOf("sendReceipt", SendReceipt)` is a dependency whose `enqueue(input, { delay, at, key })` stores the job, in the transaction of the command when it has one. `app.jobs.<name>.enqueue` does it from outside a use case. The input is checked when it is enqueued and again when the job runs (#486).
- The step `{ enqueue, input, delay?, at?, key?, as? }` does the same, and a step reads `$delivery.id` and `$delivery.attempt`. `CurrentDelivery` gives them to a use case written by hand (#486).
- The `context` of a job takes `"$input.<key>"`, a required key of its input, such as the tenant of a scoped repository (#486). See [Who it runs as](docs/jobs.md#who-it-runs-as).
- `deliveryContract` runs a job over the provider too (#486).
- A job or a subscription whose use case requires a context key its command does not hand it is refused when the application is declared, in `afora.json` too, as it could never run. `lease` and the durations of `backoff` are 100 years at most (#486, #202).
- `afora.json` has the top-level `queues` and `jobs` and the step `enqueue`. A use case names a job in its dependencies as `"jobs.<name>"`, and the delivery it runs for as `"CurrentDelivery"`. When commands are derived, a use case that a job runs by its name is not served unless it has a `route` (#486). See [Jobs and queues](docs/afora-json.md#jobs-and-queues).
- `applicationOf({ schedules })` enqueues a job by itself: `{ nightly: { job: "cleanup", cron: "0 3 * * *" }, poll: { job: "sync", every: { minutes: 5 } } }`, each with an optional `input` (#198). `cron` has five fields, in UTC, and `every` is counted from 1970, so that any number of processes store each tick once. Ticks come while `app.deliveries` runs; after a stop only the last one is enqueued, and only within an hour. `app.schedules.<name>.run()` enqueues one now. A job that is not there, an input it does not take and an expression that never happens are refused when the application is declared. See [Schedules](docs/schedules.md).
- The log lines and the span of a delivery name the schedule that stored it (`schedule`, `afora.delivery.schedule`), and each schedule whose tick could not be stored is logged (#198).
- `schedules` in `afora.json` is validated, generated and extracted back, and `app.describe()` and `afora_project` show it (#198). See [Schedules](docs/afora-json.md#schedules).
- `deliveryContract` runs a schedule on two instances over the provider (#198).

### Subscriptions

All of it is experimental, and the new types come from `@afora/core/experimental`.

- `applicationOf({ subscriptions: { confirmOnPaid: { on: "Payment.paid", run: "Bookings.confirm", input, context, queue } } })` runs an operation when an event is raised (#202). The event is stored in the transaction of the command that raised it, and `app.deliveries` runs the operation, at least once, with the retries of any delivery. `input` and `context` take values of the entity, as the write that collected the event left it, as `"$event.<key>"`, so a scoped repository gets its tenant from the event. `extends` inherits subscriptions, and `app.describe()` gives them. See [Subscriptions](docs/subscriptions.md).
- A subscription that cannot work is refused when the application is declared (#202): an unknown event key, entity, command or operation, a required key nobody gives, or given by a value the event may lack, a sensitive value, a missing `delivery`, a command that may raise the event without `transaction: true`, or operations of steps that always start one another. Two warnings are logged for an event its entity does not declare: `subscription-event-undeclared` on start and `subscription-not-atomic` when it is stored after the commit. `CommandEventFailed` has `details.subscriptions` when that fails.
- `afora.json` has the top-level `subscriptions`, validated, generated, extracted back and drawn in the diagram of events (#202). New issue codes: `invalid_subscription`, `subscription_conflict`, `subscription_cycle`, `subscription_requires_transaction`, `unknown_event` and `unknown_operation`, and the warning `subscription_event_undeclared`. See [Subscriptions in afora.json](docs/afora-json.md#subscriptions).
- `afora_project` gives the subscriptions and compares them in `drift`, which no longer reports the repository and the entity that `delivery` generates as missing from `afora.json` (#202).

### Steps on a step engine

- `stepsOf`, from the new entry `@afora/core/steps`, runs the steps of a use case on a step engine, [`@esteira/core`](https://www.npmjs.com/package/@esteira/core): `steps: stepsOf([...])` (#362). The steps, their checks, `describe()`, results, errors, events, transactions and spans are those of a plain list, which `@afora/core` runs by itself as before. Experimental. See [Running on the step engine](docs/use-cases.md#running-on-the-step-engine).
- `@esteira/core` `^1.0.1` is the first runtime dependency of `@afora/core`. It has no dependencies of its own, and only `@afora/core/steps` loads it: a bundle that does not import that entry does not contain it (#362).
- The documentation no longer says that steps will never have conditions, loops and expressions. [What steps have, and when to write code](docs/use-cases.md#what-steps-have-and-when-to-write-code) says what there is today, where the forms to come take their meaning from, and that a hand-written `execute` stays a supported way out. `afora.json` and the code generated from it do not change (#362).

### Calls a client can repeat

All of it is experimental, and the new exports come from `@afora/core/experimental`. See [Idempotency](docs/idempotency.md).

- `idempotent: true`, on `useCaseOf`, `contractOf` and the standard use cases, answers a call sent again with the same key once (#371). The repeat gets the stored answer, with its status and masked, and does not run. The same key with another input is a `422`. One whose first call still runs waits up to 10 seconds, then is a `409`. This holds between instances that share a database. A failure frees the key.
- `applicationOf({ idempotency: { repository, retention? } })` says where the answers are kept, for a day by default; `IdempotencyKey` and `idempotencyKeysOf` are the entity and its repository. With `transaction: true` the answer is written in the transaction of the change, so that both are kept or neither. Without it, a process that stops between the two lets a retry make the change again, and an answer that could not be stored is logged as `idempotency-not-stored`.
- A key belongs to the application, the operation, the caller and the tenant, and is stored as a digest. A caller nobody authenticated needs a key of 16 characters at least.
- The key is the header `Idempotency-Key` in every HTTP sink, and `idempotencyKey` in a message of `@afora/ws`. It is optional, and is in the OpenAPI document, in `app.describe()` and in the served contracts. `clientOf` sends one with each call of an `idempotent` contract.
- `ClientCallOptions`, the options of a call of `clientOf` and of a remote service (`signal`, and the experimental `idempotencyKey`), is exported as a type from `@afora/core` and `@afora/core/client`, so that the name a hover shows leads to its members.
- An operation that takes a sensitive value at any depth, gives tokens, sets cookies or is a `get` is refused when it is declared.
- `afora.json` has `idempotent` on a use case and the top-level `idempotency` (`{ "provider"?, "retention"? }`). New issue codes: `idempotency_conflict`, `invalid_idempotency`, `invalid_idempotent` and `missing_idempotency`. See [Idempotent use cases](docs/afora-json.md#idempotent-use-cases).
- `idempotencyContract` runs the cases over a provider of your own.
- An input or context, as sent, nested deeper than a value may be is a `400` for an idempotent call.

### The version a change expects

- The standard `update`, `delete` and `restore` of a versioned entity take an optional `version`: when another one is stored, nothing is written and the call is the `409` `RepositoryConcurrencyConflict` (#371). Every HTTP sink reads it from `If-Match` too. Calls without it do not change. See [The version a change expects](docs/std-use-cases.md#the-version-a-change-expects).
- The problem of that conflict has the entity as stored now in `current`, masked, only for a caller who may reach it, and only when the conflict comes from the standard update, delete or restore the operation invokes: one raised in a use case it calls, or by a repository `delete` or `restore` with a `version` written by hand, has no `current`. `ContractProblem` has it too. A failed call logged by afora leaves `current` out of the log. A delete at a version of an entity with children compares the stored version before any child is deleted.
- A successful answer whose only key is a versioned entity has its version as `ETag`.
- `restore(entityOrId, { version })` and `delete(entityOrId, { version })` of a repository change only that version. A hard delete passes it to `remove` of the provider as `expectedVersion`; the in-memory, Drizzle and DynamoDB providers remove only that version.
- `describe()`, the served contracts and `contractOf` mark these use cases `versioned`; an `afora.json` contract takes `"versioned": true` with an input `version`.

### Access per tenant

- `access: { scopes, tenant: { context } }` checks the scopes the caller holds in the tenant that context key names, or everywhere (#363). It is the value a repository with a `scope` reads in the same call. A call that names no tenant is a 403 `Forbidden` with the new `details.reason` `"tenant"`. `tenant` needs `scopes`. A use case of the call whose context gives another tenant than the one checked is refused with the same error, before it runs. See [Access per tenant](docs/auth.md#access-per-tenant).
- `Principal.tenants` holds the scopes of each tenant, `{ "<tenant>": [scopes] }` (#363). An authenticator of your own returns it; `jwt.authenticator({ tenants })`, and `auth.jwt.tenants` in the options of a sink, name the claim of the token that has it, and refuse a token whose claim has another shape.
- A step checks a scope of the caller with `{ ensure: "holds", value, error }`, in the tenant when the use case declares `access.tenant` and everywhere otherwise (#363). Without a caller, as in a job or a call in process, it fails. See [A scope of the caller](docs/use-cases.md#a-scope-of-the-caller).
- `afora.json` takes both, validated, generated and extracted back; `afora_project`, the diagram and the tools of `mcpTools` say the tenant (#363). `tenant_from_header` is not given for an operation whose access checks the caller in the tenant of the header.
- `access.tenant` names the context key of the scoped repositories the use case reaches, its relations and the use cases it calls included: another key, or repositories scoped by two keys, is refused when the use case is declared, and is the issue `invalid_access` in `afora.json` (#363). A use case that reaches no scoped repository may name any key.

### Required access

- `outputOf` takes `access: { required: true }` (#270). An operation with no `access` then makes the declaration throw `InvalidOutputStage`, naming each one; `{ public: true }` still says anyone. The default does not change. The check follows the transforms of the pipe, holds for `.pipe(...)`, for an output an application serves and for every sink, and `describe()` shows it. See [Access](docs/auth.md#refusing-an-operation-with-no-access).
- `afora.json`: an output takes `access: { "required": true }`, in the schema, generated and extracted back. A use case it serves with no `access` is the issue `access_required` (and `invalid_output_access` for a malformed value), for declared commands as well as derived ones; the operations a `select` removes do not count, and a pipe with another transform or an `import` gets the note `access_decided_in_code`; such an output gets no `served_without_access` note. `afora_project` warns about undeclared operations (not those a `select` removes, nor on an output that requires access) even when no use case declares an access. See [Required access](docs/afora-json.md#required-access).

### From an HTTP contract

- `afora_from_contract` compiles the HTTP contract of a brief, its Markdown table as it is or a line per route, into a draft of `afora.json`: entities, owners, unique keys, limits, states, access and routes. It is deterministic, with no model. It answers what it assumed, a line for each guarantee it adds, and what it has to ask; a question that decides a guarantee has no default, and nothing is written until it is answered. A route whose rule it does not know is left out and named. See [From a route table](docs/building-with-an-agent.md#from-a-route-table) (#467).
- `afora_spec_upsert` takes `draft`, `answers` and `upserts`: it writes a draft of `afora_from_contract` in one call, with declarations over it. With `kind`, `name` and `declaration` it does what it did (#467).
- `afora_from_contract` and `afora_spec_upsert`: an upsert over a draft replaces a declaration of the project only when `replace` names it, as the draft does, and `replaced` lists it; a default that is not one of the values of its key is refused; secret names are found whatever separates their words; a long quoted text keeps what it says of a guarantee past the cut; a path word that starts with a digit names no entity (#467).
- `afora_from_contract` tells a default of the line of an entity in an assumption, or asks about one its key's type does not take; a cut quote says how many characters were cut, and keeps whole the sentences after the cut within a bound; the values of a state are quoted in the options of a question (#467).
- `afora_from_contract` tells every piece of a contract in an assumption, a question or `left`: a rule takes the text of an error only when it says nothing else, and routes written in more forms (lists, headings, more columns) are read. A draft that would replace declarations of the project lists what each would lose, and `afora_spec_upsert` writes it only for the names given in `replace` (#467).
- The instructions of the server, the block `afora init` writes and the prompts name `afora_from_contract` for a new application whose brief has HTTP routes (#467).
- `@afora/codegen` exports `compileContract` and `InvalidContract` (#467).

### What an agent reads

- The guide of the MCP server (`afora://spec/guide`) and the cards of `afora_docs` no longer show what a spec derives: the `actions` and `relations` of a repository, the commands with nothing of their own to say, the `commands` of an output that serves them, and the statuses of the exceptions. A command is still shown where it sets `transaction` or `events`. The guide says what to leave out, that an output which lists `commands` serves only those, and names a page only for what no card answers (#466).
- `catalog()` lists `errors` among the `options` of each standard use case, which all of them take (#466).
- A card fitted to the spec of a project adds to a repository that lists its `actions` the ones its steps call, and gives an exception the `status` it needs, unless an output already maps it (#466).

## 27.2.0-beta.1 — 2026-12-19

The first beta of 27.2. A repository can keep the rows of each tenant apart, the events of a command can be stored with its change and delivered afterwards, an `afora.json` leaves out what its declarations already say and has a name collision repaired on write, and one command sets up an agent. It is a beta, to try out, and may still break from one beta to the next ([Channels](VERSIONING.md#channels)). The code and the `afora.json` of a project on 27.1 do not have to change; what behaves differently comes first.

### What behaves differently from 27.1

- **`afora init` installs packages.** It uses the network, may change `package.json` and the lockfile, and exits `1` when the install fails. `--no-install` keeps what it did before. Without `--agent` it sets up the clients whose files it finds.
- **`afora_docs` with `name` answers Markdown** with a front matter, not a JSON object. A client that parsed that result as JSON reads the front matter now; the list and `search` are still JSON (#464).
- **`validateSpec` refuses more in the `where` of `list`:** the key of `owner`, a sensitive key, `limit` and `offset` (`invalid_generic_option`). The use case already refused them when it was declared (#465).
- **A spec may get a warning it did not have.** `read_then_write_without_transaction` follows a `call` into a use case of steps or a standard one. A warning never changes the exit code (#466).
- **A write of the MCP server may rename a new repository** whose name collides, and says so under `repaired`; one that finds the spec file changed on disk during the call writes nothing (#464).
- **On Postgres, `drizzle-kit generate` may write a new index** for a table of `drizzleTableOf` with an `orderBy` in its `indexes`. A database keeps the old index until you recreate it ([how](packages/drizzle/README.md#an-index-with-an-orderby-on-postgres)).

### Tenants

- `repositoryOf` takes `scope: { key, context }`, the key of the entity that holds the tenant and the context key that gives it (#352). Every read gives only the rows of the tenant of the call, `findById` included; `create` fills the key; `update`, `delete`, `restore` and `increment` throw the new `TenantMismatch` for a row of another tenant; unique keys (but `id`) hold inside each tenant. Use cases, steps, transactions and methods written by hand get the same repository. See [Tenants](docs/repositories.md#tenants) and the [recipe](docs/recipes/tenant-uniqueness.md), rewritten around `scope`.
- A use case that depends on a scoped repository must declare the context key, or throws `InvalidUseCaseDeclaration`. The standard use cases declare it themselves, do not take the key as input, and refuse an `owner` on the key of the scope from another context key. Outside a call, or with a tenant that is an empty text or one a database may not store as it is, a scoped repository throws the new `RepositoryScopeRequired`.
- What surrounds the repository keeps the tenants apart too (#352). A refused `delete` touches none of the children of the row. A repository given in place of a scoped one (`execute`, `replace`, `app.with`) must have the same scope, on every path of its relations. `this.provider` gives a class only what the scope holds, and `app.migrate` goes through the scoped repository of an entity that also has one without a scope.
- `afora.json`: a repository takes `scope`, generated, given by `describe()` and extracted back (#352). The validator refuses what the core refuses, with the codes `invalid_scope`, `unknown_scope_key` and `missing_scope_context`, and an option of a standard use case that would set the tenant. The new warning `tenant_from_header` says when a sink lets the client choose the tenant. The tables generated for `@afora/drizzle` have the scope, and `afora_project` shows it and lists it in `drift`. See [Tenants in afora.json](docs/afora-json.md#tenants).
- `@afora/drizzle` (SQLite and Postgres) has `capabilities.scopes`. Unique keys get a composite unique index, from `drizzleTableOf({ scope })` and `migrate`; `update`, `remove` and `increment` check the tenant in their own statement. A repository without a `scope` keeps its indexes and SQL. See [Scoped repositories](packages/drizzle/README.md#scoped-repositories).
- `@afora/dynamodb` has `capabilities.scopes`. The markers of unique values include the tenant, which the condition of each write checks. A repository without a `scope` writes the same items as before; one with data that becomes scoped needs `app.migrate({ mode: "apply" })`, and refuses its writes and its reads by a unique key until then. See [Tenants](packages/dynamodb/README.md#tenants) in its README.
- For a provider of your own: `RepositoryContext.scope`, and `ProviderCapabilities.scopes`, which a scoped repository needs and `inMemoryProvider` has. `providerContract` runs the cases for a provider that advertises it, and `app.start()` refuses a provider made on start (`providerFrom`) that does not. `UseCaseTargetInfo.scope` gives the scope to use case plugins. All additive.

### Events stored with the change, and delivered

All of it is experimental, and the new exports come from `@afora/core/experimental`.

- `outboxEvents({ publisher, topic, events?, handle?, queue? })` is an event policy that stores the events of a call in its transaction, to be published later (#334). A call that rolls back stores nothing, and one that commits cannot lose its events. The command needs `transaction: true`, and the repository of deliveries the provider of its other repositories; a provider without transactions, such as `@afora/dynamodb`, is refused (`InvalidCommandDeclaration`). See [Event policies](docs/commands.md#event-policies) and the recipe [Events that survive a crash](docs/recipes/outbox.md).
- `applicationOf({ delivery: { repository, retention?, queues? } })` says where deliveries are stored; `Delivery`, `DeliveryIndexes` and `deliveriesOf` are the entity, its index and its repository. `extends` inherits it, and `app.describe().delivery` gives it. Its repository cannot have a `scope`, as it holds the deliveries of every tenant, and `app.with` refuses to replace it: `testApplicationOf` gives an application a store of its own.
- `app.deliveries` publishes what was stored (#484): `drain()` makes one pass, for a cron or a function, and `start()` works in the background of a process that stays up. Nothing runs until one is called. A delivery runs at least once: it is claimed for 5 minutes, tried up to 10 times with a growing wait, then kept as dead until `retry(id)` or `discard(id)`. The events of one call keep their order, and each queue runs up to 5 at once per process, unless `delivery.queues` says otherwise. See [Deliveries](docs/deliveries.md).
- `app.stop()` stops that worker first and waits up to 25 seconds for what it runs, then closes the providers; meanwhile `app.deliveries.start()` and `drain()` throw. An application without a `delivery` stops as before.
- A publisher gets a third argument, `{ id, attempt }` (`PublishedDelivery`), with an event that comes from a stored delivery, and throws `DeliveryRejected` for one that can never be published. The type `IEventPublisher` is unchanged, so a publisher written before still compiles.
- `eventPolicyOf` takes `inTransaction(events, info, options)`, which runs after the use case and before the commit, with `info.deliveries` to store deliveries. A failure rolls the call back. `execute` applies no policy, so it does not run it.
- `afora.json` has the top-level `delivery` (`{ "provider"?, "retention"?, "queues"? }`), and a command can name `outboxEvents`. New issue codes: `delivery_conflict`, `invalid_delivery`, `missing_delivery` and `policy_requires_transaction`. See [Event policies and publishers](docs/afora-json.md#event-policies-and-publishers).
- Each attempt writes a log line (`delivery-done`, `delivery-failed`, `delivery-dead`...) and, with a `trace`, makes a span `delivery <kind> <target>`. Neither holds the payload. A stored row that cannot be read is logged, and the rest of its queue goes on.
- `deliveryContract` runs the deliveries over a provider of your own. The in-memory, Drizzle (SQLite and PGlite) and DynamoDB providers pass it.

### A spec that says less and repairs itself

- `afora.json` may leave out the `actions` and `relations` of a repository, the `commands` of an output, and the entries of its `statuses` whose exception has a `status` (new, 400 to 599). The command line, `@afora/codegen` and `@afora/mcp` derive them when they read the spec; the file stays as written. Over the specs of the agent-built evaluation that is about 16.7% of the tokens of a spec, 6.6% when its commands are written. A spec valid in 27.1 derives nothing and generates the same code. See [What you can leave out](docs/afora-json.md#what-you-can-leave-out) (#466).
- An output with no `commands` serves the use cases no command holds, and only those, so removing a declared command may publish the use cases it held. [Notes](docs/reference/spec-issue-codes.md#notes) say what is served and left out; `served_without_access` names the operations with no `access`, and `"access": { "public": true }` silences it. `check`, `generate` and `dev` print the notes with the warnings, and the MCP tools answer them as `notes` (#466).
- An issue may carry `fix`, a JSON Patch with a `safety` of `"safe"` or `"review"`. The first is for `name_collision`: a repository that shares its name with another declaration becomes `<Name>Repository`, with every reference to it; routes, operation ids and stored names do not change. `afora_spec_write` and `afora_spec_upsert` apply the safe fixes and answer them under `repaired`. A declaration the project already has is never renamed, and a spec that is still invalid is not written. See [Fixes](docs/reference/spec-issue-codes.md#fixes) (#464).
- In code, from `@afora/codegen`: `deriveSpec` gives the complete spec, where each value came from and the notes; `checkSpec` gives it with its issues and warnings in one pass; `repairSpec(spec, issues)` applies the safe fixes without changing its input; `loadSpec` takes the catalogs. A provider of the catalog may say `"isolatesTransactions": true`, so that a derived command that needs a transaction gets one. See [the README](packages/codegen/README.md#api) (#464, #466).
- Issues, warnings and fixes on a derived value are told at the declaration it came from, and `invalid_commands` lists the declared commands. `afora dev` prints the warnings and the notes when they change, as `warning` events with `--json` (#466).

### Setting up an agent

- `bunx @afora/cli init` sets up an agent in one command. It finds the client by its files (`CLAUDE.md`, `AGENTS.md`, `.cursor`, `.codex`), writes its MCP entry, its instructions and the `afora:check` script, then installs `@afora/core`, `typebox`, `@afora/cli` and `@afora/mcp` with the package manager of the project. Several clients found are all set up, or asked about in a terminal. No other command of `afora` installs, and `afora-codegen init` detects the client but installs nothing. See [`afora init`](docs/cli.md#afora-init).
- `init --agent codex` is new: the MCP entry goes in `.codex/config.toml`, merged as text so that its keys, comments and layout stay, and the instructions in `AGENTS.md`.
- The MCP entry runs `npx` on a machine without Bun, and `bunx` otherwise. An empty folder also gets a `tsconfig.json` and `typescript`, so that the first `generate` type-checks. A later run completes an install that failed or was skipped, and keeps the application an earlier `--app` gave.
- `init` writes each file whole or not at all and edits JSON as text, so the rest of the file keeps its bytes. It refuses a file that is not UTF-8, cannot be written, changed while it ran, or whose `afora:begin` and `afora:end` markers, each alone on its line, are not one pair. An `afora` entry keeps its `env` and `type`, also with `--force`. `--dry-run` prints what it would set and run, not the whole file.
- The instructions an agent gets are seven lines that say which call to make, the same in the MCP server, `CLAUDE.md`, `AGENTS.md`, the Cursor rule and the `llms.txt` of `@afora/mcp` (`AGENT_INSTRUCTIONS` of `@afora/codegen`). Running `init` again replaces the block that 27.1 wrote.

### Working through the MCP server

- `afora_docs` takes `need`, what you want to do in a few words, and answers one or two cards: a rule and an `afora.json` fragment of about 300 tokens. The fragment has the names of the project's spec where they fit and the result stays valid, and keeps what the spec says; else it is the one of the documentation, with the reason. A need no card is about gets none (#465).
- The documentation has 27 cards, each on the page that covers its topic. A test merges every fragment over one base spec and validates it, so a card that names an option that no longer exists fails CI. `cardsOf` in `@afora/mcp` reads them (#465).
- `afora_docs` with `name` takes a section (`auth#tokens-and-sessions`) and gives that section only; an unknown one is an error that lists them. `search` adds `sections` to each page (#465).
- `afora_spec_write` and `afora_spec_upsert` with `generate: true` answer a `receipt`: the routes with their access and owner, the transactions, the 409s of unique keys and the masked keys the spec declares, the warnings and notes that remain, and `next`, `"done"` or the step left. The `typecheck` of a generation says `uncovered: true` when the tsconfig includes none of the generated files. See [the README](packages/mcp/README.md#tools-in-detail) (#464).
- `afora_spec_read` is the first tool listed, and its description says to start there. With `derived: true` it gives the complete spec and where each derived value came from (#466). `afora_spec_write` adds a `hint` when only one declaration changed, which `afora_spec_upsert` does without the whole spec.
- The prompts `afora:new` and `afora:change` are served; clients that list prompts show them as commands.
- Tool results and the resources `afora://spec/schema` and `afora://catalog` are JSON with no indentation. By the estimate of the context budget, the schema goes from about 39,800 to 18,600 tokens and the catalog from 8,700 to 6,000, new fields included. In code mode, a tool that answers a text gives the code the text (#464).
- The tools that write take turns on a project, so calls sent in parallel each keep what the others wrote.

### Fixes and smaller changes

- `app.start()` called while `app.stop()` is under way waits for it and starts the application again. It resolved with `app.started` true and the provider closed, so every call threw `ApplicationNotStarted`. A `stop()` called while the application starts now leaves `app.started` false.
- `@afora/drizzle`: on Postgres, the index of `drizzleTableOf` for an `indexes` entry with `orderBy` matches the order the provider reads (`COLLATE "C"` on text, `ASC NULLS FIRST`, then `id`), so a `findMany` it serves no longer sorts its whole result; a descending one still sorts the rows tied on the key.
- `@afora/dynamodb`: a page whose filter few rows match takes fewer requests. See its [CHANGELOG](packages/dynamodb/CHANGELOG.md).
- `afora_spec_remove` answers that there is no such declaration for a name every object has, such as `toString`, instead of saying it was removed.
- A `suggestion` for a very long name costs time in proportion to its length, not to its square.
- The docs say when the events of a command are drained: inside the transaction, as soon as the use case ends. They are still handled only after the commit.

### For contributors: a conformance suite

- `tests/conformance/` holds cases for what a spec gives, as JSON data any runner can read: a spec, an operation, an input and the expected value or issues (`code` and `path`, never the message). `bun run test:conformance` runs them against `@afora/core`, and so does CI. It covers the Std properties and blueprints, with every issue `code` of the core, and a first set of cases for records; steps, standard use cases, routes and events are not covered yet. See [Conformance suite](docs/conformance.md).

### The agent-built evaluation

- The baseline of the second evaluation is published: 30 runs on the commit of the afora side (27.1.0-beta.5), with version 2 of the checks. On brief 2 it held every invariant in 15 of 15 runs, where afora did in 14 of 15; on brief 3 in 0 of 15, where afora did in 14 of 15, with undeclared keys its only failure. Its median cost per run is $0.131 and $0.066, below afora's $0.383 and $0.359. See [the second evaluation](examples/agent-built/README.md#the-second-evaluation).
- `--context cold` measures [a cold start](examples/agent-built/README.md#a-cold-start), with only the instructions of the MCP server (#462). Its target is not measured yet. Each run records its commit and whether the server repairs specs.
- A tool input that does not parse, or does not match the schema of its tool, is answered with an error and the run goes on; before, one that did not parse ended the run (#441). Each run records the version of its harness, and no published run was scored again.

## 27.1.0-rc.4 — 2026-12-26

The fourth release candidate of 27.1. It fixes three vulnerabilities of the standard use cases, a counter of `@afora/drizzle` on Postgres that lost calls made at once, and a session that a refused `refresh` left open. Three changes may refuse what rc.3 accepted: read them first.

### What behaves differently from rc.3

- **With `owner`, the standard `create`, `register` and `update` check the entities an input names at any depth,** inside an object, a list, a variant or a record, and no longer only those held directly by a key. One of another owner is `notFound`, as one that does not exist. When an input names an entity that is shared on purpose, say so with `relations: { <key>: { shared: true } }`, which `update` now takes too. An `update` still accepts what the entity already held (SEC-120).
- **`list` and the `find` steps refuse to order by a sensitive key.** `list` refuses it when it is declared (`UseCaseUnavailable`), a step when it is written or, when the order comes from an input, with a 400, and `validateSpec` tells both. An entity that marks `createdAt` as sensitive needs an `orderBy` in its `list`. `findMany` and `findPage` called from your code are as before: do not answer rows in such an order (SEC-124).
- **A refresh token is of the account it was issued to, and not only of its id.** It says when the account was created, and `refresh` refuses it for another account. One issued by an earlier version goes on, unless the account was created after it. An account whose row has no `createdAt` is not compared (SEC-113).

### Fixed

- `refresh` with `sessions`, in a command with `transaction: true`: the session of a refresh token used again ends, though the refresh is refused. Its end was rolled back with the refusal. Two refreshes of one token at once now end the session there too, as they do without a transaction. `refresh` runs outside of the transaction; a class of yours that extends it runs inside, as before.
- `@afora/drizzle` on Postgres: calls of `increment` with `create` that make the same row at once are all counted when the entity has another unique key too. Some were refused with `RepositoryUniqueViolation`. A table with a `DEFERRABLE` unique constraint, written by hand, no longer takes the row from such a call: create it first.

## 27.1.0-rc.3 — 2026-12-23

The third release candidate of 27.1. It fixes what could lose or change stored data in transactions, `app.migrate` and `increment`, and bugs of sign-in, HTTP, the MCP server and Stripe. One declaration of the public API changes: `generation` of a session is sensitive. A database that `app.migrate` changed with `migrations: "apply"` may need a repair: see "To repair" below.

### Fixed

- `auth.check` also reads `deletedAt` of the entity (SEC-89).
- `validateSpec` refuses a standard `refresh` whose `token` has no `refresh`, with `invalid_generic_option` at `useCases.<Name>.options.token`. Before, only the type check of the generated code and its load told it (#553).
- `app.start()` called while `app.stop()` is under way starts the application again, with a new provider when it is made on start (`providerFrom`), and `app.stop()` called while `app.start()` is under way leaves `app.started` as `false`. Before, both could leave `started: true` with the provider of `providerFrom` closed. A provider given as an object is closed by the stop under way: await `app.stop()` before the start. `app.stop()` closes every provider, also when the `close` of one fails, and then throws that failure.
- `app.migrate({ mode: "apply" })` refuses, before any write, to move the rows of an entity of the application to another that lists its name in `previousNames`, when both have a repository on the same provider (`InvalidSchemaMigration`). In a rename, remove the old entity from the application, migrate, then remove the name; if they are two entities, remove the name from `previousNames`.
- `increment` refuses, before the write, a delta that the key could never hold: a fraction for an integer, or a number that is not a multiple of an integer `multipleOf` (`InvalidRepositoryIncrement`, answered with 400). It was stored, and the row could no longer be read.
- `@afora/dynamodb`: `increment` no longer adds its deltas twice when the write of the index keys that follows conflicts with another transaction; the index write alone is repeated, and a failure left over is warned and repaired by `app.migrate` (#524).
- **Transactions of `@afora/drizzle` no longer share what they undo.** While a nested transaction is open, the other operations of the transaction around it wait until it ends, and on synchronous SQLite a transaction waits for the operations running outside of it. What the work of the nested one asks of the scope around it runs in the nested one. A nested one still open when the one around it ends is rejected and rolled back: wait for every nested transaction. `providerContract` checks the first two, so a provider of yours that does not wait fails its new cases.
- `@afora/drizzle`: a transaction that Postgres aborted always rejects, also when the work caught the error of the failed statement and the driver (`pg`) does not report it at the commit.
- `@afora/drizzle`: on synchronous SQLite, two providers over one client share its transactions: a write through one stays out of a transaction of the other. The DDL of `app.migrate` and its journal wait for an open transaction too.
- In memory, a nested transaction that nobody waited for rejects with "The transaction has ended" when the one around it ends first, as on SQLite and Postgres. It resolved, and what it wrote was lost.
- `@afora/drizzle` on Postgres: an id, a `where` value or a cursor beyond the range of its integer column, 64-bit ones included, is compared as a number no row holds: it finds none, in reads and as the id of `update`, `delete` and `increment`. The query failed, with a 500. A value being written is still refused by the database.
- `app.migrate({ mode: "apply" })` rewrites a row only while it is still the row it read: one written in between is read again and brought up, and one deleted for good is skipped instead of ending the run. On a provider that cannot compare or hold a row (libsql, a driver without transactions, a provider of yours) this holds for `versioned` entities only, but for the first `increment` of a row stored without a version: see [While the application writes](docs/schema-evolution.md#while-the-application-writes).
- For a `versioned` entity, `app.migrate` now gives an expected version of 1 for a row stored without one. A custom provider with `capabilities.versioning` must take a missing version as 1, as `providerContract` asks; one that does not ends the run with `InvalidSchemaMigration`.
- **`@afora/drizzle` on Postgres reads a text in a JSON column as it was stored.** An `OwnerId` or a `ctx.json` that held `"7"` came back as the number 7, `"1e3"` as 1000, and `"true"` or `"null"` failed. A row that an `update` already stored as a number stays one: the README of the package says how to find them. Bun SQL was not affected. `providerContract` has a case for it.
- **`app.migrate` over `@afora/drizzle` changes the columns the application uses.** With `migrations: "apply"`, it follows the `casing` of the database, never drops nor renames a column another key uses, fills an added column with its `sql` default, and gives a unique key its index also when another table has one of the same name. A table that lacks a column the plan does not add is refused, where it was reported as up to date: from the first change of an entity on, give `app.migrate` the `lock` of the shape the tables have. On SQLite a read of such a table is an error too, and so is `app.migrate({ mode: "check" })`, which may have told the rows were up to date: check after the columns are added. It gave the name of the column as its value. See its [CHANGELOG](packages/drizzle/CHANGELOG.md).
- **To repair:** a database that `app.migrate` changed through `@afora/drizzle` 27.1.0-rc.2 or earlier, with `migrations: "apply"` or a file it wrote. The journal has the plan as applied, so `app.migrate` does not make the change again. Look first at what the table has (`PRAGMA table_info("user")` and `PRAGMA index_list("user")` on SQLite, `\d "user"` in `psql`), and run only the lines that apply: most databases need none.

  When the Drizzle instance has a `casing`, a column or a unique index may be under the name of the key instead of that of the column. On SQLite such an index lets the table take one row only. On Postgres there is no such index: a plan with a unique key failed and was undone whole, its columns included. For a key `taxId` of `user` that became unique, with `snake_case`:

  ```sql
  DROP INDEX IF EXISTS "user_taxId_unique";
  CREATE UNIQUE INDEX IF NOT EXISTS "user_tax_id_unique" ON "user" ("tax_id");
  ```

  For a key `nickName` that was added:

  ```sql
  ALTER TABLE "user" RENAME COLUMN "nickName" TO "nick_name";
  ```

  With or without a `casing`, the rows stored before a column with a default was added may hold that default in the wrong form. An `sql` default is a text that starts with `{"decoder"`. For a column `region` whose default is `'eu'`:

  ```sql
  UPDATE "user" SET "region" = 'eu' WHERE "region" LIKE '{"decoder"%';
  ```

  On SQLite alone, a `Date` in an `integer` column is an ISO text. For a column `since` with `mode: "timestamp"`, and one `seen_at` with `mode: "timestamp_ms"`:

  ```sql
  UPDATE "user" SET "since" = CAST(strftime('%s', "since") AS INTEGER) WHERE typeof("since") = 'text';
  UPDATE "user" SET "seen_at" = CAST(round((julianday("seen_at") - 2440587.5) * 86400000) AS INTEGER) WHERE typeof("seen_at") = 'text';
  ```

  And a string default of a JSON column is stored without its quotes. For a column `theme`:

  ```sql
  UPDATE "user" SET "theme" = json_quote("theme") WHERE NOT json_valid("theme");
  ```

  A default such as `"7"` or `"true"` is valid JSON without them, and is read as a number or a boolean: set it by hand.
- `login` and `refresh` count an account that was softly deleted as absent, also when the repository they are given does not declare `deletion: "soft"` (SEC-107).
- Over HTTP, an operation with an `access` asks who calls before it reads the body, and answers 401 to a caller nobody knows: a body that was not valid JSON, or not a valid form, was a 400, 413 or 415. Scopes and the owner are still checked after the body is read. Four cases read the body first: Fastify, whose own 413, 415 and 400 still come before; Elysia, for a body that is not `multipart/form-data`; a route of `webhooks`, whose signature covers the bytes; and an operation whose `invoke` a transform wraps or replaces (SEC-108).
- An `offset` of the standard `list` above `Number.MAX_SAFE_INTEGER` is a 400, no longer a 500. The input, and so the OpenAPI document, says that maximum.
- `@afora/fastify` and `@afora/express` answer a request the framework cannot read with a problem of its own status, no longer a 500: a body over the limit (413), a `content-type` that is not one (415) or a wrong `content-length` (400) on Fastify, and a path that is not valid percent-encoded text (400) on Express.
- A `limit` or an `offset` of the standard `list` under 0 is a 400, no longer a 500. The input, and so the OpenAPI document, says the `minimum` of both.
- An import of an export named with a reserved word (`"../label.ts#default"`) is bound to another name (`default2`), so that the code `@afora/codegen` generates parses.
- `register` also refuses the keys that the `token.scopesFrom`, `token.claims` or `token.versionFrom` of a `login` or `refresh` reads when the two are given different classes of one entity: one that extends the other, or two that extend the same one, with the same `name`. It throws `UseCaseUnavailable` when the second of them is declared, as for one class (SEC-110).
- `@afora/mcp`: the tools that write (`afora_spec_write`, `afora_spec_upsert`, `afora_spec_remove`, `afora_generate`) take turns on a project, so calls sent in parallel each keep what the others wrote. A call that finds its spec file changed on disk since it read it writes nothing and says so, and so does one that the client cancelled or gave up on while it waited. The type check of `afora_generate` holds nobody, and a `dryRun` does not wait.
- `@afora/mcp`: a type check or an import of the application that times out ends then, also when a process it started is still running.
- `@afora/mcp`: `afora_spec_remove` answers that there is no such declaration for a name every object has, such as `toString`, instead of saying it was removed.
- `afora init` and `afora-codegen init` refuse a file whose `afora:begin` and `afora:end` markers are not exactly one pair, in order, and write nothing. Before, with a marker given twice, the text between them was replaced.
- `afora init` and `afora-codegen init` write each file beside the old one and rename it over it, keeping its mode, so a run that stops midway leaves no file cut short.
- `@afora/payments`: `verifyWebhook` of the Stripe adapter gives no event for one of the other mode than the secret key, live or test (SEC-74). An application that receives test events with a live key, or live ones with a test key, needs an endpoint and an adapter for each mode. The docs say how to tell an event of a connected account. See [Webhooks](docs/payments.md#webhooks).
- `@afora/payments`: `stripe` refuses a secret key that a header does not take, with `InvalidPaymentDeclaration`, when it is made, and `apiPix` an access token of that kind when it receives it. Neither error holds the secret (SEC-75). White space at the end of either is left out, as before.
- `@afora/payments`: a Stripe subscription that is `incomplete_expired` is `cancelled`, no longer `incomplete`: it is final.

### Changed

- **Change of behavior:** the `generation` of the record plugin `session` is sensitive. The standard `update` over the sessions no longer takes it as input, and responses mask it (`"********"`), where they gave the number. An `update` over an entity with no other change key, and a `list` whose `where` names it, are refused when they are declared (`UseCaseUnavailable`). In TypeScript, `generation` is among the sensitive keys of `SessionRecord`. `login`, `refresh` and `logout` with `sessions`, and `session.generation` in your own code, are as they were (SEC-109).

## 27.1.0-rc.2 — 2026-12-22

The second release candidate of 27.1. It fixes the two bugs found in the agent-built evaluation of 27.1.0-rc.1 (#458).

### Fixed

- **`find` step query arguments (#459)**: `validateSpec` now refuses repository query action arguments that are not valid query options (suggesting `where` when the key names a field of the entity), unknown `where` keys, and invalid `limit`, `offset`, `withDeleted`, `withExpired` or `orderBy` values. `strictSteps` also rejects unknown keys in query objects by mapping them to `never` in `CheckKeys`.
- **`ensure` with exceptions that format `details` (#460)**: when `ensure` raises an exception whose message reads keys from `details` (such as `RepositoryEntityNotFound`) and no `details` were given, it now falls back to raising the exception with its own name as the message instead of failing with a `TypeError` (500), so HTTP sinks answer 404 `application/problem+json`.

### Changed

- `@afora/hono` takes hono 5 beside hono 4.13.14 or later. The Bun and Workers adapters of hono 5 are packages of their own, `@hono/bun` and `@hono/cloudflare-workers`, and the README of `@afora/ws` imports them from there.
- The validators of `afora-codegen validators` check `multipleOf` as TypeBox 1.4.9 does.

### The agent-built evaluation

- Two recorded runs of rc.1 give another result, replayed on this release: one whose application answered 500 to every ticket is refused by the validation of #459, and one passes with the fix of #460.
- The baseline of the second evaluation is published: 30 runs on the commit of the afora side (27.1.0-beta.5) with version 2 of the checks. It held every invariant in 15 of 15 runs on brief 2, where afora held it in 14 of 15, and in 0 of 15 on brief 3, where afora held it in 14 of 15; undeclared keys are its only failure. Its median cost per run is $0.131 and $0.066, below afora's $0.383 and $0.359. See [the second evaluation](examples/agent-built/README.md#the-second-evaluation).

## 27.1.0-rc.1 — 2026-12-15

The first release candidate of 27.1. It fixes what the review of 27.1.0-beta.6 found in `@afora/mcp`, in the suggestions of `@afora/codegen` and in the docs an agent reads. The agent-built evaluation now records what each run and each tool call costs, and can make an afora run in code mode; its round on this release, 60 runs of the afora side in the `lean`, `full` and `code` contexts, is in [examples/agent-built/README.md](examples/agent-built/README.md#the-third-evaluation) and [eval/RESULTS.md](examples/agent-built/eval/RESULTS.md).

- The notes of 27.1.0-beta.6 below are corrected: the headline compares like with like (about 72,900 → 13,100 tokens with the catalog in the prompt, about 4,400 with `--context lean`), the tool definitions that shipped total 10,671 characters, not ~9,900, and a line says what `inputSchema` no longer shows.

### `@afora/mcp`

- `afora_spec_write` and `afora_spec_upsert` refuse a `generate` that is not a boolean before they write, so the spec on disk stays as it was. Before, the spec was written and the call still returned an error.
- The guide says again, as in beta.5, that a project written in code (`--app`) gets TypeScript in its style and no `afora.json`; a server started with `--app` says so in its instructions too.
- `afora_catalog` returns `catalogIssues` and `replaced` with every answer, by section or by name, and no longer lists them as sections. `section: "index"` with a `name` is an error instead of ignoring the name. The README says both.
- The guide (`afora://spec/guide`) says that `"key": "id"` in `owner` is not for `create` or `register`, and that `invalid_comparison` is an `InvalidUseCaseStep` thrown while the steps run, not an issue the validator reports. The description of `afora_spec_validate` names `suggestion` among the fields of an issue.
- The context budget also measures a project that is not empty (a spec and the catalogs of four packages), with budgets for the results of `afora_catalog` and `afora_spec_read` (`bun scripts/context-budget.ts --sample` prints it), and a server started with `--app`, whose instructions and lean first call stay under 150 and 4,500 tokens. CI runs the budget test once.

### `@afora/codegen`

- More issues carry `suggestion`: a field named in `unique`, `sensitive` or `change`, the `entity` of a repository, an exception in `errors` or `ensure.error`, a dependency, a `layer`, and a `$reference` whose first name binds nothing, where `suggestion` is the whole reference with that name fixed (`"$input.id"` for `"$inptu.id"`). Codes, paths and the order of issues do not change; a test checks them against 27.1.0-beta.5.
- A suggestion names only what would pass. A misspelled `ensure.error` gets an exception the use case lists in its `errors`, never one that leads to `undeclared_error`. A repository action gets `findBy<Key>` for a unique key and `findManyBy<Key>` for another; a bare `findBy` gets none.
- A field type in the wrong case gets a suggestion across Std properties and declared types: `"Email"` gets `email`, and `"address"` a declared `Address`. A name of one or two characters gets one only when it differs in case, so `"d"` no longer suggests `id`.
- The repository actions the validator accepts and suggests come from the same list as `repositoryActions` of `afora_catalog`, and `validateSpec` has its doc comment again.

### The docs an agent reads

- [Spec issue codes](docs/reference/spec-issue-codes.md) states the `findBy<Key>` rule as the validator applies it (`id`, unique keys, slug fields, unique plugin keys), lists every action that needs no key, and says that relations stop at an entity: an entity held only through another entity is `extra_relation`.
- It gains a section, Errors while the steps run, with the codes `InvalidUseCaseStep` carries: `invalid_args`, `invalid_comparison` and `invalid_target`. `invalid_args` is also an issue of `afora_spec_validate`, for a `run` whose `args` and `params` differ in count.
- In [afora.json for an agent](docs/agent-guide.md), the examples of Exceptions and use cases and of Commands and outputs are checked as `afora.json`, and their command is renamed `Accounts`, so with the Shape example they form one valid spec.

### The agent-built evaluation

- Each scripted run of `examples/agent-built` records the version of afora it was made with (`aforaVersion`), its usage summed over its requests and an estimated cost (`costUsd`, priced with the dated table in `scripts/prices.ts`), and writes `usage.json` with the cost of each tool call. A run that fails counts the requests it recorded. A model id with a snapshot date is priced as the model it dates; a model the table does not have leaves the run without a cost, is listed in `unpricedModels` and gets a warning.
- A run can be labelled with a version (`afora_version` in the workflow, `AFORA_EVAL_VERSION` for the script), so a release candidate measured on `dev` before its version bump gets its own row. The value is checked to be a version before any model is called, and `run.json` keeps the checkout's as `checkoutVersion`.
- `eval/RESULTS.md` groups rows by the version of afora too, so runs of different releases never share a row. It gives the median and total cost of each row, the model calls and tool calls of each run, and a Cost by tool section with the calls, the median cost of a call and the total of each tool.
- The runs already published were backfilled from their transcripts by `scripts/backfill-usage.ts`, which checks every SHA-256 first and refuses an archive with a link member: $20.43 for the 60 runs of 27.1.0-beta.4 and $12.03 for the 30 runs of 27.1.0-beta.5. They are estimates; the bill is what the Console says.
- `--context code` (the workflow input `context: code`) makes an afora run in code mode: the agent gets one tool, `execute_code`, built with `codeModeTool` of `@afora/mcp/experimental` over the tools of the MCP server, and its code runs in `cloudflareExecutor` on a local `workerd`, started like any code a model wrote (as `AFORA_EVAL_SANDBOX_USER` in the workflow). An execution stopped at its time limit gets a new `workerd` for the next, so code that never yields does not stall the rest, and each `workerd` proves itself with a random value, so a run never uses another run's.
- The calls its code makes go to `tool-calls.json` in order, with `"via": "execute_code"`, so the replay is unchanged; `usage.json` counts them apart (`innerCalls`), and `run.json` records `codeMode`: executions, calls and `urn:afora:code-mode:*` problems by type. A code mode run that ends with no valid spec fails, and its `error` names the cause (`executor`, `limit`, `code` or `none`). `code` is a value of the Context column, and `--dry-run --context code` estimates a run from the reference run, three calls to an execution.
- Two follow-ups for code mode are open: #450, for `codeModeTool` to take the tools of the MCP server itself, and #451, for code mode to read a tool's plain-text failure itself; until then the script adapts both.
- The job summary of the workflow names the context of the afora runs, and no longer describes a run of one side as a comparison with the baseline.

## 27.1.0-beta.6 — 2026-12-15

The last beta of 27.1, on the context `@afora/mcp` costs an agent; the next prerelease is the release candidate. With the catalog in the prompt, as beta.5 sent it, the fixed context of an afora run goes from about 72,900 to about 13,100 tokens; with the evaluation's `--context lean`, which reads the catalog through the tools, it is about 4,400 (about 4,900 counted the way the evaluation sends it). These are estimates (characters ÷ 4) from `packages/mcp/scripts/context-budget.ts`, which no agent run has measured yet. Nothing is removed: every tool, resource and name stays, and no input is restricted. `bun run test:mcp:budget` checks the budget in CI.

### The context `@afora/mcp` costs an agent

- The input schemas of `afora_spec_validate`, `afora_spec_write` and `afora_spec_upsert` no longer inline the JSON Schema of `afora.json`: `spec` and `declaration` are any JSON object, and the server validates them as before, answering an invalid one with the same `issues` and codes. The tool definitions a client sends with every request go from ~227,000 to ~19,000 characters. New read-only tool `afora_schema`: the JSON Schema of `afora.json`, or with `kind` that of one kind of declaration, with the `$defs` it uses.
- So `inputSchema` of `afora_spec_validate`, `afora_spec_write` and `afora_spec_upsert` no longer shows the shape of `afora.json`: a client that builds a form or a constrained call from it sees any JSON object for `spec` and `declaration`. `afora_schema` serves that shape.
- The tool descriptions of `@afora/mcp` and the server instructions say in one to three sentences what each tool does, when to use it and what it returns, since a client sends them with every request: the tool definitions that shipped total 10,671 characters, from ~19,000. What they no longer say is in the documentation `afora_docs` serves: "Tools in detail" in the `@afora/mcp` README, and a new page, [Spec issue codes](docs/reference/spec-issue-codes.md), with every `code` the spec validator gives and when (`afora_docs` `reference/spec-issue-codes`).
- `afora_catalog` takes `section` and `name`, both optional: `section: "index"` lists the sections with their sizes, `section` gives one, and `name` gives the entries of a name, in a section or across them. With no arguments it still gives the whole catalog.
- The guide of the MCP server (`afora://spec/guide`) is short: the workflow, the rules that keep an application correct (the owner key named by the domain, `transaction: true` on a use case that reads and then writes, the ordering comparisons of `ensure`, one declaration at a time, the access of every operation, the repository action rules), a shape that validates and type-checks, and an index (~6,400 characters, from ~29,000). The full reference it indexes is a new page, [afora.json for an agent](docs/agent-guide.md), served by `afora_docs` as `agent-guide`.
- `afora_spec_upsert` and `afora_spec_write` take `generate`, optional: with `true`, a spec that is written is also generated in the same call, and the result of the generation comes back as `generation`.
- `@afora/codegen`: an issue carries `suggestion` when the name given was most likely meant to be one name (a Std property or declared type, a key, a repository action, a step, an `ensure` kind, a stage, a provider or a service), and its message ends with `Did you mean "<name>"?`. `SpecIssue` gets the optional field; codes and paths do not change.
- `bun run test:mcp:budget` measures what a client of `@afora/mcp` receives before writing anything (each tool definition, the server instructions, each resource) and fails when an item goes over its budget. `bun packages/mcp/scripts/context-budget.ts` prints the table, with an exact count from the Anthropic token counting API when `ANTHROPIC_API_KEY` is set.

## 27.1.0-beta.5 — 2026-12-14

The fixes and additions that came out of the agent-built evaluation. The ownership checks of the evaluation now have versions: version 2 finds the owner under the key the application chose and compares the event with the read just before the other organizer's change, and each run is scored with the version its `run.json` names, so the runs of #325 keep their numbers as measured (#423).

`ensure` compares in order: `lessThan`, `atMost`, `atLeast` and `greaterThan`, on numbers or dates, so a count against a limit keeps refusing once the limit is passed (#426). `@afora/codegen` gives the warnings of a spec beside its issues, with one rule so far: a use case that checks what it read and then writes, in a command without `transaction: true`; `afora check`, `afora generate` and the MCP tools report them, and a warning never makes a spec invalid (#425).

The MCP guide says to name the owner key by the domain, as `organizerId` (#424), and the guide and the docs say what `transaction: true` isolates on each provider, including where it does not hold a limit alone (#425). Under `strictSteps`, a `change` with `ifPresent` takes an optional value, and the code generated from it type-checks (#428).

### Warnings of a spec (#425)

- `@afora/codegen` exports `specWarnings(spec, extended?, options?)`, which gives the warnings of a spec in the shape of its issues (`{ path, code, message }`) and never throws. A warning never makes a spec invalid: `validateSpec`, `generate` and the exit codes do not change. One rule so far, `read_then_write_without_transaction`, at `commands.<Name>.useCases.<operation>`: a use case of steps that checks a value a `find` read (an `ensure` other than `exists` or `absent`) and then writes, held by a command without `"transaction": true`, where two concurrent calls can both pass the check. An `equals` or `notEquals` against `$context` (an owner check) is not counted; an ordering check against a limit from `$context` (`ensure lessThan $used $context.quota`) is. The rule looks only at the steps of the use case itself, not into a `call`ed use case or a `run` function. `ensure absent` before a `create` and `ensure exists` before an `update` are left alone.
- `afora check` and `afora generate` (and `afora-codegen`) print each warning as `warning <path>: [code] message` on standard error and still exit `0` on a valid spec; `--json` lists them in `warnings`, beside `issues` (always for `check`, for `generate` only when there are any). The reporter of `main` takes a new event, `{ kind: "warnings", warnings }`, so an exhaustive `switch` over `CodegenEvent` needs the new case; `Messages` of `@afora/cli` has a new required `warning`, which a `Messages` object written by hand must add.
- `afora_spec_validate`, `afora_spec_upsert`, `afora_spec_remove`, `afora_spec_write` and `afora_generate` return `warnings` beside `issues`; `valid` stays true, and a spec with only warnings is written and generated. The MCP guide says so in its `commands` item. See [afora.json](docs/afora-json.md#a-count-against-a-limit) and the [command line](docs/cli.md#afora-check).

### Ordering checks in `ensure` (#426)

- `ensure` takes four kinds that compare `value` with `other` in order: `lessThan` (<), `atMost` (<=), `atLeast` (>=) and `greaterThan` (>). Both sides must be finite numbers or both `Date`s (compared by time); any other pair throws `InvalidUseCaseStep` with `code: "invalid_comparison"` while the steps run. `other` is required, as for `equals` and `notEquals`, in `useCaseOf`, in `afora.json` and under `strictSteps`. A guard on capacity is `find <repo>.count` and `ensure lessThan`, which keeps refusing once the count has passed the limit, where `notEquals` let it through. The check alone does not stop two concurrent calls from reading the same count: see `transaction: true` below (#425).
- `StepEnsureKind` is wider, and the new `StepCompareKind` names the six kinds that take `other`. An exhaustive `switch` over `StepEnsureKind` in your code needs the four new cases. `afora.schema.json` lists the new kinds, `catalog().ensureKinds` lists every kind with whether it takes `other` and its rule, and the MCP guide, [Use cases](docs/use-cases.md) and [afora.json](docs/afora-json.md#a-count-against-a-limit) show the count guard.

### Owner keys and transactions in the guide (#424, #425)

- The MCP guide (`afora://spec/guide`) says to name the owner key by the domain (`"organizerId": "id"` with `"owner": { "key": "organizerId", "context": "userId" }`) and that leaving `key` out means `ownerId`, the key `ownable` adds; the plugins line and the `plugins` description of `afora.schema.json` say so too (#424). [Standard use cases](docs/std-use-cases.md) has the same advice, with an example. No runtime changes: the checks of `owner` were already the same for any key.
- The guide, the `transaction` description of `afora.schema.json`, [Commands](docs/commands.md), [Repositories](docs/repositories.md), [afora.json](docs/afora-json.md) and the [Drizzle provider](packages/drizzle/README.md#transactions) say that a use case that reads and then writes on what it read (a count against a limit) belongs in a command with `transaction: true`, and what each provider isolates: in memory and on a synchronous SQLite driver calls run one at a time; on Postgres and MySQL they run at the default isolation of the database, so a limit there needs a unique key or code, as on an asynchronous SQLite driver (libsql), whose transactions the provider does not run one at a time; DynamoDB refuses the flag (#425).
- `afora_docs` with `search` cuts each line it returns between words, around the first match outside a code span when there is one, so a match in prose is shown with its sentence (#425).

### The ownership checks of the agent-built evaluation, versioned (#423)

- The checks of `examples/agent-built` now have versions, and each run is scored with the version its `run.json` names (`"checks"`), version 1 when it names none. Version 2 fixes the two faults of the ownership check named in 27.1.0-beta.4: it finds the owner of an event under `organizer`, `organizerId`, `owner` or `ownerId` (an id or `{ id }`), and fails an event whose owner keys disagree; and it compares the event another organizer tried to change with the event its organizer read just before, so an undeclared key the organizer's own change was allowed to apply is counted under undeclared keys, not as a change by the other organizer. Runs made by the scripts from now on record `"checks": 2` (the runs of #415 included). The runs of #325 stay on version 1, so `eval/RESULTS.md` keeps the numbers as measured; it now says which version scored each run.

### Fixes

- Under `strictSteps`, a `change` step with `ifPresent: true` takes a value that may be `undefined`, such as an optional field of the input, as validation and the run already did: the code generated from such a spec now type-checks. Without `ifPresent`, or with `ifPresent: false`, the value must still be defined (#428).

## 27.1.0-beta.4 — 2026-12-14

Code mode on the server, experimental: `execute_code` in `@afora/mcp/experimental` runs the code an agent wrote in a sandbox Worker on Cloudflare, with no network, calls each tool as the caller of `execute_code` would, needs an authenticated caller by default and stops at limits of time, memory, calls, input and result, with a contract kit for any executor (#317).

Two commands of `afora`: `new package` writes a provider, sink, service or property package that passes the contract test of its kind (#324), and `dev` regenerates the code on each change of the spec and restarts the command it runs (#328).

Three new packages, each with its contract and its test kit: `@afora/mail`, in memory and over SMTP (#330); `@afora/storage`, in memory, on disk and on S3-compatible services, joined to uploads (#331); and `@afora/lambda`, which runs an application on AWS Lambda from API Gateway, a function URL or a load balancer (#332). SMTP, the disk and S3 backends and `@afora/lambda` are experimental.

The first results of the agent-built evaluation, made by a workflow started by hand: 60 runs of one model, published as measured, with the two faults of the ownership check that lowered them named beside them (#325). Two guides, coming from NestJS and from tRPC or oRPC (#326, #327), and an index of the examples (#333).

### The agent-built evaluation, run by a workflow (#325)

- `.github/workflows/eval-agent-built.yml`, started only by hand (`workflow_dispatch`), makes the scripted runs of `examples/agent-built` per model, brief and database, then evaluates them into `eval/RESULTS.md`. The key reaches one step, which writes it to a file the run script reads and removes; the code a model wrote runs as a separate user with an allow-listed environment; the runs are uploaded only after a scan finds no key in them. Transcripts are kept out of git, with their SHA-256 in each `run.json`.
- The first scripted results are committed: 60 runs by Claude Sonnet 5.5 in memory (15 per side and brief, on `fd8fe85`, plan fixed in #325 before the run), in which the baseline written without afora (same model, Hono + Zod) held every invariant in 15/15 runs on brief 2 and 0/15 on brief 3, and afora in 2/15 and 8/15. The four runtime invariants held in every afora run; ownership and capacity under concurrent purchases failed in part of them. `examples/agent-built/README.md` gives the causes, including two faults of the ownership check (#423): it does not find an owner key named `ownerId`, which fails 13 afora runs, and it counts an undeclared key the baseline accepted as a change by another organizer, which fails the 15 baseline runs of brief 3. Re-scored without them, afora ownership is 15/15 on both briefs (every invariant 10/15 and 8/15), and baseline ownership on brief 3 is 15/15 (every invariant still 0/15). The published numbers stay the measured ones. The test that compares `eval/RESULTS.md` with the runs now ignores the ids, times and tokens quoted from response bodies.

### Watch the spec: afora dev (#328)

- `afora dev [afora.json] [--out dir] [--run "<command>"]` watches the spec, every spec it `extends` by a path, the modules of the catalog flags, the `package.json` of the project and the pin of its `remotes`, and on each change runs `loadSpec`, `validateSpec`, `generate` and `writeGenerated` of `@afora/codegen`, with no generation logic of its own. A burst of changes is gathered into one, and an editor that renames a temporary file over the spec is seen as a change of the spec.
- An invalid spec prints its problems as `check` does and writes nothing; a file `generate` would refuse prints `refused <path>: <reason>` and writes nothing. In both cases the command of `--run` keeps running. After a generate that wrote or removed a file, the command is restarted: SIGTERM to its process group, then SIGKILL after 5 seconds, so nothing it started is left behind; when nothing changed, it is not restarted. `--run` goes to the shell as written and is never built from the spec.
- It reads and watches only the directory of the spec: a catalog module outside it exits `1`, and an `extends` outside it is refused, except, in a workspace, an `extends` that names a package inside the workspace (hoisted or linked). Ctrl-C, SIGTERM and SIGHUP stop the command before `dev` ends, and an error that ends `dev` kills its process group. Exit `0` on Ctrl-C. One line per event, colored in a terminal, one JSON object per line with `--json`. `node:fs` `watch` and `node:child_process` are used only in `@afora/cli`. Tested on a temporary project on Bun, and on Node 22 in CI (`bun run --cwd packages/cli test:dev:node`). See [afora dev](docs/cli.md#afora-dev).

### Write a package: afora new package (#324)

- `afora new package <name> --kind provider|sink|service|property [--dir path] [--license]` writes a package for afora that builds with `tsc`, passes the contract test of its kind with `bun test`, and, for the kinds a spec names, is found by `afora check` once a project installs it. The package has a `package.json` (ESM, `exports` with types, `files`, `@afora/core` and `typebox` as peers with the range of [Packages built on afora](VERSIONING.md#packages-built-on-afora), the keywords `afora` and `afora-<kind>`, and the `"afora"` field codegen reads), a `tsconfig.json`, `src/index.ts`, `tests/contract.test.ts`, a README, a `.gitignore` and, with `--license`, an MIT `LICENSE`.
- By kind: `provider` is a factory made with `providerOf` over a `Map`, with the query rules `selectRows` and `matchesQuery`, tested by `providerContract`; `sink` is a sink made with `sinkOf` that serves HTTP through `compileRoutes` with a standard `fetch`, tested by `httpProviderContract`; `service` is an interface, an implementation in memory, a `serviceOf` declaration and a builder made with `serviceFactoryOf`, tested by `serviceContract`; `property` is a property made with `propertyOf` and a `blueprintPluginOf`, tested by `propertyContract`. `src/` imports no `node:` module, `Buffer` or Bun API.
- It refuses, with exit `1` and nothing written, a name npm does not take, a name that gives no valid identifier for the code, takes a built-in catalog name or would give code that does not compile (a declaration that repeats an import or a global the template uses, a reserved key of the context), a `--dir` outside the current directory and a target that exists and is not empty. No file is overwritten and there is no `--force`. It never installs, runs `git` or uses the network; it prints the commands to run next. In a terminal it asks for the kind with a select; `--json` gives one document.
- The templates ship in `@afora/cli` (`templates/`). The command and its flags are stable; the content of the templates may change in any minor release. `bun run test:new-package` writes each kind from the packed builds, runs its test, `tsc` and a scan of `src/`, and `afora check` on a spec that names it; CI runs it in the packages job. See [Command line](docs/cli.md#afora-new-package).

### `@afora/mail`: a mail service with its contract, in memory and over SMTP (#330)

- A new package, `@afora/mail`, the contract of a mail service independent of the way a message is sent: `MailService` (`send(message)` gives `{ id }`), `MailMessage` (`from`, `to`, `cc`, `bcc`, `replyTo`, `subject`, `text`, `html`, `attachments`, `headers`; an address is a string or `{ name, address }`) and `Mail`, the service `serviceOf<MailService>("mail")`. `MailMessageBlueprint` and `MailResultBlueprint` let a use case take a message as input. See [Mail](docs/mail.md).
- Checks before sending, in a pure function, `checkMail(message, { from?, limits? })`, which gives the checked message or every issue: CR, LF or NUL in the subject, an address, a display name, a header or an attachment name; an address the Std `email` property rejects; the reserved headers (`From`, `To`, `Cc`, `Bcc`, `Reply-To`, `Subject`, `Date`, `Message-ID`, `MIME-Version`, `Sender`, `Return-Path`, `Content-*`); more recipients (50) or attachments (10, 10 MiB) than the limits, which a service lowers or raises. `mailServiceOf({ name, from?, limits?, deliver })` makes a service that runs them before its own code, so an invalid message throws `InvalidMail` and reaches no server. `bcc` is never written as a header.
- `renderMail` writes the message as RFC 5322 text with MIME, only ASCII: RFC 2047 headers, quoted-printable bodies, `html` as an alternative, attachments in base64.
- `@afora/mail/testing` has `memoryMail()`, which keeps each message in an `outbox` a test reads (and `clear()`s), and `mailContract({ describe, it, expect }, settings)`, the contract test kit, built on `serviceContract`. The memory service, `smtpMail` against a scripted server and a fictitious provider pass it; a service that skips the checks fails it.
- `@afora/mail/smtp`, experimental, has `smtpMail({ host, port?, secure?, auth?, from?, insecure?, tls?, name?, timeout?, limits? })`. It speaks SMTP over `node:net` and `node:tls`, looked up when a message is sent (a runtime without them, as Workers, gets `MailTransportFailed` that says so): EHLO, STARTTLS, AUTH PLAIN or LOGIN, MAIL FROM, RCPT TO (`bcc` included), DATA with dot-stuffing, QUIT. TLS is required, implicit or by STARTTLS, unless `insecure: true`, and the certificate is always verified. The credentials come from an environment of the process variables `auth` names, never from the options. It is named in the package's `"afora".services` field, so an `afora.json` uses it as `{ "use": "smtpMail" }`. It is promoted to stable when the kit also passes against a real SMTP server in CI: the new `integration` job of the CI runs it against Mailpit over STARTTLS with AUTH, outside the required checks.
- Exceptions of the layer `service`: `InvalidMail`, `MailRejected` (with the SMTP code), `MailTransportFailed` (with the cause) and `InvalidMailOptions`.
- `@afora/mail` is built, tested and published with the other packages; `bash scripts/release-setup.sh` has to be run once by hand for it before its first publish.

### `@afora/storage`: file storage, joined to uploads (#331)

- A new package, `@afora/storage`, the contract of a file storage independent of any backend: `StorageService` with `put(key, blob, { contentType? })` (gives `{ key, bytes, contentType }`), `get(key)` (a `Blob` with its content type, or `undefined`), `delete(key)`, `exists(key)` and `url(key, { expiresIn? })` (a signed or public URL, or `undefined`). `Storage` is the service `serviceOf<StorageService>("storage")`. See [File storage](docs/storage.md).
- A key is a relative path of safe segments, and the contract checks it before any backend runs: a key with `..`, an absolute path, a backslash, a colon, NUL or another control character, an empty segment, a segment that starts with a dot, or more than 1024 bytes is refused with `InvalidStorageKey`. `storageOf(backend)` makes a storage from what a backend implements and holds every backend to that rule; it also refuses a body that is not a `Blob`, a content type that is not a media type and an `expiresIn` out of 1..604800 (`InvalidStorageRequest`), and turns an error of the backend into `StorageTransportFailed` with its code, never its message. `getOrThrow(storage, key)` throws `StorageObjectNotFound`. The exceptions are of the layer `service`.
- `keyOf(prefix, mediaType?)` makes `<prefix>/<id>.<extension>`: the id from the id generator of the runtime (a UUID v7 by default, or the one of `configure({ idGenerator })` and `withRuntime`), the extension from the media type the input already checked, never from the client's file name.
- `@afora/storage/testing` has `memoryStorage()` and `storageContract({ describe, it, expect }, settings)`, the contract test kit, built on `serviceContract`. A backend written for the tests from the public entries alone passes it too.
- `@afora/storage/std`, experimental, has `localStorage({ directory })` (over `node:fs`, reached through `process.getBuiltinModule` on first use; every key resolves inside the directory, a symbolic link that leads outside is refused, keys that differ only in case stay two files on macOS and Windows, and a write goes through a temporary file, synced and renamed) and `s3Storage({ bucket, region, credentials, endpoint?, forcePathStyle?, insecure? })` (S3, R2, MinIO and other compatible services over `fetch`, signed with SigV4 through Web Crypto, with presigned URLs; an `http:` endpoint only on loopback, or elsewhere with `insecure: true`, dangerous). Their catalog builders, `localStorageService` and `s3StorageService`, are named in the package's `"afora".services` field; the S3 credentials come from `S3Credentials`, an environment of `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`. `localStorage` is promoted to stable when the kit passes on Linux, macOS and Windows paths in CI, and `s3Storage` when it passes against a real S3-compatible server in a required CI job.
- The signer is checked against the public SigV4 test vectors of AWS, and `s3Storage` against exchanges written from the S3 API reference. The CI job `integration` runs the kit against MinIO, next to the mail kit against Mailpit; it is informative, outside the required checks.
- The recipe [Uploading a file to a storage](docs/recipes/file-upload.md) uses the package: the use case stores the file under a key of `keyOf` with the type `ctx.fileOf` checked, and a test uploads through a Hono output and reads the file back.
- `@afora/storage` is built, tested and published with the other packages; `bash scripts/release-setup.sh` has to be run once by hand for it before its first publish.

### `@afora/lambda`: run an application on AWS Lambda (#332)

- A new package, `@afora/lambda`, experimental. `lambdaHandler(app, { start?, requestId?, maxBodyBytes? })` takes anything with `fetch(request)` (the Hono app an `@afora/hono` output builds, or any other) and gives a Lambda handler for API Gateway REST (payload 1.0), an HTTP API (payload 2.0), a function URL and an Application Load Balancer. The source is detected from the event; any other event throws `UnsupportedLambdaEvent`.
- The URL is built from the fields of the event (the domain name, or the `Host` an ALB received, checked to be a host), never from `X-Forwarded-*`. The query string is rebuilt as received, `multiValueHeaders` and `multiValueQueryStringParameters` are read when present, and the cookies of payload 2.0 become the one `Cookie` header. A base64 body is decoded to bytes (multipart uploads with `ctx.fileOf` work); invalid base64 is a 400 and a body over `maxBodyBytes` (6 MiB, the payload limit of a synchronous invocation) a 413, without calling the app. `maxBodyBytes` must be an integer greater than 0 (`InvalidLambdaHandlerOptions` otherwise); behind an ALB, `1_000_000`.
- `start` (the application) is started before the first request and kept for the execution environment; a failed start fails that invocation and is tried again on the next. A request without a valid request id gets the `awsRequestId` of the invocation in the header the output reads (`x-request-id`, or the one `requestId` names); one the client sent is kept.
- The app gets `{ event, context, source }` as the second argument of `fetch`; with Hono it is the `env` of the context, and `lambdaOf(scope.native)` reads it in a factory of services. No change to `@afora/core` or `@afora/hono` was needed.
- Responses are text for text types (and bodies without a type) that are valid UTF-8, and base64 otherwise (and whenever a `content-encoding` is set); `Set-Cookie` values go to `cookies` (payload 2.0) or `multiValueHeaders` (REST, ALB); an ALB target group without multi-value headers gets a 500 problem naming `lambda.multi_value_headers.enabled` when a response sets several cookies, never one of them in silence.
- New recipe [Running on AWS Lambda](docs/recipes/lambda.md), with the bundle, the `nodejs24.x` runtime, the variables and the cost of a cold start, and `examples/lambda-deploy`, a SAM template that exposes one function through the four sources, with a `RECORD_EVENTS=1` mode that logs each event to record real ones, its credential headers and cookies redacted. `bun run deploy` and `bun run destroy` in the example deploy and delete it with one command each. [Runtime](docs/runtime.md#deploying) points to it. It becomes stable once CI checks the handler against recorded events of the four sources and the recipe has been deployed by a maintainer.
- `packages/lambda/tests/fixtures/real` holds 20 events recorded from a real deploy of `examples/lambda-deploy` on the four sources (an ALB without multi-value headers excepted), made anonymous by `packages/lambda/scripts/anonymize-events.ts` and replayed by the tests; they showed that a function URL sends a `cookie` header beside `cookies` (the deploy redacted the values of both, so the fixtures carry the cookies the request sent), which the handler would have joined twice: `cookies` now replaces the header.
- `@afora/lambda` is built, tested, type-checked and published with the other packages, and `bun run smoke` runs its build on Node; `bash scripts/release-setup.sh` has to be run once by hand for it before its first publish.

### Code mode on the server, experimental (#317)

- `@afora/mcp/experimental` has `codeModeTool(mcp, { executor, limits, logger, tracer, allowAnonymous })`: the tool `execute_code` (input `{ code: string }`) beside the tools of an `mcpTools` output, with `register`, `server` and `fetch` that serve both. An agent sends the body of an async function that calls the tools as functions, typed by `toTypeScript`, and gets back the one value it returns. `mcpTools` does not register it: it exists only when the host builds it.
- `execute_code` needs an authenticated caller by default: with no principal (`extra.principal`, else the authenticator of `mcp`) it answers the same 401 problem as an operation with an `access`, before the code reaches the executor. The authenticator is asked about the same operation the HTTP gate asks about, one the server serves, and an authenticator that fails otherwise, whatever it throws, answers the gate's 500 `InternalError` problem. The HTTP gate of `mcpTools` reads a throw the same way: a thrown value that is not an `Error` and not named `Unauthenticated` is now that 500 too, where it was a 401. `allowAnonymous: true` lifts this for a local server whose one caller is trusted; it is documented as dangerous.
- Each tool function calls `mcp.call(name, input, extra)` with the `extra` of the caller of `execute_code`, so validation, `access` and masking apply to each inner call as to an outer one; a problem (the same 401 or 403 as outside) is thrown in the code as a `ToolError`. The code cannot choose another caller.
- Limits with defaults: time (5 s), memory (64 MiB, as far as the executor can bound it), inner calls (50), result (64 KiB), code (64 KiB) and the input of one inner call (`inputBytes`, 256 KiB). An input over `inputBytes` refuses that call with a 413 before the tool sees it, measured before it is copied; `cloudflareExecutor` measures it in the sandbox, where it is written as JSON text, and again in the host before parsing it. Exceeding another ends the execution with a 429 problem naming the limit; the host applies the time, call and result limits itself. A limit does not roll back inner calls already started: the answer waits a short while for them and counts them in the problem (`pendingCalls`, `unsettledCalls`). A result the host cannot write back as JSON is a 422 problem, never an exception. Each execution and each inner call is logged and traced with the request of the outer call, with no input, result or code.
- `Executor` is the interface of the sandbox. `cloudflareExecutor({ loader })` runs each execution in a new Worker of Cloudflare's Dynamic Worker Loader, with no network (`globalOutbound: null`), an empty `env`, the globals cut to `CODE_MODE_GLOBALS` and code that names `import` or `export` refused wherever it is not a property name right after a single `.` (an `export ... from` at the top of the module would load one). What the sandbox sends back, a result or the message of an error, is capped inside it with built-ins taken before the code runs, so code that replaces `String` or `TextEncoder` cannot send the host more. A failure of the sandbox Worker is reported as a memory or time limit only when it is the platform's own limit error; any other is an execution error. `workerd` run locally enforces no CPU or memory limit: a host there is open to a denial of service, so serve `execute_code` from Cloudflare.
- `@afora/mcp/testing` has `executorContract({ describe, it, expect }, create, options)`, the kit of an executor: functional cases, no network, file, module loading or code from strings, the globals against the allow-list, the four limits, hostile results and no call after the end. CI runs it against `cloudflareExecutor` on `workerd` with a Worker Loader binding (`bun run test:mcp:workerd`); `workerd` run locally enforces neither the CPU nor the memory limit, so those two cases run against an executor over Node written for the tests.
- Experimental, outside the compatibility policy: promoted when the `/rc-hunt` of this surface closes with no open finding and the kit passes for `cloudflareExecutor` in CI. `docs/building-with-an-agent.md` now says where afora runs code an agent wrote, and only there. See [Code mode](packages/mcp/README.md#code-mode-experimental).

### Docs

- An index of the examples (#333): `examples/README.md` has one row per example (what it shows, what it is for, how to run it from the root, which test keeps it honest) and says which example each `create-afora` template is closest to. `examples/blog` and `examples/interop` get a README. The blog's README has "Taking it out of the repository" (the `tsconfig.json` to replace, the `@beta` packages to install, `afora generate`). Its steps were tried against 27.1.0-beta.3. `docs:links` covers `examples/**/README.md`, and `bun run test:examples-index` fails when a directory of `examples/` with a `package.json` has no row in the index.
- Coming from NestJS (#326) and Coming from tRPC or oRPC (#327): two guides in the structure of Coming from Hono + Zod. `docs/coming-from-nestjs.md` writes the registration endpoint in NestJS 12.6.3 and in afora, maps DTOs, serializers, providers, modules, guards, filters, interceptors, swagger, CQRS and testing modules to their afora counterparts, says what NestJS does well (each point linked to its documentation) and when to stay. `docs/coming-from-rpc.md` shows one operation in tRPC 11.28.0, oRPC 1.17.3 and afora with `contractOf` and `clientOf`. What you can keep is tested in `examples/interop/guides`: an `@afora/express` output on the Express app Nest runs on, an afora blueprint in Nest's `StandardSchemaValidationPipe`, a tRPC procedure that calls a use case, whose declared exception arrives with its status through `statusOf` and the `meta` of the procedure (409 `CONFLICT` from `statuses`, 422 otherwise), and an oRPC procedure and contract with an afora input.
- `examples/interop` pins NestJS, `@trpc/client`, oRPC, `class-validator`, `class-transformer` and Express. Its `tsconfig.json` still extends the root one and adds `experimentalDecorators` and `emitDecoratorMetadata` for the NestJS files (Bun applies the first through `extends` only with the second), and `bun run test:interop` type-checks `examples/interop/guides` with `bun check` before it runs the tests. `biome.json` accepts parameter decorators.

## 27.1.0-beta.3 — 2026-12-10

### Start a project: create-afora (#320)

- A new package, `create-afora`, which `bun create afora my-app` and `npm create afora my-app` run. It makes the directory from one of three templates, each a small, complete project with the domain of the quick start (a `User`, a `Register` use case, an HTTP API on Hono): `memory` (in memory), `drizzle` (SQLite through `@afora/drizzle`, the tables generated by codegen as `src/domain/schema.ts` and migrated by drizzle-kit) and `dynamodb` (one table through `@afora/dynamodb`, DynamoDB Local in development, with the step that creates the table).
- Each template has an `afora.json` with its `$schema`, the code `afora generate` gives for it (committed), a `package.json` (with `@afora/codegen`, which holds the `$schema`, as a direct dependency) with the scripts `check` (`afora check && afora generate --check`), `generate`, `typecheck`, `test` and `start`, without catalog flags (#318), a `tsconfig.json`, one test, a README, a `.gitignore` and a `.yarnrc.yml` (`nodeLinker: node-modules`, for Yarn 2 and later); `drizzle` also has a `pnpm-workspace.yaml` that lets pnpm run the install script of esbuild. The `@afora/*` versions are those of the release that publishes `create-afora`: `setVersion` of `scripts/release-channel.ts` writes them in the templates too (`pinOf`: the exact version of a prerelease), and a push to `dev` that changes a template publishes the Next.
- In a terminal it shows the interface of `afora` (`@afora/cli/ui`): the banner, a select of the templates, the copy as a step and a box of next steps; outside one, plain text. `--template` chooses, `--yes` takes `memory` without asking, and without a terminal and without either it exits `2` with the usage instead of waiting.
- It refuses, with exit `1` and nothing written, a name that is not a valid new package name (a path separator, a scope, `.` and `..` included), a target that is not empty (listing what is there), a file or a symbolic link at the target, and `--install` when `npm_config_user_agent` names no known package manager. It never writes into the target and never follows a link: the template is copied into a new directory beside it (`mkdtemp`, directories without `recursive`, files with `wx`), which is then renamed to the target, so a target that changed after the check gets nothing and a copy that fails leaves nothing behind. With `bun create`, the long flags (`--template`, `--yes`, `--version`) are the ones that pass. `--install` runs the install of the package manager that ran it (`bun`, `npm`, `pnpm` or `yarn`) and nothing else; nothing else is run and no network call is made.
- `bun run test:create-afora` makes each template from the packed builds of the repository, runs `check` and `generate` (the generated files must equal the committed ones), the type check and the tests of the template on Bun, and the application built for Node 22; CI runs it in the packages job. `bun run smoke` runs the binary on Node. See [Command line](docs/cli.md#start-a-project-create-afora).

### `@afora/payments`: payments over any gateway (#316)

- A new package, `@afora/payments`, the contract of a payment service independent of any gateway: `PaymentGateway` (`charge`, `find`, and the optional `capture`, `refund`, `subscribe`/`cancel` and `verifyWebhook`), `Payment`, `Charge`, `Refund`, `Subscription` and `PaymentEvent` (`paid`, `failed`, `refunded`, `subscription.cancelled`, each with its `method`). Amounts are `moneyOf` values. `Payments` is the service `serviceOf<PaymentGateway>("payments")`. See [Payments](docs/payments.md).
- Payment methods are plugins: `paymentMethodOf({ name, input, instructions, currencies?, capture?, check? })`. `charge(intent)` takes the method and gives the instructions of that method, typed by it. `card` gives a `redirectUrl`; `pix` follows the specification of the Banco Central do Brasil: BRL only, no capture, a txid of 26 to 35 letters and digits, an immediate charge or one with a due date, a BR Code checked with its CRC16 before the payer sees it, and refunds by `endToEndId`. `readBrCode`, `brCodeOf`, `crc16`, `isTxid`, `isEndToEndId` and `txidOf` are exported.
- `paymentGatewayOf({ name, methods, charge, find, capabilities })` makes a gateway. Before the gateway's own code runs, it refuses with `InvalidPaymentRequest` an amount that is not a positive integer, a currency the method does not take, an input its blueprint rejects, a capture above what was authorized, and a refund above what was captured or in another currency. A method it does not take throws `PaymentMethodNotSupported`, and a capability it does not declare `PaymentCapabilityMissing`. The exceptions are of the layer `service`; a webhook it does not trust throws `InvalidWebhookSignature` of `@afora/core`.
- `paymentRouterOf({ card: a, pix: b })` joins gateways into one service: each method goes to its gateway, a method with no route throws `PaymentMethodNotSupported`, and each webhook goes to the gateway of its route.
- `@afora/payments/testing` has `memoryGateway()` (card and Pix, every capability, no network) and `paymentGatewayContract({ describe, it, expect }, settings)`, the contract test kit, built on `serviceContract`. It tests only what a gateway declares.
- `@afora/payments/std`, experimental, has `stripe(...)` (card over Stripe's HTTP API through `fetch`, with webhooks verified by `verifyWebhook` of `@afora/core/adapters`) and its catalog builder `stripePayments(...)`, named in the package's `"afora".services` field; and `apiPix(...)`, a gateway over the Pix API specification for any provider that follows it, with OAuth2 client credentials and mutual TLS from the `fetch` the application passes. Each is promoted to stable when the kit also passes against the provider's test mode or sandbox in a scheduled CI job. A gateway published by a third party exports a gateway made with `paymentGatewayOf`, runs the kit, and names itself in its own `"afora".services` field.
- `capture` and `refund` read the payment again with the gateway's `find` and check the amounts, the currency, the status and the `endToEndId` it holds; a copy of the payment that disagrees with them (an older one, or one edited) is refused with `InvalidPaymentRequest`. The refund id rule of 1 to 35 letters and digits is Pix's; other methods take any id of 1 to 255 characters.
- Capabilities of a router are per method: `has(capability, method)` answers for the route of `method`, and a capture or refund whose route lacks the capability throws `PaymentCapabilityMissing`. `paymentsOf(...methods)` types the `"payments"` service for methods of third-party packages; `Payments` is `paymentsOf(card, pix)`. `charge` requires `input` in its type when the method's input has a required field.
- Captures and refunds of one payment run one at a time within a process (the provider keeps the cap across processes); what `find` gives is checked (`InvalidPaymentResponse` for nothing, a malformed payment or another id); `has(capability, method)` follows the method's rules; `readBrCode` refuses field `63` before the end and a location in a BR Code that is not dynamic; one Stripe refund gives one `refunded` event.
- The kit exercises each declared capability and reads its effect back with `find`, `capture` and `refund` per method; `settle` is required when a gateway declares `capture` or `refund`, `subscription` when it declares `subscribe`, and `unexercised` names on purpose what a test account cannot exercise.
- The Stripe adapter converts amounts between ISO 4217 minor units and Stripe's own form (ISK and UGX as a multiple of 100, MGA in whole units) and refuses before any call an amount with no exact form there; a `refund.created` or `refund.updated` event is `refunded` only when the refund succeeded. The webhook options of `stripe` and `apiPix` are checked when the adapter is made.
- `webhookOptionsIssue(options, where)` in `@afora/core/adapters`: the check `http({ webhooks })` makes of one webhook entry, for an adapter with webhook options of its own. Additive.
- `@afora/payments` is built, tested and published with the other packages; `bash scripts/release-setup.sh` has to be run once by hand for it before its first publish.

### Packages built on afora (#321, #322)

- **Docs.** [Packages built on afora](VERSIONING.md#packages-built-on-afora) in `VERSIONING.md` says what a package that is not ours may import, why `@afora/core` and `typebox` are peers and which range, what the core promises within a major, what a package must not do, how it checks itself with the contract kits, and that the `"afora"` field of `package.json` is part of the contract of `@afora/codegen`; "What is the contract" now lists every export of `@afora/core/testing`. [Writing a package](docs/writing-a-package.md) has the kinds of package with their builder, entry, kit and catalog key, a worked repository provider (`examples/interop/writing-a-package/`, which passes `providerContract` in `bun run test:interop`), naming and the keywords `afora-provider`, `afora-sink`, `afora-stage`, `afora-plugin` and `afora-service`.
- Each package under `packages/` carries the keyword `afora` and its kind (`afora-provider`, `afora-sink` or `afora-tool`); `bun run test:packages` checks it for every package, and that the builders and kits of the guide are exported from the entries it names.

### Deployed afora applications as services, by URL, as data (#315)

- `afora.json` takes `remotes`, additive for `version: 1`: `{ "payments": { "spec": "https://payments.example.com/.afora/contracts", "baseUrl": "https://payments.example.com", "headers"?: { "authorization": { "env": "PAYMENTS_TOKEN", "prefix": "Bearer " } } } }`. A remote is a service of the application: a use case lists it in `dependencies` and calls it typed by its contracts, and `describe()` lists it. `afora.schema.json` gains the key; `validateSpec` checks it without reading anything (`invalid_remote_url`, `remote_credential`, `invalid_remote`, `duplicate_name`). Credentials are named as environment variables of the caller, never written in the spec or the document. See [Deployed applications as services](docs/afora-json.md#deployed-applications-as-services).
- `afora generate` (and `afora-codegen generate`) reads the document of each remote, an `https:` URL (`http:` only to the machine itself) or a JSON file of the project, at most `--max-bytes` within `--timeout`, following a redirect only to the same origin. It refuses a document with code with `remote_code` (a key `import`, `run`, `fn`, `use`, `handler`, `steps`, `implementation` or `extends` where the spec gives it that meaning; a field name, a variant tag or a value of data is never code), validates it as a spec, writes `remotes/<name>.contracts.ts` and a `remoteServiceOf` service in `remotes/<name>.ts`, binds it in `application.ts`, and pins the document with its sha256 in `afora.remotes.lock.json` beside the spec. Any refusal (a `file:` or `javascript:` URL, `http:` to another host, a body too large, a timeout, a redirect to another origin, a pin that is a symbolic link or leaves the project) exits `1` and writes nothing. A use case of a remote that a client cannot call is printed as `skipped`, as `afora client` prints it. A remote named with a reserved word of JavaScript is `invalid_name`.
- `afora check` (with `--out`, where `generate --out` wrote) and `generate --check` read the pin, never the network, and `generate --check` reports a pin no remote needs as stale: a missing, stale or hand-edited pin fails, and a file of a remote that differs from what the pin gives is printed as a diff. `afora_generate` of `@afora/mcp` generates the services from the pin and answers `remote_unpinned` without one; no MCP tool reads the network. `generate()` takes the pinned documents as `options.remotes`; `remoteDocumentIssues`, `remoteDocumentsOfPin`, `remotePinPath` and `documentHash` are exported.
- Not done, by decision: no TypeScript or JavaScript is downloaded, nothing of a document is passed to `import()`, `eval` or `new Function` or compiled (a test reads the fetch path to keep it so), and a remote cannot `import`. `afora client --from <url>` goes through the same fetch path and the same `remote_code` refusal: an `http:` URL to another host, a URL with credentials, a redirect to another origin and a document with code now exit `1`.

### Another application as a service (#314)

- `remoteServiceOf(name, contracts, { transport, requestId? })` in `@afora/core` makes a service from the contracts of another afora application. Its value is the client `clientOf` gives for them, typed by `ContractInput` and `ContractResponse`, so a use case lists it in `dependencies` and calls `this.dependencies.payments.Charge({ ... })`. An application binds it with its `factory` (`services: { payments: Payments.factory }`); `describe()` reports it as `{ kind: "service", ref: name }`, an application without it throws `UnregisteredUseCaseDependency`, and `execute({ payments: fake })` replaces it, as for any service. `transport` is a transport, or a function of the scope of the call that makes one (the address of the callee from an environment); a function that throws fails the call. See [Another application as a service](docs/use-cases.md#another-application-as-a-service).
- A problem that names a declared error of the contract is raised as that class, of layer `Service`, with a frame naming the remote call (`payments.Charge`) after the frames of the caller. Any other answer, and a transport that fails, is one `ContractCallFailed` of layer `Service` with the `status`, the `problem` and the error of the transport as its cause; an input or a response the contract refuses is a `ContractCallFailed` too, its cause the `InvalidBlueprintValue`, so a sink of the caller answers 500 with a masked detail rather than a 400 with the paths of the callee's response. A `transport` function that gives something other than a transport fails the call with `InvalidClientDeclaration`.
- When the callee runs with `debug`, the frames of the trace text of its problem follow the frame of the remote call in `trace` and `toString()`, in order, so the trace of the exception no longer ends at the HTTP edge. They are not exceptions of the chain: `origin`, and the status and the problem a sink gives, are the same with or without `debug` on the callee. Each is marked `remote: true` in `trace` and `toJSON()` (`ExceptionFrame` gains the optional `remote`) and `(remote)` in `toString()`; line breaks and control characters become spaces, and at most 32 frames, 1,000 characters per message and 16 KB in all are kept. Exceptions without a remote cause print and serialize as before.
- Each call sends the request id of the use case call in `x-request-id` (`requestId: "<header>"` names another, `false` sends none): the `requestId` of the context of the call, else one made for the call, the same for every remote call of that use case call, across services and child use cases. `ServiceScope` gains `requestId`, so the factory of any service reads it; an invalid one (in the context, or in a scope made by hand) is replaced by a fresh id. The callee reads it into its context with `context.headers` of its HTTP sink, and the logger of the caller writes a `remote-service` line (debug) per call with the service, the call, the request id, the outcome and the time.
- The types `RemoteService<Contracts>` and `RemoteServiceOptions`. Stable, as `clientOf` and `serviceOf` are.

### Contract tests for properties and use case plugins (#323)

- `propertyContract(runner, Property, { valid, invalid, stored?, converts? })` in `@afora/core/testing` checks a property against what records, stores and schema tools rely on: valid inputs construct and parse to the same value with `safeParse` and `~standard.validate`; the stored value is accepted again unchanged, as reading a row back does (a `preHandle` that hashes again fails here, naming the property), and so is what the `convert` of a `PropertyInput` gives, for `converts`, the `valid` inputs its `accepts` takes and the demo value of `accepts` (the case fails when there is none of them); invalid inputs throw `InvalidPropertyValue` (or another exception of layer `property`, `PropertyRequired` for `undefined`) and parse to issues without throwing; `demo()` is valid; `with(...)` keeps the flags and the static members; a sensitive property is masked by `toJSON()` of a record (an input stored as `undefined` is skipped); and `jsonSchemaOf` accepts the JSON of every stored value (a file, or a stored value that is itself a bigint, a symbol or a function, is skipped; one whose JSON throws fails, and so do valid inputs none of which has JSON). A sensitive property must have a valid input stored as a value, and `converts` must be a list of inputs its `accepts` takes. Every Std property passes it.
- `useCasePluginContract(runner, plugin, { target, options?, missing? })` checks a use case plugin: the shape of `toJSON()`, one class per repository and equal options and its `useCaseOriginOf`, a class that registers in an application which describes it, `UseCaseUnavailable` with `details.missing` for a repository that lacks what `requires` names, `InvalidUseCasePlugin` for options that are not a plain object, and `resolve` of a catalog by name and by `name@version`. Every plugin of `StdUseCases` passes it.
- Both follow the calling convention of `providerContract` (`ContractRunner` first), import nothing of the Std catalog and use only Web APIs. The types `PropertyContractOptions` and `UseCasePluginContractOptions`. A case added later is a minor change, listed here, since it can fail a package that passed before. See [Properties and use case plugins](docs/testing.md#properties-and-use-case-plugins); the custom property recipe and [Plugins](docs/use-cases.md#plugins) run them.

### Package catalogs by convention (#318)

- A package states the providers, stages, event policies and services it gives in an `"afora"` field of its `package.json`: `{ "providers"?: [...], "stages"?: [...], "policies"?: [...], "services"?: [...] }`, each entry as the catalog flags take it, `module` defaulting to the package and a relative one being a path inside it. `@afora/drizzle`, `@afora/dynamodb`, `@afora/hono`, `@afora/fastify`, `@afora/express`, `@afora/elysia`, `@afora/ws` and `@afora/mcp` have it, generated from the arrays they export (`bun scripts/afora-fields.ts`), and a test in each keeps the two equal.
- `discoverCatalog(root)` of `@afora/codegen` reads the field of each package the project lists in `dependencies` or `devDependencies`, and of the project's own `package.json`, as JSON: nothing is imported. It reads only from `<root>/node_modules` and only a package really inside the root: a dependency of a dependency, a package linked from outside the root and a `module` that leaves its package are not read. Each entry carries its `package`. A field that is not an object is an `invalid_afora_field` issue; a bad entry and a name two packages give are `invalid_provider_catalog`, `invalid_stage_catalog`, `invalid_policy_catalog` or `invalid_service_catalog` issues naming the packages, and nothing is chosen silently. `mergeCatalogs` adds the catalogs of the flags.
- A `module` or `tables.module` of a dependency's field is refused, as an issue of the catalog, when it could leave the package or is not a package: a `..`, `.` or empty segment (`evil/../../outside.js` too), a `%` (`./a/%2e%2e/x.js`), `?`, `#`, backslash or control character, an absolute path, a URL or scheme (`file:`, `data:`, `node:`) and a module built into the runtime (`fs`, `bun`).
- `afora-codegen check`, `generate`, `validators`, `client` and `diagram`, and `afora-mcp`, use it by default: a project that installs `@afora/drizzle` and `@afora/hono` validates `{ "use": "drizzle" }` and `{ "sink": "hono" }` with no flag. `--providers`, `--stages`, `--policies` and `--services` add to it, an entry of a flag replacing a found one of the same name with a line that says so, and `--no-discover` turns it off. `afora_catalog` re-reads it on each call, so a package installed while the server runs is listed without a restart, with its `package`. `afora.schema.json` is unchanged. See [Catalogs](docs/cli.md#catalogs).

### One command line: `@afora/cli` (#319)

- A new package, `@afora/cli`, with one binary, `afora`: `check`, `generate [--check]`, `extract`, `schema lock|check`, `validators`, `diagram`, `client`, `init` and `mcp`, plus `--version` and `--help`. Each command runs `main(argv)` of the package that owns it, which `@afora/codegen/cli` and `@afora/mcp/cli` now export, so `afora check|generate|extract|schema` give the output and exit code of `afora-codegen`. The arguments are parsed once with `parseArgs`: an unknown command or flag exits `2` with the usage on standard error, `--help` exits `0`.
- `@afora/codegen` is a dependency at the same version, and `@afora/mcp` an optional peer: without it, `afora mcp` exits `1` and prints the command that installs it. `afora` never installs a package, never runs `npx` or `bunx`, and never looks for a command on the `PATH`. `afora --version` prints the versions of `@afora/cli`, `@afora/codegen` and `@afora/mcp` and of the `@afora/core` the project resolves, with a warning when it is outside the peer range.
- `afora-codegen` and `afora-mcp` stay, with the same arguments and output; their usage names the `afora` equivalent. The README and [Command line](docs/cli.md) now use `afora` (`bun add -d @afora/cli`), with the old binaries as aliases. `bun run smoke` runs `afora --help` and `afora check` on Node.
- `main(argv, { bin })` of `@afora/codegen/cli` takes the command that was typed, and `afora` passes its own: the usage and the hints (`run afora generate`, `write it with afora schema lock`) name it, and `afora init` writes `afora check && afora generate --check` (as does any `init` in a project that lists `@afora/cli`). With an isolated linker a project that lists only `@afora/cli` has no `afora-codegen`; calling it directly needs `@afora/codegen` as a direct dependency.
- When a package that `@afora/codegen` or `@afora/mcp` imports is missing (a peer such as `@afora/core` or `typebox`), `afora` names that package and its install command, not `@afora/codegen`; a subpath it lacks (an older `@afora/core`) says that the package is too old.
- The first publish (`scripts/release-setup.sh`) and the release workflow pin every `workspace:` range of the packages to the released version through `bun scripts/release-channel.ts pin-workspace <version>`, so `@afora/cli` is not published depending on `workspace:*`.
- **In a terminal**, `afora` has an interface in afora's colors (sage, amber, orange; no red): the braille symbol of afora rising from the horizon beside the word `afora`, the line and the version on `afora` and `--help`, then the commands in two columns; a live tree of the spec on `check`, each problem with its path, its code and the name an unknown one likely meant; the files of `generate` one per line (`wrote`, `unchanged`, `removed`, `refused`, `stale`) under a layer-block progress bar, with a box of the counts and the time; an arrow-key select, with a filter, for the agent of `init` without `--agent`; `✗ afora: unknown command` and `➜ did you mean` for a command used wrongly (exit `2`). The interface speaks English or Portuguese (`--lang`, `AFORA_LANG`, `LC_ALL`/`LC_MESSAGES`, the language of the system, `LANG`); the line stays in English.
- Outside a terminal, in CI, with `NO_COLOR`, `FORCE_COLOR=0`, `TERM=dumb` or `--plain`, the output stays the plain output of `afora-codegen`, byte for byte, in English. `--json` prints one JSON document (the plain output in `out` and `err`, plus the problems with `didYouMean` and the files), and `--no-motion` or `AFORA_NO_MOTION` turns the animation off. `afora mcp` never writes the interface. Ink and React are dependencies of `@afora/cli`, imported only in rich mode: plain and colored runs never load them. `@afora/cli/ui` exports the interface (mode detection, the painter, the banner, a select, steps, the box of next steps) for `create-afora`. See [In a terminal](docs/cli.md#in-a-terminal).
- `main(argv, { bin, reporter })` of `@afora/codegen/cli` reports events (`loaded`, `issues`, `valid`, `file`, `line`) to a `reporter` instead of printing them; the default, `printReporter`, prints the lines `linesOf(event)` gives, so `afora-codegen` prints what it printed before.

### Webhooks in every HTTP sink (#329)

- `webhooks` is now an option of every sink that serves HTTP (`@afora/hono`, `@afora/fastify`, `@afora/express`, `@afora/elysia`), through `HttpOptions`, `HTTP_OPTION_KEYS` and `httpOptionsIssue`. `compileRoutes` verifies the signature over the raw body before anything is parsed (401 `InvalidWebhookSignature`, 500 `WebhookSecretMissing`), strips undeclared keys with `unknownKeys: "strip"`, refuses at build a webhook route that reads an input key from the path, the query, a header or a cookie, or that has no body, and adds the signature headers, the `401` and `x-afora-webhook` to the OpenAPI document. An `afora.json` with `webhooks` under `{ "sink": "fastify" }` (or `express`, `elysia`) is now served with its verification. See [Webhooks](docs/outputs.md#webhooks).
- `verifyWebhook`, `signatureHeadersOf`, `WEBHOOK_SCHEMES` and the types `WebhookOptions`, `WebhookRequest`, `WebhookFailure` and `WebhookScheme` move to `@afora/core/adapters`; `InvalidWebhookSignature` and `WebhookSecretMissing` to `@afora/core`. `@afora/hono` re-exports all of them under the same names, so nothing changes for its users; `HonoOptions` is now `HttpOptions`, which holds `webhooks`.
- `HttpRequest` gains an optional `bytes()`, the body as it was received, which a webhook route reads in place of `text()`; `CompileRoutesSettings` gains `bytes` (the requests of the sink have it; without it a webhook route throws `InvalidOutputStage` at build, since a body re-encoded from parsed text is not what was signed) and `bindings(request)`, where secrets are looked up before `process.env` (read through `globalThis`, never imported). Each first-party sink implements it: Hono and Elysia from the `Request`, Fastify through a content type parser that keeps the buffer of those routes, Express through `express.raw()` on those routes. `@afora/express` exports `RawBodyAlreadyRead`, the 500 of a webhook body another parser of the app already read.
- `@afora/express` takes a `bodyLimit` option (bytes, 1 MiB by default, as Fastify's `bodyLimit`) for the body of its webhook routes; a larger one is a 413 problem `RequestBodyTooLarge` (new export), with or without an `app` hook.
- The timestamp check of `"stripe"` and `"standard-webhooks"` now reads the clock of the core (`currentTime()`, set by `configure({ clock })`, `manualClock` or an application's runtime) instead of `Date.now()`. Nothing changes unless a test or an application sets the clock, in which case the `tolerance` is measured against that clock.
- `httpProviderContract` gains a webhook group: a good signature runs the operation; a bad signature, a stale timestamp, a changed body and a missing secret answer 401 or 500 before the use case runs; a webhook route with a path parameter throws at build. The four first-party sinks pass it.

## 27.1.0-beta.2 — 2026-12-09

### Contracts served by the backend (#311)

- The HTTP sinks take a `contracts` option (`@afora/hono`, `@afora/express`, `@afora/fastify`, `@afora/elysia`, through `HttpOptions`). With it, a `GET` at `contracts.path` (`/.afora/contracts` by default) answers an `afora.json` document (`version: 1`): each use case of the output with the route it is served at, its input, response and declared `errors`, and the records, entities and exceptions they name. Off by default; without it the path is a 404.
- By default only the operations with no `access` or `{ public: true }` are listed. `access: "all"` lists the others too: their route, input, response and errors, never their `access` rules. `include` lists only the operations it names, by id or use case name; a name that matches none, or only operations `access` leaves out, throws `InvalidOutputStage` when the sink compiles its routes, with the reason. A use case held by two operations is listed once, at the route of the first.
- The document is checked as a spec when the routes are compiled. Names that are not PascalCase, that `@afora/core` exports, or that two declarations share (use cases, records, entities and exceptions have one namespace), keys a spec cannot write, and an entity whose `idOf` property is neither a string (`key`) nor an integer (`serial`) throw `InvalidOutputStage`, naming each clash; nothing is renamed. A `contracts.path` or `docs.path` that the pattern of a `GET` route matches (`/.afora/{name}`) throws as an equal path does.
- The route checks no access of its own: whoever reaches the server can read the document. It holds no repository, provider, environment, step, `import`, command, output, `access` or exception message. A sensitive key or property is described by its type, never with a value, at any depth: an object it holds is `json`, a list `json[]`, an enum `string`. What it does hold is public: the `description` and `tags` of each use case, enum values, and the options of `with` (`examples` and `default` included) of the properties that are not sensitive.
- `contractsDocumentOf(operations, options)` in `@afora/core/adapters` gives the same document; `RouteTable` has the matching `contracts` route, which the sinks mount as they mount `docs`.
- `afora-codegen client --from <url | afora.json> [--out dir] [--max-bytes n] [--timeout ms] [--allow-skipped]`, with the catalog flags of `generate`, writes `contracts.ts` (a `contractOf` per use case, with the blueprints, the JSON of the records and entities, and the exceptions it names) and `client.ts` (`client({ transport })`, `clientOf` of them all), importing only `@afora/core/client`. A URL (`http` or `https` only, redirects included) is fetched as JSON, at most 1,000,000 bytes and 30 seconds by default, and validated as any spec; nothing is loaded or run from it, and a document from a URL may not `extends` another spec. An answer that is not a 2xx, not JSON, too large, too slow or not a valid spec exits `1` and writes nothing. A use case the client cannot call (a standard use case, one without a route, a response that is a list of values other than objects) is reported and left out, and the command exits `1` after writing the rest, unless `--allow-skipped`. `generateClient(spec, extended?, options?)` gives the files and the issues without writing (`GeneratedClient`); its `GenerateClientOptions` are the `CodegenOptions` (the catalogs) and `dir`, and it throws `InvalidSpecError` for a spec that does not validate.
- In the spec, `implementation` of a use case is now optional: a use case without it is a contract, which `generate` writes as `contractOf` (without its `access`, which the server enforces). A contract with `context` or `dependencies`, a command that names one and a use case that depends on one are `contract_only` issues. `afora.schema.json` changes accordingly, and so does the type `UseCaseSpec` of `@afora/codegen`: `implementation` is optional, so code that reads it handles `undefined`. A contract is not part of the generated application, so `extractSpec` of it does not give the contract back.

### `@afora/mvc`: use-case contracts bound to views (#312)

- A new package, `@afora/mvc`. `controllerOf({ client, bindings })` takes a client made by `clientOf` and bindings `{ [name]: { contract, view } }`, and holds the state of each binding, typed from its contract: `idle`, `pending`, `success` with the checked response, or `failure` with an instance of a class of the contract `errors`, a `ContractCallFailed` or an `InvalidBlueprintValue`, and the `issues` it carries. See [Views over contracts](docs/views.md).
- `call(name, input, { signal }?)` checks the input with the blueprint of the contract before the call: an input the blueprint refuses goes straight to `failure` with its issues, and no request is made; a value the client refuses itself (a path value of `""`, `"."` or `".."`) goes `pending`, then `failure`. It resolves with the state the call ends in; a failed call does not reject. `state(name)`, `subscribe(name, listener)` and `handle(name)` read the state. Every listener is given every state in order, even when a listener calls again, and overlapping calls give `pending` once. A listener that throws is reported to `onListenerError` and does not stop the others. The `issues` of a failure keep only the items shaped like an issue, since they can come from a server.
- `mount(controller, host)` mounts the view of each binding (`controller.views`) on a `ViewHost` (`mount(view, handle)`, which returns `unmount`). Its unmount removes every listener added through the handles it gave, whether or not the view host removed it. `mount` and `ViewHost` are in `@afora/mvc/experimental` until one view host outside this repository passes the contract test.
- `@afora/mvc/testing` has `memoryViewHost()`, the reference view host, which records every state it is shown, and `viewHostContract({ describe, it, expect }, () => host)`, the contract test of a view host.
- The package imports nothing from `@afora/core` beyond `@afora/core/client`, which a test over its sources checks. `bun run docs:code` now resolves the other entries of a package (`@afora/mvc/testing`) to its `src`.

### A typed client of contracts (#306)

- `clientOf(contracts, { transport })` in `@afora/core/client` (and `@afora/core`) gives one function per contract, typed by `ContractInput` and `ContractResponse`. Each checks the input with the blueprint of the contract before the request, sends it as the `route` says (`{name}` segments of the path, query, headers and cookies, the JSON body), and resolves with the response checked by the response blueprint or list. A `204` route resolves with `undefined`, and the keys a route sends as cookies (`setCookie`) are left out of the result. See [Calling a contract](docs/use-cases.md#calling-a-contract).
- An invalid input, a path key with no value, a path value of `""`, `"."` or `".."` (which the URL parser would not keep as one segment) and a response that does not fit throw `InvalidBlueprintValue` with the `issues`, before any request for the input.
- A problem that names a class of the contract `errors` is raised as that class, with the `detail` as its message; its `details` are always an object, `{ issues? }`, with the `issues` of the problem when they are a list. Any other answer, and a failed transport, is `ContractCallFailed` (layer `interface`) with the `status` and the `problem`, a `ContractProblem` whose fields the client checked.
- Each call takes `{ signal }` as an optional second argument, which reaches the transport in `TransportRequest` and, through both transports, `fetch` or the handler `Request`.
- The exported types are those code names: `ClientOf`, `Transport`, `TransportRequest`, `FetchTransportOptions`, `HandlerTransportOptions` and `ContractProblem`.
- Two transports: `fetchTransport({ baseUrl, fetch?, headers? })` over the network, and `handlerTransport(handler, { baseUrl?, headers? })` for anything with `fetch(request)`, such as a Hono app, in the same process. A contract without a route path is refused by the types and by `InvalidClientDeclaration`.
- `@afora/core/client` still reaches no module only a server runs, and the size of its bundle in `bun run bench:guard` is unchanged.

### Test data and assertions on events (#310)

- `exampleOf(blueprint, overrides?)` in `@afora/core/testing` gives a valid input for a blueprint. Each required property comes from its sample (its `default`), nested blueprints, records and lists included, and the optional keys are left out. `overrides` are checked with the rest (`InvalidBlueprintValue`), and a required property with no `default` throws `MissingSample`, naming the key. See [Test data](docs/testing.md#test-data).
- `factoryOf(Class, defaults?)` gives `build(overrides?)` and `input(overrides?)` for a record or an entity class. `sequence((n) => ...)` gives a value per build, and each unique key of the class gets a numbered sample, so two builds do not collide.
- `sequentialIds()` gives ids that count from `00000000-0000-7000-8000-000000000001`. `testApplicationOf(app, { ids })` sets it as the id generator of that application only.
- `eventsOf(source)` takes the events of an entity, a use case or a `memoryPublisher()` as `{ name, topic?, payload }`. `expectEvents(source, names)` asserts their names in order and empties the queue; when they differ, `UnexpectedEvents` lists what was raised.

### `@afora/core/experimental` settled (#305)

The experimental entry now says, for each export, what would promote it. It is outside the compatibility policy, so these changes are not breaking, but code that imports the names below needs the change in Migration.

- `stageDescriptionOf`, `providerDescriptionOf`, `eventPolicyCatalogOf`, `propertyLineageOf` and the type `PropertyLineage` move to `@afora/core/adapters`, stable. Their signatures do not change.
- The deprecated re-exports are removed from `@afora/core/experimental`: `jwtOf`, `InvalidJwtOptions` and the types `Jwt`, `JwtOptions`, `DescribedJwtOptions`, `JwtAlgorithm`, `JwtSubject`, `JwtTokenOptions` (stable in `/adapters` since #186), and `selectRows`, `matchesQuery`, `sameValue`, `prepareQuery` (stable in `/adapters` since #262).
- The types `AbstractPropertyConstructor` and `IPropertyCollection` are removed. Nothing named them.
- Each export left in `src/experimental.ts` has a `// promote when:` comment right above it, and a new one comes with that comment: `src/experimental.test.ts` fails without it. [API tiers](docs/api-tiers.md#aforacoreexperimental) lists every export with its condition.

#### Migration

**The promoted helpers.** Before:

```ts
import {
	propertyLineageOf,
	stageDescriptionOf,
} from "@afora/core/experimental";
```

After:

```ts
import { propertyLineageOf, stageDescriptionOf } from "@afora/core/adapters";
```

The same goes for `providerDescriptionOf`, `eventPolicyCatalogOf`, `PropertyLineage`, and the JWT and query helpers that `/experimental` still re-exported. `eventPolicyDescriptionOf` stays in `@afora/core/experimental`.

**The two removed types.** `IPropertyCollection` was `Record<string, AnyPropertyConstructor>`: write that instead. `AbstractPropertyConstructor` has no replacement; name a property class with `PropertyClass` or `AnyPropertyConstructor`.

### Validators for a client (#301)

- `afora-codegen validators [afora.json | <file.ts>#App] [--out dir] [--allow-skipped]` writes one validator per property, blueprint, record and entity, for a client that should not load `@afora/core` or TypeBox. A record or an entity `Name` gives `NameJson`, which checks what its `toJSON()` gives, and the inline input and response of a use case `Name` give `NameInput` and `NameResponse`. Any name a spec allows works, `Validator` included, and the code type-checks on a strict client without the DOM library (a file is typed `FileLike`). Each validator has `safeParse` and `~standard` (Standard Schema V1, vendor `afora`) and exports its output type; the folder holds a `runtime.ts` they share. See [Validators for a client](docs/client-validators.md).
- A validator gives what the blueprint gives for every value: the same value, with the steps of the Std properties (trim, lowercase, `toSlug`...), or the same issues (`code`, `path`, `message`, `source`, order, at most 100). A differential test of `@afora/codegen` compares both on more than 120,000 values of ten fixtures (twelve specs), and another checks the messages, keywords and formats the runtime copies against TypeBox, and its `toSlug` against the one of `@afora/core`.
- 7.2 kB gzipped for the flat object of the benchmarks with its runtime, against 57.4 kB for `@afora/core/client`, and 8.3 kB for a form of forty fields: the runtime is about 7 kB, paid once, and a validator adds 0.2 to 1.1 kB. `bun run bench:guard` holds them under 8 kB (`afora-aot`) and 10 kB (`afora-aot-realistic`). A validator checks and normalizes a value; records, entities, `unique` keys and use cases stay on the server.
- What has no validator is reported, never dropped: an opaque property (a `propertyOf` with steps of its own, `jsonOf({ schema })`, `SchemaProperty`), a field or a variant of a blueprint that holds a record, a schema with a keyword or format the runtime does not check, what `@afora/core` refuses to build (`build_failed`), and what uses them. The command prints each and exits `1`, unless `--allow-skipped`.
- `generateValidators(spec, extended?, { dir? })` and `generateApplicationValidators(app, { dir? })` in `@afora/codegen` give the same files and issues, and write nothing.
- `validateSpec` refuses `__proto__`, `constructor` and `prototype` as field keys (`reserved_key`), which `@afora/core` refuses as keys of a blueprint. A field `__proto__` was dropped by `generate` without a word.

### Typed MCP results (#307)

- Each tool of `mcpTools` has an `outputSchema`, the JSON Schema of the operation response as it is sent, inline like `inputSchema`. `McpToolDefinition.outputSchema` is optional on the type. A response made by `listOf` is described as `{ items: [...] }`, since MCP asks for an object, and a sensitive key as it is sent, the string `"********"`.
- A call answers `structuredContent` with the response, valid against the `outputSchema`, beside the text content, which stays as it was (an array for a list). Sensitive values are masked in both, and an error result has none. Before, a result had the text content only. See [Expose an output as MCP tools](packages/mcp/README.md#expose-an-output-as-mcp-tools).
- `toTypeScript(tools)` in `@afora/mcp` gives the text of a `.d.ts` for a tool list, one function per tool typed from its schemas with its description as a doc comment, for `mcp.tools` or the tools a client read with `tools/list`. Its grammar is small (objects, arrays, unions, string, number, boolean, null), and a schema outside it is `unknown` with a comment saying why. See [Typed results and declarations](packages/mcp/README.md#typed-results-and-declarations).

- `responseSchemaOf(response)` in `@afora/core/adapters` gives the JSON Schema of a use case response as a sink sends it: `toOpenAPI` of it, with the keys a record declares `sensitive` marked `writeOnly` also where the record's blueprint, or one derived from it (`join`, `sliceOf`, `optionalOf`), is used outside the record. `mcpTools` builds `outputSchema` from it, so such a response validates on the client. See [API tiers](docs/api-tiers.md).
- `toTypeScript` types an object with no keys that takes no others as `Record<string, never>`.

### Diagrams of a spec (#308)

- `diagramOf(spec, { format, view })` in `@afora/codegen` draws an application as Mermaid or PlantUML text. `entities` gives the entities and records, their keys (unique ones marked `UK`, sensitive ones marked `sensitive`, never with a value or an example) and their relations; `operations` gives the outputs, commands and use cases with their declared route and access, and what each use case uses and throws; `events` gives the entity events, the commands whose `events` (a policy, a handler or `manual`) takes them, and the publishers they reach. The output is sorted and has no dates, and a spec and the application generated from it draw the same. The node names are not part of the contract.
- `afora-codegen diagram [afora.json | <file.ts>#App] [--view] [--format] [--out]` prints it, with exit `2` for an unknown view or format and `1` for an invalid spec. See [the command line](docs/cli.md#afora-diagram).
- `afora_diagram`, a read-only tool of `@afora/mcp`, gives it to an agent, from `afora.json` or the application.

### Setting up an agent (#309)

- `afora-codegen init --agent claude|agents|cursor [--app] [--dry-run] [--force]` writes, inside the project, the MCP entry of the client (`claude` and `cursor`; `agents` has none), a block of instructions between markers and an `afora:check` script, which never touches a `check` script of the project. It merges into the files that are there, and a second run changes nothing. An `afora` MCP entry or an `afora:check` script that someone changed is refused, and nothing is written, unless `--force` is given; the block between the markers belongs to `init` and is rewritten on each run. A file that links to another file of the project is written through the link; a path that resolves outside the project, or into `node_modules` or `.git`, is refused, and then nothing is written. See [the command line](docs/cli.md#afora-init) and [Building with an agent](docs/building-with-an-agent.md).
- `afora-codegen generate --check` writes nothing and exits `1` when a generated file differs from what the spec gives, printing `stale <path>` for each. See [the command line](docs/cli.md#afora-generate).
- `afora_docs`, a read-only tool of `@afora/mcp`, serves the documentation packaged with the installed version: the list of pages, a page by name from that list, or the pages that contain a term. A name is never read as a path.
- `@afora/mcp` ships the pages of `docs/nav.json` under `docs/`, except the ones about the repository (contributing, the brand, the site, the benchmark tables), and `llms.txt` at its root, an index of them with one line each.
- No afora package declares an install script (`preinstall`, `install` or `postinstall`), and a test keeps it so: installing one runs no script of afora and writes nothing into the project.

### Services by catalog, and a contract for services (#313)

- `services.<name>` in `afora.json` also takes `{ "use": "<name>", "options": { ... } }`, which names a builder of the service catalog the way `provider.use` names a provider. The `import` form keeps working. See [Services from a catalog](docs/afora-json.md#services-from-a-catalog).
  - The catalog is a module given with `--services` to `afora-codegen` and `afora-mcp`, exporting `services` (or a default export): entries `{ name, module, export, description?, options? }`, where `options` is the JSON Schema of the builder's options.
  - The validator checks the options against that schema, `{}` when they are left out, and refuses an entry whose `options` is not a JSON Schema. `"options": {}` normalizes to no options. An unknown `use` is `unknown_service`, options that do not fit are `invalid_service_options` at the key that fails, a service with both `use` and `import` is `invalid_service`, and a bad entry is `invalid_service_catalog`.
  - The generated application calls the builder with the options (`services: { mail: smtpMail({ ... }) }`), and the use case types the service by what the builder's factory makes.
  - `afora_catalog` of `@afora/mcp` lists the services of `--services`, each with its description and the schema of its options.
  - `loadCatalog(path, key)` of `@afora/codegen` reads a catalog module, as the four flags of both CLIs now do.
- `serviceFactoryOf({ name, options, create(scope, options) })` in `@afora/core/adapters` makes a service factory that says where it comes from. `create` gets a frozen copy of the options, which are kept exactly as given (defaults go inside `create`; keys valued `undefined` are dropped) and are public: secrets go through `scope.environment(...)`. `describe()` reports a service made with it as `{ from, kind: "catalog", use, options }` (a factory written by hand stays `{ from }`), so `extractSpec` gives `{ "use": ..., "options": ... }` back without an `imports` entry; given the catalog (`extractSpec(app, { services })`), it refuses a `use` the catalog does not list. The type is `ServiceDescription`. See [Services](docs/use-cases.md#services).
- `serviceContract({ describe, it, expect }, { name?, use?, key?, create, cases, failure?, scope? })` in `@afora/core/testing` runs the cases a kind of service declares (each `{ name, run(service, expect) }`) against an implementation, with the checks every service shares: `create` may be sync or async, two calls do not give the same value, nothing leaks between two values, and what the service throws is an `Exception` of the layer `service` (or wrapped into one with `guard`), so `statusOf` and the problem carry `layer: "service"`. With `use`, it checks that the factory is described by that catalog name. It watches a service that is a function, nested members and frozen objects. A failure names its case. See [Services](docs/testing.md#services).
- Generated code breaks a service dependency after its key when the line is too long, as Biome formats it.

## 27.1.0-beta.1 — 2026-12-09

Testing an application without touching the process: a test application with a store of its own (`testApplicationOf`), registrations replaced across the graph (`app.with`, `replace`), a clock the test moves (`manualClock`) and runtime services per application and per call (`runtime`, `withRuntime`), among them a `random` source for ids where `crypto.getRandomValues` is missing. A command now registers the use cases it holds, and a repository method that a spy tries to assign says what to do instead.

Sessions that can be ended: all at once through a token version, one per device, and a token checked against its entity on each request, the last two experimental.

The same blueprints on the server and in a client: `@afora/core/client`, `safeParse` on lists and variants, and an exception layer for interfaces. Money in Std, and an index that may look up a sensitive key by equality.

An application that `afora.json` describes further: entities with methods and the events they raise, the wire type of an id, and the parents of an entity, which the delete of a parent cascades to or is refused by. A standard `list` filtered by the keys of a parent, a `create` whose `before` computes keys the input does not take, a journal of the migration plans a provider applied, and MCP tools served over HTTP.

Providers that do more: `@afora/dynamodb` serves declared indexes and adopts a table written by hand, and the query helpers of providers are stable. A plain blueprint makes a smaller browser bundle (57.4 kB gzipped, from 60.4 kB), and `@afora/core` depends on nothing but its `typebox` peer.

### Behavior changes

- `extends` of a package of a workspace (a link in `node_modules` to a directory inside the project) works with a project root, and an `extends` that cannot be resolved is one `invalid_extends` issue on its entry in `@afora/mcp` (#278, #279). See the JSON guide, docs/afora-json.md.
- `invoke` of an output's operation without access rules passes only the context and the caller to its command, as an operation with `access` does (#175). See [Outputs](docs/outputs.md).
- Assigning a method of a repository (`Users.findMany = ...`) throws `RepositoryIsFrozen` instead of the engine's `TypeError`. The actions of a repository are now accessors on the prototype of its declared class, and they cannot be configured (#177). See [Spying on the database](docs/testing.md#spying-on-the-database).

### A test application (#174)

- `testApplicationOf(app, { provider, runtime, seed, strict })` in `@afora/core/testing` gives an application that extends `app`:
  - It has a new `inMemoryProvider()` in place of every provider the app declares, or the `provider` you give, such as a `spyProvider`.
  - It is already started, without becoming the application of the process.
  - It is stopped by `await using`, also when an assertion throws.
  - `seed(app)` runs once it has started. When `seed` throws, the application is stopped and `testApplicationOf` rejects with that error.

  Its type is `TestApplication<typeof App>`, and its options are `TestApplicationOptions`. See [An application and its API](docs/testing.md#an-application-and-its-api).
- `strict: true`: while the application runs, a write (`create`, `update`, `delete`, `restore`, `increment`) through a repository that no application bound throws `RepositoryWrittenOutsideApplication`, naming the application. Reads are left alone. With `AsyncLocalStorage`, the check covers the test that made the application and every use case of that application. Without it, the check applies to the whole process until the application stops.
- `inMemoryProvider().clear(entity?)` empties one entity (`clear("Note")` or `clear(Note)`), or every entity when given no argument. With no argument it also starts the `Serial` ids again at 1. It waits for a running transaction, and `spyProvider` has it too. See [Repositories](docs/testing.md#repositories).

### Replacing registrations (#176)

- `app.with({ repositories, useCases, environments, services, publishers })` gives an application that extends `app`, with the registrations it names replaced by key everywhere in the graph: every use case at any depth, the commands and outputs, `app.repositories`, `context.env` and `get`. `app` itself is left as it is.
  - A repository replacement gives only the methods it changes.
  - A use case is replaced by a function of its input, checked as `execute` is.
  - An environment is checked by its blueprint when `with` is called.
  - A key the application does not register throws `UnregisteredApplicationReference`, and a value of the wrong kind throws `InvalidApplicationDeclaration`.
  - `describe().replacements` gives each one as `{ kind: "opaque" }`.
  - `app.with(replacements, { complete: true })` holds the fake of each repository it replaces to every action the repository declares, and `{ complete: ["Payments"] }` only the keys named; a fake that lacks one throws `InvalidApplicationDeclaration` naming the repository and each missing action. Without it, a method the fake leaves out runs on the real repository. The options are typed `ApplicationReplacementOptions`.
  - The derived application shares the providers of `app`, as `extend()` does, so in a test give it to `testApplicationOf` for a store of its own.

  See [Replacing registrations](docs/applications.md#replacing-registrations) and [Testing](docs/testing.md#replacing-registrations).

### Run and replace (#175)

- `UseCase.run(input, { context, dependencies, replace, events })` builds a new instance and executes it. With `events: true` it gives `{ value, events }` (`UseCaseExecution`). See [Run and replace](docs/use-cases.md#run-and-replace).
- `replace` is a list of `[declaration, replacement]` pairs (`UseCaseReplacements`). A replacement reaches every use case of the call that declares it, at any depth: a use case, a repository (some of its methods), an environment (its variables), `Logger` or a service. Replacements are checked as direct overrides are (`InvalidUseCaseDependencies`), and a replaced use case has its input and response validated. A replacement that no use case of the call declares rejects with `UnusedUseCaseReplacement`, whose `details.replacements` names it, so a renamed dependency cannot leave a test passing against the real one. `app.run`, `command.run` and `command.execute` take the same `replace`. See [the recipe](docs/recipes/override-repository-method.md) and [Troubleshooting](docs/troubleshooting.md#unusedusecasereplacement).

### A clock (#172)

- `configure({ clock })` takes a `Clock`, a function that returns epoch milliseconds. Every read of the current time goes through it: the `createdAt`, `updatedAt` and `deletedAt` stamps, `DateTime.now()`, `publish()` and `archive()`, the millisecond of a default UUID v7, the `iat`, `exp` and `nbf` of a JWT and their checks, the expiry of a query (unless `query.now` is given) and the `until` deadline of a walk. `resetRuntime()` restores the platform clock. The logger's `at` keeps the real time. The ids of the default generator stay in order for the process even when the clock goes back: an id never takes a millisecond earlier than the last one. See [Time](docs/runtime.md#time).
- `manualClock(start?)` in `@afora/core/testing` gives a `ManualClock` that moves only when told: `now()`, `set(date | ms | iso)` and `advance(ms | ClockSpan)`, where a `ClockSpan` is something like `{ minutes: 16 }`.

### Runtime services per application and per call (#173)

- `applicationOf({ runtime: { clock, idGenerator, hasher } })` gives one application its own services. Its use cases, commands, outputs and repositories use them, as do the entities they build and the passwords they hash. An application that extends it inherits them, its own winning each service, and `extend()` keeps them. A service that is not what `configure` takes throws `InvalidApplicationDeclaration`. `describe().runtime` names each service given as `{ kind: "opaque" }`. See [Runtime services](docs/applications.md#runtime-services).
- `withRuntime(services, fn)` gives the services to what `fn` runs, sync or async, and returns what `fn` returns. Calls nest. A service comes from, in order: `withRuntime`, then the application's `runtime`, then `configure`, then the default. The services follow `await` through `AsyncLocalStorage` where the runtime has it (Bun, Node, Deno, Workers with `nodejs_compat`). It is looked up the first time a scope is entered, never at import. Where there is none (a browser), the services cover only the synchronous part of `fn`, up to its first `await`. See [Per application and per call](docs/runtime.md#per-application-and-per-call).
- A sink's authenticator runs before any use case, so a JWT it verifies reads the clock of `withRuntime` around the request, or of `configure`, never the clock of the application's `runtime`.

### A random source for ids, and a named error without crypto (#282)

- Added: `random`, a runtime service, `(bytes: Uint8Array) => void`, that fills the bytes of the default ids. It is given to `configure({ random })`, `withRuntime({ random }, fn)` and the `runtime` of an application (shown by `describe()` as opaque), and resolved as the other services are: scope, application, `configure`, platform. A runtime without `crypto.getRandomValues` can now make ids without touching `globalThis`. `RandomSource` is its type. See [Runtime](docs/runtime.md#the-random-source).
- Fixed: where `crypto.getRandomValues` is missing (React Native with Hermes), the first id threw an opaque `TypeError`. It throws `RandomSourceRequired` now, whose message names `expo-crypto`, `react-native-get-random-values` and `configure({ random })`.

### A repository says why it cannot be patched (#177)

- `RepositoryIsFrozen` (layer `repository`, `details: { repository, member }`) is thrown when a method of a repository is assigned. Its message names `spyProvider`, the overrides of `execute` and [Spying on the database](docs/testing.md#spying-on-the-database). A spy that redefines the property (`vi.spyOn`, `jest.spyOn`) throws it too: a repository is now a `Proxy` over the frozen object, with `set` and `defineProperty` traps and no `get` or `has` trap, so reads, `in`, `instanceof` and its identity are those of the object. `spyOn` of `bun:test` does not go through a `Proxy` and keeps Bun's own message (`does not support accessor properties yet`); it never replaces the method silently. `delete` of a member changes nothing and does not throw, since vitest and jest restore a failed spy by deleting it. [Troubleshooting](docs/troubleshooting.md#testing) lists the message of each runner, and the answer is the same for all of them: spy on the provider, or replace the method for one call.
- The bench compares three repository rows with the base on a pull request (`findById`, `update` and a use case's `findById`, awaited, on an in-memory store of 1,000 rows); a row over 1.1x its base fails, as `blueprint.safeParse` does. `examples/interop` runs vitest and jest on a repository (`bun run test:interop`).

### A command registers its use cases (#194)

- Registering a command in `applicationOf({ commands })` also registers the use cases it holds, whether written by hand or made by a use case plugin (`ctx.create(Posts)`), under their `useCaseName`. They go through the checks of any other use case: their dependencies must be registered, and two different use cases with one name throw `ApplicationConflict`. Listing one in `useCases` as well stays valid, and the class is registered once. The type of `app.useCases` does not change: reach such a use case as `app.commands.Blog.useCases.create`. See [Commands](docs/commands.md) and [Applications](docs/applications.md).
- It registers the exceptions those use cases declare as well (their `errors`, and the `throws` of a standard use case and of its `before` and `after` hooks) under their `name`, so they need no listing in `exceptions`. Listing one there stays valid, and two different exceptions with one name throw `ApplicationConflict`. An exception that no registered command holds still has to be in `exceptions` (`UnregisteredApplicationReference`). See [Commands](docs/commands.md) and [Applications](docs/applications.md).

### Tokens and sessions (#193, #215)

- `token.versionFrom`, a new option of the `token` of `login`, `refresh`, `logout` and `changePassword`, names a required, integer, `sensitive` key in the `change` list of the entity. `login` and `refresh` copy its value into each refresh token, and `refresh` refuses a refresh token whose version is no longer the stored one with `UseCaseInvalidCredentials` (401), the answer to any invalid token. `logout` (with `owner: { key: "id", context }`, so it ends the sessions of the caller) and `changePassword` add 1 to it with `increment`, so every refresh token issued before stops refreshing. Access tokens are not read again: one issued before stays valid until it expires, so keep `expiresIn` short. A key that does not fit, or a repository without `increment`, throws `UseCaseUnavailable` at declaration. Without the option nothing changes; turning it on refuses the refresh tokens issued before it, which carry no version, so their sessions sign in again. See [Tokens and sessions](docs/auth.md#tokens-and-sessions).
- `token.rotate: true` (needs `versionFrom`) makes `refresh` add 1 too, so a refresh token is used once. The version belongs to the entity, not to a device: a refresh ends the sessions of the other devices. Of two concurrent refreshes of one token, exactly one succeeds.
- Sessions per device: `login`, `refresh` and `logout` take `sessions`, a repository of an entity with the new `session` record plugin (`subject`, `generation`; `ctx.session`) and the actions `create`, `findById`, `increment` and `delete`. Each login stores a session, and its refresh token carries `sid`, `gen` and `jti`. Experimental. See [Sessions per device](docs/auth.md#sessions-per-device).
- `refresh` uses a session once: it adds 1 to the generation with `increment` and accepts the token only when the stored value is the one it carries plus 1, so the check holds under concurrency on the in-memory provider, drizzle and DynamoDB. A refresh token used again, two refreshes of one token at once included, deletes the session: every refresh token of it is refused. There is no grace window.
- `logout` with `sessions` takes `{ refreshToken }` and ends that session only; a token that does not verify changes nothing. Other devices keep their sessions.
- A `logout` with `sessions` run where no `login` or `refresh` of the same entity and sessions repository is declared throws `UseCaseUnavailable` instead of answering as if it ended the session.
- A `refresh` declared without `sessions` refuses a refresh token that names a session, so a session's token is used once and not after its logout whatever refresh it reaches.
- `sessions` composes with `token.versionFrom` (an increment of the version still ends every session). It throws `UseCaseUnavailable` at declaration with `token.rotate`, without `token.refresh`, or for a repository without the plugin or one of the actions. Without `sessions`, tokens and steps do not change.
- A token checked on each request: the HTTP sinks take `auth.check: { repository, versionFrom }`, JSON beside `auth.jwt`. On each request with a token, the sink reads the entity of the token and answers 401 when it is gone, when its token version is not the one the token carries, or when the read fails, without saying why. A request with no token reads nothing. Experimental. See [Checking the token on each request](docs/auth.md#checking-the-token-on-each-request).
- The repository is the one the application that serves the output registers under that name, bound to its provider (`StageContext.repositories`); `CompileRoutesSettings.repositories`, and the `repositories` hook of `@afora/hono`, `@afora/express`, `@afora/fastify` and `@afora/elysia`, give it outside an application and come first. A name found nowhere throws `InvalidOutputStage` when the output is built. `mcpTools` refuses the option.
- With `token.versionFrom`, the access token now carries the version in its `ver` claim too (it was only in the refresh token), and `token.claims` cannot name `ver` then.
- `afora.json`: `logout` takes `owner` and `token`, and `changePassword` takes `token` (see [Standard use cases](docs/std-use-cases.md#options)). `"sessions": "<Repository>"` names the repository, and an entity takes `"plugins": ["session"]`; `@afora/codegen` validates, generates and extracts it, and counts the numeric change keys of a plugin for `increment`.

### An administrator-only register can take the token keys (#216)

- `register` takes `takesTokenKeys: true`, which lets its input take the keys a token is made from (`token.scopesFrom`, `token.claims`). It is accepted only with an `access` that asks for `scopes`: no `access`, a public one, `authenticated: true` alone or any value other than `true` throws `UseCaseUnavailable` at declaration. A public `register` keeps refusing those keys, and every `register` refuses the key of `token.versionFrom`: a new entity starts at its default version (set it with `values`). `afora.json` takes the option too, checked against the access of the use case. See [Tokens and sessions](docs/auth.md#tokens-and-sessions) and [Standard use cases](docs/std-use-cases.md#options).
- `takesTokenKeys` is checked per process: the record of the keys a token is made from stays per process, across applications, since two applications can share one database. [docs/auth.md](docs/auth.md) says so and why, and a test pins it.

### `jwtOf` is stable (#186)

- `jwtOf`, `InvalidJwtOptions` and the types `Jwt`, `JwtOptions`, `DescribedJwtOptions`, `JwtAlgorithm`, `JwtSubject` and `JwtTokenOptions` come from `@afora/core/adapters` and follow the compatibility policy. `@afora/core/experimental` still re-exports the same objects, each marked `@deprecated`: import them from `@afora/core/adapters`. The ready-made sessions (`login`, `refresh`, `logout` with `StdTokenOptions`) stay experimental. See [API tiers](docs/api-tiers.md) and [Tokens and sessions](docs/auth.md#tokens-and-sessions).

### `@afora/core/client` (#185)

- `@afora/core/client` is a stable entry with what a client needs to declare blueprints and parse values: `blueprintOf`, `listOf`, `optionalOf`, `variantOf`, `enumOf`, `propertyOf`, `exceptionOf`, `ExceptionLayers` and the types `StandardSchemaV1`, `Issue`, `IssueCode`, `ParseResult` and `AnyParsable`. They are the objects of `@afora/core`, so a blueprint made from either entry is a field, a list item or a record of the other, and a project declares its blueprints once for the API and the interface. See [In a client](docs/blueprints.md#in-a-client) and [API tiers](docs/api-tiers.md#the-tiers).
- The entry reaches no module only a server runs (records, entities, repositories, use cases, outputs), and `src/client.test.ts` checks it. That is a guarantee about the module graph, for where nothing tree-shakes, such as an unbundled ESM dev server or a CDN. It does not make a smaller bundle: a bundler that drops unused modules gives the same size from either entry, about 60 kB gzipped, most of it TypeBox. `bun run bench:guard` holds the size of the client entry to a budget in `bench/guard.limits.ts`.

### Contracts of use cases

- `contractOf({ name, blueprint, response, route?, description?, tags?, deprecated?, errors? })` declares the public part of a use case, what a caller needs and nothing it runs with, checked as `useCaseOf` checks it and frozen (the method of the route in lower case). It throws `InvalidContractDeclaration` (layer `use-case`) for what `useCaseOf` refuses and for `dependencies`, `context`, `access` or `steps`. `isContract` tells one apart. See [Contracts](docs/use-cases.md#contracts).
- `implementationOf(contract, { dependencies?, context?, access?, steps?, strictSteps? }?)` implements a contract: the class `useCaseOf` gives for the same settings written inline, so it runs, is served, documented by `openapi` and extracted by `@afora/codegen` the same way. Settings that repeat the contract, and a first argument that is not a contract, throw `InvalidUseCaseDeclaration`. `useCaseOf` is unchanged.
- `recordJsonOf(Record)` is the blueprint of what `toJSON` of a record or an entity gives (an entity's identity included), its sensitive keys as their mask and its nested records as their own JSON, typed as `RecordJsonBlueprint`; one class gives one blueprint, and `InvalidRecordJson` (layer `record`) is thrown for what is not a record class. A response that holds it and is given the record itself is still sent masked. See [The blueprint of toJSON](docs/records.md#the-blueprint-of-tojson).
- `@afora/core/client` exports `contractOf`, `isContract`, `InvalidContractDeclaration`, `recordJsonOf`, `InvalidRecordJson` and the types `UseCaseContract`, `AnyContract`, `ContractSettings`, `ContractInput`, `ContractResponse`, `ContractMethod`, `ContractPath`, `ContractRouteOf`, `RecordJsonBlueprint`, `ResponseOf`, `ResponseValue`, `UseCaseOutput`, `RouteDeclaration`, `RouteMethod` and `RouteSuccessStatus`; `@afora/core` exports the same, `implementationOf` and the type `UseCaseImplementation`. The client entry still reaches no repository, use case execution, environment, logging or output code (`src/client.test.ts` names its new leaves: the check of a route, and `recordJsonOf` with its exception).
- Whether a key of a route is scalar is now read from the TypeBox schema of its property instead of its OpenAPI schema (the same `type` and `format`), so declaring a route no longer loads the OpenAPI walker.

### `safeParse` and `parse` on lists and variants (#188)

- What `listOf` and `variantOf` return, and their `optionalOf` forms, have `safeParse(value)`. It gives `{ value }` or `{ issues }`, the same result and the same issues as `~standard.validate`; for a list, the path of an issue starts at the index (`[1, "id"]`). See [Blueprints](docs/blueprints.md).
- Blueprints, lists and variants, and their `optionalOf` forms, have `parse(value)` too: the value `safeParse` gives, or it throws `InvalidBlueprintValue` (layer `blueprint`, exported by `@afora/core` and `@afora/core/client`). Its `details.issues` are the issues of `safeParse` (not enumerable, as in `InvalidRecordValue`), its message comes from the first, and `statusOf` answers 400. `parse` is not an enumerable key, so a spread copy of a list gets its own. Record classes do not get it: their constructor already throws `InvalidRecordValue`.
- `AnyParsable` is the type of anything that parses: a blueprint, a list, a variant or a record class. It needs only `safeParse` and `~standard`. `AnyBlueprint` does not change.

### Exception layers for interfaces and services (#187)

- `ExceptionLayers.Interface` is the layer of an error of an interface: a page used outside its router, a hook used outside its provider. An exception declares it as any other layer, `exceptionOf({ layer: ExceptionLayers.Interface, ... })`.
- `ExceptionLayers.Service` (`"service"`) is the layer of an error of a service the application calls that is not its own storage. It passes through use cases as any layer does, `statusOf` gives 500 (or the status in `statuses`, or 422 when declared in `errors`) and `problemOf` carries `layer: "service"`. In `afora.json`, an exception may declare `"layer": "service"`. See [Exceptions](docs/exceptions.md).
- [VERSIONING.md](VERSIONING.md#additive-changes) says the set of layers is closed: a package cannot declare a layer of its own, and a new layer ships only in a minor and is listed in this CHANGELOG. Code that switches on `layer` should have a fallback for unknown values.

### Money (#196)

- `ctx.money` (`moneyOf`) holds an amount of money as an integer of the minor unit of its currency, so no floating point rounds it: `1999` is R$ 19.99. `ctx.money({ currency: "BRL" })` is an amount in one currency, and its value, on the wire and in a record, is the integer alone. `ctx.money({ currency: ["BRL", "USD"] })` carries one of the currencies listed, and `ctx.money()` any of them: the value is `{ amount, currency }` (`MoneyValue`). A currency is an ISO 4217 code of three upper-case letters.
- `min` and `max` bound the amount in minor units, and `nonNegative: true` rejects one below zero; an amount is always a safe integer. A value that is not an integer, a currency that is not accepted, or a key missing or extra gives `invalid_value` issues. Options that are not valid (a currency such as `"R$"`, a `min` above `max`) throw `InvalidMoneyOptions` when the property is declared.
- `currencyDecimals(code)` gives the decimals of a currency in ISO 4217 (`currencyDecimals("JPY")` is 0). The property checks and holds a value: no arithmetic, rounding, formatting or exchange.
- `moneyFromDecimal(value, currency)` and `moneyToDecimal(amount, currency)` convert between a decimal string of major units (`"12.34"`) and the integer of minor units, by the decimals of the currency, with no rounding. `InvalidMoneyAmount` (layer `property`) is thrown for a string that is not a plain decimal of that currency or an amount that is not a safe integer. The wire of `moneyOf` is unchanged.
- `afora.json`: a field or a property declaration is `{ "money": { "currency": "BRL" } }`, with `min`, `max`, `nonNegative` and `name`; the validator checks the options as `moneyOf` does (`invalid_money`).
- New exports of `@afora/core`: `moneyOf`, `currencyDecimals`, `InvalidMoneyOptions` and the types `MoneyOptions`, `MoneyValue` and `TMoney`. See [Money](docs/std-properties.md#money) and [Money in afora.json](docs/afora-json.md#money).

### Entities with methods in afora.json (#200, #201)

- `entityOf(blueprint, { emits })` declares the events the methods of an entity raise: a definition, a list, or a function that gives either, so the definitions may follow the class. Nothing queues them and `emit` still accepts an event that is not listed: `emits` tells `describe()`, the spec and the tools built on it which events the entity can raise. `describe().entities.<Name>.events` lists them under `emits`. See [Entities](docs/entities.md).
- `describe().entities.<Name>.implementation` is `"class"` when the registered class adds members of its own (methods, getters) to the class `entityOf` made; an empty subclass is described as the class it extends.
- `afora.json`: an entity names its class written by hand with `implementation` (`{ "import": "../handlers/booking#Booking" }`), and its events take `emits`. `generate` writes `<Name>Base` in `<kebab-name>.entity.ts`, your class extends it, and the repositories, fields, `build` steps and `application.ts` use your class. Extraction gives the same spec back. See [Entities with methods](docs/afora-json.md#entities-with-methods).
- Records take `implementation` too: `generate` writes `<Name>Base` in `<kebab-name>.record.ts`, and the fields, lists, variants and entities that name the record, and `application.ts`, use your class. `describe().records.<Name>.implementation` is `"class"` when the record class declares members of its own. Extraction writes the `implementation` only when `imports` maps `records.<Name>`; without the mapping a record is extracted as before.

### The wire type of an id (#189)

- In `afora.json`, the `id` of an entity declares its type on the wire: a string for `"uuid7"`, `"uuid"` and `"key"`, an integer for `"serial"`. A client built from the spec types an `id` as `string` or `number`, and need not accept any JSON. `toOpenAPI` and `jsonSchemaOf` give the generated entity the same type, and `@afora/codegen` gives it with `idWireTypeOf(entity)` and `catalog().idStrategies`. See [Ids](docs/afora-json.md#ids).
- Each use case says where its ids are on the wire: `useCaseIdsOf(spec, name)` of `@afora/codegen` gives the paths of its input and response that hold an id (`id`, `authorId`, `item.id`, `items[].author.id`), each `"string"` or `"integer"`, and `catalog().useCases` lists the paths of the id of each standard use case's entity. `afora_project` of `@afora/mcp` shows `id: { strategy, wire }` on each entity and `ids` on each operation, from the file or the application, and its drift reports an entity whose ids are made another way. The paths are those `toOpenAPI` describes.

### Parents (#244)

- `repositoryOf({ parents: { courseId: { repository: Courses, onDelete } } })` names the parents of its entities, by the key that holds the id of the parent. Once an application registers both repositories, the `delete` of the parent walks its children. `onDelete: "cascade"` deletes them, and theirs in turn, at any depth, each as its own repository deletes (soft-deleted with `deletion: "soft"`, removed otherwise). `onDelete: "restrict"` refuses the delete while a child is left, with `RepositoryDeleteRestricted` (layer `repository`, 409 from an output, `details: { child, key, id }`); a soft-deleted or expired child does not hold its parent back.
- The delete reads first and writes after: every child is read level by level, and every restriction checked, before anything is written. Then the children are deleted, the deepest first, and the parent last, and their `onDelete` events are queued on the parent. In a command with `transaction: true` the whole delete is one transaction, and a child on another provider makes the command throw `InvalidCommandDeclaration`. Without a transaction, a failure midway leaves the writes already done.
- It does not cover a tree of one entity (a category with a `parentId`), the owner of the children (an `owner` on `delete` checks the parent only) or `restore`, which brings back only the entity it is given. A cycle, an unknown key, a key that does not hold a single value or an `onDelete` other than `"cascade"` and `"restrict"` throws `InvalidRepositoryDeclaration`, and a registered child whose parent repository is not registered throws `UnregisteredRepositoryDependency`.
- `describe()` gives the `parents` of each repository that declares some. `afora.json`: a repository takes `parents`, checked as `invalid_parents`, `unknown_repository` and `parent_cycle`.
- New exports of `@afora/core`: `RepositoryDeleteRestricted` and the type `RepositoryParent`. See [Parents](docs/repositories.md#parents) and [Parents in afora.json](docs/afora-json.md#parents).

### Naming a declared repository (#246)

- `RepositoryInstance<typeof Users>` is the type of a repository `repositoryOf` made, from its declaration: the type of `app.repositories.Users` and of a use case dependency. A helper that takes a repository as a parameter stays in step with the actions it declares, without restating them. See [Repositories](docs/repositories.md).

### A list by a key (#243)

- `ctx.list(Lessons, { where: ["moduleId"] })` lists the children of a parent: each key of `where` is matched by equality, is a required key of the input (a path parameter, for a route) and reaches `findPage` as a `where`. A missing value is invalid input, so `undefined` and `null` never reach the query. It works with `owner`, `orderBy` and `maxLimit`.
- A key the entity lacks, one named twice, one that is optional or sensitive, one that does not hold a scalar value, and `limit` or `offset` throw `UseCaseUnavailable` at declaration. When a declared index of the repository serves the keys with the first `orderBy` as its order, `describe()` names it as `generic.index`. `afora.json` takes `where` in the options of `list`. See [List by a key](docs/std-use-cases.md#list-by-a-key).

### Computed keys (#247)

- `ctx.create(Lessons, { computed: ["position"], before })` takes keys the caller should not choose but the entity requires: the input does not take them, nor do the OpenAPI document and the MCP input schema show them, and `before` gives them back with the input. The entity validates them as any other key. The type of `before` is the input and the computed keys, and it cannot give nothing back; one that forgets a key is an invalid input that names the key.
- `computed` without `before`, a key that is unknown, an identity key, the owner key, a key that holds an entity or one also in `omit` or `values` throws `UseCaseUnavailable` at declaration. In `afora.json`, `options.computed` and `options.before` are written together and survive the round trip. See [Computed keys](docs/std-use-cases.md#computed-keys).

### A sensitive key in an index (#195)

- An index may name a sensitive key among its `where` keys, so a deterministic hash of a personal identifier, such as a national id, is looked up by equality and still stays out of `toJSON`, logs and responses. It cannot be the `orderBy` of an index, as it cannot order a cursor: that still throws `InvalidRepositoryDeclaration`. `repositoryOf` and `afora.json` accept it, and in `afora.json` only a sensitive `orderBy` is `invalid_index`.
- The value never leaves the repository: exceptions (`RepositoryUniqueViolation`, `InvalidRepositoryQuery`), `explain`, scan logs and cursors name keys, not values. Masking does not change. See [Indexes](docs/repositories.md#indexes) and [Indexes and query cost](docs/afora-json.md#indexes-and-query-cost).

### A journal of applied migrations (#157)

- A provider may have a `journal` (`MigrationJournal`): `applied(entity, checksum)` says whether a plan is the last one recorded for the entity, and `record(entry)` records one. `app.migrate({ mode: "apply", lock })` records each plan it applied and did not defer, as `{ entity, plan, checksum, appliedAt }` (`MigrationJournalEntry`), and on a later run does not call `provider.migrate` for a plan that is still the last of its entity: the report says `alreadyApplied: true`, and the rows are walked as before, since the backfill is idempotent.
- The checksum is the SHA-256 of `{ from, plan }` as canonical JSON, where `from` is the entry of the lock the plan was diffed from, so the same changes from another starting shape are another plan, and the checksum is the same on every run and runtime. Only the last plan recorded counts: a key added, dropped and added back is applied again. `check`, a plan without changes and a deferred plan never touch the journal, and a provider without one gets the plan on every run, as before.
- `inMemoryProvider` keeps its journal in memory (emptied by `clear()`, and by `clear(entity)` for that entity). `@afora/drizzle` with `migrations: "apply"` keeps it in a table of its own, `afora_migrations`, so a run in another process over the same database skips the plan too. `providerContract` runs journal cases for a provider with a `journal` (or with `{ journal: true }`).
- New types of `@afora/core/adapters`: `MigrationJournal` and `MigrationJournalEntry`. See [Providers](docs/schema-evolution.md#providers) in Schema evolution and [Storing data](docs/storing-data.md).

### The query helpers of providers are stable (#262)

- `selectRows`, `matchesQuery`, `sameValue` and `prepareQuery`, the rules of `inMemoryProvider` for a provider that filters, orders and pages rows itself, come from `@afora/core/adapters` and follow the compatibility policy. `@afora/core/experimental` still re-exports the same objects, each marked `@deprecated`: import them from `@afora/core/adapters`. See [API tiers](docs/api-tiers.md) and [Repositories](docs/repositories.md).

### `@afora/dynamodb` serves declared indexes (#260)

- `@afora/dynamodb` serves the `indexes` a repository declares from the GSIs of its table and says `capabilities.indexes: true`. The first index of a repository is served by `gsi1` (keys `gsi1pk` and `gsi1sk`), the second by `gsi2`, up to `gsi5`, shared by every repository: a new index needs no change to the table. A read that `explain` plans as `index` is one `Query` on the GSI, and `findCursor` over it pages in DynamoDB (`Limit`, `ExclusiveStartKey`). The option `indexes` names the GSIs (as many names as indexes a repository may declare), or is `false` for a table without them, whose reads query the partition as before. `app.migrate({ mode: "apply" })` writes the keys of the items written before an index was declared. Reads through a GSI are eventually consistent; reads by id and by unique key stay strong. An index with a `sensitive` key in its `where` (#195) keys its GSI partition by the SHA-256 of the values, so the value is in no key attribute. See [the dynamodb README](packages/dynamodb/README.md#indexes).

### `@afora/dynamodb` adopts a table written by hand (#261)

- `dynamoDbProvider({ legacy: { entityPk, markerSk, markerPk? } })` reads a table whose entities and markers a hand-written provider wrote under other keys, as afora-cms did, and moves it while the application runs: reads see both layouts, writes go to the current keys and delete the legacy items in the same transaction, and a unique value stays unique across both layouts during the move, each write checking both markers inside its transaction. `app.migrate({ mode: "apply" })` moves what is left (the provider's `migrate` takes the plan and still writes the GSI keys of #260), and `provider.legacyRemaining(context)` says how many entities are left, which the report of `app.migrate` gives for each entity as `legacyRemaining` (in `check`, what `apply` would move; in `apply`, what is left); once it gives 0, the option is removed. `EntityMigrationReport.legacyRemaining` is present only for a provider with a method `legacyRemaining(context)`. `migrateTable({ client, from, to, contexts, legacy })` copies a table to a new one in the current layout instead, leaving the source as it was. See [the dynamodb README](packages/dynamodb/README.md#adopting-a-table-written-by-hand).

### Advice in `afora_project` (#263)

- `afora_project` of `@afora/mcp` gives `advice`: repositories that list with no declared indexes, `update` on an entity that is not `versioned`, and hand-written use cases that may be a `serviceOf`. Advice, never an error. See [`@afora/mcp`](packages/mcp/README.md#advice).

### MCP tools over HTTP (#245, #217)

- `@afora/mcp`: `fetch(request)`, a new member of what an `mcpTools` output builds, serves its tools over Streamable HTTP, stateless, on web `Request` and `Response`. With an authenticator, a request without a principal is a 401 before the handshake, and `requiredScopes` refuses a principal that lacks a scope with a 403. `@afora/hono`: `mountMcp(app, "/mcp", tools)` mounts it on the app of the `hono` sink. See [Serve over HTTP](packages/mcp/README.md#serve-over-http).
- `@afora/mcp`: `afora_project` reads a stage that `afora.json` names by an import from the application, so its sink, options and hooks show as for a stage written in JSON.

### Editing the specs a project extends (#281)

- `@afora/mcp`: the tools that read, edit, validate and generate a spec take `spec` (`path` for `afora_spec_write`), the path of a spec that the root `afora.json` extends, at any depth. A spec outside that chain, or a file of it that is not named `afora.json`, is refused. A change to an extended spec is written when it stays valid on its own, and the issues it causes in the root are reported with the file they are in. See [Specs the project extends](packages/mcp/README.md#specs-the-project-extends).

### The services of an extended package are typed (#280)

- `ServiceOf<typeof App, "name">` is what the factory of a service of an application makes, awaited, those it inherits through `extends` included; a name the application does not give is a type error. An application now keeps the types of its service factories (`IApplication` and `ApplicationSettings` take them as a type parameter with a default). See [Services](docs/use-cases.md#services).
- `@afora/codegen`: a use case that depends on a service of a spec extended as a package is generated with `serviceOf<ServiceOf<typeof LibApp, "name">>("name")` and `import type { App as LibApp }` from the package, instead of an `unknown` value. A service of the spec itself, or one whose factory is importable from the child, keeps the type of its factory. See [afora.json](docs/afora-json.md).

### Performance

- A lighter plain blueprint (#235): a browser bundle of `blueprintOf((ctx) => ({ name: ctx.string }))` and one `safeParse` goes from 210 kB minified and 60.4 kB gzipped to 190 kB and 57.4 kB, and `@afora/core/client` validating one object from 60.0 kB to 57.4 kB gzipped. Every Std member stays in `ctx`, and what each one accepts, gives and reports is the same. `Slug` no longer uses slugify: it makes the same slugs from slugify's character map, reduced to what its strict mode keeps (a test compares the two on every character of the BMP and on random text), so `@afora/core` has no dependency left. `ctx.schema` and `jsonOf` check against the JSON Schema draft 2020-12 meta-schema held by afora, the same object as TypeBox's, instead of TypeBox's `Meta`, which brought five other drafts with it. The rest is mostly TypeBox: any compiled validator takes its format registry, the URI and IDNA formats included. `bun run bench:guard` holds the plain blueprint under 58.5 kB gzipped and the client entry under 59 kB (was 62 kB). See [Performance](docs/performance.md#what-the-numbers-say).
- A blueprint whose fields cannot take the specialized paths of the parse (a nested blueprint, a list, a record or a variant among them) goes straight to the general path once that is known, and the general path reads each value of the input without a function call. `blueprint.safeParse` of a value nested six levels deep is about 3% faster on Node 22 and Bun, valid or not, which brings the invalid case back within a few percent of 0.0.13 (#169). The parse accepts and rejects the same values with the same issues.

### Security

- `@afora/drizzle`: a query refused by the database for a reason other than a unique key (a `CHECK`, `NOT NULL` or foreign key constraint, a type or length, a closed connection), in a read, a write, a transaction, a migration or the journal, throws an `UnexpectedError` of the repository layer whose message is the database's own, cut before the first value it quotes, and whose `details` are the `operation` and the `code`, `constraint`, `table` and `column` the driver names (a failed migration also names its DDL statement). The SQL, the bound parameters and the Postgres `detail`, which can hold the values of a row, sensitive ones included, are no longer in the error, its cause or the log of the application. Unique violations are still `RepositoryUniqueViolation`. See [the drizzle README](packages/drizzle/README.md#driver-errors). (SEC-57)
- `Exception.from`, the log of a failure and `problemOf` never copy the message of an error that holds a query with its parameters (a `query` and `params`, as the `DrizzleQueryError` of drizzle-orm, or a message that starts with `Failed query:`): it reads `A database query failed; its SQL and parameters are not kept.`, and the cause `Exception.from` keeps is a copy with that message, the name and the `code` of the error. See [Logging](docs/logging.md). (SEC-57)

### Fixed

- Turning `versioned` on for an entity with stored rows no longer makes every `update` of an old row throw `RepositoryConcurrencyConflict`: a stored row without a `version` matches the expected version 1 (the one an entity read from it has) in `inMemoryProvider`, `@afora/drizzle` (null column) and `@afora/dynamodb` (absent key, in the condition of the write), and two writers of the same old row still conflict. `providerContract` checks it (#263). See [Versioned entities](docs/entities.md#turning-versioned-on-for-stored-rows).
- `@afora/drizzle`: a transaction of a synchronous SQLite driver (`bun:sqlite`, `better-sqlite3`) that cannot begin no longer holds the operations that come after it.

### Documentation

- [Testing](docs/testing.md) is rewritten around `testApplicationOf`, `app.with`, `spyProvider` and the runtime services, and the tests of the [tutorial](docs/tutorial.md) use `testApplicationOf`.
- [From a hand-written application to the current core](docs/recipes/from-hand-written.md) covers six features an application may have written by hand before afora had them: what replaces each, how to move without downtime and what to delete. [VERSIONING.md](VERSIONING.md#changelog-template) adds an Adopt section to the changelog template (#263).

### Adopt

Migration says what breaks; Adopt says what your application can now delete. The full list, across releases, is in [From a hand-written application to the current core](docs/recipes/from-hand-written.md), and the advice of `afora_project` points to some candidates.

**A DynamoDB provider of your own.** If you wrote an `IRepositoryProvider` over one table, with your own keys and markers, `@afora/dynamodb` replaces it and can now adopt your table. `dynamoDbProvider({ legacy: { entityPk, markerSk } })` reads your layout beside its own and moves your items while the application runs. `app.migrate({ mode: "apply" })` moves the rest and reports `legacyRemaining`, and `migrateTable` copies to a new table instead. Delete your provider and its tests, then the `legacy` option once `legacyRemaining` is 0. See [Adopting a table written by hand](packages/dynamodb/README.md#adopting-a-table-written-by-hand) in the dynamodb README.

**Listings that query the whole DynamoDB partition.** If you added access patterns of your own beside the repository because every listing read the partition, declare them as `indexes`. `@afora/dynamodb` now serves them from the GSIs of the table, and `app.migrate({ mode: "apply" })` writes the keys of the items stored before. With `scans: "warn"`, then `"reject"`, a listing that no index serves is logged, then refused. Delete the query helpers and the filters in memory. See [Indexes](docs/repositories.md#indexes), [Query cost](docs/repositories.md#query-cost) and [Indexes](packages/dynamodb/README.md#indexes) in the dynamodb README.

**The query rules copied into a provider.** If your provider filters, orders and pages rows itself with its own copy of the rules, or with the experimental helpers, import `selectRows`, `matchesQuery`, `sameValue` and `prepareQuery` from `@afora/core/adapters`. They are stable now, and they apply the rules of `inMemoryProvider`. Delete your copy. See [A custom provider](docs/recipes/custom-provider.md) and [API tiers](docs/api-tiers.md).

**The type of a service of an extended package, written by hand.** If a use case of an application that `extends` a package restated the type of a service the package gives, or read it as `unknown`, use `serviceOf<ServiceOf<typeof App, "name">>("name")`: the type follows the factory. Delete the restated interface. See [Services](docs/use-cases.md#services).

## 27.0.0 — 2026-12-01

The first stable release of afora. Its code is that of 27.0.0-rc.6: only the versions, the changelogs and a FAQ answer change. `@afora/core` and the `@afora/*` packages move from the `rc` dist-tag to `latest`, so `npm install @afora/core` now installs 27.0.0 instead of 0.0.13. The candidate period closed seven days after rc.6, before the two weeks of [Release candidates](VERSIONING.md#release-candidates): the 27.0 milestone had no open issue left.

From here, [VERSIONING.md](VERSIONING.md) holds. Within 27, nothing in the contract breaks: the stable entry, `/adapters` and `/testing`, the Standard Schema behavior and its issue codes, the `afora.json` spec (`version: 1`, which only receives additions) and the reserved keys. A minor adds, a patch fixes, and a breaking change waits for 28.0.0, after it has been deprecated with a `@deprecated` note and a warning. Error messages, `@afora/core/experimental` and performance numbers are not part of the contract.

Coming from 0.0.13, read the candidates below, from 27.0.0-rc.1 up. rc.1, rc.3, rc.5 and rc.6 each break something, on purpose, before the contract froze. Most of those changes come from the security reviews of rc.3, rc.5 and rc.6, each finding with a `SEC-<n>` regression test, and every breaking entry says what to change.

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

### Documentation

- [VERSIONING.md](VERSIONING.md#a-release-candidate-on-its-own-branch) lets a release candidate close on the branch of its line while `dev` moves on: once `release/27.0` exists, it publishes `27.0.0-rc.<n>` to `rc` and `27.0.0` to `latest`, the Next is `27.1.0-alpha.<n>`, and `dev` prepares the betas of `27.1.0` for `main`.

## 27.0.0-rc.6 — 2026-11-24

The sixth candidate of 27.0.0: security fixes from a hunt of 27.0.0-rc.5. Every finding has a regression test named `SEC-<n>`. Seven are breaking, before the contract freezes, and each of those entries says what to change: a missing value in `where` matches no entity, a refresh token is accepted only by the `refresh` of its entity, a write checks that the entities it references exist, the HTTP sinks read a body only as JSON, a parse collects at most 100 issues, a held JSON Schema must be cheap to check, and `@afora/codegen` reads an `extends` package from the project only. No export is added or removed (see [Release candidates](VERSIONING.md#release-candidates)).

### Security

- **Breaking.** A query gives no entity for a missing value in `where`: in `findMany`, `exists`, `count`, `findPage`, `findCursor` and `forEachPage`, a key given `undefined` or `null` matches nothing, so they give `[]`, `false`, `0` or an empty page without calling the provider, and such a value inside `{ in: [...] }` is left out of the list. This is the rule of `findBy<Key>` (SEC-20), and it holds on every provider: `inMemoryProvider`, `@afora/drizzle` (which no longer reads it as `IS NULL`), `@afora/dynamodb` and `providerContract`, which checks it. It holds too for a declarative use case step given an optional input that is absent. A query that looked for the entities lacking a value now finds none: leave the key out of `where` and filter the entities. See [Repositories](docs/repositories.md). (SEC-46)
- **Breaking.** A refresh token issued by the standard `login` or `refresh` of an entity is accepted only by the `refresh` of that entity: its `use` names the entity (`refresh:<Entity>`), and the `refresh` of another entity sharing the secret answers it as any invalid token, whatever the ids. A refresh token issued before this change is no longer accepted; signing in again gives a new one. [Tokens and sessions](docs/auth.md#tokens-and-sessions) says what an access token names. (SEC-42)
- The keys a record or entity declares `sensitive` stay masked in a use case response, and `writeOnly` in its OpenAPI schema, when the response holds a blueprint derived from the record's: an optional copy (`optionalOf(Account.blueprint)`, `optionalOf` of the blueprint the entity was declared from), at any depth of blueprints, lists and variants, a join (`Fields.join(Other)`, in either order) and a slice (`sliceOf`, for the keys it keeps). See [Outputs](docs/outputs.md) and [Records](docs/records.md). (SEC-43, SEC-44)
- A response is masked by the response its operation declares even when a transform's `invoke` resolves with a copy of what the use case gave (`structuredClone`, a spread): `compileRoutes` masks the body by `operation.response`, and `outputValueOf` masks what the operations of an output resolve with the same way. (SEC-45)
- **Breaking.** A write checks that the entities a record references exist before it stores their ids: `create`, `update`, a soft `delete` given the entity and the entity `increment` creates throw `RepositoryEntityNotFound` (404), and store nothing, for an id the repository of its relation does not hold (a soft-deleted or expired entity counts as held, as when it is read). The ids are read in one `findMany` with `in` for each relation, through the providers of the use case that runs the write. An entity held by a record is now stored through its own repository before the record. See [Repositories](docs/repositories.md). (SEC-47)
- **Breaking.** The route table of the sinks that serve HTTP (`compileRoutes`, so `hono`, `express`, `fastify` and `elysia`) reads a body only as JSON: a request whose `content-type` is `application/json` or an `application/*+json` type (parameters such as `charset` allowed). Any other type (`text/plain`, `application/x-www-form-urlencoded`, `multipart/form-data` on a route whose input has no file), or a non-empty body with no `content-type`, is a 415 `UnsupportedMediaType` problem, and the operation does not run; an empty body with no `content-type` is `{}`, as before. A client that sent JSON without its `content-type` sends `content-type: application/json`. `httpProviderContract` checks it. See [Outputs](docs/outputs.md) and [Sessions in cookies](docs/auth.md#tokens-and-sessions). (SEC-48)
- **Breaking.** A parse collects at most 100 issues: `safeParse`, `~standard.validate`, a record's constructor and every input an operation parses stop at the hundredth issue and give the first 100 found, in order, so the issues of a value, and the memory and time they take, stay bounded whatever its size. `problemOf` lists at most 100 `issues`, for an exception raised with a longer `details.issues` too, and so does every sink of afora (`http`, `hono`, `express`, `fastify`, `elysia`, `websocket`, `mcpTools`). A value with fewer issues still gets every one. See [Standard Schema](docs/standard-schema.md) and [Outputs](docs/outputs.md). (SEC-50)
- **Breaking.** A JSON Schema held as a value (`SchemaProperty`, `ctx.schema`: `safeParse`, the constructor, `deserialize`) or given to `checkJsonSchema` and `jsonSchemaIssues` is accepted only when checking data against it has a bounded cost: each `$ref` is a JSON Pointer into the schema that resolves to a schema, no chain of `$ref`s makes a cycle (a recursive schema is refused; `jsonOf`, declared in code, still takes one), `$dynamicRef`, `$recursiveRef` and a `$id` below the root are refused, the schema expands to at most 20000 schemas with each `$ref` counted as a copy of its target, and each `pattern` and key of `patternProperties` is a valid regular expression without a repeated group holding a quantifier or an alternation, a backreference or a lookaround, and with at most 4 quantifiers that vary. `checkJsonSchema` and `jsonSchemaIssues` also check the depth of the schema (128 levels) and throw only `InvalidJsonSchema` for a schema they cannot check. See [Standard properties](docs/std-properties.md#json-and-schemas) and [Properties](docs/properties.md#json). (SEC-51)
- `@afora/mcp`: `afora_generate` runs `tsc` with `--pretty false`, so a project whose tsconfig sets `pretty` gets its diagnostics parsed and redacted like any other, and a `tsc` that fails without a diagnostic is reported by its exit code, never with what it printed. (SEC-53)
- **Breaking.** `@afora/codegen` and `@afora/mcp`: with a project root (`resolveExtended(..., { root })`, so every `extends` `@afora/mcp` reads), a package named by `extends` is looked up in the `node_modules` of the project only, never in a parent directory, a package cache or the registry, and its spec, with what that spec extends, must really be inside `<root>/node_modules`; otherwise the issue is `unresolved_extends`. `loadSpec` (the CLI) resolves a package as before. See [the mcp README](packages/mcp/README.md#safety). (SEC-54)
- `@afora/codegen` and `@afora/mcp`: with a project root, the messages of `resolveExtended`, so `unresolved_extends`, name a file from the root and never by an absolute path. (SEC-55)

### Fixed

- A query key named like a member of `Object.prototype` (`constructor`, `toString`, `hasOwnProperty`) on a route of an HTTP sink is read as any other key the input does not declare (a 400), and a file part of a multipart body whose declared type is such a name is read as a file, instead of a 500. (SEC-49)
- A record keeps no object or array nested more than 1000 levels below a key, whatever the schema of the property (`Type.Unknown()` included): `safeParse` gives an `invalid_value` issue at the key (`is nested too deeply`, the limit of `ctx.json`), and the constructor, `set` and `change` throw it, so `toJSON` and `JSON.stringify` output every record on Bun, Node and browsers. Masking a `sensitive` key stays within the stack whatever the key holds. See [Records](docs/records.md). (SEC-52)
- `@afora/codegen`: `generate` writes a key of a free-form JSON value (the options of a stage) as a shorthand property only when it is an identifier, so `{ "200": 200, "true": true }` prints as `{ "200": 200, true: true }` and the generated module parses. (SEC-56)

### Documentation

- [VERSIONING.md](VERSIONING.md#what-blocks-a-release) says what blocks a stable release: a fix that is a breaking change of the contract, a vulnerability of high or critical severity with no documented mitigation, or a loss or corruption of stored data. Only such a fix makes a new release candidate and restarts the two weeks; any other fix ships in the first patch (`27.0.1`), and the stable release has the code of the last candidate.

## 27.0.0-rc.5 — 2026-11-24

The fifth candidate of 27.0.0: security fixes from a hunt of 27.0.0-rc.4, and the fix of #199, a blocking issue of the 27.0 milestone. Every finding has a regression test named `SEC-<n>`. Two are breaking, before the contract freezes: a standard `register` no longer takes the keys a token is made from, and a webhook of `@afora/hono` reads its input from the signed body only (see Migration below). The public API gains one optional field, `hooks` on `StageDescription` (#199); nothing else in it changes (see [Release candidates](VERSIONING.md#release-candidates)).

### Security

- `findBy<Key>` and `findManyBy<Key>` give no entity for a missing value: `undefined` or `null` gives `undefined` and `[]` without calling the provider, on every provider, including a declarative use case step given an optional input that is absent. See [Repositories](docs/repositories.md). (SEC-20)
- **Breaking.** A standard `register` whose input takes a key that a `login` or `refresh` of the same entity makes its tokens from (`token.scopesFrom`, the keys of `token.claims`) now throws `UseCaseUnavailable` at declaration, whichever is declared first and in whatever command; the key is given by `values` or left out with `omit`. The example of [Tokens and sessions](docs/auth.md#tokens-and-sessions) sets `roles` with `values`. (SEC-22)
- `@afora/codegen` prints a spec string holding a long run of spaces in linear time. (SEC-31)
- `@afora/codegen` and `@afora/mcp`: `output.dir` is relative on every platform. `validateSpec` gives `invalid_output` for one that starts with `/` or `\` (a root or UNC path) or with a drive (`D:`), a spec it extends is refused for the same, and `confinePath` (so `writeGenerated`) holds a path on another Windows drive outside the project. See [the codegen README](packages/codegen/README.md). (SEC-39)
- `@afora/mcp`: the diagnostics `afora_generate` returns carry the file, line, column, TS code and a message whose literal values and quoted types are redacted (`"…"`, `'…'`; a plain name such as `'ServiceFactory'` is kept), so a type of a project module never brings its values into the answer. (SEC-32)
- A spec file that is not valid JSON is reported by its path (and, where the runtime gives it, a line and column), never with the parser's message, which could quote the file; `@afora/mcp` gives the paths of what a spec extends from the project root. (SEC-33)
- The response of a use case declared by a blueprint or a list (`response: Account.blueprint`, `listOf(...)`, a blueprint holding a `Password`) is sent masked as a record's `toJSON` masks it: every property declared `sensitive` (a `Password` always) at any depth, through nested blueprints, lists and variants, and the keys a record or entity declares `sensitive` where the blueprint is the record's (its `.blueprint` or the blueprint it was declared from). This holds in `outputValueOf` and so in every sink of afora (`http`, `hono`, `express`, `fastify`, `elysia`, `websocket`, `mcpTools`), as [Outputs](docs/outputs.md) promised. A direct call (`execute()`, a dependency) still reads the real values, and a key a route sends with `setCookie` keeps its value. (SEC-19)
- **Breaking.** `@afora/hono`: every input key of a webhook operation comes from the signed body. A webhook whose route reads an input key from the path (`{name}`), the query, a header or a cookie now throws `InvalidOutputStage` when the app is built, since the signature covers only the body. The README says which values a webhook can be deduplicated on: one in the body, or `webhook-id` with `"standard-webhooks"`. See [Webhooks](packages/hono/README.md#webhooks) and Migration below. (SEC-37)

### Fixed

- The OpenAPI document of an output marks `writeOnly` every key a use case response is sent masked by: where the response is a record's blueprint (`response: Account.blueprint`), the keys the record declares `sensitive`, at any depth of blueprints, lists and variants, as well as every `sensitive` property. See [Outputs](docs/outputs.md). (SEC-34)
- `@afora/codegen` and `@afora/mcp`: `output.dir` and `confinePath` refuse `node_modules` and `.git` in the spellings Windows reads as them too: with trailing dots or spaces, with a stream suffix (`:...`) and as a short name (`NODE_M~1`, `GIT~1`), on every platform. (SEC-40)
- `@afora/mcp`: `afora_generate` type-checks with the TypeScript installed in the project (`node_modules/typescript` of the project directory), run by the server's own runtime, and only with it: a `tsc` of a parent directory, the `PATH` or a package cache is never run. A project without TypeScript gets `typecheck: { ran: false }` with the reason. See [Building with an agent](docs/building-with-an-agent.md). (SEC-41)
- The default route of an operation (`/{command}/{operation}` in kebab case, in `openapi` and the sinks that serve HTTP) is computed in linear time. Routes are unchanged.
- `findBy<Key>` and `findManyBy<Key>` take one value: `{ in: [...] }` throws `InvalidRepositoryQuery` instead of being read as a membership, which only the queries (`findMany`, `exists`, `findPage`, `count`) take. (SEC-21)
- `PlainPassword` and `Password.hash` apply the same password rules to a value with line breaks: the schema pattern of `PlainPassword` looks for each required character across the whole value, as `Password.hash` does.
- `blueprint.safeParse`, `~standard.validate` and the records that parse through them never throw for a value too deep for the stack in a property with a recursive schema: they give an issue at the property's path. (SEC-27)
- `jsonOf` checks the depth of a value (1000 at most, `is nested too deeply`) before its schema walks it, for a recursive schema too, as [Properties](docs/properties.md#json) says. (SEC-28)
- `SchemaProperty` (`ctx.schema`) rejects a schema nested more than 128 JSON levels deep, with an `is nested too deeply` issue at its path, in `safeParse`, the constructor and `deserialize`, so a schema it holds can always be checked against quickly, on Bun, Node and browsers. See [Standard properties](docs/std-properties.md#json-and-schemas). (SEC-29)
- `new SchemaProperty(value)` checks the depth of `value` before its shape, so a schema nested far deeper than the limit throws `InvalidPropertyValue` (`is nested too deeply`), as `safeParse` and `deserialize` give. (SEC-35)
- `@afora/ws`: a session holds at most 1000 topics. Past the limit a new subscription is a 403 `WsTopicForbidden`, the answer to a topic that is not allowed; a topic the session already holds does not count twice, and unsubscribing frees a place. See [the ws README](packages/ws/README.md#protocol). (SEC-30)
- `@afora/ws`: a topic is at most 512 bytes (UTF-8). A longer `subscribe` or `unsubscribe` is a 400 `InvalidWsMessage`, before the topics of the options and `authorize` are asked, so the topics a session holds stay bounded in size as in number. See [the ws README](packages/ws/README.md#protocol). (SEC-36)
- `jwtOf`: a scope is a scope token (RFC 6749): `sign` rejects with `InvalidJwtOptions` a scope that is empty or holds a space or a control character, so the scopes a token is verified with are the ones it was signed with. The option `token` of `login` and `refresh` throws `UseCaseUnavailable` for such a fixed scope, and `login` gives no token to an entity that holds one. See [Access](docs/auth.md#tokens-and-sessions). (SEC-23)
- `jwtOf`: `sign` leaves out of the token a claim named like a registered one (`sub`, `scope`, `iat`, `exp`, `nbf`, `iss`, `aud`, `use`), so `issuer`, `audience` and `use` come only from the options; the option `token.claims` of `login` and `refresh` throws `UseCaseUnavailable` for such a name. (SEC-24)
- `jwtOf`: `verify` accepts a signature only in the base64url encoding `sign` gives (no padding, no other unused bits), so a token has one valid form. (SEC-25)
- The default password hashers (`Bun.password`, native `node:crypto`) verify a stored hash they cannot read (argon2i or argon2d on Node, another argon2 version, settings out of range, a salt or tag too short) as `false`, after the same work as a wrong password, so `login` answers it with `UseCaseInvalidCredentials` (401) in the same time instead of a 500. See [Runtime](docs/runtime.md#password-hashing). (SEC-38)
- `jwtOf`: a top-level `__proto__` key is not a claim: `sign` leaves it out and `verify` does not copy it into `principal.claims`, which stays a plain object.
- Extracting an application no longer drops the hooks of a sink (#199). `hono(options, { authenticator, middlewares })` was extracted as `{ "sink": "hono", "options": {...} }`, so the code generated from the spec served the API with no authenticator and no middlewares, and an `--import outputs.<Name>.pipe.<index>` mapping was ignored. The description of a sink given hooks (`stageDescriptionOf`, `app.describe().outputs.<Name>.pipe`) now carries `hooks: true`, an optional field added to `StageDescription` (`@afora/core/adapters`); `extractSpec` of `@afora/codegen` throws an `ExtractionError` naming `outputs.<Name>.pipe.<index>` for such a stage until it is mapped, and then writes `{ "import": "..." }`. A sink without hooks is extracted as before. `afora_project` of `@afora/mcp` shows `hooks: true` on such an output. See [Routes and access](docs/afora-json.md#routes-and-access).
- `@afora/codegen` names the file of a use case, and `afora_project` of `@afora/mcp` gives the default route of an operation, in linear time for a name with a long run of capitals; the names are the same as before.

### Repository

- The Release workflow sets `coreVersion` in afora CMS's `site-values` entry after a release that npm serves as `latest` (once its tag and GitHub release exist), so getafora.com shows the new version without a hand edit. It uses the repository secret `CMS_TOKEN`, an afora CMS token limited to `site-values`, and the variable `CMS_API_URL`; without them it only warns. See [CONTRIBUTING.md](CONTRIBUTING.md).

### Documentation

- [Outputs](docs/outputs.md) says that a key a route sends with `setCookie` keeps its real value in the cookie (masking applies to the body), and that a blueprint shared by several records masks the `sensitive` keys of all of them in a response; [Standard use cases](docs/std-use-cases.md) describes at `register` the declaration check on the keys a token is made from.
- [Blueprints](docs/blueprints.md#the-type-of-a-value) shows how to get the type of a blueprint's value: `StandardSchemaV1.InferOutput<typeof Task>`, and `InferInput` for what it accepts. `BlueprintValue` takes a collection of properties, not a blueprint.

### Migration

**`register` does not take the keys a token is made from.** Before:

```ts
useCases: (ctx) => ({
	register: ctx.register(Users), // the input took `roles`
	login: ctx.login(Users, { token: { secret: { env: "JWT_SECRET" }, scopesFrom: "roles" } }),
}),
```

After:

```ts
useCases: (ctx) => ({
	register: ctx.register(Users, { values: { roles: [] } }),
	login: ctx.login(Users, { token: { secret: { env: "JWT_SECRET" }, scopesFrom: "roles" } }),
}),
```

Roles are then given by a use case only an administrator can call (`ctx.create` or `ctx.update` with `access`). An optional key can be left out with `omit` instead.

**A webhook reads its input from the body only.** Before:

```ts
class PaymentReceived extends useCaseOf({
	name: "PaymentReceived",
	blueprint: blueprintOf((ctx) => ({
		tenant: ctx.string,
		amount: ctx.integer,
	})),
	route: { method: "post", path: "/tenants/{tenant}/stripe" },
}) {}
```

After:

```ts
class PaymentReceived extends useCaseOf({
	name: "PaymentReceived",
	// `tenant` is read from the signed body (for Stripe, the metadata you set on the object).
	blueprint: blueprintOf((ctx) => ({
		tenant: ctx.string,
		amount: ctx.integer,
	})),
	route: { method: "post", path: "/stripe" },
}) {}
```

A value that only the URL or a header carries is not signed: send it in the body, or check it against the body in `execute`.

## 27.0.0-rc.4 — 2026-11-16

The fourth candidate of 27.0.0: the open code scanning alerts of the repository are closed (#170). Nothing in the public API changes.

### Security

- Every open code scanning alert is closed. Regular expressions that took quadratic time on crafted input now run in linear time: the route key of `openapi` on a path with many `{` (paths are validated before, so it was not reachable), the trailing `/` of `output.dir` in `@afora/codegen` (and of an import module, not reachable either), and the parser of `tsc` output in `@afora/mcp`, which took seconds on a long line repeating `(0,0): error TS0: `.
- Repository: Dependabot proposes a new version only once it is 7 days old (security updates are not delayed), so a compromised release is usually pulled before it reaches a pull request. `release.yml` calls `ci.yml` and `bench.yml` with GitHub's self-repository syntax (`uses: $/...`). The docs scripts escape `\` in Markdown table cells and every regular expression character in export names. The pull request of the benchmark results now carries `docs/performance.md`, which it left out (#171).

## 27.0.0-rc.3 — 2026-11-16

The third candidate of 27.0.0: security fixes from an audit of 27.0.0-rc.1 (#165). Every finding has a regression test named `SEC-<n>`. The breaking ones change the standard use cases, `Url` and the reserved keys of a blueprint before the contract freezes, as blocking issues of the 27.0 milestone (see [Release candidates](VERSIONING.md#release-candidates)).

### Security

- **Breaking.** `update` (and so the `update` of `resourceOf`) no longer takes sensitive keys as input, such as the `password` of `authenticatable`: any caller who could reach it could set another user's password. Use the new `changePassword`. An `update` whose change keys are all sensitive throws `UseCaseUnavailable`, so `resourceOf` on such an entity needs `update` left out of its `actions`. See Migration below. (SEC-01)
- **Breaking.** With `owner`, `create` and `register` load an entity the input names (`<key>Id`) only if it is the caller's, when it has the same owner key; another owner's gives `notFound`. `relations: { <key>: { shared: true } }` opts a key out. See Migration below. (SEC-03)
- **Breaking.** With `owner`, `update` throws `UseCaseUnavailable` when a change key it would take holds the owner (the caller could give the entity away). See Migration below. (SEC-09)
- **Breaking.** `list` caps `limit` at `maxLimit`, 100 by default: a larger `limit` is `InvalidUseCaseInput` (400, issue `invalid_value`), and the input schema says `maximum`. See Migration below. (SEC-10)
- The `owner` of an `access` is compared on the value the use case acts on: the input key goes through its property (`preHandle`, validation, `afterHandle`) first, so an `Email` is trimmed and lowercased and a `Slug` slugified. Before, the raw input was compared, so a token whose claim was ` Victim@Example.com` passed the check and the use case acted on `victim@example.com`. The subject or claim is compared as it was issued: it must already be canonical (an authenticator that gets `Ana@Example.com` from its identity provider issues `ana@example.com`). An owner value the property rejects, or a claim that is not a string, number or boolean, is a `Forbidden` (`details.reason: "owner"`). This is what [Access](docs/auth.md) already said. (SEC-02)
- `InvalidUseCaseResponse` and `InvalidUseCaseStep` are answered as a 500 whose `detail` is `"Internal error."` with no `issues`, instead of a 400 that listed the paths of the server's own response. Every internal exception is a 500 from `statusOf`, and `problemOf` masks its `detail` and drops its `issues` at any status, even one chosen by `statuses`, unless `debug` is set. Client errors (`InvalidUseCaseInput`, `InvalidUseCaseContext`, `InvalidRecordValue`…) are still a 400 with their issues. (SEC-12)
- `login` takes as long for an unknown email as for a known one: it verifies the password against a dummy hash, made once by the configured hasher on first use, so the time no longer tells which emails are registered. (SEC-11)
- `restore` takes `owner`: a caller no longer brings back another owner's deleted entity. The docs said a deleted entity could not be read to check its owner; it can, with `withDeleted`. (SEC-08)
- **Breaking.** `Url` (`ctx.url`) rejects the protocols `javascript:`, `data:`, `vbscript:` and `file:`, which run script or read local files in a link, however they are written (any case, after leading spaces and control characters, with tabs or newlines inside: the check matches the protocol the URL parser reads). Every other URL that parses is still accepted (`https:`, `postgres:`, `redis:`, `memory:`, `mailto:`…). `Url.with({ protocols: ["https:"] })` accepts only the protocols it lists; protocols that are not schemes throw the new `InvalidUrlOptions` when the class is declared. The check is a `pattern` in the schema, so OpenAPI documents it. `Url` is now a class, and `UrlOptions` is exported. See Migration below. (SEC-13)
- **Breaking.** A blueprint cannot declare `__proto__`, `constructor` or `prototype`: `blueprintOf` and `join` throw `ReservedBlueprintKey`. A blueprint declaring `__proto__` let the input set the prototype of the value `safeParse` gave. See Migration below. (SEC-16)
- `ctx.json`, `jsonOf`, `jsonSchemaIssues` and `checkJsonSchema` reject a value nested more than 1000 deep (`invalid_value`, `is nested too deeply`), before a schema walks it. The check copied its ancestors at every level, so a 31 KB body nested 15000 deep took over a second; it now runs in linear time. Cycles are still `is circular`. (SEC-04)
- A record keeps a frozen copy of the plain objects and arrays a property gives it (`ctx.json`, `jsonOf`, a property with an object schema), as [Records](docs/records.md) already promised: changing the object passed in no longer changes the record. Other objects (a `File`) are kept as they are; `blueprint.safeParse` still hands back the caller's value, unfrozen. (SEC-14)
- Parsing no longer reads a value only `Object.prototype` gives: after `Object.prototype.role = "admin"`, a key `role` the input lacks stays absent, as does a hole of a list that `Array.prototype` would fill, and the tag of a variant; a record's getter does the same. Values from a class's own prototype, such as getters, are still read, so class instances stay valid input. (SEC-15)
- `@afora/codegen` / `@afora/mcp`: a relative module or `extends` is checked against every file a runtime may load for it (an added extension, the `.ts` of a `.js`, a directory's `index.*` or `package.json` entry, the `afora.json` of an extended directory), not only the path as written; any of them that is a symbolic link out of the project is `outside_project`. (SEC-05)
- `@afora/codegen` / `@afora/mcp`: the `output.dir` of a spec extended by a path, at any depth, is held to the rules of `output.dir` from its own directory; the generated code imported the extended application from wherever it pointed. (SEC-06)
- `@afora/codegen` / `@afora/mcp`: `output.dir` is refused in `node_modules` or `.git` however a file system may fold its name (`node_moduleſ`, fullwidth letters, combining marks), and `confinePath` / `writeGenerated` refuse to write there. (SEC-17)
- `@afora/mcp`: the `app` of `afora_project` and `afora_extract` must be a `.ts`, `.tsx`, `.mts`, `.js` or `.mjs` module outside `node_modules` and `.git`, and only the `--app` module when the server was started with one. A failed import is reported by a code (`import_failed`, `not_an_application`, `extract_failed`), never with what the runtime printed. (SEC-18)
- Release: the npm publish runs in a job that only holds the OIDC token, checks out nothing and runs `npm publish <tarball> --provenance --ignore-scripts`; install, build, checks and `npm pack` run in a job with a read-only token, and the tag and GitHub release in a job of their own. Every GitHub Action is pinned to a commit SHA, no checkout keeps git credentials, and benchmarks of pull requests run with a read-only token. CodeQL and zizmor run on `main`, `dev` and weekly, and `.github/CODEOWNERS` covers CI, releases and the code in the scope of `SECURITY.md`. (SEC-07, SEC-19)

### Added

- `ctx.changePassword(Users, options?)`: `{ id, currentPassword, password }`, for an `authenticatable` entity with `findById` and `update`; checks the current password with `verifyPassword` (`UseCaseInvalidCredentials`, as `login`) before storing the hash of the new one. Takes `as`, `owner`, `errors` and the hooks. See [Changing a password](docs/auth.md#changing-a-password).
- `owner: { key: "id", context }` for an entity that is the caller (a user): its own id is compared with the context. Refused by `create` and `register`.
- `restore` takes `owner` (the repository then needs the `exists` action, except for `key: "id"`), `list` takes `maxLimit`, and `create` takes `relations`.
- `@afora/codegen` describes and generates these options.

### Changed

- Every `@afora/*` package ships its `LICENSE` file.
- `SECURITY.md` lists the supported versions of the channels of `VERSIONING.md` instead of the `0.x` policy, and states the boundary rules of `@afora/mcp` and `@afora/codegen` in full.

### Migration

**`update` does not take the password.** Before:

```ts
useCases: (ctx) => ({ update: ctx.update(Users) }),
	await Accounts.run("update", { id, password: "New@1234" });
```

After:

```ts
useCases: (ctx) => ({
	update: ctx.update(Users, { owner: { key: "id", context: "userId" } }),
	changePassword: ctx.changePassword(Users, {
		owner: { key: "id", context: "userId" },
	}),
}),
	await Accounts.run(
		"changePassword",
		{ id, currentPassword: "Old@1234", password: "New@1234" },
		{ context: { userId: id } },
	);
```

An entity whose only change key is the password drops `update`, or `resourceOf`'s `update` with `actions: ["create", "get", "list", "delete"]`.

**`create` with `owner` checks the owner of what the input names.** Before:

```ts
create: ctx.create(Notes, { owner: { context: "userId" } }),
// any folderId was accepted, whoever owned the folder
```

After:

```ts
create: ctx.create(Notes, {
	owner: { context: "userId" },
	relations: { folder: { shared: true } }, // only if folders are meant to be shared
}),
```

**`update` with `owner` and the owner key in `change`.** Before:

```ts
class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.text, ownerId: ctx.id })),
	{
		change: ["text", "ownerId"],
	},
) {}
```

After:

```ts
class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.text, ownerId: ctx.id })),
	{
		change: ["text"], // a transfer is a use case written by hand
	},
) {}
```

**`list` caps `limit`.** Before:

```ts
list: ctx.list(Posts), await Blog.run("list", { limit: 500 });
```

After:

```ts
list: ctx.list(Posts, { maxLimit: 500 }),
	await Blog.run("list", { limit: 500 });
```
**`Url` and the four protocols.** A `Url` that held a `data:`, `file:`, `javascript:` or `vbscript:` URL lists the protocols it accepts. Before:

```ts
const Image = blueprintOf((ctx) => ({ src: ctx.url })); // "data:image/png;base64,..." was accepted
```

After:

```ts
const ImageUrl = Url.with({ protocols: ["https:", "data:"] });
const Image = blueprintOf(() => ({ src: ImageUrl }));
```

**Reserved blueprint keys.** A key named `__proto__`, `constructor` or `prototype` is renamed. Before:

```ts
const Doc = blueprintOf((ctx) => ({ prototype: ctx.string }));
```

After:

```ts
const Doc = blueprintOf((ctx) => ({ prototypeName: ctx.string }));
```

## 27.0.0-rc.2 — 2026-11-16

The second candidate of 27.0.0: faster parsing of entities and of blueprints without handlers, with no change to the API, the values or the issues (#161).

### Changed

- **Performance.** A `date-time` or `date` string in the form `toISOString` writes (and `YYYY-MM-DD`) is checked by comparing its characters, without TypeBox's regular expressions; any other string is left to TypeBox, so exactly the same strings are accepted, and an application that replaces the format with `Format.Set` keeps its own check. `CreatedAt.safeParse` goes from 266 to 44 ns on Bun, and an entity read back from a stored row (its `id` and `createdAt` given) takes about 40% less time. An entity that makes both its `createdAt` and its id reads the clock once, and with the default generator its UUID v7 holds the millisecond of its `createdAt`. A blueprint whose fields only check their value against a schema, with no handler, is checked by one compiled check of the whole value once it has parsed 8 values; a value it rejects takes the usual path, so the issues are the same. Against 0.0.13, `blueprint.safeParse` on valid input is 1.9x faster on the small object without transforms and 2.7x (Bun) / 1.5x (Node) on a list of 1,000 objects, and `Entity.safeParse` on that small object goes from 604 to 369 ns on Bun.

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, the first stable release. It has the API of 0.0.13 with one breaking change, taken before the contract freezes: the value `safeParse` gives is no longer frozen (records and entities still are; see [Behavior changes](#behavior-changes) and [Migration](#migration)). It is published under the `rc` dist-tag (`npm i @afora/core@rc`). From here until 27.0.0, only fixes go in: the contract described in [VERSIONING.md](VERSIONING.md) (the stable entry, `/adapters`, `/testing`, the Standard Schema behavior and the issue codes) is frozen, and anything that would change it waits for 28.0.

### Behavior changes

- **Breaking.** `blueprint.safeParse`, `listOf(...).safeParse`, `~standard.validate` of a blueprint, list or variant, and the `input` of a use case give a new object or array made for that call that is **not frozen**: it is typed read-only as before, belongs to the caller, and changing it changes neither the input nor any other result. Records and entities still freeze every object and array they keep, at any depth (so `record.tags.push(x)` still throws), as do their `toJSON()`, the value of an environment, the context of a use case and its response. It is made before the contract freezes: on JavaScriptCore (Bun), freezing an array costs about 75 ns per item (76 µs for 1,000 items, where copying them takes 1 µs; `Object.seal` and `Object.preventExtensions` are as costly), which was about 45% of `blueprint.safeParse` on a list of 1,000 objects, while on V8 it costs nothing. A value handed to the caller is a copy of its own, so freezing it guarded nothing; what is shared stays frozen. See Migration below.

### Added

- **Release channels.** Besides `latest` (stable), each version goes to the npm dist-tag of its channel: `-rc.<n>` to `rc`, `-beta.<n>` to `beta`, and the Next, `<base>-alpha.<n>`, to `next`, published on its own on every push to `dev` that changes the code (`npm install @afora/core@next`). Patches of an older line are published from `release/<YY>.<minor>` branches, to `latest` when they are the newest version and to the `release-<YY>.<minor>` dist-tag otherwise. No dist-tag moves backwards. `bun run release:version <v>` sets the version of every package and the peer ranges on `@afora/core`: `>=<v>` for a prerelease, `^<v>` for a stable version. See [Channels](VERSIONING.md#channels).
- **Prepare release.** `gh workflow run prepare-release.yml -f channel=rc` (or `beta`, `stable`, `patch`) prepares a release up to the pull request that publishes it: it computes the version of the channel (the next candidate, the stable of a candidate, the next patch of a `release/<YY>.<minor>` branch, or a version given, checked against the scheme, the tags and the dist-tags; a version bumped but never published is refused, so none is skipped), writes it in every package, dates the `## Unreleased` sections of the changelogs (a stable after candidates links to their sections since the previous stable), and opens the bump pull request, with auto-merge once CI passes, and the pull request `dev` → `main` titled `Release <version>`, whose merge publishes and stays with a human unless `auto_merge_release` is checked. Locally, `bun scripts/release-channel.ts prepare --channel <channel>` does the same writes. It needs a GitHub App (Contents, Pull requests and Workflows: Read and write; or a fine-grained token) set up once; see [CONTRIBUTING.md](CONTRIBUTING.md#prepare-a-release-in-one-command).

### Changed

- Every package is versioned `27.0.0-rc.1`, and needs `@afora/core >=27.0.0-rc.1`: a prerelease does not satisfy a plain range such as `>=0.0.13`, so the packages of the candidate name it.
- **Performance.** A collection whose fields are all properties parsing through their definition (no nested blueprint, list, record or variant) is parsed by one loop over their parsers, the path of an issue made only when there is one; the values and issues are the same, which a differential test checks against the general path on generated inputs. With the change above, `blueprint.safeParse` on valid input takes, on Bun, 62% less time on a list of 1,000 objects (183 → 69 µs), 51% less on the nested user, 63% less on the union of 12 events and 16–26% less on a flat object; on Node, 20% less on the list and 20–31% less on a flat object. `bench:guard` no longer needs its own limit for `large-list valid` (0.44x of Zod 4, was 1.0x).

### Migration

Code that relied on the result of a blueprint being frozen (an `Object.isFrozen` check, or a `TypeError` expected when it is changed) freezes it itself, or makes a record of it, which keeps its values frozen.

```ts
// before
const result = Order.safeParse(body);
if (!result.issues) Object.isFrozen(result.value); // true

// after
const result = Order.safeParse(body);
if (!result.issues) Object.freeze(result.value); // when a frozen value is needed
// or keep it in a record: new OrderRecord(result.value) freezes what it keeps, at any depth
```

## 0.0.13 — 2026-11-16

This release adds per-entity ids (integers and natural keys included), services as dependencies, file uploads, list responses, a status chosen at run time, a body on `DELETE`, the JSON Schema of any field, and a provider wrapper with a spy for tests. Read the behavior changes first: one is a security fix that changes what a request may set.

### Behavior changes

- **Security fix.** A key a use case route reads from a header, a cookie or its `query` keys is read only from there; a value sent for it in the body is dropped (#119). See [A body on DELETE routes](#a-body-on-delete-routes-119).
- **Problem details.** An exception the output declares (in `statuses` or the operation's `errors`) keeps its `detail` at a 5xx, where it read `"Internal error."` (#120). See [Problem details](#problem-details-declared-exceptions-keep-their-detail-120).
- **Issue messages.** The issue of an error thrown by a `preHandle`, `handle` or `afterHandle` that is not an `Exception` no longer starts with `Invalid value for property "<key>": ` (#123). See [JSON Schema and issue messages](#json-schema-and-issue-messages-123).
- **The provider contract.** `IRepositoryProvider.insert` may give `{ id }`, `remove` and `increment` take an `IdValue` (a string or a number), and the `id` in the details of the repository exceptions is an `IdValue` (#122). A provider of your own keeps working with string ids. See [Ids](#ids-per-entity-and-ids-the-database-assigns-122).
- **Types.** `RouteDeclaration` and `RouteSettings` are type aliases that take `body` only with a `delete` method (#119).
- **`OwnerId`** of the `ownable` plugin holds the id of an entity of any strategy, not only a UUID v7 (#122).

### Security (#69)

- `@afora/codegen` and `@afora/mcp` (#69): `projectBoundaryIssues`, which `@afora/mcp` runs on every spec an agent sends, refuses (`outside_project`) the imports and `extends` that left the project or ran the runtime's own modules: `pkg/../../../x`, a backslash or percent-encoded `..` in a relative module, a `?` that a URL reads as a query, a built-in module such as `child_process`, a symlink out of the project, an `output.dir` in `node_modules` or `.git` (any case), and the same in a spec extended inside the project, at any depth (`resolveExtended(spec, file, { root })`). `generate` keeps a `__proto__` key of a JSON value an own property. `afora_generate` runs `bunx --no-install tsc`. See `SECURITY.md`.

### Ids per entity, and ids the database assigns (#122)

- **Per-entity id strategies** (#122). UUID v7 stays the default of `entityOf`; the new `id` option replaces it for one entity. `Uuid` accepts a UUID of any version (lower-cased) and still generates v7; `Key` is a natural key (1 to 256 characters) that the input must hold, required by the constructor type too; `idOf(property, generate?)` takes any required property and an optional generator, so ids can be integers. The type of `entity.id`, `findById`, `delete`/`restore`/`increment` by id, query values and the `{id}` of the standard use cases follow the property; the standard `create` takes the id when the entity makes none, and an integer `{id}` in an HTTP path is read as a number. Only the default generator (and `Uuid` with it) skips the check of the id it made. New exports: `idOf`, `isIdStrategy`, `isIdValue`, `Uuid`, `Key` (and their properties `UuidKey`, `TextKey`), `InvalidIdStrategy`, `EntityIdStrategy`, and the types `IdStrategy`, `IdValue`, `IdValueOf`, `IdentityWithId`, `RequiredIdInput`, `EntityIdOptions`, `EntityConstructorWithId`, `EntityIdOf`. `app.describe().entities.<Name>.id` gives `{ property, generated }` for an entity with the option. See `docs/entities.md#ids`.
- `@afora/codegen`: an entity of `afora.json` takes `"id": "uuid7" | "uuid" | "key"`, generated as `{ id: Uuid }` / `{ id: Key }` and extracted back (by the strategy itself: any other `idOf` throws `ExtractionError`). `afora.schema.json` has it.
- **Ids the database assigns** (#122). `entityOf(blueprint, { id: Serial })` gives an entity a positive integer id that the database assigns as it stores it (an auto-increment, `serial` or identity column). Built without an id, the entity is valid and has none (`id` reads `undefined`, typed `number`, and `toJSON()` leaves it out; it equals only itself) until `repository.create` inserts the row without `id` and sets the one the provider gives back. Its `onCreate` events wait for the id: `create` queues them, before any event emitted since the entity was built. `IRepositoryProvider.insert` now gives `Promise<void | { readonly id: IdValue }>` (`ProviderResults["insert"]` follows), and `ProviderCapabilities.generatedIds?: true` advertises a provider that assigns ids: the in-memory provider (a counter per entity that never gives an id twice, a rolled back transaction included) and `@afora/drizzle` (SQLite and Postgres, through `RETURNING`). A repository with `create` over a provider without it throws the new `UnsupportedIdentity` when declared, when an application binds it, or on `app.start()` for a provider made on start; `@afora/dynamodb` has no such capability. The standard `create` use case and `resourceOf` do not take the id; `{id}` in a path is read as a number. `app.describe().entities.<Name>.id.generated` is `"database"` for it. `providerContract` runs the cases of assigned ids with `capabilities.generatedIds` (or `{ generatedIds: true }`) on an entity named `Serials`. New exports: `Serial`, `SerialKey`, `UnsupportedIdentity`, `UnstoredEntity`; `IdStrategy` takes `"database"` as its second parameter and has `generatedBy`. A new Serial entity given an id of its own is refused by `create` and by `increment` with `create` (`UnsupportedIdentity`), as it would leave the database sequence behind; an id from the provider is validated by `SerialKey` (a positive integer up to `Number.MAX_SAFE_INTEGER`). An entity not created yet is refused with the new `UnstoredEntity` by `update`, `delete` (before `destroy()`), `restore`, `increment`, and when another entity holds it. See `docs/entities.md#ids-the-database-assigns`.
- `@afora/codegen`: `"id": "serial"` is accepted, generated as `{ id: Serial }` and extracted back; `afora.schema.json` has it. `@afora/mcp`: the guide names it.
- Integer ids work with auth: the standard `refresh` finds an entity whose id is an integer from the text subject of its token, and an `access.context` key that is an integer (or a number, or a boolean) gets the subject or claim as one, instead of failing with `InvalidUseCaseContext`. The JWT subject stays a string.
- `OwnerId`: the `ownerId` of the `ownable` plugin now holds the id of an entity of any strategy (text of 1 to 256 characters, a UUID kept in lower case, or a positive integer), not only a UUID v7. `isOwnedBy` and `transferTo` take a string or a number; `isOwnedBy` compares a UUID in any case and a number by value. A UUID v7 owner behaves as before.
- Repositories handle ids as strings or numbers (`IdValue`): the in-memory provider, references between entities (loaded in batches by id), `delete`/`restore`/`increment` by id. `IRepositoryProvider.remove` and `increment` take an `IdValue`; the `id` in the details of `DeletedEntity`, `RepositoryEntityNotFound`, `RepositoryConcurrencyConflict`, `InvalidStoredSchemaVersion` and `SchemaMigrationInvalidRow` is an `IdValue`. The DynamoDB provider still needs a non-empty string id (`Uuid` and `Key` qualify).

### Services as dependencies (#115)

- **Services as dependencies** (#115). `serviceOf<T>(name)` declares a service, a dependency of use cases next to use cases, repositories, environments and `Logger`: a cache, a storage, a client of another API. `applicationOf({ services: { cache: (scope) => value } })` gives its value by name, made once per call (the use cases a call runs share it) from a `ServiceScope`: the `context` of the call, the `principal` an output authenticated, its `logger`, `environment(Env)`, and `native`, the request of the sink (the Hono context, for `waitUntil` on Workers). A factory may be async: the services a use case declares are made when its `execute` starts, so `this.dependencies.cache` is the value, read without `await`. `execute({ cache })` replaces it, like any dependency. Reading a service nothing gives throws the new `ServiceNotBound`, and reading one before or after `execute` the new `ServiceOutsideExecution`; an application with a use case that declares a service it does not give throws `UnregisteredUseCaseDependency`; `describe()` reports `{ kind: "service", ref }` for the dependency and `services` for the application. `OperationCallOptions` takes `native`, which the HTTP sinks give. New exports: `serviceOf`, `isService`, `ServiceNotBound`, `ServiceOutsideExecution` and the types `ServiceDeclaration`, `AnyService`, `ServiceScope`, `ServiceFactory`, `ServiceValueOf`. See `docs/use-cases.md#services`.
- `@afora/codegen`: a top-level `services` (`{ "cache": { "import": "../services.ts#cache" } }`) and a use case dependency that names one, generated as `serviceOf<Awaited<ReturnType<typeof cache>>>("cache")` (the factory imported with `import type`) and `applicationOf({ services })`, extracted back with `imports["services.<name>"]`. New issues `invalid_services` and `duplicate_name` (a service named like a declaration); a service named `Logger` is `invalid_name`. `afora.schema.json` describes it.

### File uploads with multipart/form-data (#118)

- `ctx.file` (`FileProperty`) holds any file and `ctx.fileOf({ types?, maxBytes?, name?, optional? })` (`fileOf`) a file of the media types given (`"image/*"` takes any image) of at most `maxBytes`. The value is a `File` (any `Blob`), checked and kept as it is, never copied; a value it rejects throws `InvalidFile`, an issue at its key (a 400), and invalid options throw `InvalidFileOptions`. Its schema is `format: "binary"`, which OpenAPI and JSON Schema write as `type: "string", format: "binary"` (`contentMediaType` for one exact type). New types `FileClass`, `FileOptions`, `TFile`. See [`docs/std-properties.md#files`](docs/std-properties.md#files).
- `compileRoutes` reads the input of an operation that holds a file from a `multipart/form-data` body when the request sends one, through the new optional `HttpRequest.form()` (type `FormParts`): files as they are, text coerced to numbers and booleans, objects as JSON text, repeated keys as a list; the path, route query, headers and cookies are placed over it as over JSON (#119 hardening kept). A server without `form` answers 415 `UnsupportedMediaType`, an unreadable body 400 `InvalidRequestBody`. A JSON body still reads the other keys. A file on a `get`, a `delete` without a body, or as a path, query, header or cookie key throws `InvalidOutputStage`. The body size is for the server or proxy to limit; `maxBytes` checks each file. See [`docs/outputs.md`](docs/outputs.md).
- The `openapi` sink gives such an operation a `multipart/form-data` `requestBody`.
- `@afora/hono`, `@afora/express`, `@afora/fastify` and `@afora/elysia` read multipart bodies with the platform `Request.formData()`, no new dependency (Fastify registers a `multipart/form-data` parser that keeps the bytes; Elysia reads `FormData` only for multipart requests). `httpProviderContract` checks uploads: the file the handler sees, a wrong type and a large file as 400 issues at the key, text parts coerced, repeated keys as a list.
- **Hardening.** A multipart body is walked once and capped at `maxParts` parts (a new `HttpOptions` key, 1000 by default; more is a 413 `TooManyParts`); of the undeclared keys only the first is kept. A file declared as a PNG, JPEG, GIF, WebP or AVIF must start with the bytes of that format (400 `InvalidFileContent`), and `image/*` does not take `image/svg+xml`, which only its own name does. An `Exception` thrown by `form()` keeps its status (500 by default). A file cannot be `sensitive` or `unique` (`InvalidRecordDeclaration`), and an entity cannot hold one (new `EntityHoldsFile`). `@afora/express` answers a body another parser read with a 500 `MultipartBodyAlreadyRead`; `@afora/elysia` reads a multipart body only when the route asks, so a malformed one is a 400; on Elysia and Fastify a multipart body to a route without a file is read as text, a 400 as on Hono and Express. `httpProviderContract` checks malformed bodies, a missing boundary, a disguised image and multipart on a JSON route.
- `@afora/codegen`: a field (and a property declaration) `{ "file": { "types": [...], "maxBytes": n } }`, and the Std `"file"`, generated as `ctx.fileOf(...)` / `fileOf(...)`, extracted back and checked (`invalid_file`; not an environment variable). `afora.schema.json` has it. `@afora/mcp`: the guide shows it.

### A list as the response (#117)

- The `response` of `useCaseOf` can be a list made by `listOf` (`response: listOf(ArticleSummary)`), not only an object blueprint: `execute` resolves with the frozen array of the items, typed as a read-only array of their value (`readonly { slug: string; title: string }[]`; `UseCaseResponse`, a dependency function and `strictSteps` follow it). The array and each item are validated (an invalid item is an `InvalidUseCaseResponse` whose issue paths start with the index), the events of the entities in it are collected, and a child use case may answer one. An optional list, or a `route.setCookie` with a list response, throws `InvalidUseCaseDeclaration`. The HTTP sinks send the array as the JSON body, OpenAPI documents it as `type: array` with `items` (its records become components), and the MCP and WebSocket sinks send it as is. `OperationDescriptor.response` and the `response` static are `AnyUseCaseResponse` (an object blueprint or a list); `app.describe()` gives a list response as `responseList` (with `response: {}`). New types `AnyUseCaseResponse`, `UseCaseOutput`, `ResponseOf`, `ResponseValue`, `ResponseBlueprint`, `ResponseSetting` and `BlueprintListValue`; the `Output` parameter of `UseCaseSettings`, `UseCaseConstructor` and the other use case types extends `UseCaseOutput`, and an object response keeps its types as they were. See [`docs/use-cases.md#a-list-as-the-response`](docs/use-cases.md#a-list-as-the-response).

### A status chosen at run time (#116)

- `withStatus(status, body)`: the `execute` of a use case may return the body of its response with another HTTP status, e.g. a health check that answers `200` or `503` with the same body (`return ok ? body : withStatus(503, body)`). The body is validated against the `response` and its events are collected as for any return. The route declares each status other than its own in `route.statuses` (`{ method: "get", path: "/health", statuses: [503] }`): each a 2xx with a body (not 204 or 205), a 4xx or a 5xx, but not 400 or 500 (kept for the problems every operation documents), nor the route `status`, each once, else `InvalidUseCaseDeclaration`; the `route` option of the sinks takes `statuses` too, over the use case route (`InvalidOutputStage` for the same mistakes). The HTTP sinks (`hono`, `express`, `fastify`, `elysia`, through `compileRoutes`) send the body as JSON with that status, and answer a status the route does not declare with the new `UndeclaredStatus` (`Output` layer), a 500 whose detail is always masked. A 5xx chosen this way is a success-shaped body, not a problem. The `openapi` document has one response per status, with the same content (a status that is also an error status gets both media types), and descriptions such as `Service unavailable.` for 503. `httpProviderContract` checks it.
- The status only travels to the sinks: `execute()`, `command.run` and a use case called as a dependency resolve with the body, and the `mcpTools` and `websocket` sinks send the body. `withStatus` gives a view of the body made for the call, typed as the body and reading as it (fields, record getters and methods, `Array.isArray`), so the return type of `execute` and of a direct call stays the response; the status belongs to the view, never to the body, so a shared or frozen body cannot carry it to another call, concurrent or after a throw. `operation.invoke` resolves with such a view, and `chosenStatusOf(value)` in `@afora/core/adapters` gives its status, for the HTTP sinks; a transform that wraps `invoke` must resolve with the same value for the status to survive. In steps, a `run` step may return it and `return` give its result. `operationRoutes` gives each route its `statuses`. See [`docs/use-cases.md#a-status-chosen-at-run-time`](docs/use-cases.md#a-status-chosen-at-run-time).
- `@afora/codegen`: a use case route in `afora.json` takes `"statuses": [503]`, checked (`invalid_route`), generated and extracted back; `afora.schema.json` has it. `withStatus` itself is written in a hand-written `execute` or in the function of a `run` step.

### A body on DELETE routes (#119)

- **Security fix, behavior change** (`@afora/core` and every HTTP sink). An input key the use case route reads from a header, a cookie or its `query` keys is now read only from there: a value the client sends for it in the body (or, on a `get` or `delete`, in the query string) is dropped. Before, a request without the header kept the body's value, so `{ "tenant": "evil" }` without `x-tenant` gave the tenant `"evil"`. A missing header or cookie now leaves the key absent, and the blueprint decides (a required key is a 400). `httpProviderContract` checks it.
- `route: { method: "delete", body: true }` reads the input keys with no other place from a JSON body instead of the query, merged as for the other methods (the path, the route query keys, headers and cookies win); an empty body is `{}`. It is an opt-in, so existing `delete` routes, their clients and their documents do not change. It is taken by the use case route (`route` setting and `@Route`) and by the `route` option of the sinks (`openapi`, `hono`, `express`, `fastify`, `elysia`), which wins; `body` on a `get`, `post`, `put` or `patch` is rejected (`InvalidUseCaseDeclaration`, `InvalidOutputStage`). The `openapi` document gives such a route a JSON `requestBody`, `required` only when a field left in it is, and `operationRoutes` reports it as `body: true`. `httpProviderContract` checks that every HTTP sink delivers the body of a `DELETE`. See [`docs/use-cases.md#routes`](docs/use-cases.md#routes).
- **Types.** `RouteDeclaration` and `RouteSettings` are now type aliases that take `body` only with a `delete` method, as do `@Route` (generic over its method) and the `route` option of the sinks; `body` on another method is a type error. New types `RouteFields` (what a route says besides its method and `body`) and `RouteBody<Method>`.
- `@afora/hono`: a `delete` route with `body: true` can be a webhook.
- `@afora/codegen`: a use case route in `afora.json` takes `"body": true`, checked (`invalid_route` off a `delete`), generated and extracted back. `afora.schema.json` has it.

### Problem details: declared exceptions keep their detail (#120)

- **Problem details** (`@afora/core`, `@afora/hono`, `@afora/express`, `@afora/fastify`, `@afora/elysia`, `@afora/ws`, `@afora/mcp`). An exception the output declares keeps its `detail` at a 5xx (#120): `statuses: { PublishFailed: 502 }` answers with the message of `PublishFailed` instead of `"Internal error."`. Declared means its name is in the output `statuses` or it matches a class of `operation.errors`: listing an exception there exposes its message at a 5xx, afora's own exceptions included when you list them on purpose. Exceptions the output does not list stay masked unless `debug` is on, and `UnexpectedError` (an error that is not an exception, with its raw message, or any exception carrying that message), `InvalidCommandEnvironment`, `InvalidEnvironment`, `InvalidApplicationEnvironment` and `InvalidUseCaseResponse` are never exposed, even when listed. `problemOf` takes `statuses` and `operation` to decide it, and every sink passes them. In `@afora/ws`, an error outside an operation call (a message the endpoint fails to handle) now also gets the status the output `statuses` give it.

### Wrapping and spying on a provider (#124, #121)

- `wrapProvider(provider, { around })` runs `around({ operation, context, args }, next)` around each operation of a repository provider that takes a context, for logs, traces and spies. The result is typed as the provider it wraps, with no cast, and has the same shape: a plain frozen object with the same operations (`increment`, `migrate`, `transaction` and `close` stay absent when the provider has none), `capabilities` read live, and the other members bound at wrap time. `args` is typed by operation, and `around` must give the result of the operation, which `next()` gives (a missing `return` is a type error). The provider a `transaction` gives is wrapped with the same interceptor, and wraps compose. A provider of `providersOf` is rejected with `InvalidRepositoryDeclaration`: wrap the provider before giving it to `providersOf`. New types `ProviderOperation` (the union of the operations taking a context), `ProviderCall`, `ProviderResults` and `ProviderInterceptor`. See `docs/repositories.md#wrapping-a-provider`.
- `spyProvider(provider)` in `@afora/core/testing`: a provider for tests that forwards to `provider` (through `wrapProvider`) and records each call as `{ operation, entity, args }` (`entity` is `recordNameOf` the entity), transactions included. `calls(entity?, operation?)` reads them (by entity name or class), `fail(entity, operation, error, { times })` makes an operation reject the next `times` calls (or until `reset()`), and `reset()` forgets both. The spy is the provider, typed as it, so it goes to `applicationOf({ provider })` and lets a test count reads or inject a failure behind an HTTP sink, where repositories, being frozen, cannot be spied on. `docs/testing.md` explains why repositories are frozen and shows both ways: `spyProvider` behind a sink, overrides in `execute()` for a direct call.

### JSON Schema and issue messages (#123)

- `jsonSchemaOf(field)` (#123): the JSON Schema (draft 2020-12) of a property, blueprint, list, variant, record or entity, as a standalone document with `$schema`, each record held inside defined once under `$defs` by its name and referenced as `#/$defs/<Name>`, variants as `oneOf` without the OpenAPI `discriminator`, the read-only identity of an entity left out of `required`, and the schema of a property with an `$id` defined once under `$defs`, without it, so the document is self-contained. It shares the walker of `toOpenAPI`, whose output does not change, and keeps its `writeOnly` sensitive keys and `readOnly` entity identity. For whatever reads JSON Schema rather than OpenAPI, such as an MCP `describe_schema` tool. Type `JSONSchema`. See [`docs/openapi.md#json-schema`](docs/openapi.md#json-schema).
- **Behavior change.** When a `preHandle`, `handle` or `afterHandle` throws an error that is not an `Exception`, the issue `safeParse`, `~standard.validate` and problem+json `issues[]` give has the error's message as it is (`"Use lowercase letters, numbers and hyphens."`), no longer prefixed with `Invalid value for property "slug": `, since the issue `path` already names the property (#123). An error with an empty message gives `"is invalid"`. The `InvalidPropertyValue` a property's constructor throws and its `cause` keep the prefix. The message of the exception a record throws for that key (built from its first issue, as `InvalidRecordValue` is) loses the inner prefix: `Invalid value for "slug" of record "Post": Use lowercase letters, numbers and hyphens.`, where it read `...: Invalid value for property "slug": Use lowercase...`. A client that stripped the prefix can stop. See [`docs/properties.md`](docs/properties.md).

### Documentation (#93, #67)

- The [exceptions reference](docs/reference/exceptions.md) lists the problems the HTTP layer answers by itself (`InvalidRequestBody`, `UnsupportedMediaType`, `TooManyParts`, `InvalidFileContent`) and the exceptions a sink package throws (`MultipartBodyAlreadyRead` in `@afora/express`). The `@afora/mcp` README and the CLI page give the type check as `bunx --no-install tsc`, with `npx --no-install tsc` as the fallback.
- New guides: [Building with an agent](docs/building-with-an-agent.md) (`@afora/mcp`, what to review, the CI checks), [Storing data](docs/storing-data.md) (from memory to Drizzle or DynamoDB, what each provider can do) and [Real time](docs/real-time.md) (`@afora/ws`, from the command to the socket). [Schema evolution](docs/schema-evolution.md#from-commit-to-production) gains the steps of a change from commit to production.
- A tested recipe, [Uploading a file to a storage](docs/recipes/file-upload.md) (`fileOf` and a service), run by `bun run test:interop`.
- The features of this release are in the tutorial, the Hono + Zod guide, the FAQ, the glossary and troubleshooting.

### The agent-built evaluation, ready for N runs per model (#58)

- `examples/agent-built`: `bun run eval:agent-built -- --runs 20 --models <a>,<b> --briefs 2,3 [--db sqlite]` makes N runs per side, model, brief and database with the Claude API (`scripts/eval.ts`), retries a run that hits an API error, then evaluates every run; `--dry-run` prints the plan and a rough token estimate without a key. Without a key it still exits before any run. A third brief (`BRIEF.v3.md`) describes the same product and contract without listing the guarantees, and is checked with the same invariants, ownership included. A sixth invariant checks that the capacity holds when the last seats are bought at once. `--db sqlite` runs both sides on SQLite: the baseline on `bun:sqlite`, the afora run on the `drizzle` provider of `@afora/drizzle`, offered through the providers catalog of the MCP server. Both sides run the same tool loop with the same model, effort and turns: the baseline gets tools to write and read its files, type-check them and send requests to its app, in place of the MCP tools, and for brief 3 neither side's instructions say which guarantees hold. Only API errors are retried; any other failure, or an evaluation past its timeout, counts as a run failing every invariant. `eval/RESULTS.md` now reports the pass rate of each invariant per model, effort, brief, database and side with a 95% Wilson interval, and labels the committed Claude Code runs as not scripted; they pass the new check too. No scripted run has been made yet.

## 0.0.12 — 2026-11-11

### Changed

- **Docs.** A new line, "Simple to write. Built to hold.", and a shorter README: why afora, what it gives developers and agents, the quick start (its `afora.json` version folded), the packages and the chart. The benchmark tables, their analysis and the comparison with other validators moved to `docs/performance.md`, generated from the same `bench/results/latest.json`; `docs/brand.md` holds the line, the descriptions, the voice and the palette. The benchmark chart uses the colors of the brand, in light and dark.
- **Breaking** (`@afora/codegen`, `@afora/mcp`). In an `afora.json`, a `run` step with `args` must declare `params` (#98): `check`, `generate` and the validation of the MCP tools (`afora_spec_validate`, `afora_spec_upsert`, `afora_spec_write`) report the new error `run_without_params` at the `args` of the step. A `run` without `args` needs no `params`. An agent writing the spec has no compile step that knows the parameters of the function, so without `params` the function ran on whatever the args resolved to. In TypeScript `useCaseOf` does not require it (`strictSteps` checks the parameters of `fn` at compile time); a hand-written use case without `params` still extracts, but the spec fails validation until it is declared. The README quick start, the MCP guide and `docs/use-cases.md` and `docs/afora-json.md` declare it. See Migration below.

### Docs

- `examples/agent-built` checks ownership (#60). Its brief is now version 2 (`BRIEF.md`): logging in gives a JWT, and only its organizer can read or change an event (`PATCH /api/events/{id}` is new). The evaluation gains a fifth invariant, "only its organizer reads or changes an event": 401 without a token or with a malformed or forged one, 404 or 403 for another organizer, and an event cannot be created for someone else. A new afora run, `runs/claude-code-2`, declares it with `access` and the `owner` option of the standard use cases, without code, and a new Hono + Zod baseline writes it by hand. Both pass all five. Each run names in `run.json` the version of the brief it is evaluated against, so the brief 1 runs (`BRIEF.v1.md`) keep their results.
- `docs/use-cases.md#strict-steps` says how the `"$..."` references of steps behave under an editor rename (#97): with `strictSteps: true` every stale reference is a compile error offering the names in scope; without it the dependency and action names are checked by TypeScript and a stale `$input.<key>` throws `InvalidUseCaseStep` at declaration. It recommends `strictSteps: true` for hand-written steps; no language service plugin or typed references are planned.

### Migration

`@afora/codegen`: give each `run` step with `args` a `params` whose fields match the args by position, as a blueprint by name or inline.

```jsonc
// before
{ "run": "hashPassword", "fn": { "import": "../hash#hashPassword" }, "args": ["$input.plainPassword"], "as": "hash" }
// after
{ "run": "hashPassword", "fn": { "import": "../hash#hashPassword" }, "args": ["$input.plainPassword"], "params": { "fields": { "plain": "string" } }, "as": "hash" }
```

In TypeScript, for a use case you extract with `extractSpec`, declare `params: blueprintOf((ctx) => ({ plain: ctx.string }))` on the step.

## 0.0.11 — 2026-11-11

The `@afora/core` 0.0.10 was not released: these changes ship in 0.0.11. `@afora/otel` 0.0.10, published by hand to create the package on npm, requires `@afora/core` >= 0.0.11; use `@afora/otel` 0.0.11.

### Changed

- This release republishes every `@afora` package through npm trusted publishing (OIDC): `@afora/fastify`, `@afora/express`, `@afora/elysia` and `@afora/dynamodb` 0.0.9 went out through a token, without provenance, and their trusted publisher stayed pending validation. The Release workflow no longer passes a token, so every package is published with provenance or the release fails.
- **Messages.** A property exception raised through a record names the key and the record: `Property "password" of record "User" is required.` and `Invalid value for "email" of record "User": ...`, instead of `Property "string" is required.` (the name of the property, which says nothing of where it failed). The name, class, `details` (`{ key }`) and `trace` are the same, and the exception of the property in the trace keeps its own message. Code that matches the whole message of a record rejection must follow; see `docs/records.md`.
- **Messages.** `InvalidUseCaseInput`, `InvalidUseCaseContext` and `InvalidUseCaseResponse` name their first issue: `Invalid UseCase response: "user" is required.`, with `(and N more)` when there are others, instead of `Invalid UseCase response.`. `details.issues` is the same. For a 400 this message is the `detail` of the problem+json; the `detail` of a 5xx stays `"Internal error."`.
- With `strictSteps`, TypeScript checks the `return` step against what the response blueprint takes, as it checks the `values` of a `build`: a missing key, a value of another type or a result that may be `undefined` is an error (it was checked as references only, and a wrong response failed when the use case ran). A wrong value now names the type that is taken instead of `never` (`Type 'string' is not assignable to type 'number'`), and a reference that only fails because it may be `undefined` is offered the hint `"<ref> may be undefined: ensure it exists first"`. It costs about 3% more per edit on a strict steps use case; without `strictSteps` nothing changes. See `docs/use-cases.md#strict-steps`.
- The quick start of the README declares `strictSteps: true`.

- **Breaking.** The stable surface is cut before the 27.0 freeze (#59). These moved from `@afora/core` to `@afora/core/experimental`, outside the contract (15), all types: `AbstractPropertyConstructor`, `IPropertyCollection`, `EntityStorageSettings`, `RepositoryCount`, `RepositoryCreate`, `RepositoryDelete`, `RepositoryIncrement`, `RepositoryRestore`, `RepositoryUpdate`, `RepositoryExists`, `RepositoryExplain`, `RepositoryFindCursor`, `RepositoryFindMany`, `RepositoryFindPage` and `RepositoryForEachPage` (name a repository with `RepositoryOf`). Nothing changes at run time. Twenty-six other unused exports were weighed and stay stable; `docs/api-tiers.md` ("Moved before 27.0") gives the reason for each, moved or kept, and what would promote a moved one back. See Migration below.
- The version scheme is year-based, `YY.minor.patch` (#62): the first stable release is 27.0.0, the major is the year of the cycle and only a major may break the contract. `VERSIONING.md` describes it, drops "A major is not planned", says that a breaking change ships only in the next year's major after a deprecation, and has the changelog template at `27.1.0`. `docs/api-tiers.md` and `docs/README.md` say 27.0 where they said 1.0.
- `VERSIONING.md` has the rules of release candidates (#63): `27.0.0-rc.1` goes to `next` once the blocking issues of the 27.0 milestone are closed, only fixes land during the rc, it stays open at least two weeks after the last candidate, and `27.0.0` ships when no blocking issue is open.
- The Release workflow fails on a version that is neither `0.0.<n>` nor `<YY>.<minor>.<patch>[-rc.<n>]` with `YY` at 27 or more, or whose numbers have leading zeros.
- `CONTRIBUTING.md` describes how a change is reviewed and how any maintainer makes a release (#70), and lists every package.
- **Breaking** (`@afora/codegen`). A use case implemented by `{ "import" }` can be a dependency of another use case and be `call`ed by its steps (#64); the `import_dependency` issue is gone. To make this possible, each use case that hand-written code needs (the `<Name>Base` of every `import` use case, and every steps use case such a class depends on) is generated in its own `<kebab-name>.use-case.ts` in `output.dir`, and `use-cases.ts` re-exports it. New issues: `import_cycle` (a hand-written module that would import itself back through the generated files), `file_collision` (two use cases that would get the same file name) and `generated_file` (an `{ "import" }` of a file the generator writes in `output.dir`, such as `./greet.use-case`). `writeGenerated` removes stale generated `*.use-case.ts` files. See Migration below.
- Every export of `@afora/core`, `/adapters`, `/experimental` and `/testing` has JSDoc (#92). The main builders (`propertyOf`, `blueprintOf`, `recordOf`, `entityOf`, `eventOf`, `repositoryOf`, `useCaseOf`, `environmentOf`, `exceptionOf`, `guard`, `applicationOf`) have an `@example` that is type-checked; functions that throw name the exception with `@throws`, and settings with a default carry `@default`. The block of `IRepositoryProvider` was attached to the wrong declaration.
- `@afora/core` is smaller in a bundle and loads faster (#86), with no change to its API. Measured on an Apple M2 with Bun 1.4.4 and Node 22, on the cold start entry of `bench/` (`blueprintOf` with three properties and one `safeParse`, bundled with `Bun.build` minified): 418 kB minified / 110 kB gzip before, 190 kB / 53 kB after, from `src/index.ts` or from the built `dist/index.js` (422 / 111 kB before); 24 TypeBox compiles at import before, 3 after (the entry's own); a new process imports that bundle in about 17 ms on Node and on Bun, from 60 to 68 ms on Node and 44 to 47 ms on Bun measured side by side on the same loaded machine (38 and 26 ms on a quieter run). What changed:
  - Reading the TypeBox schema of a property, a blueprint or a record no longer compiles it. Twelve places only read it back through `schema.type.Type()`, which compiled first; the JSON Schema meta-schema of `ctx.schema` alone took 10 to 50 ms to compile at import.
  - `ctx.optional.*`, `ctx.list.*` and `ctx.list.optional.*` are made when they are first read, and kept. They were made for every field of every source on each `blueprintOf` (95 objects per blueprint with Std). They are still frozen, with the same keys, and `ctx.list.optional.x` is still `optionalOf(ctx.list.x)`; they are getters now, not data properties.
  - The TypeBox locales are no longer all kept by a bundler: `Locale` and `Settings` are imported by name (about 100 kB minified with Bun; esbuild still keeps them as soon as `Locale` is referenced).
  - `package.json` declares `"sideEffects": false`, so a bundler drops the modules an application does not import. No module of the package is imported for what it does at import.
  - `dist/` has one module per module of `src/`, transpiled and not bundled (`scripts/build.ts`), instead of four entries bundled with code splitting into shared chunks, which left a bundler no whole module to drop. The `exports` are the same, and the entries still share one copy of each class, symbol and registry. Imported without a bundler, the package has 133 files instead of 9: on Node that load takes about as long as before (the changes above pay for the extra files; about 20% longer than the same code in chunks would), and on Bun less.
- `bench/` bundles every entry with the TypeBox copy afora uses, the TypeBox entry included; it used the version `bench/package.json` pins.
- `Entity.safeParse` and `new Entity(value)` make the id, `createdAt` and `expiresAt` that the defaults of `entityOf` vouch for (#66) only once the rest of the value is known to be valid, so invalid input no longer pays for a UUID v7 and a time stamp, and the issues are the same, in the same order. A key that a configured `idGenerator`, an `entityBuilderOf` maker or the value brings is still checked first, as before. The default time stamp keeps its last formatted millisecond, and the record loop compares the few vouched keys as locals. On Bun, in the `bench:guard` cases, as a multiple of Zod 4 `safeParse` in the same process (it moves 10% to 20% with the load of the machine): flat valid 2.49x to 1.5x-1.8x (889 ns to about 550-850), flat invalid 2.24x to 1.4x-1.8x (1403 ns to about 875-1300), no-transform valid 3.43x to 2.0x-2.2x, no-transform invalid 2.48x to 1.4x-1.8x; `bench:guard` now holds `Entity.safeParse` to 2x Zod 4 (`ENTITY_LIMITS` in `bench/guard.limits.ts`). An entity built from plain objects that nest entities gets its id after theirs (UUID v7 ids sort the same way). When the entity makes `createdAt`, a `RangeError` from a lifetime too large for `expires: { after }` is raised for valid input only. `bench/RESULTS.md` is regenerated by the runner after the merge.

### Added

- `params` on a `run` step: a blueprint whose keys match the `args` by position. The args are parsed before `fn` is called, `fn` gets the values as the keys handled them, and a rejected arg throws `InvalidUseCaseStep` (`code: "invalid_args"`, the issues in `details.issues`) without running `fn`. Without `params` the args are still not checked at run time, as before. `useCaseOf` checks that it is a blueprint and that a list of args has as many items as it has keys; `describe()` gives it by its fields. `@afora/codegen` reads `"params"` (a blueprint by name or `{ "fields": {...} }`) in `afora.json`, checks it (`invalid_args`), generates it and extracts it back; `afora.schema.json` has it, and the `@afora/mcp` guide recommends it. See `docs/use-cases.md#steps`.

- Tracing (#65). `applicationOf({ trace })` takes an `ITracer`, a small structural interface of the core (`startSpan(name, attributes, parent)`, optional `withSpan(span, run)`; spans have `end(status, attributes)`), and makes a span per command operation (`command Posts.publish`), use case (`use-case Publish`) and repository call made through a use case (`repository Post.create`), at the points that log, nested as the calls are: a use case run by another nests in it, a repository method called through `this` nests in the call that made it, and the parent is passed explicitly, so nesting holds without a context manager. A span starts before the checks of its call (context, environment, dependency overrides), and the span of `command.run` covers its event policy, failing when a handler or publisher fails. Attributes are names and outcomes only (`afora.command`, `afora.operation`, `afora.use_case`, `afora.repository`, `afora.method`, `afora.outcome`); a failed span has `afora.exception.layer`, `afora.exception.name` and `afora.exception.unexpected` of the exception where it was first raised, never its message or details, and no span holds an input, argument, response or sensitive value. Without a `trace` the execution path is unchanged (no allocation or closure added). A tracer that throws (in `startSpan`, `end` or `withSpan`) breaks no call. The `trace` is inherited by `extends` and kept by `app.extend()`; `describe()` gives it as `{ kind: "opaque" }` (`ApplicationDescription.trace`). New exports: `memoryTracer` (keeps the spans with their parent, for tests), `InvalidTraceDeclaration`, and the types `ITracer`, `ITraceSpan`, `TraceAttributes`, `TraceStatus`, `MemoryTracer`, `MemorySpan`. See `docs/tracing.md`.
- New package `@afora/otel`: `otelTracer(tracer?)` adapts an OpenTelemetry `Tracer` (by default `trace.getTracer("@afora/otel")`) to `ITracer`. A command span is a child of the active span; failures set the status to `ERROR`. `@opentelemetry/api` is a peer dependency.
- `@afora/codegen`: `"trace": { "import": "./trace.ts#tracer" }` in `afora.json` generates `applicationOf({ trace })`; extraction needs `imports.trace`.
- `bun run stable:usage` (`scripts/stable-usage.ts`, after `bun run build`) writes `docs/plans/stable-usage.md`: each stable export of `@afora/core`, the examples, packages and docs that name it, and the used exports whose declarations name it (#59).

### Docs

- `docs/use-cases.md` states what steps are for and what they will never have (branching, loops, expressions), and `docs/afora-json.md` shows a use case that outgrows its steps and moves to `import` (#64).
- The content of the documentation site (#93, #67): `docs/nav.json` and `docs/site.md` give its sections, order and page types; new pages `std-properties.md`, `runtime.md`, `testing.md`, `cli.md`, `performance.md`, `faq.md`, `troubleshooting.md`, `glossary.md`, eight recipes in `docs/recipes/` (their code is run by `examples/interop/recipes.test.ts`), and the references `reference/api.md` (from the JSDoc), `reference/exceptions.md` (every exception, its layer, status and handling) and `reference/issue-codes.md`. Code examples that no longer matched the API were fixed.
- New checks, run in CI: `tests/api-surface/jsdoc.test.ts` (in `test:api`) fails on an export without JSDoc or an `@example` that does not compile; `docs:code` type-checks every ts block of `README.md`, `docs/` and the package READMEs (`<!-- docs:code skip: reason -->` and `<!-- docs:code continue -->` markers); `docs:coverage` fails when a stable, adapters or testing export is on no page; `docs:api:check` keeps the generated references up to date; `docs:links` checks that `docs/nav.json` lists every page.

### Migration

`@afora/codegen`: a handler of an `import` use case imports its base from the new file. Importing it from `use-cases.ts` keeps working only as long as no other use case (steps or `import`) depends on that handler: the dependent's `<kebab-name>.use-case.ts` imports the handler, the handler imports `use-cases.ts`, and `use-cases.ts` re-exports the dependent's file, a loop of imports that can reach the handler before its class is defined. The validator does not read handler code, so it cannot report this.

```ts
// before
import { RegisterBase } from "../domain/use-cases";
// after
import { RegisterBase } from "../domain/register.use-case";
```

**Types moved to `@afora/core/experimental` (#59).** Before:

```ts
import type { EntityStorageSettings, RepositoryCreate } from "@afora/core";
```

After: the same names, from the experimental entry; a repository method type can also be taken from `RepositoryOf`, which stays stable:

```ts
import type {
	EntityStorageSettings,
	RepositoryCreate,
} from "@afora/core/experimental";

// or, staying on the stable entry
import type { RepositoryOf } from "@afora/core";
type Create = RepositoryOf<typeof Post, ["create"]>["create"];
```

## 0.0.9 — 2026-11-11

### Changed

- Every `@afora` package (`codegen`, `mcp`, `hono`, `fastify`, `express`, `elysia`, `ws`, `drizzle`, `dynamodb`) requires `@afora/core` 0.0.9 or later: they import exports added or moved in this release (`@afora/core/adapters`, routes and access of a use case, the variant field).
- **Breaking.** The exports of `@afora/core` are split into tiers (#42); see `docs/api-tiers.md` for the tier of each one, with the reason. Application code keeps importing from `@afora/core`: everything the README and the docs show for declaring, running and serving a domain stays there (468 of 557 exports). See Migration below.
- **Breaking.** New stable subpath `@afora/core/adapters`, for authors of sinks, providers and code generators. These moved there from `@afora/core` (49): `coerceTextValues`, `outputValueOf`, `problemOf`, `PROBLEM_MEDIA_TYPE`, `statusOf`, `sinkOf`, `stageCatalogOf`, `stageKindOf`, `operationRoutes`, `routeOptionsIssue`, `requestIdHeaderOf`, `ROUTE_OPTION_KEYS`, `ENTITY_IDENTITY_KEYS`, `RESERVED_ENTITY_KEYS`, `RESERVED_RECORD_KEYS`, the symbols `Kind` and `Demo`; the provider types `IRepositoryProvider`, `RepositoryContext`, `RepositoryData`, `ProviderQuery`, `ProviderCapabilities`, `ProviderIncrementOptions`, `ProviderKeyset`, `ProviderUpdateOptions`; the sink types `OperationDescriptor`, `OperationRoute`, `Problem`, `ProblemOptions`, `SinkFactory`, `SinkSettings`, `SinkStage`; and the `app.describe()` types `ApplicationDescription`, `CommandDescription`, `ExceptionDescription`, `FieldDescription`, `FieldsDescription`, `LogDescription`, `OutputDescription`, `PropertyDescription`, `PropertyLineageDescription`, `PropertyReference`, `ProviderReference`, `RecordDescription`, `UseCaseDependencyDescription`, `UseCaseDescription`, `ProviderDescription`, `EventPolicyDescription`, `StageDescription`. Like the main entry and `@afora/core/testing`, it is part of the contract of `VERSIONING.md`.
- **Breaking.** Moved to `@afora/core/experimental`, outside the contract (9): `providerDescriptionOf`, `eventPolicyCatalogOf`, `eventPolicyDescriptionOf`, `stageDescriptionOf`, `propertyLineageOf`, `useCaseOriginOf`, `useCaseTargetOf` and the types `PropertyLineage` and `UseCaseOriginInfo`. `app.describe()` gives the same descriptions.
- **Breaking.** No longer exported (31): the base classes `AbstractProperty`, `AbstractDefineProperty`, `AbstractRecord`, `AbstractEntity`, `AbstractRepository` and `AbstractUseCase` (extend what `propertyOf`, `recordOf`, `entityOf`, `repositoryOf` and `useCaseOf` return); the guards `isApplication`, `isProviderSlot`, `isProviderStorage`, `isLogFactory`, `isBlueprint`, `isBlueprintList`, `isOptionalRecord`, `isRecordClass`, `isEnvironment`, `isProperty`, `isRecordPlugin`, `isRepository` and `isPasswordHash`; `recordFieldOf`, `schemaOf` and its type `SchemaClass`; `PropertyStates` and `UNEXPECTED_ERROR`; `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`, `PASSWORD_SPECIAL_CHARACTERS` and `passwordIssues`; and the `@internal` types `UseCaseContextOf`, `UseCasePluginContext` and `UseCasePluginsByName`.
- `@afora/hono`, `@afora/mcp`, `@afora/ws`, `@afora/drizzle` and `@afora/codegen` import their plumbing from `@afora/core/adapters` (and their tests `stageDescriptionOf` from `@afora/core/experimental`), so they need a `@afora/core` with that subpath. Code generated from an `afora.json` imports only from `@afora/core`, unchanged; the names it reserves for declarations (`afora_catalog` `reservedDeclarationNames`) are those of `@afora/core` only, so the names that moved can now be declared.
- `VERSIONING.md` lists `@afora/core/adapters` and `@afora/core/testing` as contract and `@afora/core/experimental` as not, uses the `**Breaking.**` marker of this file, and has the CHANGELOG template: from now on every breaking change has a Migration block, before and after. `docs/README.md` explains the tiers.
- **Breaking.** A value rejected by a property whose schema is a discriminated union (every variant an object that requires one same key with a literal, a different one in each) is told by the variant its key names, and by that one alone (#77); see `docs/properties.md`. It was told with the errors of every variant, as TypeBox `Errors` gives them: fifteen issues and more for one value, most of them about variants it was never meant to be. An object whose key names no variant, or has none, gets one issue at the key (`must be equal to one of the allowed values`, `invalid_value`). Unions that are not discriminated, and values that are not objects, are told as before. Code that counts or matches the issues of such a union gets fewer.
- A value rejected by a property whose schema is an object, an array or a union is told why without TypeBox `Errors`, as a string or a number already was: the schema is read once into its own explanation, which gives the same errors, in the same order, with the same paths, messages, locale and `maxErrors` (each variant of an `anyOf` with the limit to itself, as in TypeBox). It covers schemas made of the keywords of a leaf, `required`, `properties`, `additionalProperties: false`, `items` with one schema, `minItems`, `maxItems` and `anyOf`, at every depth; a schema with any other keyword (`allOf`, `not`, references, refinements) still goes to `Errors`. With the change above, an invalid value of the `union` case of `bench/` takes about 0.5x the time of Zod 4 `safeParse`, from 9.4x, and that case is back under the default guard limit of 1.15x.
- An entity does not check again the id and the `createdAt` it has just made with the defaults of `entityOf` (the built-in UUID v7 generator and `new Date().toISOString()`), which `Id` and `CreatedAt` keep as they are: `Entity.safeParse` takes about a quarter less time on a small object. Nothing else is trusted: the id of a generator set with `configure({ idGenerator })`, what a builder made with `entityBuilderOf` generates, and any `id` or `createdAt` the value brings are checked and handled as before.
- Creating an entity is faster (measured with `bun run bench -- --compare`, on Bun): `Entity.safeParse` takes 0.44x to 0.72x the time it took on an object of up to twenty values, about half on a small one. The default id generator builds a UUID v7 from a table of hexadecimal digits and takes its random bytes from a pool filled by `crypto.getRandomValues` every 64 ids, instead of one call and about 45 allocations per id; the ids are the same (RFC 9562, time-ordered, counting up within a millisecond). An entity also hands its `id` and `createdAt` to its record in the order of its blueprint.
- `blueprint.safeParse`, `blueprint["~standard"].validate` and the constructor of a record look up what they need of the blueprint and of the class on the first value and keep it, instead of on every value: about 5% less time on a small object for `blueprint.safeParse` and up to 12% for `Record.safeParse`. A class reads its record name (the `name` option or a `static recordName`) when its first record is built; changing a `static recordName` after that no longer changes the `source` of its issues.
- `inMemoryProvider` keys the table of an entity that declares a name (`entityOf(blueprint, { name })` or a `static recordName`) by that name instead of by its class, so a context made for a previous name of an entity reads its rows: two entity classes declaring the same name and sharing one provider now share a table. An entity without a name keeps a table of its own class.
- `useCaseOf` validates the paths of `$input` and `$context` at any depth when a steps use case is declared (through nested blueprints, list indices and `length`, and record fields; below a primitive there is no key; `$input.tags.length` is typed `number` with `strictSteps`), and `afora-codegen check` does the same; only the first key was checked.
- `useCaseOf` has one signature (it had one with `steps` and one without, so a wrong step was reported as "No overload matches this call" on the call): a type error in the settings or the steps is reported where it is. The returned class is the same; the settings type is the new `UseCaseDeclaration`. `UseCaseStepsSettings` takes `strictSteps?: boolean`.
- Validation is faster, with the same values and the same issues (#41). On the four cases of `bench/` (flat and nested, valid and invalid), `blueprint.safeParse` went from between 1.1x and 3.4x the time of Zod 4 `safeParse` to between 0.65x and 0.9x on Bun (and on Node), and `Record.safeParse` from between 1.4x and 6.4x to between 0.75x and 1.25x on Bun; see `bench/RESULTS.md`. What changed underneath:
  - A property that declares no `preHandle` skips the shape check that protects it, so its value goes through TypeBox once, not twice; `propertyOf` no longer gives every property a `preHandle` and an `afterHandle` that do nothing. A definition written on `AbstractDefineProperty` with a `handle` of its own keeps the shape check.
  - A rejected string, number, boolean, literal or enum is told why by each keyword of its schema, compiled once, instead of TypeBox `Errors`, which walks the schema on every call. The errors, their order and their messages are the same, and follow TypeBox's locale and `maxErrors`; object, array and union schemas got the same treatment later (see above), and refined schemas still go to `Errors`.
  - The path of a value is made only for an issue, and a field gives its value back without a result object.
  - `Record.safeParse` still builds the record through its constructor, for every class (a subclass with a constructor of its own and an entity included), but the record it is building no longer builds the exception of a value it rejects, with its stack and its trace: it hands its issues over. A constructor that wraps `super(...)` in `try`/`catch` catches, during a `safeParse`, a stand-in that answers as that exception (`instanceof`, `name`, `details`, `trace`...) and builds it only when it is read; see `docs/standard-schema.md`. `new Record(value)` is unchanged, inside a constructor too.
  - The `cause` of an issue raised by a property is a getter of the issue's class instead of a non-enumerable property of its own: `issue.cause`, `Object.keys(issue)`, spreading and `JSON.stringify` give what they gave; `Object.getOwnPropertyDescriptor(issue, "cause")` is now `undefined`. The issues of a rejected `Record.safeParse` are no longer a frozen array.

### Added

- `resourceOf(repository, { path, actions?, access? })` (#68): the standard `create`, `get`, `list`, `update` and `delete` for the `useCases` of `commandOf`, each with the route of a REST resource. Only a shortcut: the command is an ordinary one, typed by the repository and described by `describe()` as if written with `ctx`. With the types `ResourceAction`, `ResourceOptions` and `ResourceUseCases`. See `docs/std-use-cases.md#a-resource-in-one-line`.
- Docs (#67, #68): `docs/README.md` opens with a CRUD API that fits on one screen; `docs/tutorial.md` builds an API step by step, with Node commands beside the Bun ones and what a record is; `docs/coming-from-hono-zod.md` shows one endpoint both ways. Their listings are `examples/interop/crud.ts` and `tutorial.ts`, run by `bun run test:interop`. The quick start of the README declares the route of its use case (`POST /api/users`, 201).
- `@afora/mcp` (#75, #64, #69): the tool `afora_project` maps a project (operations, routes, access, entities), reading a TypeScript application with no `afora.json`; the guide says when a use case is steps and when it is code; the `mcpTools` sink enforces access; and what a spec names (`import`, `extends`) may not leave the project. `@afora/ws` enforces access too, from the principal of a session or an authenticator hook. `SECURITY.md` states the trust model of `@afora/mcp` and `@afora/codegen`.
- `@afora/codegen`: `route` and `access` in the `useCases` of `afora.json`, generated as settings and kept by the round trip (#75, #60); see `docs/afora-json.md#routes-and-access`.
- `@Route` and `@Access` accept the declaration the class already has, so a hand-written class may repeat what its generated base carries; a different one still throws `InvalidUseCaseDeclaration`.
- Three new packages, sinks that serve an output on other servers (#75): `@afora/fastify`, `@afora/express` and `@afora/elysia`. Each takes the options of `@afora/hono` (the `HttpOptions`) and the hooks `authenticator`, `middlewares` (of its server) and `app`, and is built on `compileRoutes`. See `docs/providers.md`.
- `httpProviderContract(name, { sink, fetch, close? }, runner)` in `@afora/core/testing`: the cases every sink that serves HTTP must pass, on real requests (declared routes, input from each place, context, problems, statuses, masking, access, cookies, request id, the document), with the type `HttpProviderContractSettings`. The four HTTP packages run it.
- Tokens and sessions, **experimental** (#60, #75), see `docs/auth.md#tokens-and-sessions`:
  - `jwtOf(options)` in `@afora/core/experimental`: JSON Web Tokens signed with a shared secret (HS256, HS384, HS512) on Web Crypto, with `sign`, `verify` (a `Principal`, or `Unauthenticated`) and `authenticator({ header?, cookie? })`; `InvalidJwtOptions` and the types `Jwt`, `JwtOptions`, `DescribedJwtOptions`, `JwtAlgorithm`, `JwtSubject`, `JwtTokenOptions` and `StdTokenOptions`.
  - The option `auth: { jwt: { secret: { env }, issuer?, audience?, algorithm?, header?, cookie? } }` of the sinks that serve HTTP (`HttpOptions`) authenticates callers from such a token and gives the OpenAPI document its security scheme.
  - The standard `login` takes `token: { secret: { env }, issuer?, audience?, expiresIn?, algorithm?, refresh?, scopes?, scopesFrom?, claims? }` and then answers a `token` (and a `refreshToken`) with the entity; new standard use cases `refresh` (a refresh token for new tokens) and `logout` (empty tokens, which remove cookies). Without the option `login` is as before.
  - Where these options are described (`describe()`, `afora.json`), the secret is named by its environment variable and a written secret is rejected.
- Every standard use case takes `route` and `access`, passed to `useCaseOf`.
- A route can send keys of the response as cookies: `setCookie: { [responseKey]: { name, httpOnly?, secure?, sameSite?, path?, domain?, maxAge? } }` (by default `HttpOnly; Secure; SameSite=Lax; Path=/`). The key leaves the body, an empty text removes the cookie, and the `openapi` sink leaves the key out of the response schema and documents `set-cookie`. An `OperationRoute` gains `setCookies`.
- `compileRoutes(operations, options, context, { source, authenticator?, document? })` in `@afora/core/adapters` (#75): the route table of an output for a sink that serves HTTP on any server. Reading the body, query, path, headers and cookies, coercion, the context, the caller, statuses, problems, the request id and the docs route are decided once, and a sink only routes each `{ method, path }` to `handle(request)` and sends its `{ status, headers, cookies, body }`. With it: `HTTP_OPTION_KEYS`, `httpOptionsIssue` and the types `HttpOptions`, `HttpRequest`, `HttpResult`, `CompiledRoute`, `RouteTable`, `CompileRoutesSettings`, `Authenticator` and `AuthRequest`.
- `sinkOf` factories take a second argument, the hooks (`sink(options, hooks)`), for what JSON cannot hold; `build` receives it as its fourth argument and the description of the stage leaves it out. `SinkSettings` and `SinkFactory` have a third type parameter for it.
- Authorization declared and enforced (#60, #75): the `access` setting of `useCaseOf` or the decorator `@Access(...)` says who may call a use case: `{ public: true }`, or an authenticated caller with all the `scopes`, that is the `owner` named by an input key (its subject, or a `claim`), with keys of the `context` filled from the caller over what the request sent. The check is made once per operation and runs in `invoke(input, { context, principal })`, before the input is validated, so every sink enforces it, and one that passes no principal fails closed. New exports of `@afora/core`: `Access`, the exceptions `Unauthenticated` (401) and `Forbidden` (403, `details.reason` `"scope"` or `"owner"`), both of the `Output` layer and known to `statusOf`, and the types `AccessDeclaration` and `Principal`. See `docs/auth.md`.
  - An `OperationDescriptor` has an optional `access`, and `OperationCallOptions` an optional `principal`.
  - The `openapi` sink derives the `security` of an operation from its access (the `default` scheme, else the only one, with the declared scopes; `security: []` for a public one under a `default`) and documents its `401` and `403`. `security.operations[id]: false` on an operation with an access throws `InvalidOutputStage`.
  - `app.describe().useCases.<name>.access` carries the declaration.
  - A call in process (`execute`, `app.run`, `command.run`) is not checked.
- A use case can declare its HTTP route (#75, #68): the `route` setting of `useCaseOf` (`{ method, path?, status?, query?, headers?, cookie? }`) or the class decorator `@Route(method, path?, options?)`, which record the same frozen data in the static `route`. The blueprint stays the only description of the input; the route says which keys are read from the path, the query, a header or a cookie, and those must be scalar keys with one place each (`InvalidUseCaseDeclaration` otherwise). `@Route` is a standard decorator (no `experimentalDecorators`, no `Symbol.metadata`) that also runs as a legacy one. New exports of `@afora/core`: `Route` and the types `RouteDeclaration` and `RouteSettings`. See `docs/use-cases.md#routes`.
  - An `OperationDescriptor` has an optional `route`, and `operationRoutes` resolves method, path and status from the `route` option of the sink, then the route of the use case, then the default. An `OperationRoute` gains `body`, `query`, `requestHeaders` and `cookies`.
  - The `openapi` sink documents the keys a route reads elsewhere as `in: query`, `in: header` and `in: cookie` parameters and leaves them out of the request body.
  - `app.describe().useCases.<name>.route` carries the declaration.
  - The error for two operations on one method and path names both operation ids.
- `variantOf(key, variants)` and `ctx.variantOf` (#80): a field that holds one of several blueprints, told apart by the value of `key`, which is the name of the variant; see `docs/blueprints.md`. The blueprints do not declare the key, the field adds it, first. A value is handled by the blueprint its key names as a nested blueprint handles it (handlers, issues with their codes and paths, frozen result), and its type is the union of the variants, narrowed by the key. `optionalOf` and `listOf` take it; it has a `~standard`; `toJSON` masks the sensitive properties of a variant; `stripUndeclared`, `describe()` (a new `kind: "variant"` of `FieldDescription`), the schema lock and `diffSchemas` (each variant by its name) and `toOpenAPI` (`oneOf` with a `discriminator`) handle it. `variantOf` is a reserved key of the blueprint context, so a plugin that declared a property or a factory with that name now throws `ReservedBlueprintKey`. New types: `IBlueprintVariant`, `AnyBlueprintVariant`, `OptionalBlueprintVariant`, `BlueprintVariants`; new exception: `InvalidBlueprintVariant`. A variant can also be a record class or an entity: the value is then an instance, told apart by its class, and the key is only in the plain value given, in `toJSON` and in what is stored; an entity is stored by reference as `{ [key]: name, id }` and read back through the relations of the repository. Not yet: `sliceOf` by the keys of a variant, and the schema evolution options of the properties inside a variant on read. A union that needs no properties of its own is still faster as the schema of one property (about half the time on valid values), which is what the `union` case of `bench/` measures.
- `afora.json` has a variant field (#80): `{ "variant": { "key": "type", "of": { "click": "Click", "visit": { "fields": { "path": "string" } } } } }`, where each variant is a declared blueprint, record or entity, or a blueprint declared in place, and `optional` and `list` apply as to the other forms; see `docs/afora-json.md`. `@afora/codegen` validates it (new issue code `invalid_variant`: an empty key, no variant, a variant that declares the key, a record or an entity named by two variants; `unknown_type`, `wrong_kind`, `missing_relation` for an entity among the variants, `invalid_environment_field`, and `invalid_index` for an `orderBy` on it), follows `$input` paths into it, generates it as `ctx.variantOf(...)`, and extracts it back from `describe()`, where it threw an `ExtractionError`. `afora.schema.json` and the field schema of the `@afora/mcp` tools have the new form, and the `@afora/mcp` guide teaches it. New types `VariantField` and `VariantSpec` in `@afora/codegen`. The generated code hugs a last object argument of `listOf` as Biome prints it (`listOf(X, {` on the first line) when the call does not fit on one line; such a call was broken argument by argument, which Biome reformats.
- A new kind of field costs the editor about 3% more type work per edit in every case of `tests/type-perf`; its ceilings were raised by that, and the largest case is at 98% of the target.
- `examples/agent-built`: a ticketing backend built only through the `@afora/mcp` tools from a written brief (`BRIEF.md`), with the tool calls committed and replayed byte for byte (`scripts/replay.ts`), and an invariant evaluation on the running API (`eval/`): no sensitive value in any response, undeclared keys rejected, business errors as problem+json with the right status and never a 5xx, unique keys enforced, checked on every afora run and on a hand-rolled Hono + Zod baseline from the same brief. `scripts/build-with-agent.ts` and `scripts/build-baseline.ts` make N runs with the Claude API (`bun run eval:agent-built`, needs `ANTHROPIC_API_KEY`); the committed runs are one Claude Code session and its baseline, see `examples/agent-built/README.md`. Its tests run in CI (`bun run test:agent-built`).
- The README leads with the application as data and agent-written backends (#40): a 30-second path from an `afora.json` to a running API, and a "Why afora" section mapping the guarantees an agent-written backend usually breaks to the mechanism that keeps each one.
- The Strata Matéria brand (#46): README banners for the light and dark themes in `.github/assets/`, and the fluid, mono and app icon symbols in `.github/assets/brand/`.
- Schema evolution (#28), see `docs/schema-evolution.md`:
  - Property options `fill` (the value a stored row lacking the key gets, on read and in a backfill; unlike `default`, the demo value) and `renamedFrom` (the key that held the value before), in `.with()`; both kept in the lineage `describe()` gives.
  - Entity options `schemaVersion`, `upgrade: { [version]: (data) => data }` and `previousNames`. Every write of an entity with `schemaVersion` stores it in the row under `SCHEMA_VERSION_KEY` (`"$v"`), which such an entity cannot declare (`ReservedEntityKey`); a row without it is version 1. Invalid options throw the new `InvalidEntitySchemaVersion` (layer `entity`); a previous name equal to the record name of an entity without `name` (its class name) throws it when its repository is declared, and `app.migrate` skips a previous name equal to the entity's own, which a destructive run would otherwise empty. `describe().entities.<Name>` has `schemaVersion`, `upgrade` (the versions with a step) and `previousNames` when declared.
  - Upcast on read: for an entity declaring any of them, each row read (and each row of a related entity) runs its `upgrade` steps from the stored version, then the automatic steps of the current blueprint (renames, fills, keys no longer declared left out), at any depth, before it is parsed. Other entities are read as before. A stored version that is not a positive integer or is above `schemaVersion` throws `InvalidRepositoryData` caused by the new `InvalidStoredSchemaVersion` (layer `repository`). `increment` of a key with `renamedFrom` first writes the row brought up when it still holds the old key, so the delta adds to the stored value.
  - `app.migrate({ entities?, mode: "check" | "apply", destructive?, pageSize?, lock? })` walks each provider and gives, per entity, `{ scanned, upToDate, upgraded, removalPending, invalid, movedFromPreviousNames, removedKeys, deferred }`: in `apply` it calls `provider.migrate(context, plan)` (which gives `{ deferred: true }`, `ProviderMigrationResult`, when it only wrote the plan for later: the backfill of that entity is then skipped and reported `deferred`), rewrites the rows below the version or with a fill or rename pending, and moves the rows of previous names; keys and old rows are removed only with `destructive: true`. Idempotent and resumable. Invalid options throw the new `InvalidSchemaMigration` (layer `application`). New types `SchemaMigrationOptions`, `SchemaMigrationReport`, `EntityMigrationReport`, `SchemaMigrationInvalidRow`.
  - `schemaLockOf(app.describe())` (the normalized lock, `afora.lock.json`; `SchemaLockEntity.upgrade` lists the versions with a step), `diffSchemas(lock, current)` (each change classed `automatic`, `declared` or `check`, with `satisfied` and `destructive`) and `schemaLockProblemsOf(lock, current)`. `app.start({ lock })` throws the new `SchemaLockMismatch` (layer `application`) when an entity of the lock is gone without a `previousNames` naming it, or when a `schemaVersion` is lower than the lock's.
  - `providerContract` has schema evolution cases (`{ schemaEvolution }`, default `true`), and `{ schemaVersionKey }` (default `true`) for those storing `$v`. Providers made with `providersOf` and `providerFrom` forward `migrate`.
- `@afora/dynamodb`, a new package (#33): `dynamoDbProvider({ table, client })`, a repository provider on one DynamoDB table (`pk` / `sk`; entities at `E#<repository name>`, unique keys enforced by marker items written in the same transaction), with `keyset`, `versioning`, `atomic` and `expiry`, verified by `providerContract` on DynamoDB Local in CI. `migrate` is a no-op: the schema version key and any other key stay in the item data. See `packages/dynamodb/README.md`.
- `@afora/drizzle`: opt-in `migrations: "apply" | { file }` gives the provider a `migrate(context, plan)` that turns a `SchemaPlan` into DDL for SQLite and Postgres (added, renamed and, when destructive, removed columns, unique indexes, the schema version column), run on the database or written as a drizzle-kit compatible SQL file (then `migrate` returns `{ deferred: true }` and the backfill waits for the next `app.migrate`); `$v` maps to a `schema_version` column. See `packages/drizzle/README.md#schema-evolution`.
- `strictSteps: true` in `useCaseOf` checks the steps written inline at compile time (#43): every `$` reference must name a value in scope at any depth (the input, the context, an environment or the result of an earlier step, typed from what it calls or builds), the `args` of `find`, `invoke` and `run` must fit the parameters of the repository method, record method or function, the `values` of `build` the input of the record class (unknown and missing keys included), the `value` of `change` and of the repository writes and the `input` of `call` what they take, `invoke.method` a public method and `change.key` a change key of the record. A wrong reference is reported with the references that fit, which the editor completes inside a `"$"` string. Opt-in, as it costs about 17% more per edit on a five-step use case; no effect at run time. New types `CheckedSteps`, `StepReferenceType`, `StepReferencesOf`, `StepValueCheck`, `StepsInitialScope` and `UseCaseDeclaration`. See `docs/use-cases.md#strict-steps`.
- `@afora/codegen` generates steps use cases with `strictSteps: true`, so type-checking the generated code checks their steps.
- `bun run bench:guard` (and the `bench` job in CI) fails when `blueprint.safeParse` takes more than 1.15x the time of Zod 4 `safeParse` in any of the four cases.
- The benchmark (`bench/`) has seven scenarios instead of two (`flat`, `nested`, `api-payload`, `large-list`, `union`, `deep`, `no-transform`) and five more libraries (Ajv, Typia, Effect Schema, Yup and Joi, next to TypeBox, Zod 4, Valibot and ArkType). Every contender is checked before it is timed (it accepts the valid input, rejects the invalid one and rejects an undeclared key), each row is timed by a process of its own, after a warm-up and in three rounds taking turns with the others (in one process a row depended on the rows before it), the tables give p75, p99 and the margin of the mean, and rows whose intervals overlap are reported as tied. It also measures the bundle size and the cold start of each library. The report is `bench/results/latest.json` (with the version of every library), from which `bench/RESULTS.md` is generated; `bench/README.md` tells how it is measured and how to contest a row. `bun run bench -- --only <ids>` runs some scenarios, `--rounds <n>` sets the rounds and `--jobs <n>` runs rows side by side to iterate (its times are not published).
- The Performance section of the README has a table and a chart generated from `bench/results/latest.json` (`bun run bench -- --render`), and `bun run bench:check`, in CI, fails when they, `bench/RESULTS.md` or the chart were edited by hand.
- A pull request is timed against its base (`bun run bench -- --compare <checkout>`, the `Benchmark against the base` workflow): it fails when `blueprint.safeParse` takes more than 1.1x its base on a case, and the table is posted on the pull request. The same workflow runs the cases on CodSpeed once the repository variable `CODSPEED_ENABLED` is `true`.
- The cold start of `bench/` is timed by a file that imports the bundle, not by an inline script (`-e`), which Bun runs 1.5x to 4x slower: afora was reported at 62 ms on Bun where it takes 23 ms (Apple M2), and ArkType, Ajv and Joi were overstated the same way. The entry of afora is bundled with one copy of TypeBox instead of two. The numbers published so far for cold start on Bun are from before this (#86).
- `bench/RESULTS.md`, the table and the chart of the README are those of a GitHub runner (AMD EPYC, Linux, Bun 1.4.4 and Node 24), measured by the `Benchmark results` workflow instead of on a laptop, and kept as `bench/results/history/0.0.8.json`.
- The `Benchmark results` workflow, run by hand or after a release, measures everything on a GitHub runner and opens a pull request with the results, kept per version in `bench/results/history/`.
- `bun run bench:guard` covers the fourteen cases of the seven scenarios, each with its limit against Zod 4 in `bench/guard.limits.ts` (1.15x unless stated, with the reason).
- The benchmark runs on several versions of Node: `BENCH_NODE_BINS` lists the Node binaries (paths separated by `:`, or `;` on Windows), one run per binary, and the `Benchmark results` workflow measures Node 22 and Node 24. `bench/RESULTS.md` names each run by its version, the cold start has a column per version, and the block of the README leads with the newest Node. `bench/results/latest.json` is now `schema: 2` (a run per Node version; the cold start keyed by the version of the runtime instead of `bun` and `node`); `bench/render.ts` still reads schema 1.
- `bun run bench:guard` and `bun run bench -- --compare` warm each contender up for 400 ms before its first round, as a row of the benchmark is, so that no ratio is taken on code the engine has not optimized yet.

### Fixed

- The README's steps to generate and serve the quick start's `afora.json` passed `--stages @afora/hono`, which `afora-codegen` resolves as a path and fails on; they now use a `stages.ts` that re-exports `stages` from `@afora/hono`. The three files are `examples/interop/from-json`, generated and served by `bun run test:interop`.

### Migration

**Sinks and providers import their plumbing from `@afora/core/adapters`.** Before:

```ts
import {
	exceptionOf,
	type IRepositoryProvider,
	type OperationDescriptor,
	outputValueOf,
	problemOf,
	type RepositoryData,
	RepositoryUniqueViolation,
	sinkOf,
	statusOf,
} from "@afora/core";
```

After: the exceptions and the declaration API stay in `@afora/core`, the rest comes from the adapters entry. Both entries share one module state, so classes and symbols are the same objects.

```ts
import { exceptionOf, RepositoryUniqueViolation } from "@afora/core";
import {
	type IRepositoryProvider,
	type OperationDescriptor,
	outputValueOf,
	problemOf,
	type RepositoryData,
	sinkOf,
	statusOf,
} from "@afora/core/adapters";
```

**Description helpers come from `@afora/core/experimental`.** Before:

```ts
import {
	providerDescriptionOf,
	stageDescriptionOf,
	useCaseTargetOf,
} from "@afora/core";
```

After (or read the same data from `app.describe()`, typed `ApplicationDescription` from `@afora/core/adapters`):

```ts
import {
	providerDescriptionOf,
	stageDescriptionOf,
	useCaseTargetOf,
} from "@afora/core/experimental";
```

**Base classes and guards are gone.** Before:

```ts
import { AbstractEntity, isRepository } from "@afora/core";

if (value instanceof AbstractEntity) save(value);
if (isRepository(dependency)) register(dependency);
```

After: test against your own declarations, or the guards that stay (`isEntity`, `isEntityClass`, `isUseCase`, `isUseCaseClass`, `isCommand`, `isOutput`, `isUseCasePlugin`, `isUseCaseCatalog`, `isProviderFactory`):

```ts
import { isEntity } from "@afora/core";

if (isEntity(value)) save(value);
if (dependency === Posts) register(dependency);
```

**Password rules.** Before, `PASSWORD_MIN_LENGTH` and `passwordIssues(plain)` were exported. After, check a plain password with `PlainPassword`, which holds the same rules, or let `Password.hash` reject it:

```ts
import { InvalidPropertyValue, Password, PlainPassword } from "@afora/core";

const result = PlainPassword.safeParse(plain); // { success: false, issues } when a rule is broken
try {
	await Password.hash(plain);
} catch (error) {
	if (error instanceof InvalidPropertyValue) error.details; // { errors: [...] }, what passwordIssues gave
}
```

## 0.0.8 — 2026-11-10

### Changed

- Every `@afora` package (`codegen`, `mcp`, `hono`, `drizzle`, `ws`) requires `@afora/core` 0.0.8 or later: they import exports added in this release, and specs with indexes, records that expire, versioned entities or use case hooks generate code that uses them.
- `CommandEventInfo` has `publisher(name)`, and a handler policy that throws a `CommandEventFailed` itself has it passed up as it is instead of wrapped.
- An application with `publishers` rebinds its use cases and commands, as one with a `provider` or a `log` does, so `app.commands.X` is not the declared command.
- **Breaking.** A repository declared at module level throws the new `RepositoryUsedOutsideApplication` (layer `repository`) once an application with a provider binds it, instead of reading and writing its own store; the message points to `app.repositories.X`, `app.run` and `execute`. Repositories no application binds work as before. See Migration below and `docs/repositories.md`.
- **Breaking (types).** `findCursor` is left out of the repository type when the declared `provider` cannot read by cursor (the type of its `capabilities` has a `keyset` that cannot be `true`; a provider with no `capabilities` keeps it in the type and is rejected at declaration); `inMemoryProvider()` (now typed `InMemoryProvider`), `providerOf` and `drizzleProvider` (`DrizzleProvider`) keep literal capabilities. Declaring `findCursor` with such a provider throws `InvalidRepositoryDeclaration`, and `app.start()` throws `InvalidApplicationDeclaration` when the provider it makes lacks `keyset` and a repository declares `findCursor`. `RepositoryOf` (type) takes a fourth parameter, `Keyset`, and `RepositorySettings` a fourth, `Provider`.
- `app.describe().repositories.<Name>` has `indexes` and `scans`.
- The function of a `run` step gets `{ context, dependencies }` after its args: the dependencies as the call resolved them, overrides included (it got `{ context }`).
- `routeOptionsIssue` rejects a `route[id].path` with `:` or `*`, which used to pass and was ignored by the document; a parameter is written `{name}`.

### Added

- `stripUndeclared(shape, value)`: a copy of `value` with only the keys `shape` declares, at any depth (nested blueprints, list items, `optionalOf`, records and entities held as fields), for payloads that carry more than an operation reads, before parsing. It does not validate, never throws and does not change `value`. See `docs/standard-schema.md`.
- Event policies: `eventPolicyOf({ name, validate?, handle, publishers? })` makes a factory of `events` handlers with JSON options, which an application describes as `{ kind: "policy", name, options }` instead of `{ kind: "opaque" }`; `eventPolicyDescriptionOf`, `eventPolicyCatalogOf` and `StdEventPolicies` go with it. The built-in `publishEvents({ publisher, topic, events?, handle?, onPublishError? })` runs each event's handler, then publishes `{ name, command, operation, entity }` (the entity masked by `toJSON`) to a publisher of the application, with topic placeholders `{event}`, `{command}`, `{operation}` and `{id}`; a failed publish is logged (`event-publish-failed`) or thrown. `applicationOf({ publishers })` declares publishers by key (inherited, checked against the policies of its commands, `describe().publishers`), and `CommandEventInfo.publisher(name)` resolves one for a handler. New exceptions `InvalidEventPolicy` and `PublisherNotBound`; new types `IEventPublisher`, `PublishedEvent`, `PublishEventsOptions`, `EventPolicySettings`, `EventPolicyFactory`, `EventPolicyDescription`, `EventPolicyOptions`, `IEventPolicyCatalog`. `memoryPublisher()` in `@afora/core/testing`. See `docs/commands.md#event-policies`.
- `eventOf(name, Entity)` takes no handler: such an event only carries the entity, for a policy such as `publishEvents`. `describe()` gives the lifecycle events of an entity (`entities.<Name>.events`, by cycle, `{ name, handler }`).
- `afora.json`: an entity declares its lifecycle events, `"events": { "onCreate": "created", "onUpdate": [{ "name": "audited", "handler": { "import": ... } }] }`, generated as `<Name>Events` with `eventOf` and the entity's `onCreate`/`onUpdate`/`onDelete`, extracted back (`entities.<Name>.events.<event>` in `imports` for a handler); new issues `invalid_event` and `event_conflict`.
- `afora.json`: `"events": { "policy": "publishEvents", "options": {...} }` on a command and the top-level `"publishers": { key: { "import": ... } }`, validated (`unknown_event_policy`, `invalid_event_policy_options`, `unknown_publisher`, `invalid_publishers`), generated and extracted (`publishers.<key>` in `imports`); `--policies <module>` (codegen and `afora-mcp`) adds event policies of other catalogs.
- `@afora/ws`, a new package: the `websocket` sink serves the operations of an output over JSON messages (`{ id?, op, input? }`), on any runtime, with topic subscriptions (`{ subscribe }`) that `publishEvents` fills through `wsHub()`. See `packages/ws/README.md`.
- `coerceTextValues(blueprint, texts)`: text values as the scalar fields of a blueprint take them (numbers, booleans), for sinks that read text; `@afora/hono` and `@afora/mcp` now use it instead of their own copies.
- `@afora/hono`: the `webhooks` option verifies the signatures of incoming webhooks (Stripe, GitHub, Standard Webhooks, plain HMAC-SHA256) and can strip undeclared keys. See `packages/hono/README.md#webhooks`.
- Repositories declare indexes: `repositoryOf({ indexes: { byTypeStatus: { where: ["type", "status"], orderBy: "publishedAt" } } })`, typed by the entity keys and checked at declaration (unknown, sensitive or repeated keys, a non-scalar `orderBy`, duplicate indexes throw `InvalidRepositoryDeclaration`). The provider gets them as `context.indexes` and the one that serves a query as `ProviderQuery.index`; `ProviderCapabilities.indexes` says a provider serves them from storage. See `docs/repositories.md#indexes`.
- Query cost: each read is planned as `id`, `unique`, `index` or `scan`; the new `explain(query)` action gives the plan without reading, and `scans: "allow" | "warn" | "reject"` runs a scan, logs `repository-scan` and runs it, or throws `InvalidRepositoryQuery` (`details.scan: true`) before the provider is called. New types `RepositoryIndex`, `RepositoryPlan`, `RepositoryScans`, `RepositoryExplain`, `ProviderKeyset`, `InMemoryProvider`. See `docs/repositories.md#query-cost`.
- `providerContract` takes `{ indexes }` (default `capabilities.indexes`) and checks that a query given `index` answers as the scan does; `inMemoryProvider` and `@afora/drizzle` pass it.
- `afora.json`: repositories take `indexes` and `scans` and the action `explain`, validated (new issues `unknown_index_key` and `invalid_index`), generated, normalized and extracted. See `docs/afora-json.md#indexes-and-query-cost`.
- `@afora/drizzle`: accepts `ProviderQuery.index` with the same rows, and its README tells how to declare the matching SQL index.
- Standard use cases that write (`create`, `update`, `delete`, `restore`, `publish`, `unpublish`, `archive`, `unarchive`, `tag`, `untag`, `register`) take `before`, `after`, `dependencies` and `throws`: `before({ input, entity?, dependencies, context })` runs before the write and may give back the input to go on with; `after({ entity, input, dependencies, context })` runs after it, within the transaction of the command; `dependencies` (repositories, use cases, environments, `Logger`) join those the use case makes; `throws` adds exception classes to its `errors`, so `describe()` and the statuses of outputs know them. Typed from the repository and the options; `get`, `list` and `login` reject them (a type error, and `UseCaseUnavailable`). `describe()` names the dependencies among the options of a standard use case by their registered names. New types `StdHookArgs`, `StdHookOptions` and `StdNoHookOptions`. See `docs/std-use-cases.md#before-and-after`.
- JSON properties: `ctx.json` (`JsonProperty`) holds any JSON value (typed `JsonValue`), rejecting `undefined`, functions, `NaN`, class instances and cycles; `jsonOf({ schema })` (`ctx.jsonOf`) holds JSON checked by a JSON Schema known at declaration, typed by it; `checkJsonSchema(schema, value, { source })` checks data against a schema loaded at runtime with TypeBox `Value` (no compiling, so it runs on Workers) and throws the new `InvalidJsonData`, whose `details.issues` are afora issues (a 400), and `jsonSchemaIssues` gives those issues without throwing. A schema that is not a JSON Schema throws the new `InvalidJsonSchema`. Also exported: `JsonClass`. See `docs/properties.md#json`.
- `afora.json`: the standard use cases that write take `before` and `after` (`{ "import": ... }`), `dependencies` and `throws` in their `options`, validated, generated and extracted (`useCases.<Name>.before` and `.after` in `imports`); `"json"` is a field type.
- `openapi` sink and `RouteOptions`: path parameters (`route[id].path: "/entries/{slug}"`, each `{name}` a whole segment naming a scalar input key, documented as a required `in: path` parameter and left out of the body or query), `route[id].status` (`200 | 201 | 202 | 204`; `204` without content), `responses: { [operationId]: { headers } }` (static headers of successes), `requestId: true | "<header>"` (documented on every response) and `security: { schemes, operations?, default? }` (`components.securitySchemes`, the document `security` and each operation's; `false` marks an operation public). `OperationRoute` gains `parameters`, `status` and `headers`; new exports `ROUTE_OPTION_KEYS`, `requestIdHeaderOf` and the types `RouteStatus`, `OpenAPISecurityScheme`, `SecurityRequirement`. See `docs/outputs.md`.
- `@afora/hono`: serves the path parameters (the path wins over the body or query), the success `status` (`204` without a body), the `responses` headers and `requestId` (propagated or generated with `crypto.randomUUID`, on successes and problems), and takes context from middleware with `context.variables: { [contextKey]: variableName }` (`c.get`, not coerced). `security` reaches the document only. See `packages/hono/README.md`.

### Migration

**Module-level repositories after binding.** Before, the module-level repository silently read another store once an application bound it:

```ts
const app = applicationOf({ name: "blog", repositories: { Users }, provider });
await Users.findById(id); // read the in-memory store of the declaration, not `provider`
```

After, it throws `RepositoryUsedOutsideApplication`; go through the application:

```ts
await app.repositories.Users.findById(id);
await app.run(Register, input); // or new app.useCases.Register(input).execute()
await new Register(input).execute({ users: app.repositories.Users });
```

**`findCursor` and providers without keyset.** Before, the type offered `findCursor` on any provider, and the call threw at run time:

```ts
const Posts = repositoryOf({
	entity: Post,
	actions: ["findCursor"],
	provider: kv,
});
await Posts.findCursor(); // InvalidRepositoryQuery: the provider does not read by cursor
```

After, `repositoryOf` throws `InvalidRepositoryDeclaration` and the type has no `findCursor`. Page with `findPage`, or give the provider `capabilities: { keyset: true }` and honor `after` in its `findMany`. A provider typed as the wide `IRepositoryProvider` keeps `findCursor` in the type; `const kv = { ..., capabilities: { keyset: true } } as const` (or `providerOf`) keeps the literal.

### Page walker (#37)

- The repository action `forEachPage(query, fn, { until? })` walks the pages of a `findCursor` query and awaits `fn(items, { index, next })` on each, for bulk work (deleting entries, rewriting rows, migrations), and gives `{ done, next?, pages, items }`. `until`, a deadline (`Date` or epoch milliseconds) or a function, is checked before each page; when it stops the walk, `done` is `false` and `next` is the `after` to resume from (the `after` given when no page ran). Rows added or removed between pages or calls, by `fn` too, are neither repeated nor skipped. An error of `fn` rejects through the repository; it needs `findMany` and a provider with `capabilities.keyset`. In a use case, the repository `fn` calls has the overrides of `execute`. New types `RepositoryForEachPage`, `RepositoryWalkOptions`, `RepositoryWalkPage` and `RepositoryWalkResult`. See `docs/repositories.md`.
- `@afora/codegen` and `@afora/mcp` accept `forEachPage` in the `actions` of a repository; a `find` step that names it is rejected with a clear reason, in `afora.json` and in core steps, as it takes a function.

### Records that expire (#35)

- `entityOf(blueprint, { expires })`: `{ after: { days?, hours?, minutes?, seconds? } }` keeps `createdAt` plus the duration in a read-only `expiresAt` identity key (the new std property `ExpiresAt`), and `{ at: key }` expires on the date held by a key of the blueprint (typed as one of its keys); a record without a date never expires. An invalid option throws the new `InvalidEntityExpiry` when the entity is declared. `entityBuilderOf` takes an `expiresAt` field for it. New types `ExpiresAtField` and `ExpiringIdentity`; `EntityExpires`, `EntityStorageOptions` and `EntityOptions` take the key of `at` as a parameter. See `docs/entities.md#records-that-expire`.
- Repositories leave expired records out of every read (`findOne`, `findMany`, `count`, `exists`, `findPage`, `findCursor`, `findBy<Key>`, `findManyBy<Key>`) unless the query has `withExpired: true`, a new option of `RepositoryQuery` and `RepositoryCursorQuery`. Unique keys still count expired records, relations still load them (`loadByIds` reads with `withExpired: true`), and `update` / `delete` of an expired entity you hold are unchanged. See `docs/repositories.md#records-that-expire`.
- Providers: `RepositoryContext.expiry` (`{ key }`) for an entity that expires, `ProviderQuery.now` (ISO 8601, from the clock of the entity) and `withExpired`, given only for such an entity; `findOne` and `count` of `IRepositoryProvider` take a `ProviderQuery`. A provider leaves expired rows out when it sets `capabilities.expiry`, which an entity that expires needs (otherwise its reads throw `InvalidRepositoryQuery`). `inMemoryProvider()` and `@afora/drizzle` have it, and `providerContract` checks it in its `expiry` cases (the table needs an `expiresAt` column).
- `describe()` gives `entities.<Name>.expires` as declared (an `expiresAt` of `after` is left out of `fields`, as the identity is), and `afora.json` takes `"expires"` on an entity: validated (`invalid_expires`, `identity_key` for a field named `expiresAt` with `after`), generated as the option of `entityOf` and extracted back. `@afora/mcp` teaches it in its guide.

### Optimistic concurrency and atomic increment (#44, #34)

- Versioned entities: `entityOf(blueprint, { versioned: true })` adds a `version` identity key (`EntityVersion`, a positive integer, 1 when built), read-only and present on the instance type only for a versioned entity (`VersionedIdentity`, `IEntityVersion`). The repository's `update` writes only when the stored version is still the one the entity was read with, and bumps it (also the entity's); otherwise it throws the new `RepositoryConcurrencyConflict` (Repository layer, `details: { id, expected, actual? }`), which `statusOf` maps to 409. A soft `delete` and `restore` check and bump it too. A provider without `capabilities.versioning` makes the first write of a versioned entity throw `InvalidRepositoryDeclaration`. The standard use cases leave `version` out of their inputs, `app.describe()` marks the entity `versioned: true`, and OpenAPI schemas give `version` as read-only. See `docs/entities.md#versioned-entities` and `docs/repositories.md`.
- `IRepositoryProvider.update(context, data, options?: { expectedVersion? })` (`ProviderUpdateOptions`): with `expectedVersion`, a provider with `capabilities.versioning` compares the stored `version` in the same atomic step as the write. `inMemoryProvider()` advertises `versioning: true`.
- The `increment` repository action: `increment(idOrEntity, deltas, { create? })` adds numbers to keys of the entity in one atomic write and gives the entity as stored; only number keys of its `change` list, checked by type (`EntityIncrementKeyOf`, `RepositoryIncrementDeltas`) and at runtime (the new `InvalidRepositoryIncrement`, with issues, a 400). It stamps `updatedAt`, bumps the version of a versioned entity and queues `onUpdate`; without `create` a missing id throws `RepositoryEntityNotFound`, with it the entity is built from `create` and the id (deltas added, validated, `onCreate`) and inserted, and a concurrent create loses nothing. Also exported: `RepositoryIncrement`, `RepositoryIncrementOptions`.
- `IRepositoryProvider.increment?(context, id, deltas, { set?, create? })` (`ProviderIncrementOptions`), advertised with `capabilities.atomic`, and needed by the action. `inMemoryProvider()` implements it (`atomic: true`), as does a provider of `providersOf` or `providerFrom` that forwards to one.
- `providerContract` runs the cases of `versioning` (a stale version, two updates with the same one, no expected version) and `atomic` (concurrent increments, a missing id with and without `create`, concurrent creates, soft-deleted rows, an increment then a stale update), gated by the capabilities or the options of the same names. Their rows use the `version` and `visits` columns.
- Steps: a `find` step naming `increment` is `write_in_find`.
- `increment` with `create` on an entity that expires treats an expired record as absent: it replaces it with a fresh one (new `createdAt` and `expiresAt`, `version: 1`, the deltas applied), the window of a rate limiter; without `create` it is `RepositoryEntityNotFound`. The provider gets `now` in `ProviderIncrementOptions`.

## 0.0.7 — 2026-11-10

### Changed

- `@afora/codegen` requires `@afora/core` 0.0.7 or later: a spec with standard use cases generates code that uses `StdUseCases`.
- `commandOf` is now the standard one, `commandBuilderOf(StdUseCases)`: its declared type is `CommandBuilder<StdUseCaseContext>` and `useCases` also accepts a function of the standard use cases. Calls with an object are unchanged; `commandBuilderOf()` gives the one without them.
- `statusOf` gives 404 for `UseCaseEntityNotFound`, 409 for `UseCaseEntityConflict` and 401 for `UseCaseInvalidCredentials`.

### Added

- `afora.json` declares standard use cases, `{ "generic": "create", "repository": "Posts", "options": {...} }`, generated as `StdUseCases.context.create(Posts, {...})` and extracted back as written (`@afora/codegen`, see `docs/afora-json.md#standard-use-cases`); `examples/blog` now uses them for all its use cases, so its inputs take `id` and `password`, and its password hashing function is gone.

- Standard use cases: `commandOf({ useCases: (ctx) => ({ create: ctx.create(Posts), publish: ctx.publish(Posts) }) })` picks ready-made use cases, each made for a repository. `create`, `get`, `list`, `update`, `delete` and `restore` exist for the actions the repository declares; `publish`, `unpublish`, `archive`, `unarchive`, `tag` and `untag` for entities with those record plugins; `register` and `login` for authenticatable ones. Inputs follow the entity: no identity keys, an entity it holds by `<key>Id`, a plain password for a `Password` key (stored as its hash), only the change keys in `update`. Options: `name`, `as`, `errors`, `owner` (the caller owns the entity: filled on create, checked on the others, filtered in `list`), `omit`, `values`, `set`, `orderBy`. A use case the repository or the entity cannot support is a type error and throws `UseCaseUnavailable`. Exported: `StdUseCases`, `StdUseCaseContext`, `StdUseCasePlugins`, the option types `StdUseCaseOptions`, `StdEntityOptions`, `StdCreateOptions`, `StdLifecycleOptions`, `StdListOptions`, `StdOwnerOption`, `StdUseCaseErrors`, and the maker types (`CreateMaker`...). See `docs/std-use-cases.md`.
- Properties: a property class declares the input it accepts under the `PropertyInput` symbol (`{ accepts, convert }`), read by `propertyInputOf(field)`; `Password` accepts the new `PlainPassword` (the password rules as a property) and converts it to its hash. Also exported: `IPropertyInput`. The field plans of `useCaseTargetOf` carry it as `input` and `convert`.

- Use case plugins: `useCasePluginOf(name, { requires, compile })` declares a use case that is made for a repository, its blueprints, dependencies and steps following the entity, the actions and the record plugins; `plugin.make(repository, options)` gives the class (a steps use case), one per repository and options, and throws the new `UseCaseUnavailable` when the repository lacks an action or the entity a record plugin. `UseCaseTarget` states that precondition in the type of the repository argument, with errors that name what is missing (`MissingRepositoryAction`, `MissingRecordPlugin`). `useCaseTargetOf(repository)` is what `compile` reads (a plan of each key, relations), `useCaseOriginOf(UseCase)` says which plugin made a class, and `useCaseCatalogOf(...plugins)` groups plugins by name. Also exported: `isUseCasePlugin`, `isUseCaseCatalog`, `InvalidUseCasePlugin`, `UnknownUseCasePlugin`, `IncompatibleUseCasePlugin`, the default errors `UseCaseEntityNotFound`, `UseCaseEntityConflict` and `UseCaseInvalidCredentials`, and the types `IUseCasePlugin`, `IUseCaseCatalog`, `UseCasePluginSettings`, `UseCaseCompilation`, `UseCaseTargetInfo`, `UseCaseFieldPlan`, `UseCaseOriginInfo` and `EntityOfRepository`. See `docs/use-cases.md#plugins`.
- `commandBuilderOf(...catalogs)` gives a `commandOf` whose `useCases` may be a function of the use case plugins of the catalogs: `useCases: (ctx) => ({ create: ctx.create(Posts), custom: MyUseCase })`. Also exported: `CommandBuilder`, `CommandBuilderSettings` and `CommandUseCasesOption`.
- Applications register the use cases a plugin made by the commands that hold them, under their `useCaseName`, and `describe()` gives them `generic: { name, version, repository, options }`.
- Repositories: the `restore` action brings a soft-deleted entity back, by entity or id, clearing `deletedAt` and stamping `updatedAt`; it needs `deletion: "soft"` (`InvalidRepositoryDeclaration` otherwise) and a provider whose `update` clears a value that is left out, which `providerContract` now checks. Steps have `{ restore: "<repo>", value, as? }`, and `afora.json` takes the action (`restore_needs_soft` without soft deletion) and the step. Also exported: `RepositoryRestore`.
- Steps: a `change` step takes `ifPresent: true`, which skips it when its value resolves to `undefined` (a partial update), and the `args` of `find`, `invoke` and `run` may be one reference to a list, which is spread (`args: "$input.tags"`). Both are in `afora.json` too. Also exported: `StepArgs`.

## 0.0.6 — 2026-11-10

### Changed

- Breaking (types only): `toJSON()` of a record or entity returns the exact value, `RecordJson<Properties, Sensitive>`, instead of `Readonly<Partial<BlueprintData<Properties>>>`. No key is optional unless the blueprint makes it so, which removes the `string | undefined` typed clients saw on every key (issue #16), and a sensitive value is typed as it is returned, `Masked`: each leaf a `string`, lists and objects keeping their shape. What needs changing: code that read a sensitive non-string key of `toJSON()` as its original type (it was already the mask at runtime), and a subclass that overrides `toJSON` with another return type. To carry the keys, `recordOf` and `entityOf` capture `options.sensitive` as a literal, `propertyOf` captures `sensitive` (`SensitiveMark`, as `UniqueMark`), and `AbstractRecord`, `AbstractEntity`, `IRecord`, `RecordOptions`, `EntityOptions`, `RecordConstructor`, `EntityConstructor`, `DeclaredRecordInstance` and `DeclaredEntityInstance` take the sensitive keys as a last, defaulted type parameter. Runtime behavior is unchanged. Also exported: `RecordJson`, `Masked` and `SensitiveMark`.
- `@afora/codegen` generates each record and entity with its declared `name`, so `@afora/codegen` requires `@afora/core` 0.0.6 or later (generated `findCursor` actions need it too).
- `docs/applications.md` and `docs/use-cases.md` say how a use case runs through an application (`new app.useCases.Register(input).execute()`), and that use cases, commands and outputs are bound with a `provider`, `providers` or `log`, not only a `provider`.
- `inMemoryProvider()` is a plain object since 0.0.3 (it was frozen in 0.0.2, which made a `Proxy` over it throw); only its `capabilities` are frozen.

### Added

- Pagination by cursor: the repository action `findCursor({ where?, orderBy?, limit?, withDeleted?, after? })` gives `{ items, limit, next }`, and the `next` of a page is the `after` of the following one (`undefined` on the last). It reads each page with one provider call and no count, and rows added or removed between pages never repeat or skip another. The `id` is added as the last order to break ties; `offset` is rejected, `limit` is 20 by default and at least 1, and a sensitive key cannot order a cursor, since the cursor (opaque base64url, not encrypted or signed) carries the values of its order keys. An `after` that is not a cursor of `findCursor`, or one made for another `orderBy`, throws the new `InvalidRepositoryCursor` (a 400 in an output). Use case steps take it as a read action (`{ find: "users.findCursor" }`). See `docs/repositories.md`.
- Providers: `capabilities.keyset` says that `findMany` honors `after` (`ProviderQuery`, one value for each order, giving the rows strictly after that position). `inMemoryProvider` has it; a provider without it is unchanged and never given `after`, and `findCursor` over it throws `InvalidRepositoryQuery`. `providerContract` runs the keyset cases for a provider that sets the capability (`options.keyset` overrides it). Also exported: `RepositoryCursorQuery`, `RepositoryCursorPage`, `RepositoryFindCursor` and `ProviderQuery`.
- `@afora/drizzle` reads by cursor on SQLite and Postgres, and `@afora/codegen` and `@afora/mcp` accept `findCursor` in the `actions` of a repository and in `find` steps.
- A declared name for records and entities: `recordOf(blueprint, { name: "User" })` and `entityOf(blueprint, { name: "User" })`. Until now the name was the one of the class, which a bundler that minifies changes, so a provider keyed by `context.entity.name` or `context.name` lost its tables. The declared name is kept by the class and its subclasses, and `recordNameOf(Class)` (or the static `Class.recordName`) reads it, falling back to the name of the class; a subclass overrides it with `static override readonly recordName`. The library now uses it wherever it used the class name: the `source` of record and entity exceptions, `context.name` of a repository (`<name>Repository`), relation messages, and OpenAPI component names. A name that is not an identifier throws the new `InvalidRecordDeclaration`. `applicationOf` requires a record or entity that declares a name to be registered under it (`entities: { User }`), as use cases already are, and throws `InvalidApplicationDeclaration` for another key. Nothing changes for a record without the option, whose key stays free. See `docs/records.md`.
- `app.run(UseCase, input, options?)` runs a use case registered in the application over its bound repositories, in one call: it is `new (app.useCase(UseCase))(input, { context }).execute(dependencies)`, with `options.context` required when the use case declares a context and the input optional when none of its keys is required. It rejects (never throws) with `InvalidApplicationDeclaration` for a use case that is not registered. Also exported: `ApplicationRunArgs` and `ApplicationRunOptions`. See `docs/applications.md`.

### Fixed

- An exception of a class declared with `exceptionOf` stays an instance of that class when it crosses a layer: `error instanceof RepositoryUniqueViolation` is now true for what a repository, use case or command rejects with, as `error.is(RepositoryUniqueViolation)` already was, and the `details` are kept and typed. `propagate` (which `guard` calls) keeps the class and the `details` when it is given neither another `name` nor new `details`; with either, the result is a plain `Exception` as before (so an invalid record value, which carries the record's own `details`, is matched with `is(InvalidPropertyValue)`). Two things follow: `exception.find(Class)` gives the outermost exception of the class, in the layer it reached (`exception.origin` is still the first one raised), and each frame of `trace` repeats the `details`. A hand-written `class X extends Exception` is unchanged.

## 0.0.5 — 2026-11-10

### Changed

- Breaking: `ApplicationDescription.provider` and the `provider` of each repository description are `ProviderDescription | ProviderReference`; code that switches over `kind` needs the `"ref"` case.
- `@afora/codegen` requires `@afora/core` 0.0.5 or later, since a spec with `providers` generates code that uses `providersOf`.

### Added

- Named providers: `providersOf({ main, audit })` declares providers (objects or `providerFrom` factories) by key in a module of their own, and a repository names one before any application exists, `repositoryOf({ provider: Providers.audit })`, completed by the editor. `applicationOf({ providers: Providers, provider: Providers.main })` registers the storage: each application makes its own instance of each factory on `start()` and closes them on `stop()`, an application that extends it shares them, and `app.get(Providers.audit)` gives the instance. A provider of a storage that is not registered throws `UnregisteredApplicationReference`, one key from two storages `ApplicationConflict`, and a factory used outside an application the new `ProviderNotBound`. `describe().providers` gives each key, and a repository on one has `provider: { kind: "ref", key }` (`ProviderReference`). Also exported: `ProviderSlot`, `ProviderStorage`, `isProviderSlot` and `isProviderStorage`. See `docs/applications.md#named-providers`.
- `@afora/codegen`: the top-level `"providers": { "<key>": <provider> }` of an `afora.json`, generated as `providers.ts` (`Providers`), and `"provider": "<key>"` on a repository or at the top level, generated as `Providers.<key>`; keys of a spec extended directly can be named. New issues: `invalid_provider_key`, `provider_conflict`, and `unknown_provider` lists the keys. Extraction gives them back, with the import key `providers.<key>`. `Providers` is a reserved declaration name. The MCP server writes `providers` and `log` after `provider`.

## 0.0.4 — 2026-11-10

### Changed

- Breaking: `UseCaseDependency` and `UseCaseDependencyDescription.kind` gain the logger (`"logger"`, with `ref: "Logger"`); code that switches over every kind needs the new case.
- Breaking: `CommandEventInfo` gains `logger`, and `ProviderFactory` gains `withContext`; code that builds either by hand must give them.
- `eventOf` handlers get a second argument, `{ logger }`, and `EntityEvent.handle` takes an optional one; existing handlers and calls are unaffected.
- `@afora/codegen` requires `@afora/core` 0.0.4 or later, since a spec with `log` or `"Logger"` generates code that uses them.

### Added

- Logging, as data access is: `applicationOf({ log: { level?, providers } })` builds an `ILogger` (`debug`, `info`, `warn`, `error`, each `(event, fields?)`) from log providers (`ILogProvider`: `write(entry)`, optional `flush()`; `LogEntry` with `at`, `level`, `event`, `fields`, `application`). Built in: `jsonLogProvider()`, `consoleLogProvider()` and `memoryLogProvider()` (for tests); `logProviderOf({ name?, write, flush? })` checks your own (`InvalidLogDeclaration`). The application logs `use-case`, `repository` and `command` at `debug` with their time, and a failure once however many layers it crosses (`use-case-failed`, `command-failed`: `warn` for a declared exception, `error` for an unexpected one, with `exception.toJSON()`), never inputs, arguments or responses. `app.logger` writes your own lines; `stop()` flushes the providers; `extends` inherits the `log`; `describe().log` gives the level and the named providers. A provider that throws never breaks the call. A use case gets the logger by declaring `Logger` as a dependency (an `ILogger`, replaceable in `execute`; `UseCaseDependencyDescription.kind` gains `"logger"`); an `eventOf` handler gets `{ logger }` next to the entity (`EventHandlerContext`, and `event.handle({ logger })`), and `CommandEventInfo` gains `logger`. Outside a bound use case or command, the started application's logger is used. See `docs/logging.md`.
- The context of an application: `app.context` (`ApplicationContext`: `name`, `env(Environment)` with typed variables, `logger`), also through `useApplication().context`. `providerFrom((ctx) => provider)` makes the provider from it on start, and `logFrom((ctx) => log)` (with `isLogFactory` and `LogFactory`) the log, before the provider.
- `@afora/codegen`: `"log": { "level"?, "providers": ["json" | "console" | { "import" }] }` (or `{ "import" }` for a whole log) at the top of an `afora.json`, and `"Logger"` as a use case dependency, generated, validated and extracted (imports `log` and `log.providers.<index>`).

## 0.0.3 — 2026-11-09

### Changed

- Releases are automatic: merging a new version to `main` runs CI, publishes every `@afora/*` package to npm and creates the tag and the GitHub release (see `VERSIONING.md`). The packages now share one version.
- Docs: the README is now the entry point (intro, install, a quick start that runs the full flow from an entity to an HTTP API with `Bun.serve`, then the same app as an `afora.json` generated with `afora-codegen`), and the concept reference moved to `docs/`, one page per concept (`docs/README.md` is the index), plus `docs/afora-json.md`, a guide to generating, extracting and round-tripping a spec, with its catalogs and limitations. The quick start is tested by `bun run test:interop` (TypeScript and JSON), and `bun run docs:links` checks the relative links of the README, the docs and the package READMEs.
- `commandOf({ transaction: true })` checks at declaration only the providers the repositories declared; the rest are checked when an application binds the command (with its provider) or on the first call, so a transactional command over repositories that an application provider binds can be declared at module level.
- A relation to a soft-deleted entity loads it (deleted, read-only) instead of failing the read with `InvalidRepositoryData`: a reference is data, so an order keeps its deleted product.
- Breaking: TypeBox is now a required peer dependency (`typebox: ^1`) instead of a runtime dependency. Install it alongside `@afora/core`; companion packages and generated applications share the application's TypeBox installation.
- Breaking: record and entity instance metadata moved from `.blueprint` and `.options` to `[Meta].blueprint` and `[Meta].options`. Class statics keep their names. `blueprint` and `options` are now legal domain fields, including plugin fields, and metadata no longer appears in spread or `Object.keys`. Reserved record and entity names are covered by fixed contract tests.
- Breaking: `CallableProperties`, `StoredField`, `StoredFields`, `BlueprintPropertySchema`, `JoinedProperties`, `ListProperties`, `OptionalProperties`, `PluginMembers`, `WithPluginProperties`, `RecordPluginsByName`, `RecordPluginContext`, `BlueprintFactoryContext`, `MergedCollections`, `ApplicationCollectionKey`, `MergedEnvironment` and `RepositoryMethods` were removed from the exports (internal helpers, now marked `@internal`). They still appear inside the declarations of the exported types.
- Breaking: `sliceOf`, `sliceValue` and the `SliceMask`, `ValueMask`, `SlicedBlueprint` and `SlicedValue` types moved to the new subpath `@afora/core/experimental`, which is not covered by the compatibility policy.
- Releases now publish `@afora/codegen`, `@afora/mcp`, `@afora/hono` and `@afora/drizzle` after `@afora/core`, skipping versions already on npm. The package manifests point to `afora-framework/core`, which npm provenance requires. Dependabot ignores `monaco-editor`.
- Breaking: the `change<Key>` methods are now a `change` namespace, `user.change.name(value)` instead of `user.changeName(value)`, with the same validation, `updatedAt` and effects. `change.<key>` is bound to its record, so `const { change } = user` works, and it returns the record. `change` only exists when `options.change` (or a plugin) lists keys, and then a blueprint key named `change` throws `ReservedRecordKey` (a plugin member named `change` throws `RecordPluginConflict`). The standard `authenticatable` plugin now has `change.password(hash)`.
- `recordOf` is now the `std` one, `recordBuilderOf(StdRecordPlugins)`, so that `options.plugins` can pick standard plugins; its classes have a static `plugins`. `change` keys are resolved in the order of the blueprint, as `sensitive` and `unique` are.

- Editor and type-check performance: an edit in a file using afora costs about 30–55k type instantiations (~0.1 s) instead of ~1.33M (~1.2 s), in source and package mode. TypeScript no longer has to measure TypeBox's `Static` on a generic schema (about a second on every check): the property layer carries the value of its schema as a type parameter, computed where the schema is known, and blueprint values (`BlueprintValue`, `BlueprintInput`, `BlueprintData`, list values) are built from the values of their fields, with the same keys, modifiers and order as before. Value types and error messages are unchanged. `PropertyClass`, `IPropertyType`, `ISchema`, `ISchemaType`, `PropertyOptions`, `PropertyValue`, `AbstractProperty`, `DeclaredProperty`, `AbstractDefineProperty`, `IDefineProperty`, `IProperty` and `AbstractPropertyConstructor` gain a second type parameter, `Value`, defaulting to `Static<SchemaType>`, so existing spellings keep working; hovers now show it, e.g. `PropertyClass<TString, string>`. `propertyOf` infers the schema from `schema` alone (`default`, `preHandle` and `afterHandle` are `NoInfer`), as it effectively did.
- `repositoryOf`: `findManyBy<Key>` is only an action for keys that are not unique; a unique key (`id`, `options.unique`, a `unique` property) has `findBy<Key>` instead. `findManyBy<UniqueKey>` is rejected by type and throws `InvalidRepositoryDeclaration` at declaration, pointing to `findBy<Key>`.

- Breaking: provider v2. `IRepositoryProvider.findOne`, `findMany` and `count` take a `RepositoryQuery` (`where`, `orderBy`, `limit`, `offset`, `withDeleted`) instead of `(key, value)`; `findIn` was removed (relations call `findMany` with `where: { id: { in: ids } }`); a provider excludes `deletedAt` rows unless `withDeleted` is true, and soft `count` now calls the provider's `count`. `app.describe()` repositories no longer have the `provider: boolean` field: `provider` is a `ProviderDescription` present only for an explicit provider.

### Added

- One started application per process. `app.start()` registers the application (on `globalThis`, under `Symbol.for("afora.application")`, shared by copies of the package), `useApplication()` gives it from anywhere and throws `ApplicationNotStarted` when none is, typed by augmenting the new `Register` interface (`RegisteredApplication`). Starting another one throws the new `ApplicationAlreadyStarted`, unless `start({ replace: true })`, which stops it; `start({ register: false })` does not register, `stop()` unregisters and `resetApplication()` forgets it (`ApplicationStartOptions` type). `app.get(declaration)` gives the bound repository, use case, command or output, or the variables of a registered environment.
- `app.start()`, `app.stop()` and `app.started`. `start()` validates every environment of the application at once (the new `InvalidApplicationEnvironment`, `details.environments` by name), makes the provider of `providerFrom` and checks the transactions of the commands against it; it is idempotent and can be retried after a failure. `providerFrom(environmentDependencies, create)` (with `isProviderFactory` and the type `ProviderFactory`) is a `provider` for `applicationOf` made on start from the typed variables of registered environments; calls before that throw the new `ApplicationNotStarted`. `stop()` calls the new optional `IRepositoryProvider.close()` and, with `providerFrom`, forgets the provider until the next start.
- `commandOf({ environmentDependencies })`: one environment or a list, merged in order. `command.env` gives their variables (typed, read on first use) and `command.environments` the list; the event handler policy gets `env` in its info, and `onEventError` a third argument, `info`, with `command`, `operation`, `context` and `env`. `run` and `execute` take `env`, typed, some variables in place of the loaded ones for that call: the use cases (and their children) that declare the same environment get them, in `this.dependencies` and in `$env` steps. An invalid `env` throws the new `InvalidCommandEnvironment` (`Command` layer, `details: { keys, issues }`), a 500 for `statusOf`. In an application the environments of a command must be registered (`UnregisteredApplicationReference`), and `app.describe().commands` gives `environments` by name when there are any. `@afora/codegen`: `commands.<Name>.environments` in the `afora.json` (generated as `environmentDependencies`, extracted back). New types `CommandEnvOption`; `CommandOf`, `CommandSettings` and `CommandOptions` gain a third type parameter, `Environment`, defaulting to `undefined`.
- `examples/blog`: a blog generated entirely from an `afora.json` (steps use cases, commands with transactions, a Hono API with OpenAPI on Drizzle and SQLite), tested for drift, end to end and by extracting the spec back; `bun run test:blog`, also run by CI.
- `operationRoutes(operations, { basePath?, route? })`, `routeOptionsIssue` and the types `OperationRoute` and `RouteOptions`: the routing of the `openapi` sink (`POST {basePath}/{command}/{operation}`, `route` overrides), shared with the sinks that serve HTTP such as `@afora/hono`. The `openapi` sink behaves as before.
- `app.describe()` use cases gain `refs?: { input?, response?, context? }` and commands `refs?: { context? }`: the names of the registered blueprints that are the `input`, `response` or `context` (the fields stay described), so codegen can extract `"input": "RegisterInput"` instead of inline fields. They are absent for blueprints that are not registered.
- `stageKindOf(factory)`: whether a factory made by `transformOf` or `sinkOf` builds a transform or a sink, without calling it.
- `@afora/drizzle` (`packages/drizzle`, 0.0.1): a repository provider v2 on Drizzle ORM for SQLite and Postgres, `drizzleProvider({ db, tables })`, that passes `providerContract` on `bun:sqlite` and PGlite. Core is unchanged.
- `openapi`, a sink for `outputOf` (in `StdStages`) that builds an OpenAPI 3.1 document from the operations: `openapi({ info, servers?, basePath?, route? })` with `OpenAPISinkOptions` and `OpenAPIDocument`. Routes are `POST {basePath}/{command}/{operation}` in kebab case, `operationId` is the id with `_` for the dot, responses are `200`, `400`, `500` and the status of each declared error, problems are `application/problem+json` and records and entities become `components.schemas`.
- `applicationOf({ outputs })`: outputs are registered by `outputName` (`InvalidApplicationDeclaration` otherwise, unnamed outputs from `.pipe` included), every command of each must be in `commands` (`UnregisteredApplicationReference`, `details: { output, command }`), and `extends` merges and conflicts them like other collections. With a provider, `app.outputs.Api` and `app.output(Api)` give the output rebuilt over the app-bound commands (same name, statuses and stages, memoized). `app.describe().outputs` lists `commands`, `statuses` and `pipe` (`{ kind: "opaque" }` for hand-written stages). `outputOf({ commands })` also takes an application (all its commands) or a mixed list; the same command twice counts once. New types `OutputDescription`, `OutputApplication` and `OutputSource`.
- `outputOf({ name, commands, statuses?, pipe? })`, `isOutput`, `operationOf` and the `OperationDescriptor` v1: an output turns commands into frozen operation descriptors (`id`, `input`, `response`, `context`, `errors`, `tags`, `meta`, `invoke`) and runs them through a pipe of stages, transforms first and a sink last; `build()` runs the sink lazily (memoized) and `pipe(...)` adds stages ad hoc. Stages are made by `transformOf` and `sinkOf` factories from JSON options, described by `stageDescriptionOf` and resolved by `stageCatalogOf`; `select` (`tags`, `operations`, `exclude`) is built in, in `StdStages`. `statusOf(error, operation?, statuses?)` maps errors to HTTP-style statuses, `problemOf(error, { status, debug? })` builds RFC 9457 problems (`PROBLEM_MEDIA_TYPE`), and `outputValueOf` gives the masked JSON a sink sends. New exceptions in the `Output` layer: `InvalidOutputStage` and `DuplicateOperation`. Outputs from an application come with `applicationOf` support.
- `applicationOf({ commands })`: commands are registered by `commandName` (`InvalidApplicationDeclaration` otherwise), every use case of every command must be in `useCases` (`UnregisteredApplicationReference`, `details: { command, useCase }`), and `extends` merges and conflicts them like other collections. With a provider, `app.commands.X` and `app.command(X)` give the command rebuilt over the app-bound use cases (memoized, same settings; the transaction check re-runs and throws `InvalidCommandDeclaration`). `app.describe().commands` lists operations, `transaction`, `events` and `onEventError`. New type `CommandDescription`.
- `commandOf({ name, context?, useCases, transaction?, events?, onEventError? })`, `isCommand` and the types `CommandOf`, `CommandSettings`, `CommandOperation`, `CommandInput`, `CommandResponse`, `CommandOptions`, `CommandEvents` and `AnyCommand`: a command groups use cases under operation names and is the execution boundary of a call. `run(op, input, { context })` validates the context once (narrowed per use case), runs the use case inside a transaction of the repositories' provider when `transaction: true` (checked at declaration), then applies the event policy after the commit (`"after-commit"`, `"manual"` or a handler, with `onEventError`); `execute` returns `{ value, events }` without the policy. New exceptions in the `Command` layer: `InvalidCommandDeclaration`, `UnknownCommandOperation`, `InvalidCommandContext` and `CommandEventFailed`.
- `useCaseOf({ steps })`: a use case declared as data instead of a hand-written `execute`. The returned class is concrete and its `execute` interprets the steps (`find`, `ensure`, `build`, `change`, `invoke`, `create`/`update`/`delete`, `call`, `run`, `return`) over values that are references (`$input.email`, `$context.userId`, `$env.mail.FROM`, `$saved.tags.0`), literals (`{ literal: "$5" }`) or mappings, through the same wrapper and dependency functions as a hand-written `execute` (validation, events, execution scope, guard frames, `UseCaseAlreadyExecuted`). Steps are validated at declaration (`InvalidUseCaseStep`, `UseCase` layer, `details: { index, reason, code }`), and TypeScript checks dependency and action names. New exports: `InvalidUseCaseStep`, `UseCaseStep`, `UseCaseStepDescription`, `StepValue`, `StepReference`, `StepEnsureKind`, `StepErrorDescription`, `StepFindTarget`, `StepReadAction`, `StepRepositoryWith`, `StepsUseCaseConstructor`, `UseCaseStepsSettings`. `app.describe()` use cases report `implementation: { kind: "steps", steps }` (classes by registered name, core exceptions as `{ core }`, `run.fn` as `{ kind: "opaque" }`) when `execute` is the interpreter, and `{ kind: "opaque" }` otherwise; `build` classes and `ensure.error` of steps must be registered in the application (`UnregisteredApplicationReference`).
- `useCaseOf` takes `context` (a blueprint), `description`, `tags`, `deprecated` and `errors` (classes made by `exceptionOf`), exposed as frozen statics and validated (`InvalidUseCaseDeclaration`). With a context, `new UseCase(input, { context })` requires and validates it (`InvalidUseCaseContext`) and `this.context` is parsed and frozen; children called through dependencies inherit it narrowed to their own context keys. New types `UseCaseContext` and `UseCaseOptions`; `UseCaseConstructor` and `AbstractUseCase` gain a `Context` parameter that defaults to no context, and `AnyExceptionClass` is exported.
- `applicationOf({ useCases, exceptions })`, keyed by `useCaseName` and exception `name`, with `UnregisteredUseCaseDependency` (Application layer) and checks for the records held by use cases and for `errors`; with a `provider`, `app.useCases` are subclasses bound to it (recursive, memoized) and `app.useCase(UseCase)` returns them. `app.describe()` gains `useCases` and `exceptions` (`UseCaseDescription`, `ExceptionDescription`).
- Internally, use cases carry an execution scope that swaps repository providers for a call (repository methods, `RepositoryOf` subclass methods, relation loading and child use cases), the base for transactions in commands. It is not exported.
- `@afora/core/testing`: `providerContract({ describe, it, expect }, makeProvider, { transactions? })`, a runner-agnostic contract test kit any provider v2 implementation must pass (reads, writes, unique violations, `where`/`in`, `orderBy`, `limit`/`offset`, `withDeleted`, copies and transactions). Works with `bun:test`, vitest and jest. Part of the contract, unlike `experimental`.
- `findMany(query)`, `exists(query)` and `findPage(query)` repository actions (`findPage` gives `{ items, total, limit, offset }`, defaults 20 and 0), typed queries on `count`, `findBy<Key>` and `findManyBy<Key>`, validated before the provider is called: `InvalidRepositoryQuery` (Repository layer). Records become plain data and entities ids in query values, also inside `in`.
- `providerOf` and `providerDescriptionOf`; `app.describe().provider`; optional `transaction(run)` and `capabilities` on providers. `inMemoryProvider()` supports where, `in`, `orderBy`, `limit`/`offset`, `withDeleted` and transactions (isolated snapshots, serialized, savepoints) and clones data on write and read.
- Provider v2 design types: `RepositoryQuery`, `RepositoryWhere`, `RepositoryOrder`, `RepositoryPage`, `RepositoryFindMany`, `RepositoryExists`, `RepositoryFindPage`, and JSON provider descriptor/settings types. Runtime integration and JSON codegen follow in T10–T12; the design and typed sandbox are checked in.
- `afora.json` accepts `exceptions` and `useCases` (metadata, context, dependencies, errors, steps DSL or a hand-written class extending a generated `<Name>Base`); generated, extracted and validated by `@afora/codegen`, authored through `@afora/mcp`.
- `afora.json` repositories support `deletion: "hard" | "soft"`, including generation and extraction; explicit hard deletion normalizes to the default. MCP authoring tools accept and validate the setting.
- `repositoryOf({ deletion: "hard" | "soft" })`, defaulting to hard deletion. Soft deletion persists `deletedAt`, hides deleted rows from finds, counts and relations, and appears in `app.describe()`. Unique values of retained rows remain occupied.
- `VERSIONING.md`: the semver policy, what is and is not the contract, what counts as additive or breaking, the deprecation process, supported ranges and how they are enforced.
- `bun run test:api` (`tests/api-surface`): a snapshot of every export of the built package with its declaration, and of `packages/codegen/afora.schema.json`, so a change to the public surface (or to the `afora.json` spec) is a reviewed, intended one (`-u`). Run in CI.
- `applicationOf({ name, extends, properties, blueprints, records, entities, environments, repositories, provider })`: a named, immutable manifest of an app's declarations, with the names typed (`app.repositories.Users`). It validates the set as a whole at declaration (`DuplicateApplicationDeclaration`, `UnregisteredApplicationReference`, `UnregisteredRepositoryDependency`, `InvalidApplicationDeclaration`, in the new `Application` exception layer). `extends` and `app.extend(...others)` compose applications (same object and name deduplicated, `ApplicationConflict` otherwise, extended ones untouched). `app.describe()` gives a JSON-serializable graph of every declaration with its origin (`from`). With a `provider`, `app.repositories` are bound to it (the originals are not mutated; a repository with its own provider keeps it), so two applications do not share data. `isApplication` and the `IApplication`, `ApplicationDescription` and related types.
- `propertyLineageOf(Property)`: how a property was made, `{ kind: "refined", base, options }` for `Property.with`, `{ kind: "optional", base }` for `optionalOf` and `{ kind: "factory", factory: "enumOf", args }` for `enumOf`; `undefined` for a property declared with `propertyOf`. `PropertyLineage` type.
- `sliceOf(blueprint, selector)`: a new blueprint with only the fields the selector names, recursively into nested blueprints, records and lists (optionality kept). The selector is a key mask (`{ name: true, address: { city: true } }`) or a blueprint or record class; keys the blueprint lacks are a type error and throw `UndeclaredBlueprintProperty`. A nested record named whole keeps its class; one sliced to some keys becomes a plain record that keeps its `sensitive`, `unique` and `change` keys among them (identity keys of an entity only if named) and accepts instances of the original. `sliceValue(value, selector)` strips an object, record instance (by `toJSON`, sensitive stays masked) or list to the same keys without validating; on records, the keys the blueprint requires stay required. `SliceMask`, `ValueMask`, `SlicedBlueprint` and `SlicedValue` types. Experimental: exported from `@afora/core/experimental`.
- Record plugins. `recordPluginOf(name, RecordClass, { version, description })` turns a record class into a plugin: its keys, its `sensitive`/`unique`/`change` keys, its methods and getters, and its `onSet`/`onSetAll` effects. Records and entities take plugins in `options.plugins`, a list or `(ctx) => [...]`, with types for the added keys and methods and for the unique keys a repository's `findBy<Key>` accepts. A plugin's own plugins are applied with it (`requires`). `hasPlugin`, `plugin.is` and `pluginsOf` track them. `RecordPluginConflict` is thrown for clashing keys or members, and `InvalidRecordPlugin` for classes that cannot be plugins (entities included).
- `recordPluginCatalogOf(...plugins)`: plugins by name, as the `ctx` of `options.plugins` (`recordBuilderOf(...catalogs)`, `entityBuilderOf({ plugins })`), resolving descriptors (`plugin.toJSON()`, `JSON.stringify(Post.plugins)`), names and `name@version` back to plugins. `UnknownRecordPlugin` and `IncompatibleRecordPlugin` exceptions.
- Standard plugins in `StdRecordPlugins`: `Publishable`, `Archivable`, `Taggable`, `Ownable` and `Authenticatable`.

- `toOpenAPI(field)`: the OpenAPI 3.1 schema (JSON Schema) of a property, blueprint, list, record or entity, keeping the metadata and constraints of `Property.with`; sensitive keys are `writeOnly`, an entity's identity `readOnly`, optional keys out of `required`, objects closed with `additionalProperties: false`. `toOpenAPI({ User, Post }, { refPrefix })` gives `components.schemas`, a record named among the models being a `$ref` where another holds it. `InvalidOpenAPIModel` exception, in the `Output` layer; `OpenAPISchema`, `OpenAPIComponents` and `OpenAPIOptions` types.
- `Property.with(options)`: a subclass of any property narrowed and documented by `options`, e.g. `Integer.with({ min: 1, description: "Age in years" })`. `title`, `description`, `examples`, `deprecated`, `readOnly` and `writeOnly` go to its JSON Schema (for OpenAPI); `default` (or the first of `examples`) is its demo value. Strings take `min`, `max` and `pattern`; numbers and integers `min`, `max`, `exclusiveMin`, `exclusiveMax` and `multipleOf`. Constraints only narrow the property (a looser bound is ignored, a second pattern goes under `allOf`), and its handlers, flags and statics are kept. `PropertyOptions`, `PropertyMetadata`, `StringConstraints` and `NumberConstraints` types.
- The properties of a blueprint context, `ctx.optional.*` included, can be called with those options, as `ctx.number({ min: 1 })` or `ctx.optional.string({ max: 20 })`; used as they are, they are the property classes. A blueprint, `listOf` and `optionalOf` store the class itself. `CallableProperty` type.

- `EntityNonUniqueKeyOf` type: the keys of an entity that are not unique.

## 0.0.2 — 2026-10-28

### Changed

- Released from CI through npm trusted publishing, with provenance, instead of by hand.

## 0.0.1 — 2026-10-28

The first release, published as `@afora/core`.

### Added

- `entityOf(blueprint, options)`: a record with identity. It gets `id` (a UUID v7, generated when missing, always in `options.unique`), `createdAt` (now, when missing), `updatedAt` (set by each change) and `deletedAt` (set by `destroy()`, after which the entity no longer changes). An entity is a field of records and of other entities, with `optionalOf` and `listOf`; a plain object given for one becomes an entity with its own id.
- `AbstractEntity` with `destroy`, `isDeleted`, `equals` and the `onDestroy` hook; `entityBuilderOf` for your own identity and clock; `isEntityClass` and `isEntity`.
- `DeletedEntity`, `ImmutableEntityKey` and `ReservedEntityKey` exceptions, in the `Entity` layer.
- `EntityConstructor`, `EntityInput`, `EntityOptions`, `EntityProperties`, `DeclaredEntityInstance`, `EntityBuilder`, `EntityBuilderSettings`, `EntityIdentityKey` and `IEntityIdentity` types.
- `enumOf(values, { name, default, optional })` in `std`: a property holding one of the listed strings or numbers, e.g. `enumOf(["draft", "published"])`, and `ctx.enumOf` in blueprints. It goes in `listOf` and `optionalOf` as any property.
- Plugin factories: `blueprintPluginOf(name, properties, factories)` puts functions that make fields in the blueprint context, as `ctx.enumOf`; a factory replaces a field with the same name and cannot take a reserved key. `BlueprintFactory` and `IBlueprintFactories` types.
- `ctx.listOf`, `ctx.optionalOf` and `ctx.propertyOf` in every blueprint context, e.g. `ctx.listOf(ctx.enumOf(["news", "tech"]))`; `BlueprintHelpers` type.
- `repositoryOf({ entity, actions, provider, environmentDependencies })`: a repository of an entity with the chosen async methods, `findBy<Key>` (unique keys only, checked by type and at declaration), `findManyBy<Key>`, `create`, `update`, `delete` and `count`. `inMemoryProvider()` is the default provider and enforces every unique key; `IRepositoryProvider` is the contract of your own.
- `relations` in `repositoryOf`: the repositories that load the entities an entity holds, which are stored by their ids and read back current, in batches (`findIn`, optional in `IRepositoryProvider` and implemented by `inMemoryProvider`). `findBy<Key>` and `findManyBy<Key>` take the entity or its id (`QueryValueOf` type). A missing, extra or duplicated relation throws `InvalidRepositoryDeclaration`; an id with no entity throws `InvalidRepositoryData`.
- `RepositoryOf(repository)`: the class of a repository, to extend with methods and overrides; `RepositoryOf<Entity, Actions>` is the type of a repository. `AbstractRepository` and `isRepository`.
- `InvalidRepositoryDeclaration`, `InvalidRepositoryEntity`, `InvalidRepositoryData`, `RepositoryUniqueViolation` and `RepositoryEntityNotFound` exceptions, in the `Repository` layer.
- `environmentOf(blueprint, { source })`: the variables of the environment, converted to a number or a boolean when their property takes one, and validated on first `load()`; `InvalidEnvironment` and the `Environment` layer.
- Use cases take repositories and environments as dependencies; `execute` replaces some methods of a repository, or the variables of an environment. The methods of a class extending a repository call each other through the use case, so their events go up to it and the replaced methods apply inside them; only the events of entities of the repository's own class go up. `DependencyOf`, `DependencyOverrides` and `UseCaseDependency` types.
- `EntityUniqueKeys` on every entity class, and the unique keys at type level: `entityOf` keeps the literal `options.unique`, and `propertyOf({ unique: true })` marks its keys (`EntityUniqueKey`, `MarkedUniqueKey`, `UniqueMark`).
- **Standard Schema V1** on every field: property classes (the handled value), blueprints (the handled object), lists, and record classes (an instance of the class). Works with Hono, tRPC, TanStack Form and any other Standard Schema consumer; see `examples/interop`.
- `safeParse` on property classes, blueprints and record classes: never throws for an invalid value and returns `{ value }` or `{ issues }`, with every issue collected, each with `code`, `path` and `source`.
- Records and optional records as blueprint fields; a plain object given for a record field becomes an instance of that record.
- `BlueprintInput`, `Issue`, `IssueCode`, `ParseResult`, `DeclaredRecordInstance` and `StandardSchemaV1` types.
- `configure({ hasher, idGenerator })` and `resetRuntime()`, with the `PasswordHasher` and `IdGenerator` interfaces.
- `PasswordHasherRequired`, `SyncVerifyUnsupported` and `UnsupportedPasswordHash` exceptions.
- `bun run bench`, `bun run test:types`, `bun run test:interop` and `bun run smoke`.

### Changed

- The protected `hydrate(data)` of a repository is async, and `hydrateMany(list)` loads a list in one batch.
- The input of a record field (`BlueprintInput`) is what the record's constructor takes, so that a nested entity can come without its identity.
- `listOf`, `optionalOf` and `propertyOf` are reserved context keys: a plugin declaring one of them, as a property or a factory, throws `ReservedBlueprintKey`.
- Runs on Node >= 22 as well as Bun. Password hashing uses `Bun.password` on Bun, native argon2 from `node:crypto` where the runtime has it, and otherwise throws `PasswordHasherRequired` until a hasher is configured. `node:crypto` is loaded on first use, not at import.
- `Id.generate()` uses a portable, monotonic UUID v7.
- The `typescript` peer dependency is now `>=5.5` and optional; declarations work with `bundler` and `nodenext` resolution.
- Exceptions raised by a record carry every issue in `details.issues` (not enumerable).
- `safeParse` on a record class goes through its constructor, so subclass constructors are honored and their errors become issues.
- Parsing invalid input is 2x to 5x faster: no exceptions as control flow, TypeBox errors computed once per failing value, and the `cause` of an issue is built when it is read (a non-enumerable getter). An issue's `cause` has the same content as before.
- README rewritten around the domain layer, Standard Schema, performance and a comparison with other libraries.

### Known limitations

- `StandardSchemaV1.InferOutput` of a record subclass is the instance type of the base record; at runtime it is the subclass.
- Invalid input is still slower to validate than with Zod or Valibot (about 2x to 5x, on Bun and Node), mostly because TypeBox collects the errors of each failing property; see `bench/RESULTS.md`.
