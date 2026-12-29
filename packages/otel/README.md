# @afora/otel

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

[OpenTelemetry](https://opentelemetry.io) tracing for [`@afora/core`](../../README.md) applications: one trace per request, with a span for the output, the command, each use case, step, repository call, service call and event handler, nested as the calls are, with the exception layer and name on failure and no input, response or sensitive value in any span. What the spans are and carry is in [docs/tracing.md](../../docs/tracing.md).

```bash
bun add @afora/core @afora/otel @opentelemetry/api
# or: npm install @afora/core @afora/otel @opentelemetry/api
```

`@afora/core` and `@opentelemetry/api` (`^1.9.0`) are peer dependencies. Set up an OpenTelemetry SDK as usual (`@opentelemetry/sdk-node`, an exporter); the package itself uses only the API, so it runs on Bun, Node >= 22 and Workers.

## Example

<!-- docs:code context
// the declarations of your application
import { blueprintOf, commandOf, entityOf, outputOf, repositoryOf } from "@afora/core";

class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
const Posts = repositoryOf({ entity: Post, actions: ["create"] });
const Blog = commandOf({ name: "Blog", useCases: (ctx) => ({ publish: ctx.create(Posts) }) });
const Api = outputOf({ name: "Api", commands: [Blog], pipe: [] });
-->
```ts
import { applicationOf } from "@afora/core";
import { otelTracer } from "@afora/otel";

export const App = applicationOf({
	name: "blog",
	entities: { Post },
	repositories: { Posts },
	commands: { Blog },
	outputs: { Api },
	trace: otelTracer(),
});
```

A request to `App.outputs.Api.build()`, on Hono or any HTTP sink, gives one trace:

```text
output Api POST /blog/publish     afora.output=Api http.route=/blog/publish afora.outcome=ok
└─ command Blog.publish           afora.command=Blog.publish afora.operation=publish
   └─ use-case Publish            afora.use_case=Publish
      └─ repository Post.create   afora.repository=Post afora.method=create afora.use_case=Publish
```

## API

- **`otelTracer(tracer?)`**: the `ITracer` of `@afora/core` over an OpenTelemetry `Tracer`, by default `trace.getTracer(AFORA_TRACER_NAME)` of the global tracer provider (it works before the SDK registers, as OpenTelemetry tracers do).
  - The span of the output, or of a command run without one, is a child of the active span, such as the server span of your HTTP instrumentation; the spans below it are children of their caller's span whether or not a context manager is registered.
  - With a context manager, each call runs with its span active, so the spans your code and instrumented drivers start inside a use case or a repository call nest in it.
  - A failed span has the status `ERROR`, with the exception name as its message, and the attributes `afora.exception.layer`, `afora.exception.name` and `afora.exception.unexpected`; no exception event is recorded, since the message and stack of an error can hold values. A span that succeeded keeps the status unset.
  - A [delivery](../../docs/tracing.md#across-a-queue) stored with its trace, by its W3C `traceparent`, has a span link to the span that stored it.
- **`AFORA_TRACER_NAME`**: `"@afora/otel"`, the instrumentation scope of the default tracer.

## In an afora.json

```json afora
{ "version": 1, "name": "blog", "trace": { "import": "../trace.ts#tracer" } }
```

with `export const tracer = otelTracer();` in `trace.ts` (see [afora.json](../../docs/afora-json.md#tracing)).

## Tests

```bash
bun run test:otel  # from the repository root
```

The tests serve an application through [`@afora/hono`](../hono/README.md) with an in-memory span exporter, and check the trace of a request (command, use cases, repository calls), the attributes of a failure, and that no password, hash, input or id reaches any span.
