# Commands

`commandOf` groups use cases under operation names and is the **execution boundary** of a call: the context is validated once, a transaction can wrap the use case, the events it raised are handled by a policy, and the trace gets a `command` frame.

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	environmentOf,
	useCaseOf,
} from "@afora/core";

const Mail = environmentOf(blueprintOf((ctx) => ({ FROM: ctx.email })));
const Queue = environmentOf(blueprintOf((ctx) => ({ QUEUE_URL: ctx.url })));
const Credentials = blueprintOf((ctx) => ({ email: ctx.email }));
class User extends entityOf(Credentials) {}
const UserResponse = blueprintOf(() => ({ user: User }));
class Register extends useCaseOf({
	name: "Register",
	blueprint: Credentials,
	response: UserResponse,
}) {
	override async execute() {
		return { user: new User(this.input) };
	}
}
class Login extends useCaseOf({
	name: "Login",
	blueprint: Credentials,
	response: UserResponse,
}) {
	override async execute() {
		return { user: new User(this.input) };
	}
}
const input = { email: "ana@example.com" };
const context = {
	userId: "01a173d2-051c-77bb-8166-a371e999573e",
	requestId: "req-1",
};

const Users = commandOf({
	name: "Users",
	description: "Accounts.", // optional
	tags: ["accounts"], // optional, default []
	context: blueprintOf((ctx) => ({ userId: ctx.id, requestId: ctx.string })), // optional
	useCases: { register: Register, login: Login },
	transaction: true, // optional, default false
	environmentDependencies: [Mail, Queue], // optional: one environment or a list, merged in order
	events: "after-commit", // "after-commit" (default) | "manual" | a policy (publishEvents(...)) | handler
	onEventError: (error, event, info) => {}, // optional, "after-commit" only
});

const { user } = await Users.run("register", input, { context });
const { value, events } = await Users.execute("register", input, { context }); // no event policy
```

The keys of `useCases` are the operation names: identifiers holding concrete use case classes. `commandOf` validates its settings and throws `InvalidCommandDeclaration` (`Command` layer, `details.reason`) for anything else. The command is frozen and exposes `commandName`, `description`, `tags`, `context`, `useCases`, `transaction`, `environments`, `env`, `events`, `onEventError` and `operations`; `isCommand` identifies one.

`useCases` may also be a function of the [standard use cases](std-use-cases.md), each made for a repository: `useCases: (ctx) => ({ create: ctx.create(Posts), login: Login })`. `commandOf` is `commandBuilderOf(StdUseCases)`:

`commandBuilderOf(...catalogs)` gives a `commandOf` whose `useCases` may also be a function of the use case plugins of the catalogs (see [Use cases](use-cases.md#plugins)), each called with a repository; classes written by hand go beside them. The function runs once, at declaration, and a plugin that cannot make its use case throws `UseCaseUnavailable` there. A later catalog wins a name; anything that is not a catalog throws `InvalidCommandDeclaration`.

<!-- docs:code context
import {
	blueprintOf,
	commandBuilderOf,
	entityOf,
	repositoryOf,
	StdUseCases,
	useCaseCatalogOf,
	useCaseOf,
} from "@afora/core";

// plugins written as in Use cases > Plugins; the standard ones stand in for them
const { get, publish } = StdUseCases.plugins;
class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, status: ctx.string })),
	{ change: ["title", "status"], plugins: (ctx) => [ctx.publishable] },
) {}
const Posts = repositoryOf({ entity: Post, actions: ["findById", "update"] });
class MyUseCase extends useCaseOf({
	name: "MyUseCase",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
}) {
	override async execute() {
		return { ok: true };
	}
}
-->
```ts
const commandOf = commandBuilderOf(useCaseCatalogOf(get, publish));

const Blog = commandOf({
	name: "Blog",
	useCases: (ctx) => ({
		post: ctx.get(Posts),
		publish: ctx.publish(Posts), // a type error if Post is not publishable
		custom: MyUseCase,
	}),
});
```

The type error is real: a plugin that needs a record plugin the entity lacks does not type-check (and throws `UseCaseUnavailable` if the call is forced):

<!-- docs:code expect-error: MissingRecordPlugin<"publishable"> -->
```ts
import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

class Draft extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}
const Drafts = repositoryOf({ entity: Draft, actions: ["findById", "update"] });

