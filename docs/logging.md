# Logging

An application logs through the providers of its `log`, as its repositories read and write through their provider. A log provider (`ILogProvider`) is where lines go: the console, JSON on stdout, a log service, memory. From them the application builds an `ILogger`, which logs what afora runs and what you write. Without a `log` nothing is written.

```ts
import { applicationOf, jsonLogProvider } from "@afora/core";

export const App = applicationOf({
	name: "blog",
	// ...
	log: {
		level: "info", // lines below it are dropped; "info" by default
		providers: [jsonLogProvider()], // one or several
	},
});
```

## Log providers

| Provider               | What it writes                                                          |
| ---------------------- | ----------------------------------------------------------------------- |
| `jsonLogProvider()`    | One JSON object per line on stdout: for Lambda, containers, CloudWatch. |
| `consoleLogProvider()` | A readable line on the console, by level: for local development.        |
| `memoryLogProvider()`  | Nothing: it keeps the lines in `entries` (and `clear()`), for tests.    |

Your own implements `write(entry)`, and `flush()` if it buffers. `logProviderOf` checks it and, with a `name`, lets `describe()` name it:

```ts
import { type LogEntry, logProviderOf } from "@afora/core";

declare function send(entries: LogEntry[]): Promise<void>; // your log service

const buffer: LogEntry[] = [];
const datadog = logProviderOf({
	name: "datadog",
	write: (entry) => {
		buffer.push(entry);
	},
	flush: () => send(buffer.splice(0)),
});
```

A provider without a `write` function, a `flush` that is not a function or a `name` that is not a non-empty string throws `InvalidLogDeclaration` (`Application` layer, `details.reason`), as do a `log` of an application and a `logFrom` it cannot use.

Each line is a `LogEntry`: `at` (ISO 8601), `level`, `event`, `fields` and `application` (the name of the application that wrote it). Each provider gets every line at or above the level. A provider that throws, or whose `write` rejects, breaks neither the call it logs nor the other providers. `app.stop()` awaits the `flush()` of each.

## The logger

`ILogger` has `debug`, `info`, `warn` and `error`, each `(event, fields?)`; `LogLevels` lists the levels in that order, from the least severe, for a variable or an option that takes one. Where you get it:

