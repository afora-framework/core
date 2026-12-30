# Documentation

A CRUD API over HTTP, validated, documented and with its guarantees, is four declarations:

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	outputOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { hono } from "@afora/hono";

// What a post is: each field validates and normalizes its value
export class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug, body: ctx.text })),
	{ unique: ["slug"], change: ["title", "body"] },
) {}

// Where posts are kept: in memory, until you name a provider
const Posts = repositoryOf({
	entity: Post,
	actions: ["findById", "findPage", "create", "update", "delete"],
});

// What can be done with them: the five operations of a REST resource
const Blog = commandOf({
	name: "Blog",
	useCases: resourceOf(Posts, { path: "/posts" }),
});

// How they are served: an HTTP API, with its OpenAPI document
const Api = outputOf({
	name: "Api",
	commands: [Blog],
	pipe: [
		hono({
			docs: {
				path: "/openapi.json",
				info: { title: "Blog", version: "1.0.0" },
			},
		}),
	],
});

export const api = Api.build();

if (import.meta.main) Bun.serve({ fetch: api.fetch });
```

That is `POST /posts`, `GET /posts`, `GET /posts/{id}`, `PATCH /posts/{id}`, `DELETE /posts/{id}` and `GET /openapi.json`, with a 400 and its issues for an invalid body, a 409 for a slug that exists, and no key accepted that the blueprint does not declare. The [tutorial](tutorial.md) starts from this file and adds a rule of your own, sign in and access, one step at a time.

The pages follow the sections of the site, in reading order; [nav.json](nav.json) lists them and [About these docs](site.md) explains how they are organized.

## Getting started

The [README](../README.md) says what afora is and when not to use it, installs it on Bun or Node, and has a quick start in TypeScript and in `afora.json`. For projects to read or copy, see the [examples](../examples/README.md); [memberships](../examples/memberships/README.md) puts payments, jobs, schedules, subscriptions and mail in one application. The concepts build on each other the way the code does:

property → blueprint → record → entity → repository → use case → command → output → application

A property validates one value, a blueprint is a shape made of properties, a record holds a value of that shape, and an entity is a record with an identity. A repository stores entities, a use case is one operation of the domain, a command groups use cases with their transactions and events, an output serves commands (as HTTP, OpenAPI, WebSocket...), and an application gathers all of it and starts it.

## Tutorial and guides

| Page                                                | For                                                                                |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [Tutorial](tutorial.md)                             | Building an API step by step, on Bun or Node.                                      |
| [Coming from Hono + Zod](coming-from-hono-zod.md)   | The same endpoint before and after, what moves where, and what you can keep.       |
| [Coming from NestJS](coming-from-nestjs.md)         | The same endpoint in Nest and in afora, what moves where, and what Nest does well. |
| [Coming from tRPC or oRPC](coming-from-rpc.md)      | The same operation three ways, the typed client, and what you can keep.            |
| [afora.json](afora-json.md)                         | Writing the application as data, by hand or with an agent.                         |
| [Building with an agent](building-with-an-agent.md) | An agent that writes the application through `@afora/mcp`, and what you review.    |
| [Storing data](storing-data.md)                     | Moving from memory to SQL with Drizzle, or to DynamoDB, and what each can do.      |
| [Writing a package](writing-a-package.md)           | A provider, sink, stage, plugin or service as a package: kinds, kits, naming.      |
| [Real time](real-time.md)                           | Operations and events over a WebSocket, server-sent events, live queries, rooms.   |
| [Answers in parts](parts.md)                        | A use case that yields as it runs: HTTP, WebSocket and a typed client.             |
| [Localized fields](localized.md)                     | One value per language, read in one with `?lang` or by a query.                    |
| [Sitemap and feed](feeds.md)                        | A sitemap, Atom and JSON Feed from the public listings of an output.               |
| [Presentation](presentation.md)                     | What a screen may know about an entity: labels, title, columns, order.             |
| [Views over contracts](views.md)                    | Showing each call of a use-case contract in a view, with `@afora/mvc`.             |
| [Payments](payments.md)                             | Taking payments over any gateway, card and Pix, with `@afora/payments`.            |
| [A store](store.md)                                 | Products, stock, carts and paid orders as formulas, with `@afora/store`.           |
| [Content](content.md)                               | Revisions, publication, preview links and a tree of pages, with `@afora/content`. |
| [Plans, seats and meters](plans-and-seats.md)        | The plan, the seats, the subscription and the limits of a tenant as formulas, with `@afora/payments/plans`. |
| [Mail](mail.md)                                     | Sending mail through one contract, in memory or over SMTP, with `@afora/mail`.     |
| [Notifications](notifications.md)                   | One notice over mail, the application, push and SMS, with `@afora/notifications` (experimental). |
| [File storage](storage.md)                          | Storing uploaded files in memory, on a disk or on S3, with `@afora/storage`.       |
| [Images](images.md)                                 | An image of an entity with variants made after the upload, with `@afora/storage`.  |
| [Cache](cache.md)                                   | Caching JSON values in memory or Redis, with `@afora/cache`.                       |
| [Language models](ai.md)                            | Calling a model from a use case, its output, tools and limits, with `@afora/ai`.   |
| [Threads and messages](chat.md)                     | A chat whose threads belong to a caller, answered by a model in parts (experimental). |
| [Retrieval](rag.md)                                 | Finding the text, or the rows, that answer a query, with `@afora/rag` (experimental). |
| [Testing an application](testing.md)                | Testing records, use cases, an application and its HTTP API, without a database.   |
| [Conformance suite](conformance.md)                 | Cases, as data, for what a spec gives: values and issues, readable by any runner.  |
| [Guarantees by provider](guarantees.md)            | What holds on each provider with calls at once, and when a process stops halfway. |
| [What runs where](support.md)                      | Which capability each provider has, and which feature ran on each runtime.        |
| [Known limits](limits.md)                          | What afora does not do or guarantee, and what to do instead.                      |

## Concepts

One page per concept, the spec of its behavior. Reading them in this order works.

| Page                                                 | What it covers                                                                                             |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Properties](properties.md)                          | `propertyOf`, `Property.with`, the `preHandle -> validation -> afterHandle` pipeline, enums, unions, JSON. |
| [Standard properties and plugins](std-properties.md) | Every standard property (`Id`, `Email`, `Password`, dates...) and the record plugins.                      |
| [Blueprints](blueprints.md)                          | Object shapes, `listOf`, `optionalOf`, `variantOf`, `join`, plugins that extend the context.               |
| [Records](records.md)                                | `recordOf`, `sensitive`, `unique`, `change`, record plugins, experimental slicing.                         |
| [Entities](entities.md)                              | Identity, timestamps, `destroy()`, domain events.                                                          |
| [Repositories](repositories.md)                      | Actions, queries, deletion, providers, transactions, relations, extending, testing a provider.             |
| [Schema evolution](schema-evolution.md)              | `fill`, `renamedFrom`, `schemaVersion` and `upgrade`, `previousNames`, `app.migrate`, the schema lock.     |
| [Use cases](use-cases.md)                            | Method injection, context and metadata, the steps DSL and its tables, use case plugins.                    |
| [Commands](commands.md)                              | Operations, use case plugins by catalog, transactions, event policies and `publishEvents`.                 |
| [Standard use cases](std-use-cases.md)               | `ctx.create(Posts)` and the others: what each needs, takes and does, their options, ownership.             |
| [Formulas](formulas.md)                              | One declaration that gives an entity its keys, use cases, routes, indexes, events and jobs. Experimental.  |
| [Outputs](outputs.md)                                | Stages, the `select` and `openapi` ones, `statusOf` and `problemOf`, catalogs of stages.                   |
| [HTTP providers](providers.md)                       | Hono, Fastify, Express, Elysia: the same options and hooks, one behavior; writing a provider.              |
| [Access](auth.md)                                    | `access` and `@Access`: scopes, owner, context from the caller; `Unauthenticated` and `Forbidden`; limits and API keys, experimental. |
| [Security](security.md) | The OWASP API Security Top 10: what afora does for each risk, the test that shows it, and what stays with you. |
| [Threat model](threat-model.md) | By surface: what afora defends, the test behind it, and what is left to the application, the operator and the platform. |
| [Teams](teams.md) | The people of a tenant: `teamOf`, roles and their scopes, invitations, the API keys of a team. Experimental. |
| [Applications](applications.md)                      | The manifest of declarations, composition, bound providers, `describe()`.                                  |
| [Environments](environments.md)                      | Validated environment variables.                                                                           |
| [Exceptions](exceptions.md)                          | Layers, `trace`, `guard`.                                                                                  |
| [Deliveries](deliveries.md)                          | `app.deliveries`: running what is stored, retries, the lease, at least once, stopping. Experimental.       |
| [Idempotency](idempotency.md)                        | `idempotent` and `Idempotency-Key`: a call sent again gets the first answer. Experimental.                 |
| [Audit log](audit.md)                                | `audit`: who changed what, and when, stored with the change; reading it. Experimental.                     |
| [Subscriptions](subscriptions.md)                    | `subscriptions`: an operation that runs when an event is raised, `$event`, what is checked. Experimental.  |
| [Jobs](jobs.md)                                      | `jobs` and `queues`: running a use case later, `enqueue`, keys, delays, retries. Experimental.             |
| [Messages from another system](queue-messages.md)    | `messages`: an operation run by each message of a queue. Experimental.                                    |
| [Schedules](schedules.md)                            | `schedules`: enqueuing a job by `every` or `cron`, in UTC, once per tick. Experimental.                    |
| [Feature flags](flags.md)                            | `flagOf`: values per caller from rules kept as data, `access.flag`, and what a client is told. Experimental. |
| [Logging](logging.md)                                | `log` and log providers, the `Logger` dependency, `logFrom`; what afora logs.                              |
| [Tracing](tracing.md)                                | `trace` and `@afora/otel`: the spans afora makes, their attributes, no value in any span.                  |
| [Standard Schema](standard-schema.md)                | Hono, tRPC, TanStack Form, `safeParse`, `stripUndeclared`.                                                 |
| [OpenAPI](openapi.md)                                | `toOpenAPI` for models; the `openapi` sink is in [Outputs](outputs.md).                                    |

## Recipes

Short answers to common tasks, each with code that `bun run test:interop` runs.

- [Soft delete and restore](recipes/soft-delete.md)
- [Pagination with a cursor](recipes/cursor-pagination.md)
- [Uniqueness across tenants](recipes/tenant-uniqueness.md)
- [Publishing domain events](recipes/domain-events.md)
- [Events that survive a crash](recipes/outbox.md)
- [Sending webhooks](recipes/outgoing-webhooks.md)
- [Parse what another API answers](recipes/parse-another-api.md)
- [A custom property](recipes/custom-property.md)
- [A custom provider](recipes/custom-provider.md)
- [A custom stage and sink](recipes/custom-sink-or-stage.md)
- [Uploading a file to a storage](recipes/file-upload.md)
- [Uploading from the browser straight to the storage](recipes/direct-upload.md)
- [Running on AWS Lambda](recipes/lambda.md) (its code is type-checked by `bun run docs:code` and the handler tested in `packages/lambda`)
- [Running on Cloudflare Workers](recipes/cloudflare-workers.md) (its code is type-checked by `bun run docs:code` and the package tested in `workerd`)
- [Refuse weaker access in CI](recipes/api-diff.md): `afora diff` against the base branch
- [Run in a container](recipes/container.md): the images of `create-afora`, `/health` and `/ready`, the termination signal and migrations
- [Overriding a repository method in a test](recipes/override-repository-method.md)

[From a hand-written application to the current core](recipes/from-hand-written.md) is a longer page, for an application that wrote some features by hand before afora had them: a DynamoDB provider, updates that overwrite, listings that read everything, clients passed beside the application, renames applied on read, an OpenAPI document and MCP tools. For each one, it gives what replaces it, how to move without downtime and what to delete. Its code is type-checked by `bun run docs:code`, not run.

## Packages

Each package has its own README: [cli](../packages/cli/README.md) (the `afora` command line, with its [reference](cli.md)), [create-afora](../packages/create-afora/README.md) (`bun create afora`, a project from a template), [codegen](../packages/codegen/README.md) and [mcp](../packages/mcp/README.md), the HTTP providers [hono](../packages/hono/README.md), [fastify](../packages/fastify/README.md), [express](../packages/express/README.md) and [elysia](../packages/elysia/README.md), the [ws](../packages/ws/README.md) sink, the [otel](../packages/otel/README.md) tracer, the [mvc](../packages/mvc/README.md) controller for views, the [payments](../packages/payments/README.md) contract and its gateways, the [store](../packages/store/README.md) formulas, the [content](../packages/content/README.md) formulas, the [mail](../packages/mail/README.md) contract and its SMTP service, the [storage](../packages/storage/README.md) contract for files and its backends, the [cache](../packages/cache/README.md) contract, in memory or on Redis, [ai](../packages/ai/README.md) to call a language model, [sqs](../packages/sqs/README.md) for jobs on Amazon SQS, the [rag](../packages/rag/README.md) ports of retrieval with [embed-local](../packages/embed-local/README.md) and [vector-sqlite](../packages/vector-sqlite/README.md), [lambda](../packages/lambda/README.md) to run on AWS Lambda, [workers](../packages/workers/README.md) to run on Cloudflare Workers, and the database providers [drizzle](../packages/drizzle/README.md) and [dynamodb](../packages/dynamodb/README.md).

## Runtime and deployment

[Runtime](runtime.md): what runs on Bun, Node, Workers and browsers, password hashing and ids (`configure`, `resetRuntime`), and deploying on each target.

## Reference

| Page                                                       | What it lists                                                                  |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| [API reference](reference/api.md)                          | Every export, by entry point, from its JSDoc.                                  |
| [Exceptions](reference/exceptions.md)                      | Every exception: its layer, what throws it, its HTTP status, how to handle it. |
| [Issue codes](reference/issue-codes.md)                    | The codes of `safeParse` issues, and where issues end up.                      |
| [afora.json schema](../packages/codegen/afora.schema.json) | The JSON Schema of `afora.json`.                                               |
| [API tiers](api-tiers.md)                                  | The tier of each export, with the reason.                                      |

### API tiers

Every export belongs to a tier, and the tier says where to import it from. [API tiers](api-tiers.md) has the tier of each export, with the reason.

| Tier         | Import from                | What it holds                                                                                                                            | Semver |
| ------------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| stable       | `@afora/core`              | The concepts of these pages: what application code declares, runs and catches.                                                           | yes    |
| stable       | `@afora/core/client`       | For an interface: blueprints and parsing, the same objects as `@afora/core`, without the modules only a server runs.                     | yes    |
| adapters     | `@afora/core/adapters`     | Plumbing for sinks, providers and code generators: `IRepositoryProvider`, `sinkOf`, `problemOf`, `statusOf`, the `app.describe()` types. | yes    |
| testing      | `@afora/core/testing`      | `providerContract` and `memoryPublisher`, for packages that implement a provider or a publisher.                                         | yes    |
| experimental | `@afora/core/experimental` | Slicing, use case introspection such as `useCaseTargetOf`, and types cut before 27.0.                                                    | no     |
| experimental | `@afora/core/steps`        | `stepsOf`, which runs the steps of a use case on a step engine.                                                                          | no     |
| internal     | not exported               | Base classes (`AbstractEntity`...), runtime guards, constants of a rule.                                                                 | no     |

Only stable (with its client entry), adapters and testing are the contract of [VERSIONING.md](../VERSIONING.md): before 27.0 a break there is marked **Breaking.** in the CHANGELOG with a Migration block (before and after), and from 27.0 on it waits for the next year's major. Experimental exports may change in any release, and internal code is not the API. Application code needs only `@afora/core`.

## Project

[Scope](scope.md) says what belongs in afora, [VERSIONING.md](../VERSIONING.md) says what is stable, [CHANGELOG.md](../CHANGELOG.md) lists every change, [Performance](performance.md) explains the benchmarks ([results](../bench/RESULTS.md)), and [FAQ](faq.md), [Troubleshooting](troubleshooting.md) and the [Glossary](glossary.md) answer the common questions. [CONTRIBUTING.md](../CONTRIBUTING.md) covers working on afora itself.