commandOf({
	name: "Drafts",
	useCases: (ctx) => ({ publish: ctx.publish(Drafts) }), // MissingRecordPlugin<"publishable">
});
```

In an application, register commands under `commands: { Users }` (keyed by `commandName`, else `InvalidApplicationDeclaration`); a command registers the use cases it holds, written by hand or made by a plugin, under their `useCaseName`, with the checks of any other use case (dependencies registered, `ApplicationConflict` for two different use cases with one name), and the exceptions those use cases declare (`errors`, the `throws` of a standard use case and of its `before` and `after` hooks) under their `name`, so they need no listing in `exceptions` (listing one stays valid; two different exceptions with one name are an `ApplicationConflict`); listing one in `useCases` as well is valid (the same class is registered once). They are not in the type of `app.useCases`: reach them as `app.commands.Users.useCases.register`. With a `provider`, `app.commands.Users` (or `app.command(Users)`) is the same command rebuilt over the bound use cases, memoized, with the same settings; the transaction check runs again against the bound providers and throws `InvalidCommandDeclaration` at `applicationOf`. Every environment of a command must be in `environments` (`UnregisteredApplicationReference`, `details: { command }`), and the rebuilt command keeps them. `app.describe().commands` gives each command's operations (`{ ref }` of the use case), `transaction`, `environments` (by name, only when it declares any), `events` (a policy made by `eventPolicyOf` appears as `{ kind: "policy", name, options }`, any other handler as `{ kind: "opaque" }`) and `onEventError` (only when set).

`run(op, input, options)` does this:

1. An unknown operation throws `UnknownCommandOperation` (`details.operation`).
2. With a command `context`, `options.context` is validated by that blueprint (`InvalidCommandContext`, `details.issues`) and each use case gets it narrowed to its own context keys; a use case without a context gets none. Without a command `context`, `options.context` goes to the use case as is, typed and validated by it.
3. A fresh use case is built and executed. Input errors stay use case errors.
4. With `transaction: true`, `execute()` runs inside the `transaction` of the provider of the repositories, which therefore see the transaction (relations and child use cases included). A rejection rolls back and propagates. One standard use case runs outside of it: `refresh` with [`sessions`](auth.md#sessions-per-device), so that the end of a session stands when the refresh is refused. When the transaction takes its connection is up to the provider: `@afora/drizzle` on Postgres takes it at the first query and holds it until the end, so a service called before the first query holds none, and one called after it does. Every repository reachable from the use cases (through child use cases and relations) must share one provider, and it must support `transaction`; otherwise `InvalidCommandDeclaration` lists the repositories. At declaration `commandOf` checks the providers the repositories declared; repositories without one are bound by an application later, so all of them are checked when an application binds the command, or on the first call of a command used alone. A command with no repository ignores the flag. Concurrent calls are as isolated as the provider makes its transactions: `inMemoryProvider()` and the Drizzle provider on a synchronous SQLite driver run them one at a time, so a use case that reads and then writes on what it read (seats sold against a capacity) cannot interleave with another call; the Drizzle provider on Postgres runs them at the default isolation of the database (read committed), where two calls can read the same count, so a limit there needs a [lock on the row it belongs to](repositories.md#lock-a-row) (`{ lock: true }`) or a unique key (one row per seat); on an asynchronous SQLite driver (libsql) it uses the driver's `db.transaction`, which it does not run one at a time, so a unique key holds a limit there; the DynamoDB provider (`@afora/dynamodb`) has no transactions, so a command with the flag is refused (see [Repositories](repositories.md) and [Transactions](../packages/drizzle/README.md#transactions) of the Drizzle provider).
5. The events are drained as soon as the use case ends, inside the transaction. What an event policy stores in the transaction (`inTransaction`, as [`outboxEvents`](#event-policies) does) is written then, in `run` only, and a failure there rolls the call back. Nothing is handled before the transaction commits, so a call that rolled back handles no event and stores none.
6. After the commit, the event policy applies, in `run` only:
   - `"after-commit"`: awaits `event.handle()` in emission order. On the first failure, `onEventError(error, event, info)` is awaited (`info` as a handler gets it, below) and the next event runs; without it, `run` throws `CommandEventFailed` (`cause`, `details: { operation, event, handled, remaining }`). The commit already happened, so the data is saved even when this error is thrown.
   - `"manual"`: `run` drops the events; use `execute` to get them.
   - a function: awaited with `(events, { command, operation, context, env, logger, publisher })`; a rejection is a `CommandEventFailed`, and a `CommandEventFailed` the function throws itself (saying which event failed) is passed up as it is. `logger` is the one of the application that bound the command (see [Logging](logging.md)), and an event handled by `"after-commit"` gets it too. `publisher(name)` gives a publisher of the application (see [Event policies](#event-policies)).
7. The validated response is returned.

`execute` performs steps 1 to 5 and returns `{ value, events }` without applying the policy, for tests and for code that handles the events itself. It stores nothing in an outbox either. The whole call runs under a `Command` guard, so errors gain the frame `command @ Users.register`. Concurrent calls are independent; each builds its own use case.

<!-- card: count-transaction | keywords: transaction, concurrent, race, read then write, count, capacity, limit, oversell, sold out, atomic, warning, read_then_write_without_transaction | names: TicketCommands=command, BuyTicket=useCase -->
A use case that reads and then writes on what it read needs `transaction: true` on each command that holds it, or the validator warns. On Postgres the use case also locks the row the limit belongs to, with `"lock": true` on its `find`.
An output that lists `commands` serves only those and derives none: put every other use case it serves in a command it lists too.

```json afora:partial
{
	"commands": {
		"TicketCommands": {
			"transaction": true,
			"useCases": {
				"buy": "BuyTicket"
			}
		}
	}
}
```
<!-- /card -->

## Event policies

An event policy is a handler made by a factory of `eventPolicyOf`, with JSON options. A command runs it like any handler, and an application describes it by name and options, so it can be written in an `afora.json` (`"events": { "policy": "publishEvents", "options": {...} }`).

**`publishEvents`** publishes the events of a call to a publisher of the application, once the call succeeded and committed: to a WebSocket hub (`wsHub` of [`@afora/ws`](../packages/ws/README.md)), a queue, a broker.

<!-- docs:code continue -->
```ts
import {
	applicationOf,
	publishEvents,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { wsHub } from "@afora/ws";

class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
const PostStore = repositoryOf({ entity: Post, actions: ["create"] });
const CreatePost = StdUseCases.context.create(PostStore);
const hub = wsHub();

const Posts = commandOf({
	name: "Posts",
	useCases: { create: CreatePost },
	events: publishEvents({ publisher: "realtime", topic: "posts/{id}" }),
});

const App = applicationOf({
	name: "Blog",
	entities: { Post },
	repositories: { PostStore },
	commands: { Posts },
	publishers: { realtime: hub }, // any { publish(topic, event) }
});
```

For each event, in emission order, it runs the event's own handler (as `"after-commit"` does), then publishes `{ name, command, operation, entity }` to the topic. `entity` is the entity as JSON, through its `toJSON`, so sensitive values are masked; the context and the variables are never published.

An event declared with a [payload](entities.md#the-payload-of-an-event) is published with it and without the entity: `{ name, command, operation, entity: null, payload }`. `{id}` in the topic is still the id of the entity.

| Option           | Meaning                                                                                                   |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `publisher`      | The key of the publisher in `applicationOf({ publishers })`.                                              |
| `topic`          | The topic of each event; `{event}`, `{command}`, `{operation}` and `{id}` (the entity's id) are replaced. |
| `events`         | The names of the events to publish; all of them by default. Their handlers run either way.                |
| `handle`         | `false` skips the events' own handlers, so the policy only publishes. `true` by default.                  |
| `onPublishError` | `"log"` (default) or `"throw"`, below.                                                                    |

What fails:

| Failure                                 | Result                                                                                                                                                                                                                                               |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An event's handler                      | `CommandEventFailed` with `details: { operation, event, handled, remaining }`, as with `"after-commit"`; later events are neither handled nor published.                                                                                             |
| A publish, with `onPublishError: "log"` | An `error` line `event-publish-failed` (`command`, `operation`, `event`, `publisher`, `topic`, `exception`) on the logger of the application, and the next event goes on. The call already committed, so a lost push does not turn it into an error. |
| A publish, with `"throw"`               | `CommandEventFailed` for that event.                                                                                                                                                                                                                 |
| A publisher no application declares     | `CommandEventFailed` caused by `PublisherNotBound` (`Application` layer, `details.publisher`).                                                                                                                                                       |

`onEventError` only applies to `"after-commit"`, so a command with a policy cannot have it. Invalid options throw `InvalidEventPolicy` (`Event` layer, `details.reason`) when the policy is made.

**`outboxEvents`** (experimental, from `@afora/core/experimental`) stores the events of a call in its transaction instead, for [`app.deliveries`](deliveries.md) to publish later; nothing is published until its `start()` or `drain()` is called. Use it when an event must not be lost: `publishEvents` publishes from the memory of the process, so an event is lost when the process stops between the commit and the publish, or when the publish fails.

<!-- docs:code continue -->
```ts
import { inMemoryProvider } from "@afora/core";
import {
	Delivery,
	deliveriesOf,
	outboxEvents,
	type PublishedDelivery,
} from "@afora/core/experimental";

const Deliveries = deliveriesOf();

const StoredPosts = commandOf({
	name: "StoredPosts",
	useCases: { create: CreatePost },
	transaction: true,
	events: outboxEvents({ publisher: "broker", topic: "posts/{id}" }),
});

const StoredApp = applicationOf({
	name: "StoredBlog",
	entities: { Post, Delivery },
	repositories: { PostStore, Deliveries },
	commands: { StoredPosts },
	provider: inMemoryProvider(),
	publishers: {
		broker: {
			publish: async (topic, event, delivery?: PublishedDelivery) => {},
		},
	},
	delivery: { repository: Deliveries }, // where the events are stored
});
```

Each event is one row of `Deliveries`, written after the use case and before the commit: a call that rolls back leaves none. The publisher gets the topic and the event `publishEvents` would give it, plus `{ id, attempt }`. An event can arrive more than once, always with the same `id`, so the consumer deduplicates on it. The events of one call keep their order; events of different calls have none.

What is stored is the events the call collected, as for every policy: those of an entity the use case returns count even when it never saved that entity. Each event holds its entity as the repository call that collected it left it, so a change made after that write is not published, and two events of one call carry the same state. An event raised after the last write, on an entity the use case returns, holds the entity as it is returned. Await a write before changing its entity again. An event with a [payload](entities.md#the-payload-of-an-event) is stored with that payload, made when the event was emitted, and without its entity. An event stored before its payload was declared is published as it was stored, with its entity. When the entity has a scoped repository in the call, one that is no longer of the tenant of the call throws `TenantMismatch`, and the call rolls back; a repository without a `scope` cannot tell. An event holds its entity as JSON, so one with a value JSON cannot hold, such as a `bigint`, cannot be stored: the call fails and rolls back.

Give the policy directly as `events`. A handler that calls it, `events: (events, info) => outboxEvents({ ... })(events, info)`, runs after the commit, when nothing can be stored any more: the call then rejects with `CommandEventFailed`, whose `cause` is an `InvalidEventPolicy` saying so, but what it wrote stays and its events are not stored. The same holds for every policy with `inTransaction`.

It takes `publisher`, `topic`, `events` and `handle` as `publishEvents` does, and `queue`, the queue the events wait in (`"events"` by default). It has no `onPublishError`: a publish that fails is tried again by the deliveries, not by the call. The events' own handlers still run after the commit; one that fails stops with `CommandEventFailed`, and what was stored stays stored.

| Refused                                                                        | With                                                                      |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| A command without `transaction: true`                                          | `InvalidCommandDeclaration`, at `commandOf`                               |
| `Deliveries` on another provider than the repositories of the command          | `InvalidCommandDeclaration`, at `applicationOf`                           |
| A provider without transactions (`@afora/dynamodb`)                            | `InvalidCommandDeclaration`, at `applicationOf`, or at `app.start()` for a provider of `providerFrom` |
| An application without `delivery`                                              | `InvalidCommandDeclaration`, at `applicationOf`                           |
| A `delivery.repository` that is not in `repositories`                          | `UnregisteredApplicationReference`                                        |
| A `delivery.repository` that cannot hold deliveries, a `retention` under one day or over 100 years, or a queue with a `concurrency` that is not a whole number of at least 1 | `InvalidApplicationDeclaration`                                      |

`delivery: { repository, retention? }` is inherited by the applications that extend it, and `app.describe().delivery` gives the name of the repository and the application that declared it. `retention` is how long a delivery that is done is kept, `{ days: 7 }` by default, from one day to 100 years. The top level [`queues`](jobs.md#queues), `queues: { events: { concurrency: 2 } }`, sets how many deliveries of a queue run at once in each process; a queue without an entry has the default. The recipe [Events that survive a crash](recipes/outbox.md) has a whole application.

`app.with` does not replace the repository of `delivery` (`InvalidApplicationDeclaration`): the events of a call would still go to the real one. For a test, `testApplicationOf(app)` gives the application a store of its own.

**Publishers.** `applicationOf({ publishers: { realtime: hub } })` declares them by key (an identifier; the value an object with a `publish(topic, event)` method, else `InvalidApplicationDeclaration`). An application has those of the applications it extends too, its own winning a key. A command whose policy names a key the application does not have throws `UnregisteredApplicationReference` at `applicationOf`. A call finds the publisher in the application that bound the command, else in the started application, so a command used alone works once an application with the publisher has started. `app.describe().publishers` gives each key with the application that declared it.

**Your own policies.** `eventPolicyOf({ name, validate?, handle, publishers?, inTransaction? })` makes a factory: `validate(options)` returns why the options cannot be used (or `undefined`), `handle(events, info, options)` is the handler, and `publishers(options)` names the publisher keys it uses, so an application checks them. `inTransaction(events, info, options)` (experimental) runs inside the transaction of the call, before the commit, with `info.deliveries.write(drafts)` to store deliveries (`event.entity` is the entity itself, with any change made since it was written); a policy that has it needs what `outboxEvents` needs, above. `eventPolicyDescriptionOf(handler)` (from `@afora/core/experimental`) gives `{ kind: "policy", name, options }` or `undefined`, and `eventPolicyCatalogOf(...factories)` (from `@afora/core/adapters`) groups factories by name, as codegen resolves them (`StdEventPolicies` holds `publishEvents` and `outboxEvents`; `--policies` adds yours, see [afora.json](afora-json.md#catalogs-providers-stages-event-policies-and-services)).

`memoryPublisher()` from `@afora/core/testing` keeps each `{ topic, event }` in `published`, for tests.

### Webhooks

**`webhookPublisher`** (experimental, from `@afora/core/experimental`) is a publisher that sends each event as a signed HTTP request, to tell another system that something happened:

<!-- docs:code continue -->
```ts
import { webhookPublisher } from "@afora/core/experimental";

export const partner = webhookPublisher({
	endpoints: { "orders/*": "https://partner.example.com/hooks" },
	secret: { env: "PARTNER_WEBHOOK_SECRET" }, // whsec_ and 32 bytes in base64
});
```

It goes in the `publishers` of the application like any other. Use it with `outboxEvents`: only the outbox tries a request again. With `publishEvents` each endpoint gets one attempt, and `onPublishError` says what a failure does.

The request is a `POST` of `{ id, type, occurredAt, data }`: the id of the delivery, the name of the event, when it was stored, and its [payload](entities.md#the-payload-of-an-event), or its entity with the sensitive values masked. The context, the environment and the input of the call are never sent. `id` is the same on every attempt, so the receiver keeps those it has handled. A 2xx is a delivery; any other answer, no answer in time or a network error is a failure.

| Option         | Meaning                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoints`    | One or more URLs by topic, where `*` and a placeholder such as `{id}` stand for one segment; or a function `(topic, event)` that gives URLs or `{ id, url, secret }`. |
| `secret`       | `{ env }`, the variable with the secret, or a list of them for rotation: it signs with the first that is set. Without one, the first event throws `WebhookSecretMissing`. |
| `scheme`       | `"standard-webhooks"` (default) signs in `webhook-id`, `webhook-timestamp` and `webhook-signature`. `"hmac-sha256"` signs the body in `header`, with `encoding` and `prefix`. |
| `timeout`      | Milliseconds for the whole request, 10 000 by default, whatever `fetch` does.                                                                                                              |
| `maxBytes`     | The most that is read of an answer, 16 KiB by default. A failure keeps its status and its first 1 KiB, in `lastError`. The answer is asked for without encoding (`accept-encoding: identity`); one that comes compressed is not read, and `lastError` says its encoding.                                              |
| `allowPrivate` | Allows `http:` and hosts that are not public, for development.                                                                                                      |
| `fetch`        | Sends the requests, such as a `fetch` that goes through a proxy.                                                                                                    |

The receiver checks the signature with any library of [Standard Webhooks](https://www.standardwebhooks.com), or with the [`webhooks`](outputs.md#webhooks) of an afora output.

**What is refused.** A URL that is not `https:`, that holds a user or a password, or whose host is not public (`localhost`, a name without a dot, a loopback, private, link-local or unique-local address, however it is written) is `InvalidWebhookEndpoint`, when the publisher is declared and again at each request. A redirect is a failure and is not followed. Any port of a public host is accepted. **Names are not resolved:** a public name can still lead to a private address. When your users choose the URLs, send the requests through a proxy that refuses private addresses, or from a network that reaches none.

**A secret that several endpoints share lets each receiver sign for the others.** One `secret` for all of `endpoints` suits receivers that trust each other; for the rest, give each a secret of its own, with a function that gives `{ id, url, secret }` or with `WebhookEndpoint`.

Errors, logs and spans name the host of an endpoint, not the rest of its URL. The table of deliveries holds the URL whole, in the payload, so keep a token out of it or name the endpoint with an `id`; its key has only a hash. `lastError` holds the start of what the receiver answered, without the path and the query of the URL, the secret and the signature, where the answer repeats them. A value of the query under 4 characters, or a part of the path under 6, is removed only with the whole query or path. The exception and the log hold only the host and the status.

**Endpoints your users register** are kept in `WebhookEndpoint`, a ready-made entity (`url`, `topics`, `active`, `secret`, `failures`), and `webhookEndpointsOf(repository)` gives them to the publisher. Each has a secret of its own, generated with it. After `disableAfter` deliveries in a row that the outbox gave up on (5 by default), an endpoint is set inactive; setting `active` again starts the count over. A delivery to an endpoint that is inactive or no longer takes the topic is dead, and can be retried. When endpoints belong to tenants, `webhookEndpointsOf(repository, { tenant: "shopId" })` sends an event only to those of its own tenant. The event says whose it is, so that key has to come from the [scope](repositories.md#tenants) of the entity, never from the input of a call. See [Sending webhooks](recipes/outgoing-webhooks.md).

## Environments

`environmentDependencies` takes one environment made by `environmentOf`, or a list of distinct ones, whose variables are merged in order, as a repository does (anything else throws `InvalidCommandDeclaration`). They are not read at declaration:

- `command.env` gives their variables, typed, read and validated on first use (a missing or rejected variable throws `InvalidEnvironment`); `command.environments` is the list.
- The event handlers get them as `info.env`: the handler policy and `onEventError`. They are read only when a handler reads `info.env`.
- A use case keeps declaring the environments it needs as dependencies (`dependencies: { mail: Mail }`, `this.dependencies.mail.FROM`, `$env.mail.FROM` in steps): when the command declares the same environment (the same object), the use case and its children get the variables of the call.

`run` and `execute` take `env`, some variables of the command's environments, typed, in place of the loaded ones for that call only:

<!-- docs:code continue -->
```ts
class Notify extends useCaseOf({
	name: "Notify",
	blueprint: Credentials,
	response: blueprintOf((ctx) => ({ sent: ctx.boolean })),
	dependencies: { mail: Mail },
}) {
	override async execute() {
		return { sent: this.dependencies.mail.FROM !== this.input.email };
	}
}
declare function publish(
	url: string,
	events: readonly unknown[],
): Promise<void>;

const Mailer = commandOf({
	name: "Mailer",
	useCases: { notify: Notify }, // Notify declares { mail: Mail }
	environmentDependencies: [Mail, Queue],
	events: async (events, { env }) => publish(env.QUEUE_URL as string, events), // info.env is not typed by key
});

Mailer.env.QUEUE_URL; // string
await Mailer.run("notify", input, { env: { FROM: "test@example.com" } }); // Notify sees FROM, and the loaded rest of Mail
```

Each environment that has a given key is validated by its blueprint with the given variables over the loaded ones; one whose every key is given is not loaded at all, so a test can run without the real variables. A key no environment declares, a value the blueprint rejects, or an `env` that is not an object throws `InvalidCommandEnvironment` (`Command` layer, `details: { keys, issues }`), which `statusOf` maps to 500: it is configuration, not input. The variables of `command.env` do not change, and an override given to a use case's own `execute` still wins. The `env` of a call does not reach repository providers, which read `context.env` from the repository's own `environmentDependencies`. Sinks never pass it: `@afora/hono` only passes `context`.

Types: `CommandOf`, `CommandOperation`, `CommandInput`, `CommandResponse`, `CommandOptions` and `AnyCommand`. `options` is `{ context }` when the command declares a context, or the use case's `UseCaseOptions` when it does not.
