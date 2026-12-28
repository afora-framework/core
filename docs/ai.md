# Language models

`@afora/ai` calls a language model from a use case. The application names its models (`fast`, `careful`) and a use case asks for one by that name. The whole package is experimental.

Two adapters come with it, for [the models of Anthropic](#anthropic) and for [OpenRouter](#openrouter), which reaches the models of many providers. Both were tested against exchanges written from the documentation of each API, not against the services. For another provider you write a `ModelBackend`, which makes one request, and give it to `modelOf`. The loop of tools, the output and the limits are done by `modelOf`, so they are the same for every backend.

## The service

`Model` is the service `"model"`. A use case declares it in `dependencies`, and the application gives a model in `services.model`.

```ts
import { Model } from "@afora/ai";
import { fakeModel } from "@afora/ai/testing";
import { blueprintOf, useCaseOf } from "@afora/core";

class Triage extends useCaseOf({
	name: "Triage",
	blueprint: blueprintOf((ctx) => ({ ticket: ctx.string })),
	response: blueprintOf((ctx) => ({ urgent: ctx.boolean })),
	dependencies: { model: Model },
}) {
	override async execute() {
		const { output } = await this.dependencies.model.generate({
			model: "fast",
			messages: [{ role: "user", content: this.input.ticket }],
			output: blueprintOf((ctx) => ({ urgent: ctx.boolean })),
		});
		return output;
	}
}

export const answer = await Triage.run(
	{ ticket: "The site is down." },
	{ dependencies: { model: fakeModel([{ output: { urgent: true } }]) } },
);
```

That call gets its model from the test. In an application, the service gives one to every use case that declares it:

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

## Anthropic

`anthropicModel`, from `@afora/ai/anthropic`, is a model over the [Messages API](https://platform.claude.com/docs/en/api/messages), with `fetch` and no SDK. It was tested against exchanges written from the documentation of the API, not against the service itself.

<!-- docs:code context
import { anthropicModel } from "@afora/ai/anthropic";
-->
```ts
const model = anthropicModel({
	models: {
		fast: { id: "claude-haiku-5-5" },
		careful: { id: "claude-opus-5-6", maxTokens: 8000 },
	},
});
```

The key is `apiKey`, or `ANTHROPIC_API_KEY` of the environment. What leaves your application for Anthropic is the `system`, the messages, the names, descriptions and schemas of the tools and of the output, and the results of the tools. Keep what is private out of names and values of a schema: the API keeps compiled schemas apart from messages.

**Output tokens.** A call asks for 1024 by default (`limits.maxTokens`), and the thinking of a model counts in them: on a model that thinks by default, give a call more, or it can end in `ModelAnswerCut`. The `maxTokens` of an alias only lowers what a call asks for.

**Schemas.** The API takes a part of JSON Schema. The adapter closes every object, writes `oneOf` as `anyOf` and inlines references. It takes out what the API refuses or does not enforce (bounds of numbers, lengths of strings, `maxItems`, `uniqueItems`, `minItems` above 1, a format outside its list, a pattern with lookaround, a backreference, `\b` or a `{n,m}` above 100, and the other keywords that rule a value, such as `contains`, `if` and `contentMediaType`) and says it in the description of the field. The blueprint still checks all of it on the answer. These are `InvalidModelSchema`, naming the field, before any call: a recursive schema, keys that are not declared (`json`, a map), a tuple, an `enum` or `const` of objects or lists and `schema`. A tool with such a schema goes without `strict`.

**Limits of earlier models.** For an id that says a version up to 5.5, an output with more than 24 optional parameters or 16 with a union type is `InvalidModelSchema` before any call.

**Tools** are sent `strict` while their schema can be reduced. A tool that cannot, or that would pass the limits of the API (20 strict tools and the counts above up to 5.5, 256 later), goes without `strict`: its input is then checked by the tool only.

**Replies.** A refusal is `ModelRefused`, a cut answer `ModelAnswerCut`, an output the API could not hold to the schema `ModelOutputInvalid`; none is asked again. A stop reason the adapter does not know, and a stream that ends before its last event, are `ModelTransportFailed`. The tokens of input include those written to and read from the cache. The API gives no price, so there is no `cost`.

**Transport.** A 429, 500 or 529 is asked again, twice at most, after its `retry-after`, 30 seconds at most. `timeoutMs` (5 minutes by default) is the longest wait for an answer, then between its chunks. The `fetch` of Node and Bun gives up at about 5 minutes on its own, so a larger `timeoutMs` does not reach past it: for a longer answer use `stream`, whose chunks and pings keep it alive, or a `fetch` of your own that waits longer. A redirect is refused, and `url` must be `https`, or `http` on loopback. An answer of more than 10 MB (20 MB streamed) is refused.

It does not send `thinking`, effort, sampling parameters, cache breakpoints, images or documents, and has no tools of the server. Thinking blocks are kept in memory and sent back with the results of the tools of their turn only, by the same `anthropicModel`.

A run against the real service, which is paid, is made by hand: `bun packages/ai/scripts/anthropic-live.ts <model id>`, in a checkout.

## OpenRouter

`openRouterModel`, from `@afora/ai/openrouter`, is a model over the [chat completions API](https://openrouter.ai/docs/api_reference/overview) of OpenRouter, with `fetch` and no SDK. It was tested against exchanges written from the documentation of OpenRouter, not against the service itself.

<!-- docs:code context
import { openRouterModel } from "@afora/ai/openrouter";
-->
```ts
const model = openRouterModel({
	models: {
		fast: { id: "vendor/small", fallback: ["other-vendor/small"] },
		careful: { id: "vendor/large", maxTokens: 8000 },
	},
});
```

The ids are placeholders: take yours from the [list of models](https://openrouter.ai/models), and check them with [`afora models check`](cli.md#afora-models-check). The key is `apiKey`, or `OPENROUTER_API_KEY` of the environment.

**Which data leaves, and to whom.** The `system`, the messages, the names, descriptions and schemas of the tools and of the output, and the results of the tools go to OpenRouter, and from it to the provider it picks for the model, or for a fallback. Both see them. These options restrict which providers may get a request:

| Option | Sent as | Effect |
| --- | --- | --- |
| `dataCollection` | `provider.data_collection` | `"deny"` by default: only providers that do not collect what users send. `"allow"` also takes those that may store it or train on it. |
| `zdr` | `provider.zdr` | `true`: only endpoints with zero data retention. |
| `only` | `provider.only` | The only providers allowed. |
| `ignore` | `provider.ignore` | Providers left out. |

The API's own default is `"allow"`; the adapter's is stricter, and it costs providers: a model served only by providers that collect data has no endpoint left, and its call is `ModelTransportFailed`, while others have fewer endpoints to fall back to. `zdr`, `only` and `ignore` narrow them further. These options speak about the providers; what OpenRouter itself logs is set in the [privacy settings](https://openrouter.ai/settings/privacy) of your account.

**Fallbacks.** The `fallback` ids of an alias are sent after its `id`, in the `models` field, and OpenRouter tries them in order when the ones before fail. `answer.model` and the span say which model answered, and `usage.cost` is what OpenRouter says the request cost. With a provider key of your own registered in OpenRouter, that is what OpenRouter charged, not what the provider did.

**Output.** An `output` blueprint is sent as `response_format` with `json_schema` and `strict: true`, with `oneOf` written as `anyOf`. How it is enforced varies by provider, and a provider with a native strict mode can refuse a schema with optional fields or keys that are not declared, which is `ModelTransportFailed`. The blueprint checks every answer. A request with an output or tools also sends `provider.require_parameters: true`, which leaves out providers that do not take all its parameters. Tools are not sent `strict`: their input is checked by the tool.

**Replies.** A refusal and a filtered answer (`content_filter`) are `ModelRefused`, and a cut answer `ModelAnswerCut`; neither is asked again. Arguments of a tool that are not a JSON object are told to the model as an error result, and the tool does not run. The reasoning that comes with a call of a tool is kept in memory and sent back with its result, by the same `openRouterModel`.

**Transport.** A 429, 502 or 503 is asked again, twice at most, after its `Retry-After`; not when the server says `X-Should-Retry: false` or asks for more than 30 seconds. Nothing else is, and nothing is asked again once an answer started. An error can also arrive under status 200, in the body or in the middle of a stream: it is `ModelTransportFailed`, with the `error_type` of OpenRouter as its code. A stream that ends without a finish reason and `[DONE]` fails. `timeoutMs` (5 minutes by default), `url`, the refusal of redirects and the size limits are as in [Anthropic](#anthropic); `url` is the base before `/v1`.

It does not send sampling parameters, `reasoning`, plugins, server tools, images or documents, and takes no provider order or sort.

A run against the real service, which is paid, is made by hand: `bun packages/ai/scripts/openrouter-live.ts <model id>`, in a checkout.

## Traces and errors

In a traced application, a model given the `scope` of its service has one span per call, `ai.generate` or `ai.stream`, with `afora.model.provider`, `.alias`, `.id`, `.input_tokens`, `.output_tokens`, `.cost` when the provider gives it, `.end` and `.turns`. A call that fails ends its span with the name of the error beside provider and alias. It is a child of the span of the use case that asked for the service first. Without `scope` there is none. No span, log or error holds a prompt, an answer, the arguments or result of a tool, or a key.

The errors, of layer `Service`: `InvalidModelDeclaration`, `UnknownModel`, `InvalidModelSchema`, `ModelOutputInvalid`, `ModelRefused`, `ModelAnswerCut`, `ModelTurnsReached`, `ModelLimitReached`, `ModelTransportFailed` (a status and a code, never a body) and `ModelAborted`.

## In afora.json

A model of Anthropic is a service of the catalog of the package (`--services @afora/ai/anthropic`), which a `service` step calls. The key is never in the file: it is read from `ANTHROPIC_API_KEY`.

```json
{
	"services": {
		"model": {
			"use": "anthropicModel",
			"options": {
				"models": { "fast": { "id": "claude-haiku-5-5" } }
			}
		}
	}
}
```

Its options are `models`, `limits` and `timeoutMs`.

A model of OpenRouter is `openRouterModel` (`--services @afora/ai/openrouter`), with the key read from `OPENROUTER_API_KEY`:

```json
{
	"services": {
		"model": {
			"use": "openRouterModel",
			"options": {
				"models": {
					"fast": { "id": "vendor/small", "fallback": ["other-vendor/small"] }
				},
				"dataCollection": "deny"
			}
		}
	}
}
```

Its options are `models`, `dataCollection`, `zdr`, `only`, `ignore`, `limits` and `timeoutMs`.

Another model is a service written by hand, `"services": { "model": { "import": "./model.ts#model" } }`. A step cannot give a call an `output` blueprint: write that use case by hand, with the blueprint in its code, as in [the example](../packages/ai/README.md). `modelTools` is a stage of an output, `{ "sink": "modelTools", "options": { "include": ["Orders.find"] } }`, found in the `"afora"` field of the package.

## Threads and messages

`@afora/ai/chat` makes threads and messages of your entities, with a model that reads the history: see [Threads and messages](chat.md).

## Testing

`fakeModel(script)`, from `@afora/ai/testing`, answers each request from a script and records them in `requests`. It is a backend of `modelOf`, so the loop and the limits are the real ones. `modelContract` runs the shared cases against an adapter.
