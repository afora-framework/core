# Running on AWS Lambda

You want an afora application served by one Lambda function, behind API Gateway, a function URL or an Application Load Balancer, without writing the mapping between the event and a request yourself. [`@afora/lambda`](../../packages/lambda/README.md) does it for any `fetch`-style app; the HTTP output here is built with [`@afora/hono`](../../packages/hono/README.md). The package is experimental (see the end of the page).

```bash
bun add @afora/core @afora/hono @afora/lambda hono typebox
```

## The handler

<!-- docs:code file: app.ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	environmentOf,
	outputOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { lambdaOf } from "@afora/lambda";

export const Env = environmentOf(blueprintOf((ctx) => ({ STAGE: ctx.string })));
const Caller = serviceOf<{ readonly requestId: string | undefined }>("caller");

class Ping extends useCaseOf({
	name: "Ping",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ requestId: ctx.optional.string })),
	route: { method: "get", path: "/ping" },
	dependencies: { caller: Caller },
}) {
	override async execute() {
		return { requestId: this.dependencies.caller.requestId };
	}
}
const Api = commandOf({ name: "Api", useCases: { ping: Ping } });
const Http = outputOf({ name: "Http", commands: [Api], pipe: [hono({ requestId: true })] });

export const App = applicationOf({
	name: "app",
	environments: { Env },
	useCases: { Ping },
	commands: { Api },
	outputs: { Http },
	services: {
		caller: (scope) => ({ requestId: lambdaOf(scope.native)?.context.awsRequestId }),
	},
});
-->

`src/handler.ts`, with `App` the application of `./app` and `Http` its HTTP output:

```ts
import { lambdaHandler } from "@afora/lambda";
import { App } from "./app";

// Module scope: built once per execution environment, kept between invocations.
export const handler = lambdaHandler(App.outputs.Http.build(), { start: App });
```

