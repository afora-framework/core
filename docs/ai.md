# Language models

`@afora/ai` calls a language model from a use case. The application names its models (`fast`, `careful`) and a use case asks for one by that name. The whole package is experimental.

There is no adapter for a provider yet: you write one as a `ModelBackend`, which makes one request, and give it to `modelOf`. Everything on this page is done by `modelOf`, so it is the same for every backend.

## The service

`Model` is the service `"model"`. A use case declares it in `dependencies`, and the application gives a model in `services.model`.

<!-- docs:code context
import { Model, type ModelBackend, modelOf } from "@afora/ai";
import { applicationOf } from "@afora/core";
declare const backend: ModelBackend<{ readonly id: string }>;
-->
```ts
applicationOf({
	name: "desk",
	services: {
		model: () =>
			modelOf({ name: "mine", models: { fast: { id: "small-1" } }, backend }),
	},
});
```

`Model` takes any alias by type, and an alias that is not declared is refused by the call, with `UnknownModel`, not when the application is declared. To have the compiler refuse a misspelled one, declare the service with your aliases and use it in `dependencies` instead:

<!-- docs:code context
import type { ModelService } from "@afora/ai";
import { serviceOf } from "@afora/core";
-->
```ts
const Model = serviceOf<ModelService<"fast" | "careful">>("model");
```

`generate` gives `output` (the text, or the value of a blueprint), `text`, `model` (the id that answered), `usage`, `turns` and `messages`, those the call added.

## Output that passes a blueprint

With `output`, the answer is read as JSON and checked against the blueprint. An answer that fails is asked again with its issues, `limits.retries` times (1 by default, 0 to 5), and is then `ModelOutputInvalid`. Over HTTP it is a masked 500: its issues are about what the model wrote, not about the call.

## Operations as tools

`modelTools({ include })` is a sink of an output. `include` is required: it lists the operation ids the model may call. `toolsOf` gives the tools of one caller.

<!-- docs:code context
import { type ModelMessage, type ModelService, modelTools, toolsOf } from "@afora/ai";
import { type AnyCommand, outputOf, type Principal } from "@afora/core";
declare const Orders: AnyCommand;
declare const model: ModelService<"careful">;
declare const messages: ModelMessage[];
declare const principal: Principal;
-->
```ts
const built = outputOf({
	name: "Assistant",
	commands: [Orders],
	pipe: [modelTools({ include: ["Orders.find"] })],
}).build();

await model.generate({
	model: "careful",
	messages,
	tools: toolsOf(built, { principal }),
});
```

- `principal` is required, `null` for an anonymous caller. It and `context` come from your code, never from the model.
- A call of a tool validates its input, checks `access` and the limits of the use case, and masks its response, as over HTTP. A problem goes back to the model as an error result, and the loop goes on.
- Each operation gets, of the `context` given to `toolsOf`, only the keys it declares.
- A result is sent as a tool result, a list as the list, and is cut at 20,000 characters.
- Calls of one turn run one by one. A tool the model invents gets an error result.
- `limits.turns` (5 by default, 1 to 50) bounds the requests of a loop, retries included. Past it, `ModelTurnsReached`, and the tools of the last request are not run.
- `turns` bounds requests, not tools: one reply may ask for at most 32, and a reply with more is `ModelTransportFailed` with the code `too_many_tool_calls`, none of them run.
- An abort lets no other tool start. A tool that started is waited for, and is not undone.

## Streams

`stream` takes what `generate` takes, without `output`. Its parts are `{ type: "text", text }`, from every turn, and `{ type: "tool", name }` when a tool starts. `answer.text` is the text of the last turn: what the model wrote before a tool call is in the parts and in `answer.messages`. Leaving the iteration early aborts the call.

## Limits per call

`limits.maxTokens` bounds the output of one request (1024 by default). An answer cut there is `ModelAnswerCut`, and its tool calls are not run.

## Limits per caller

`limits` of `modelOf` counts over all the calls of a caller. It needs `scope`, the scope of the service, which says who calls.

<!-- docs:code context
import { type ModelBackend, modelOf } from "@afora/ai";
import type { ServiceScope } from "@afora/core";
declare const backend: ModelBackend<{ readonly id: string }>;
-->
```ts
const model = (scope: ServiceScope) =>
	modelOf({
		name: "mine",
		models: { fast: { id: "small-1" } },
		backend,
		scope,
		limits: {
			calls: { max: 100, per: ["subject", "context.team"], window: { days: 1 } },
			tokens: { max: 200_000, per: "context.team", window: { days: 1 } },
		},
	});
```

- `per` is `"subject"`, `"context.<key>"` or a list of them, counted together. `"subject"` alone is one count for a person in every tenant. A key of the context must be one your application sets: one the caller picks lets them pick the count.
- Without the value a limit counts by, the call is refused with `Forbidden`.
- Every request to the provider counts, retries and turns of tools included.
- Tokens are reserved before a request, its input estimated as one token for each character outside Latin-1 and a third for each other one, plus `maxTokens`, and settled with the usage of the reply. A reply with text or tool calls and 0 output tokens gives nothing back. A limit smaller than that reserve refuses every call. Input above the estimate passes a limit by the difference: of one request when calls run one after another, and of each one in flight when they run in parallel, since all reserve before any settles.
- A request that was sent and gave no reply, by a transport error or an abort, stays reserved until the window ends.
- Past a limit, `ModelLimitReached`, a 429 with `Retry-After`. The tools already run are not undone.
- The counts are in `memoryModelBudget()`, one per process, unless you give a `budget`. Several instances need a shared one, and none ships: implement `ModelBudget` over your store, with `reserve` atomic. Its keys are digests, and two applications that share a budget and a `name` share the counts.

## Traces and errors

In a traced application, a model given the `scope` of its service has one span per call, `ai.generate` or `ai.stream`, with `afora.model.provider`, `.alias`, `.id`, `.input_tokens`, `.output_tokens`, `.cost` when the provider gives it, `.end` and `.turns`. A call that fails ends its span with the name of the error beside provider and alias. It is a child of the span of the use case that asked for the service first. Without `scope` there is none. No span, log or error holds a prompt, an answer, the arguments or result of a tool, or a key.

The errors, of layer `Service`: `InvalidModelDeclaration`, `UnknownModel`, `InvalidModelSchema`, `ModelOutputInvalid`, `ModelRefused`, `ModelAnswerCut`, `ModelTurnsReached`, `ModelLimitReached`, `ModelTransportFailed` (a status and a code, never a body) and `ModelAborted`.

## In afora.json

A model is a service written by hand, `"services": { "model": { "import": "./model.ts#model" } }`, which a `service` step calls. A step cannot give a call an `output` blueprint: write that use case by hand, with the blueprint in its code, as in [the example](../packages/ai/README.md). `modelTools` is a stage of an output, `{ "sink": "modelTools", "options": { "include": ["Orders.find"] } }`, found in the `"afora"` field of the package.

## Testing

`fakeModel(script)`, from `@afora/ai/testing`, answers each request from a script and records them in `requests`. It is a backend of `modelOf`, so the loop and the limits are the real ones. `modelContract` runs the shared cases against an adapter.
