# @afora/lambda

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

Runs an afora application on AWS Lambda. `lambdaHandler` turns the event of API Gateway (REST or HTTP API), a function URL or an Application Load Balancer into a `Request`, gives it to anything with a `fetch` (the Hono app an [`@afora/hono`](../hono/README.md) output builds, or any other), and turns the `Response` into the result that source expects. It starts the application once per cold start. The whole recipe, with the bundle, the runtime and a deploy template, is in [Running on AWS Lambda](../../docs/recipes/lambda.md).

```bash
bun add @afora/core @afora/hono @afora/lambda hono typebox
# or: npm install @afora/core @afora/hono @afora/lambda hono typebox
```

`@afora/core` and `typebox` are peer dependencies. The package imports no runtime module (no `node:*`, no `Buffer`).

Experimental: it becomes stable once CI checks the handler against events recorded from each of the four sources and the recipe has been deployed by a maintainer. The events are recorded: `tests/fixtures/real` holds 20 of them from a real deploy of [`examples/lambda-deploy`](../../examples/lambda-deploy/README.md), five per source (a note, a body that is not JSON, two cookies, a multipart upload, a query with encoded values and a forged `X-Forwarded-Host`), made anonymous by `scripts/anonymize-events.ts` and replayed by `bun test`. An ALB without multi-value headers was not recorded; synthetic fixtures cover it.

## Example

<!-- docs:code context
import { applicationOf, commandOf, outputOf } from "@afora/core";
import { hono } from "@afora/hono";
const Api = commandOf({ name: "Api", useCases: {} });
const Http = outputOf({ name: "Http", commands: [Api], pipe: [hono({ requestId: true })] });
const App = applicationOf({ name: "app", commands: { Api }, outputs: { Http } });
-->
```ts
import { lambdaHandler } from "@afora/lambda";

// Module scope: built once per execution environment.
export const handler = lambdaHandler(App.outputs.Http.build(), { start: App });
```

## Queues

`lambdaQueueHandler(App)` takes a batch of Amazon SQS, runs the jobs or the [messages of another system](../../docs/queue-messages.md) in it, and answers with those that failed, so that only they are delivered again. The event source mapping needs `ReportBatchItemFailures`. See [Messages of a queue](../../docs/recipes/lambda.md#messages-of-a-queue).

## What it does

- **Detects the source.** A REST API event (payload 1.0), an HTTP API event (payload 2.0), a function URL event (payload 2.0 at a `*.lambda-url.*.on.aws` domain) or an ALB event (`requestContext.elb`). Any other event, such as one of a WebSocket API, throws `UnsupportedLambdaEvent`: there is no HTTP response to give.
- **Builds the URL from the event.** The domain name API Gateway or the function URL was called at, or the `Host` the ALB received (checked to be a host; an ALB passes the one the client sent, so restrict it with a `host-header` condition on the listener rule when the app builds links from its URL), and the path of the event; never `X-Forwarded-*`, which a client can send. The scheme is always `https`. A REST API path has no stage: called at `…/Prod/notes`, the app sees `/notes` (links the app builds from its URL miss the stage; a custom domain avoids it). The query string is rebuilt as received: the raw one of payload 2.0, the values of REST encoded again (API Gateway decoded them), those of the ALB as they are (it does not decode them). `multiValueHeaders` and `multiValueQueryStringParameters` are read when the event has them.
- **Reads the body.** A body marked `isBase64Encoded` is decoded to bytes, so a multipart upload read with `ctx.fileOf` arrives byte for byte; one that is not valid base64 is a 400 problem, and the app is not called. A body larger than `maxBodyBytes` (6 MiB by default, the payload limit of a synchronous invocation, which Lambda enforces itself) is a 413. `maxBodyBytes` must be an integer greater than 0, or `lambdaHandler` throws `InvalidLambdaHandlerOptions`; behind an ALB, which takes request bodies up to 1 MB, use `maxBodyBytes: 1_000_000`. The `cookies` of payload 2.0 become the one `Cookie` header (a function URL also sends that header, with the same cookies: it is replaced, so no cookie comes twice).
- **Starts once.** With `start` (the application), `start.start()` runs before the first request and its promise is kept for the life of the execution environment, so warm invocations do not start again. When it fails, that invocation fails and the next one tries again.
- **Gives the invocation to the app.** The second argument of `fetch` is `{ event, context, source }`. With Hono it is the `env` of the context, and `lambdaOf(scope.native)` reads it in the factory of a service, for the caller's identity from an authorizer or `context.awsRequestId`.
- **Gives a request id.** A request without a valid `x-request-id` (or the header `requestId` names, as the output's option; `false` to turn it off) gets the `awsRequestId` of the invocation, so the output answers with it. One the client sent is kept, since the output trusts it.
- **Answers.** Text types (`text/*`, JSON, XML, JavaScript, forms, YAML, in UTF-8) and bodies without a type as text when they are valid UTF-8, everything else and any body with a `content-encoding` as base64 with `isBase64Encoded`; a binary body is never decoded as UTF-8. `Set-Cookie` values stay separate: `cookies` for payload 2.0, `multiValueHeaders` for REST and for an ALB with multi-value headers. An ALB target group without them holds one value per header: one cookie is sent as a header, and a response with several is answered with a 500 problem that names the setting to turn on (`lambda.multi_value_headers.enabled`), rather than sending one cookie and dropping the others in silence.

The size of a response is not checked: an ALB refuses a response JSON over 1 MB (6 MiB for the other sources, base64 included). Streaming responses and the WebSocket API of API Gateway are not covered. An operation with `parts` is answered with its final value, also to a request that accepts `text/event-stream`: the parts are not sent. A stream of events, such as that of `sse`, is a 501 `StreamNotSupported`.