The handler detects the source from the event: a REST API (payload 1.0), an HTTP API (payload 2.0), a function URL or an ALB target. One function can sit behind all four. Any other event throws `UnsupportedLambdaEvent`; a batch of SQS has [a handler of its own](#messages-of-a-queue).

`start: App` runs `App.start()` before the first request: the environments are validated and the providers made once per cold start, not on every invocation. If it fails (a variable is missing, the database does not answer), that invocation fails and the next one tries again. To start during the init phase instead, leave `start` out and `await App.start()` at the top of the module.

What the handler does with the event and the response, header by header, is in the [package README](../../packages/lambda/README.md#what-it-does). In short: the URL comes from the fields of the event, never from `X-Forwarded-*` headers; a base64 body is decoded to bytes, so uploads read with `ctx.fileOf` work, and invalid base64 is a 400; text responses go out as text and everything else as base64; `Set-Cookie` values stay separate.

## The invocation in a service

The app gets `{ event, context, source }` as the second argument of `fetch`. With Hono it is the `env` of the context, which a factory of services sees as `scope.native`. `lambdaOf` reads it, for the caller's identity an authorizer put in the event, or the id of the invocation:

<!-- docs:code continue -->
```ts
import { lambdaOf } from "@afora/lambda";
import type { ServiceScope } from "@afora/core";

const claimsOf = (scope: ServiceScope) => {
	const lambda = lambdaOf(scope.native); // undefined outside Lambda, in tests
	const authorizer = lambda?.event.requestContext.authorizer;
	return { requestId: lambda?.context.awsRequestId, authorizer };
};
```

The request id of the output (`requestId: true`, the `x-request-id` header) is the `awsRequestId` of the invocation unless the client sent one, so a response and its CloudWatch logs share an id. Give `lambdaHandler` the same `requestId` as the output when it names another header.

## Messages of a queue

`lambdaQueueHandler`, of the entry `@afora/lambda/queue`, runs a batch of Amazon SQS: the [jobs](../jobs.md#a-queue-outside-the-database) of a queue on `sqsQueue`, or the [messages of another system](../queue-messages.md). Give it a function of its own, beside the one that serves HTTP:

<!-- docs:code skip: the handler of an application with a queue on SQS, shown alone -->
```ts
import { lambdaQueueHandler } from "@afora/lambda/queue";

export const handler = lambdaQueueHandler(App);
```

It answers with the messages that failed, and SQS delivers only those again. **Turn on `ReportBatchItemFailures` in the event source mapping** (`FunctionResponseTypes`). Without it Lambda reads the answer as a success and deletes the ones that failed too.

It answers before the invocation ends. Near the end no message is started, and those left are given back with those that still run, so a slow one does not bring the whole batch again. A message that still runs may finish, and then runs once more: that is what [at least once](../queue-messages.md#at-least-once) means. Give the function time for its slowest message. Lambda holds the messages, so set the visibility timeout of the queue to at least six times the timeout of the function. An invalid message is sent to the dead-letter queue of the queue at once, which takes `sqs:GetQueueAttributes` and `sqs:DeleteMessage` on the queue and `sqs:SendMessage` on the dead one.

The jobs of a transaction are sent by `app.deliveries`, which a function has to run on a schedule: `App.deliveries.drain()`.

## Variables

Lambda puts the environment variables of the function in `process.env`, which `environmentOf` reads by default. `start` validates them all before the first request, so a missing one fails the first invocation with `InvalidEnvironment` in the logs rather than a call deep in a use case.

## Bundle and runtime

Bundle the handler into one ES module:

```bash
bun build src/handler.ts --target node --format esm --minify --sourcemap=linked --outdir dist --entry-naming "[name].mjs"
```

esbuild works as well (`--bundle --platform=node --format=esm`). The function's handler is then `handler.handler`, from `dist/handler.mjs`. Minifying renames classes: give each entity its `name` (`entityOf(blueprint, { name: "Note" })`), since a repository keys its storage by it ([Deploying](../runtime.md#deploying)).

Use the `nodejs24.x` runtime. `Password.hash` and `verify` use the native argon2 of `node:crypto` from Node 24.7 on ([Password hashing](../runtime.md#password-hashing)); on an older Node, `configure({ hasher })` is needed. Nothing else of afora depends on the version.

## A deploy template

[`examples/lambda-deploy`](../../examples/lambda-deploy/README.md) is a minimal SAM template that exposes one function through a REST API, an HTTP API, a function URL and an ALB, with the commands to deploy it, to send one request per source and to delete it. Three settings matter for any template of your own:

- **REST API:** binary media types `*/*`, so bodies reach the function as base64 and a base64 result goes out as bytes. Without it, an upload is read as text and breaks.
- **HTTP API:** the `$default` stage. With a named stage, the path of the event starts with the stage name.
- **REST API:** the path of the event has no stage. Called at `https://…/Prod/notes`, the app sees `https://…/notes`, so a link it builds from its own URL misses `/Prod`. A custom domain with a base path mapping avoids it.
- **ALB:** multi-value headers on the target group (`lambda.multi_value_headers.enabled`). Without them a result holds one value per header, so a response that sets several cookies is answered with a 500 problem naming that setting. An ALB also limits the request body and the response JSON to 1 MB each (6 MiB for the other sources): give the handler `maxBodyBytes: 1_000_000` behind an ALB, and keep responses under 1 MB, since the handler does not check their size. An ALB passes the `Host` the client sent: add a `host-header` condition to the listener rule if the app builds links from its URL. A function URL with `AuthType: NONE` is public: anyone with the URL can call it.

## Cold starts

A cold start loads the bundle, starts the application and handles the first request. The validators of afora are compiled the first time each blueprint validates, so the first request costs more than the next ones. Measured with the example's bundle (about 0.5 MB minified) on Node 22 on a laptop: about 23 ms to load the module, 19 ms for the first request (the start included) and under 1 ms for a warm one. A Lambda function with less CPU than a laptop takes longer: read the `Init Duration` of the `REPORT` line in CloudWatch. More memory gives a function more CPU, and a smaller bundle loads faster.

## Not covered

Streaming responses (one of `text/event-stream`, such as that of [`sse`](../real-time.md#7-without-a-websocket-server-sent-events), is answered with a 501 `StreamNotSupported` problem), the WebSocket API of API Gateway, and events that are neither an HTTP request nor an SQS batch (schedules, notifications), which a handler of their own serves.

`@afora/lambda` is experimental, in both entries. `lambdaHandler` becomes stable once it meets the [bar of the levels](../../VERSIONING.md#maturity) and this recipe has been deployed by a maintainer. `lambdaQueueHandler` becomes stable once it meets that bar, CI replays events recorded from a real SQS mapping and the queue section of this recipe has been deployed by a maintainer. [What it takes to be stable](../../packages/lambda/README.md#what-it-takes-to-be-stable) says what meets each condition today. The tests of the package replay events recorded from a real deploy of the template on the four sources; an ALB without multi-value headers was not recorded and is covered by synthetic events.

More: [Runtime](../runtime.md#deploying), [Applications](../applications.md) (`start()`), [Services](../use-cases.md#services), [Uploading a file to a storage](file-upload.md).
