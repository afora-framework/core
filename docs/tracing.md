# Tracing

An application with a `trace` makes one trace per request: a span for the operation of the output, the command, each use case, each step of one made of [steps](use-cases.md#steps), each repository and service call made through a use case, and each event handler, nested as the calls are. The tracer is an `ITracer`, a small interface of `@afora/core`: [`@afora/otel`](../packages/otel/README.md) gives one over OpenTelemetry, and `memoryTracer()` keeps the spans for tests. `@afora/core` itself has no OpenTelemetry dependency. Without a `trace` nothing is traced.

## Turning it on

```ts
import { applicationOf } from "@afora/core";
import { otelTracer } from "@afora/otel";

export const App = applicationOf({
	name: "blog",
	// ...
	trace: otelTracer(), // the tracer "@afora/otel" of the global tracer provider
});
```

`otelTracer(tracer?)` takes an OpenTelemetry `Tracer`, `trace.getTracer("@afora/otel")` by default, so the spans go wherever the OpenTelemetry SDK of the process sends them (set it up as usual, e.g. with `NodeSDK` and an OTLP exporter). `@opentelemetry/api` is a peer dependency of `@afora/otel`.

One request to an output, on any of the HTTP sinks, is then one trace:

```text
output Api POST /posts                   afora.output=Api http.route=/posts
└─ command Posts.publish                 afora.command=Posts.publish afora.operation=publish
   ├─ use-case Publish                   afora.use_case=Publish
   │  ├─ repository Post.findBySlug      afora.repository=Post afora.method=findBySlug
   │  ├─ use-case Notify                 (a use case run by Publish)
   │  │  ├─ repository Subscriber.findMany
   │  │  └─ service mail.send            afora.service=mail afora.method=send
   │  └─ repository Post.create
   └─ event post.created                 (its handler)
```

In a use case made of steps, each call is under its step, on the interpreter and on `@esteira/core` alike:

```text
use-case Publish
├─ step author (find)                    ok
│  └─ repository User.findById           ok
├─ step review (find)                    skipped, its `when` does not hold
└─ step post (create)                    ok
   └─ repository Post.create             ok
```

The span of the output is a child of the span active when the request arrives, such as the server span of an HTTP instrumentation; so is the span of a command run with no output. The nesting below it does not depend on a context manager: afora passes the parent of each span itself, so it holds on Bun, Node, Workers and in the browser. With a context manager (the `NodeSDK` registers one), each call also runs with its span active, so the spans your code and instrumented drivers start inside a use case or a repository call nest in it.

## Spans and attributes

| Span                            | When                                                                                 | Attributes                                            |
| ------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `output <Output> <METHOD> <path>` | An HTTP output handles a request to one of its operations, from the check of who calls to the response. | `afora.output`, `afora.command` (`Name.operation`), `afora.operation`, `http.request.method`, `http.route` (the declared path, `/posts/{id}`) |
| `output <Output> <Command>.<operation>` | Any other output (WebSocket, MCP, your own sink) invokes an operation, from the check of its `access`. | `afora.output`, `afora.command`, `afora.operation` |
| `command <Command>.<operation>` | A command operation runs, from the check of its context to its event policy (`run`). | `afora.command` (`Name.operation`), `afora.operation` |
| `use-case <UseCase>`            | A use case executes, from the check of its dependencies.                             | `afora.use_case`                                      |
| `step <name> (<kind>)`          | A step runs, its `retry` included, or is skipped. The name is its `as`; without one, what it names (`posts.count`, a job, the exception of an `ensure`). | `afora.step`, `afora.step.kind`, `afora.step.position` (`2/steps/0` for one nested in the third), `afora.use_case` |
| `service <service>.<method>`    | A use case calls a method of a [service](use-cases.md#services), or the service itself when it is a function (`service <service>`). | `afora.service`, `afora.method`, `afora.use_case` |
| `event <event>`                 | The command runs the handler of an event (the `"after-commit"` policy). | `afora.event` |
| `repository <Entity>.<method>`  | A repository method is called by a use case, or by another method through `this`.    | `afora.repository`, `afora.method`, `afora.use_case`  |

The [deliveries](deliveries.md) of an application make one span per attempt, `delivery <kind> <target>`, with `afora.delivery.kind`, `afora.delivery.target`, `afora.delivery.queue` and `afora.delivery.attempt`, and with `afora.delivery.schedule` when a [schedule](schedules.md) stored it. It has no parent, as it runs after the call that stored it, and what it runs nests in it: the command of a subscription, the use case of a job. One of [another system](queue-messages.md) has the kind `message` and links to nothing. The span of any other [links](#across-a-queue) to the span that stored it when the row keeps it.

Each span ends with `afora.outcome`: `"ok"`, `"error"`, or `"skipped"` for a step whose `when` does not hold, or a `change` with `ifPresent` whose value is not there. A skipped span has the status of one that succeeded. A failed span also has these, of the exception that was first raised; a declared exception thrown over an unexpected error, as the [`catch`](use-cases.md#errors-and-retries) of a step does, counts as the first:

| Attribute                    | Value                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------- |
| `afora.exception.layer`      | The [layer](exceptions.md) where the exception was first raised (`use-case`, `repository`...).          |
| `afora.exception.name`       | Its name, such as `PostNotFound`; `UnexpectedError` for anything thrown that is not an afora exception. |
| `afora.exception.unexpected` | `true` for an `UnexpectedError`.                                                                        |

With `@afora/otel` its status is `ERROR`, with the exception name as the message; a span that succeeded keeps the status unset, as OpenTelemetry asks of libraries. Every span on the way up fails with the same attributes: the use case that threw, the use cases that ran it, the command, the output. A request that an HTTP output refuses by itself, such as a body that is not JSON, fails the span of the output with the name of the problem (`InvalidRequestBody`).

A step after a `return` has no span, as it never ran. The steps of an `each` have theirs once per item, so a long list makes a long trace. A step with a [`retry`](use-cases.md#errors-and-retries) has one span, with the calls of every attempt under it: a failed call under a step that is `ok` is an attempt that was tried again. The span of a [`try`](use-cases.md#steps-after-an-error) has the steps of both its lists under it, and ends `ok` with the name of the error it went on after in `afora.step.handled`; the step that failed keeps its `error`.

With a trace, a use case gets each service as a view that starts these spans and calls the real one, which a method still gets as its `this`. A method that gives a promise has its span until the promise settles, and the use case gets a promise that settles as that one does. Anything else with a `then`, such as a query that a database client runs only once it is awaited, is given as it is, and the span ends when the method returns: calling its `then` could run the query. A method reached through another object (`client.users.list()`) has no span, nor has one called after the use case ended. A value that is an instance of a class of the runtime, such as a `Map` or a binding of Workers, is given as it is, without spans.

The use cases, commands and repositories are the points that [log](logging.md#what-afora-logs), on the same code paths: a repository called directly, outside a use case, makes no span. A span starts before the checks of its call, so an invalid context or environment of a command, or an invalid override of a use case, leaves a failed span. A repository method that calls another through `this` (a method of your own calling `this.create`) has the span of the inner call as a child of its own, even when calls run concurrently.

The span of a command run with `run` covers its [event policy](commands.md#event-policies): a handler or a publisher that fails sets it to error, though the use case span stays ok. The span of each handler is a child of it, with or without a context manager. A use case that a handler calls, or that a policy of your own runs, nests in it only when the tracer has a current span, as `@afora/otel` does with a context manager; without one it starts its own trace, since afora cannot hand the span through the handler. `execute`, which applies no policy, ends the span when the use case returns.

## Across a queue

Experimental. A job, or an event stored for later, runs in a trace of its own. That trace links to the span that stored the delivery (the use case or the step that enqueued a job, the use case or the command that stored an event) when the row keeps the identifier of that span. Register `TracedDelivery` in the place of `Delivery`:

```ts
import { applicationOf, inMemoryProvider, memoryTracer } from "@afora/core";
import { TracedDelivery, tracedDeliveriesOf } from "@afora/core/experimental";

const Deliveries = tracedDeliveriesOf();

export const App = applicationOf({
	name: "shop",
	entities: { Delivery: TracedDelivery },
	repositories: { Deliveries },
	provider: inMemoryProvider(),
	delivery: { repository: Deliveries },
	trace: memoryTracer(), // or otelTracer()
});
```

`TracedDelivery` is `Delivery` with one more optional key, `trace`. A table made for `Delivery` needs the column first: a nullable text column named `trace`. **`app.migrate` does not add it** to a table that exists, so add it with a statement or a migration of your own (`ALTER TABLE delivery ADD COLUMN trace text`), and only then change the entity. An application that keeps `Delivery` works as before, with no link, and rows stored before the column link to nothing. An `afora.json` cannot name `TracedDelivery`: the application it generates keeps `Delivery`, and `afora extract` warns when it writes a `TracedDelivery` as `Delivery`.

**While two versions run.** In memory and on `@afora/dynamodb`, a process still on `Delivery` cannot read a row that `TracedDelivery` stored with its `trace`: the row [stays where it is](deliveries.md#running-them) and is logged as `delivery-unreadable`. `TracedDelivery` reads the rows of both. On SQL, `Delivery` does not read the column.

- **To deploy:** on SQL, add the column, then deploy. Elsewhere, deploy `TracedDelivery` with no `trace` in the application, and turn the `trace` on once no process is on `Delivery`: with no trace, the rows are stored without the key. If the `trace` is on already, the old processes leave the new rows to the new ones.
- **To go back to `Delivery`:** on SQL, deploy it, and drop the column, if you want to, once no process is on `TracedDelivery`. Elsewhere, first deploy `TracedDelivery` with no `trace`, wait until no row with the key is left, those that are done (kept for the `retention`) and dead included, then deploy `Delivery`.

The identifier says nothing of the request: with `@afora/otel` it is the W3C `traceparent` of the span, and the span of the delivery has a link to it. Each attempt links to the same span. In the message of [a queue outside the database](jobs.md#a-queue-outside-the-database) it is read only when it is hexadecimal digits and dashes, as a `traceparent` is.

## No value in any span

A span holds names and outcomes, never a value: no input, argument, context, response, id or field of a record, so no [sensitive](records.md) value either. The path of a route is the one declared, and a step over `$input.email` is named by that reference. The name of a service method is the one your code calls: a client that takes data as the name of a method would put it there. A failure gives the layer and the name of the exception, not its message, details or cause, which can hold values (the message of an `UnexpectedError` is the message of whatever was thrown). `@afora/otel` records no exception event for the same reason. Add the attributes you need yourself, in your code, inside the span of the use case.

The tests of the core (with a `sensitive` field) and of `@afora/otel` check it: a request to a Hono output that registers a user with a password (a sensitive field) and fails a second time leaves neither the password, nor its hash, nor any input or id in any span.

## The last requests, as text

Experimental. `recentTracer()` of `@afora/core/experimental` keeps the last requests in memory, with nothing to set up:

```ts
import { applicationOf } from "@afora/core";
import { recentTracer } from "@afora/core/experimental";

const tracer = recentTracer({ limit: 20 });
const App = applicationOf({ name: "blog", trace: tracer });
// ... after some requests
console.log(String(tracer.requests.at(-1)));
```

```text
output Api POST /posts                error    18ms  PostRefused (use-case)
└─ command Posts.publish              error    16ms  PostRefused (use-case)
   └─ use-case Publish                error    15ms  PostRefused (use-case)
      ├─ step author (find)           ok        3ms
      │  └─ repository User.findById  ok        3ms
      ├─ step review (find)           skipped
      └─ step PostRefused (ensure)    error     0ms  PostRefused (use-case)
```

The first line of a delivery that keeps its [trace](#across-a-queue) ends with the request that stored it, `from command Shop.place`, while that request is kept too.

`limit` is how many requests it keeps (50 by default, 1,000 at most) and `maxSpans` how many spans of each (500, and 10,000); the text says how many were left out. `onRequest` is called with each request when it ends. A request is also a tree to read: `name`, `attributes`, `status`, `ms` and `children`.

[`afora dev --run "<command>" --trace`](cli.md#afora-dev) prints each request of an application that declares no `trace`, and never with `NODE_ENV=production`.

## A tracer of your own

`ITracer` is two methods; `memoryTracer()` is one, for tests:

<!-- docs:code context
import { blueprintOf, commandOf, useCaseOf } from "@afora/core";

const Title = blueprintOf((ctx) => ({ title: ctx.string }));
class Publish extends useCaseOf({ name: "Publish", blueprint: Title, response: Title }) {
	override async execute() {
		return this.input;
	}
}
const Posts = commandOf({ name: "Posts", useCases: { publish: Publish } });
-->
```ts
import { applicationOf, memoryTracer } from "@afora/core";

const tracer = memoryTracer();
const app = applicationOf({ name: "blog", commands: { Posts }, trace: tracer });
await app.commands.Posts.run("publish", { title: "Hi" });
tracer.spans.map((span) => [span.name, span.parent?.name, span.status]);
// [["command Posts.publish", undefined, "ok"], ["use-case Publish", "command Posts.publish", "ok"], ...]
```

Your own implements `startSpan(name, attributes, parent)`, which returns an `ITraceSpan` with `end(status, attributes)`; `parent` is the span afora started for the caller, `undefined` for a call that starts a trace. For deliveries to link [across a queue](#across-a-queue), a span also has an `id`, visible ASCII of at most 256 characters that another process can find it by, and `startSpan` takes the `id` of the span to link to as its fourth argument, `link`; both are optional. `withSpan(span, run)` is optional: it runs `run` with `span` as the current span of your tracing library. A tracer that throws, in `startSpan`, `end` or `withSpan`, breaks no call: afora goes on without the span, runs the call once, and what the call itself throws goes up unchanged. A `trace` that is not a tracer throws `InvalidTraceDeclaration` when the application is declared.

Which tracer traces a call: the one of the application that bound the command or use case (`App.commands.X`, `App.useCases.X`, `app.run`); for a use case class run outside one, the started application's (`app.start()`); none when there is neither, unless `afora dev --trace` runs the process. A use case run by a command, or by another use case, is traced with its caller's.

## Cost

Without a `trace`, a call costs what it did: the code looks up the tracer once per use case and per command, as it looks up the logger, and takes the same path. An output looks it up once per request, a step and a repository call check only whether their use case has a span, and a service is the value its factory made. `bun run bench:guard` covers validation, which tracing does not touch.

## Extending

An application that `extends` another without a `trace` of its own is traced by the same tracer; `app.extend(Other)` keeps it. `describe()` gives it as `{ kind: "opaque" }`, and in an `afora.json` it is `"trace": { "import": "./trace.ts#tracer" }` (see [afora.json](afora-json.md#tracing)).

## Design note

Issue #65. **Context:** teams running an afora backend in production ask for traces; the core must stay free of the OpenTelemetry dependency, load in browsers and Workers (so no `AsyncLocalStorage` at module load), and keep its invalid-input and execution paths fast.

**Decision:** a structural hook in the core and the binding in a companion package.

- `ITracer` in `@afora/core` is `startSpan(name, attributes, parent)` and an optional `withSpan(span, run)`; `ITraceSpan` is `end(status, attributes)`. The core decides the span names and attribute keys, so the guarantee about values lives in one place, and an adapter only maps them.
- Issue #490 added the spans of outputs, steps, services and event handlers. A step has its span in the function that every step passes through, whatever engine runs the list, so the observers of `@esteira/core` are not used and there is no second trace.
- The link across a queue is an optional `id` on `ITraceSpan` and an optional fourth argument of `startSpan`, so a tracer written before them is still one. The column is in an entity of its own, `TracedDelivery`: a key added to `Delivery` would ask for a migration of every table that exists.
- Spans start and end at the three points that already log (command `perform`, the use case `execute` wrapper, the repository methods bound for a use case), reusing the resolution of the logger: the scope of the call, else the bound class, else the started application.
- The parent is passed explicitly: the command puts its span in the `ExecutionScope`, a use case keeps its span on its execution state for its repository calls and gives its children a scope with it. Nesting holds without a context manager; `withSpan` adds the OpenTelemetry context on top for spans started by other code.
- Without a tracer, the code takes the existing path: one lookup per use case and command, one property check per repository call, no allocation.

**Options weighed:** making the core depend on `@opentelemetry/api` (rejected: a dependency for everyone, and the API's global state in the core); nesting only through the active OpenTelemetry context (rejected: needs a context manager, absent on Workers and in tests by default); a tracer made on start like `logFrom` (not needed: an OpenTelemetry tracer is a proxy that works before the SDK registers).

**Consequences:** `ApplicationDescription` gains `trace`, the `afora.json` spec gains `"trace"`, and every HTTP sink gets tracing through `compileRoutes` and commands, with no change to the sinks.
