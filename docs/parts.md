# Answers in parts

A use case may answer while it runs: it yields parts and then returns its response. A client shows each part as it arrives, such as the words of a generated text or the steps of a long job. It is **experimental** and may change in any release.

<!-- docs:code file: answer.ts -->
```ts
import {
	blueprintOf,
	commandOf,
	contractOf,
	implementationOf,
	outputOf,
} from "@afora/core";
import { clientOf, handlerTransport } from "@afora/core/client";
import { hono } from "@afora/hono";

export const Answer = contractOf({
	name: "Answer",
	blueprint: blueprintOf((ctx) => ({ question: ctx.string })),
	parts: blueprintOf((ctx) => ({ text: ctx.string })),
	response: blueprintOf((ctx) => ({ words: ctx.integer })),
	route: { method: "post", path: "/answer" },
});

export class AnswerQuestion extends implementationOf(Answer) {
	override async *execute() {
		const words = this.input.question.split(" ");
		for (const text of words) {
			yield { text };
		}
		return { words: words.length };
	}
}

export const Chat = commandOf({
	name: "Chat",
	useCases: { answer: AnswerQuestion },
});

export const app = outputOf({
	name: "Api",
	commands: [Chat],
	pipe: [hono()],
}).build();

const api = clientOf({ Answer }, { transport: handlerTransport(app) });

export async function ask(question: string) {
	const call = api.Answer.parts({ question });
	const heard: string[] = [];
	for await (const { text } of call) heard.push(text);
	const { words } = await call.result;
	return { heard, words };
}
```

## Declare it

`parts` is an object blueprint: what each part must be. With it, `execute` may be `async *execute()`, which yields the input of that blueprint and returns what the `response` says. An ordinary `async execute()` stays valid, and yields nothing. Such a class extends `AbstractPartsUseCase`, which types its `execute`. `contractOf` takes `parts` too, and `implementationOf` keeps them.

Each part is checked against the blueprint before it leaves. One that does not fit is an `InvalidUseCasePart`: the generator is closed and nothing of that part is sent. A part leaves through the same masking as a response.

`parts` is refused with a reason when the use case also has `steps`, `idempotent`, `live` or a route that sets cookies, and in a command with `transaction: true`, directly or through a dependency: the transaction would be held open for the whole stream.

A use case called as a dependency of another has its parts checked and dropped, and gives its response. A use case run by itself, `new AnswerQuestion(input).execute()`, is typed as the generator it is written as, but resolves with the response.

## In process

`command.run` takes `onPart`, called with each part and awaited, and `signal`:

<!-- docs:code context
import { Chat } from "./answer";
declare const socket: WebSocket;
declare const signal: AbortSignal;
-->
```ts
await Chat.run("answer", { question: "one two" }, {
	onPart: (part) => socket.send(JSON.stringify(part)),
	signal,
});
```

The next part is not asked for until `onPart` is done. If it throws, the generator is closed and the call rejects.

## Stop a call

`this.signal` is the signal of the call, in the use case and in the dependencies it calls, and `scope.signal` in a [service](use-cases.md) made for it. It is always an `AbortSignal`; without one given, it never aborts. Hand it to what you await, such as `fetch`: nothing is cut by force. An aborted call rejects with `CallAborted`, between parts or before it starts. What the use case already did is not undone.

## Over HTTP

The Hono, Express, Fastify and Elysia sinks send the parts to a request whose `Accept` names `text/event-stream`, with a quality no lower than it gives `application/json`. Any other request gets the response alone, as JSON, and the parts are dropped. Both answers have `Vary: Accept`.

The stream is server-sent events:

| Event     | Data                                                  |
| --------- | ----------------------------------------------------- |
| `part`    | One part, as JSON.                                    |
| `result`  | The response, as JSON. Always the last event.         |
| `problem` | The problem of an error, as JSON. In place of result. |

Authentication, access, limits, the validation of the input and an error thrown before the first part answer with their usual status. Once the stream has started the status is 200, so an error after it is the `problem` event, and a status set with `withStatus` is checked but not sent. A comment is sent every 15 seconds while nothing else is. A client that leaves aborts the call. A proxy or a middleware that buffers or compresses the response holds the parts back.

On AWS Lambda, [`@afora/lambda`](../packages/lambda/README.md) gives the response alone.

## Over a WebSocket

With the [`websocket`](../packages/ws/README.md) stage, send `"parts": true` with an `id`. Each part arrives as `{ "id", "part" }`, then the answer as `{ "id", "value" }` or `{ "id", "problem" }`. `{ "cancel": id }` aborts that call, and closing the socket aborts them all.

## A client

The client of [`clientOf`](use-cases.md#calling-a-contract) has `api.Name.parts(input, { signal })` for a contract with `parts`. It is an async iterable of the typed parts, to iterate once, with `result`, the response. An error the server tells midway is raised as the same error a JSON answer raises, and a stream that ends before the result is a `ContractCallFailed`, never a normal end. Leaving the loop aborts the call. Nothing reconnects. A server that does not stream gives the result and no part, and a transport whose response has no readable body is told so.

The [OpenAPI document](openapi.md) lists `text/event-stream` beside the JSON answer, with the schema of a part in `x-afora-parts`.

## In afora.json

```json afora:partial
{
	"useCases": {
		"Answer": {
			"input": { "fields": { "question": "string" } },
			"parts": { "fields": { "text": "string" } },
			"response": { "fields": { "words": "integer" } },
			"route": { "method": "post", "path": "/answer" },
			"access": { "public": true },
			"implementation": { "import": "../answer#Answer" }
		}
	}
}
```

`parts` is the name of a blueprint or `{ "fields": {...} }`. It goes with a hand-written `execute`, not with `steps`: the generated `AnswerBase` is the class your `async *execute()` extends.

See [Known limits](limits.md#answers-in-parts).