- `app.logger`, and `app.context.logger` (see [Applications](applications.md#the-context-of-an-application)).
- A use case that declares `Logger` as a dependency:

  ```ts
  import {
  	applicationOf,
  	blueprintOf,
  	entityOf,
  	type ILogger,
  	Logger,
  	repositoryOf,
  	useCaseOf,
  } from "@afora/core";

  class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
  const Posts = repositoryOf({ entity: Post, actions: ["create"] });
  const ImportInput = blueprintOf((ctx) => ({ rows: ctx.list.text }));
  const ImportResponse = blueprintOf((ctx) => ({ imported: ctx.integer }));

  class ImportPosts extends useCaseOf({
  	name: "ImportPosts",
  	blueprint: ImportInput,
  	response: ImportResponse,
  	dependencies: { posts: Posts, logger: Logger },
  }) {
  	override async execute({
  		posts = this.dependencies.posts,
  		logger = this.dependencies.logger,
  	} = {}) {
  		logger.info("import-started", { rows: this.input.rows.length });
  		// ...
  		return { imported: this.input.rows.length };
  	}
  }

  const App = applicationOf({
  	name: "blog",
  	entities: { Post },
  	repositories: { Posts },
  	useCases: { ImportPosts },
  });

  // In a test: any ILogger
  const fakeLogger: ILogger = { debug() {}, info() {}, warn() {}, error() {} };
  await new App.useCases.ImportPosts({ rows: ["Hello"] }).execute({
  	logger: fakeLogger,
  });
  ```

  `Logger` needs no registration in the application. In an `afora.json` it is `"dependencies": { "logger": "Logger" }`.
- An event handler, next to the entity: `eventOf("published", Post, async (post, { logger }) => ...)`. A command's handler policy and `onEventError` get it as `info.logger` (see [Commands](commands.md)).

Which application's logger: the one that bound the use case or command (`App.useCases.X`, `App.commands.X`); for a use case or an event run outside one, the started application's (`app.start()`); a logger that writes nothing when there is neither.

## What afora logs

| Event             | Level         | Fields                                  | When                                                         |
| ----------------- | ------------- | --------------------------------------- | ------------------------------------------------------------ |
| `use-case`        | debug         | `useCase`, `outcome: "ok"`, `ms`        | A use case returned.                                         |
| `repository`      | debug         | `repository`, `method`, `useCase`, `ms` | A repository method returned, called by a use case.          |
| `command`         | debug         | `command` (`Name.operation`), `ms`      | A command operation returned (after its transaction).        |
| `use-case-failed` | warn or error | `useCase`, `ms`, `exception`            | A use case threw.                                            |
| `command-failed`  | warn or error | `command`, `ms`, `exception`            | A command threw outside any use case (its context, its env). |
| `subscription-not-atomic` | warn | `command`, `subscriptions` | An event a [subscription](subscriptions.md) listens to was stored after the commit, since no transaction held it. |
| `subscription-event-undeclared` | warn | `subscription`, `on` | On start: the entity does not declare the event a subscription listens to. |
| `idempotency-not-stored` | warn          | `operation`, `error` (its name)         | The answer of an [idempotent](idempotency.md) call could not be stored; the call succeeded. |

The [deliveries](deliveries.md) of an application write one line per attempt, with `id`, `kind`, `queue`, `target`, `attempt` and `ms`, never the payload, and with `schedule` when a [schedule](schedules.md) stored it:

| Event                     | Level | More fields                | When                                                                                       |
| ------------------------- | ----- | -------------------------- | ------------------------------------------------------------------------------------------ |
| `delivery-done`           | debug | `sentTo`, `summary`        | It was delivered; with `sentTo`, to the backend of its queue, which runs it later. `summary` has the counts a [scheduled job](schedules.md#what-you-can-see) answered. |
| `delivery-failed`         | warn  | `error`, `nextAt`          | It failed, and runs again at `nextAt`.                                                     |
| `delivery-dead`           | error | `error`                    | It was given up on.                                                                        |
| `delivery-lease-lost`     | warn  |                            | It took longer than its lease, and another worker had it meanwhile.                        |
| `delivery-overdue`        | warn  |                            | It still ran here when its lease ended: another process may run it too.                    |
| `delivery-unknown-target` | warn  | `nextAt`                   | This process does not know what it is for.                                                 |
| `delivery-drain-failed`   | error | `queue`, `error`           | The store failed; only these, and `id` or `schedule` when it was of one.                      |
| `delivery-unreadable`     | error | `queue`, `status`, `error` | A stored row cannot be read; once in each process, only these fields, and `id` when known. |
| `delivery-stop-timeout`   | warn  | `running`                  | `stop` gave up waiting for that many deliveries; only this field.                          |

The jobs of [a queue with a backend](jobs.md#a-queue-outside-the-database), and the [messages of another system](queue-messages.md), whose `target` is the operation, write one line per message, with `queue`, `message` (what the queue calls it), `attempt` and `ms`, and the `id` and `target` of the job once it is read. Whoever may write to the queue wrote the message, so no text of it is written: a rejected input is told by its declared keys and the code of each issue, `* (undeclared_key)` for a key the job does not have, and the `id` only when it is a UUID, as those made here are. The `error` of `queue-failed` is what the use case threw, and only the names of the errors for a message of another system:

| Event                  | Level | More fields     | When                                                                                |
| ---------------------- | ----- | --------------- | ----------------------------------------------------------------------------------- |
| `queue-done`           | debug |                 | The job ran.                                                                        |
| `queue-failed`         | warn  | `error`         | It failed, and comes back when the queue gives it again.                            |
| `queue-rejected`       | error | `error`, `kept` | No attempt can run it. `kept` is `false` when the queue has no dead messages.       |
| `queue-unknown-target` | warn  |                 | It is for a job this queue does not have here.                                      |
| `queue-extend-failed`  | warn  | `error`         | It could not be held for longer, the first of the tries in a row that failed.       |
| `queue-received-again` | warn  |                 | Its hold ended while it runs here. It goes on, and is not run twice.                 |
| `queue-overdue`        | warn  |                 | It still runs after ten holds: told once.                                           |
| `queue-settle-failed`  | error | `error`         | It could not be removed, moved or given back: it may run again.                     |
| `queue-receive-failed` | error | `error`         | The queue could not be asked; only `queue` besides.                                 |
| `queue-stop-timeout`   | warn  | `running`       | `stop` gave up waiting for that many messages; only this field.                     |

A failure is `warn` when it is a declared exception (one made by `exceptionOf`, such as a not found or a conflict) and `error` when it is unexpected (an `UnexpectedError`: anything else thrown, wrapped by [`guard`](exceptions.md)). `exception` is its `toJSON()`: the name, layer, source, message and details of the step where it surfaced, and its `trace`. The message of an error that holds a query with its bound parameters (a `query` and `params`, as the `DrizzleQueryError` of drizzle-orm, or a message that starts with `Failed query:`) is never copied: it reads `A database query failed; its SQL and parameters are not kept.`, here, in the `UnexpectedError` that wraps it and in `problemOf`.

The same exception goes up through every use case and command that called the one that threw, each wrapping it. It is logged once, at the first of them that has a logger, keyed by its `origin`.

Repository calls are logged only through a use case: calling a repository directly, outside one, logs nothing. Arguments, inputs and responses are never logged, as they can hold sensitive values; log them yourself where you need them.

The same points make spans when the application has a `trace`: one per command operation, use case and repository call, nested as the calls are. So do the operations of an output, the steps, the service calls and the event handlers. See [Tracing](tracing.md).

## A log made on start

`logFrom((ctx) => log)` makes the `log` on `app.start()`, from the [context](applications.md#the-context-of-an-application) of the application, e.g. to take the level from a variable:

```ts
import {
	applicationOf,
	blueprintOf,
	environmentOf,
	jsonLogProvider,
	LogLevels,
	logFrom,
} from "@afora/core";

const Logging = environmentOf(
	blueprintOf((ctx) => ({ LOG_LEVEL: ctx.enumOf([...LogLevels]) })),
);

export const App = applicationOf({
	name: "blog",
	environments: { Logging },
	log: logFrom((ctx) => ({
		level: ctx.env(Logging).LOG_LEVEL,
		providers: [jsonLogProvider()],
	})),
});
```

It is made before the provider, so a `providerFrom` can already log. Nothing is written before `start()`; `stop()` flushes and forgets it, and the next `start()` makes it again. `describe()` gives it as `{ kind: "opaque" }`; in an `afora.json` it is `"log": { "import": "./log.ts#log" }`.

## Extending

An application that `extends` another without a `log` of its own logs through the same providers, under its own name; `app.extend(Other)` keeps the `log`. A `trace` is inherited and kept the same way ([Tracing](tracing.md#extending)).
