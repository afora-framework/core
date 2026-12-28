# Threads and messages

For an application with a chat of its own: threads and messages are your entities, each thread belongs to its owner, and a new message is answered by a model that reads the history. `ChatFormulas`, from `@afora/ai/chat`, has two formulas: `conversation`, on the entity of your threads, and `message`, on an entity with the key `thread` of that one. It is experimental, and was not tested against a model of a provider.

```ts
import { ChatFormulas } from "@afora/ai/chat";
import { blueprintOf, entityOf } from "@afora/core";

const { conversation, message } = ChatFormulas.context;

class Thread extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Thread", formulas: [conversation] },
) {}

class Message extends entityOf(
	blueprintOf(() => ({ thread: Thread })),
	{ name: "Message", formulas: [message({ model: "fast" })] },
) {}
```

The repository of the messages takes `relations: [Threads]`. Serve it with `resourceOf(Messages, { path: "/threads", actions: [] })`: the use cases are `threadCreate`, `threadList`, `threadGet`, `threadRename`, `threadDelete`, `threadMessages` and `messageSend` (`POST /threads/{threadId}/messages`).

## Who may reach a thread

A thread is its owner's: every use case reads and writes it by its id, the `userId` of the context and, with `scope`, the tenant. The thread of another user, of another tenant and one that does not exist are the same 404.

Neither the repository of the threads nor that of the messages may delete softly, and the declaration is refused: a deleted message would keep its place in the thread, and a deleted thread would be restored without its messages.

## Threads and pages

`threadList` and `threadMessages` answer `{ items, limit, next }`, the newest first: `limit` is from 1 to 100, 20 by default, and `after` takes the `next` of the page before. The repositories declare `findCursor`. `threadDelete` removes the messages and then the thread; while a message is answered it is a 409, and one that fails can be repeated.

## Sending a message

`messageSend` takes `{ threadId, text }`, asks the limit of the model, stores the message, asks the model and answers in [parts](parts.md) `{ text }` or `{ tool }`, then with the stored answer. It is not in a transaction, so a command with `transaction: true` refuses it. A thread answers one message at a time: another one is a `ThreadBusy`, a 409. The mark that holds a thread expires after two minutes unless renewed, so a process that dies frees it. A call that lost its mark that way, and still answers, stores its answer at the next free place of the thread.

## What is kept when an answer fails

A stored answer has at most 32,000 characters, as an input: a longer one is cut between characters and marked `incomplete`, though every part of it was sent.

When the model fails, the call is aborted, the client leaves or `onPart` throws, the text that arrived is stored as an `incomplete` message, which the history of the next call marks as cut. Nothing is stored when nothing arrived and no tool ran; when tools ran and no text arrived, the message has an empty text and their names.

The message of the caller is stored once the [limits of the model](ai.md) let it through, before the provider is asked: a `ModelLimitReached`, a 429, stores nothing. A `ModelService` you wrote yourself is not asked so: the message is stored when the first part arrives, or when the call fails with anything but `ModelLimitReached`.

### Sending again after a lost connection

A client that loses the answer does not know whether the message was stored. It may have been, with an `incomplete` answer after it. `messageSend` answers in parts, so it is not [`idempotent`](idempotency.md) and an `Idempotency-Key` does nothing: the same request sent twice stores the message twice. Before sending again, read `threadMessages`, the newest first, and send only when the message is not there. A retry made at once may be a `ThreadBusy`, while the first call still ends.

## Options

| Option | What it is |
| --- | --- |
| `model` | Required: an alias of the service `model`. |
| `system` | The instructions of the model. No answer, error, log, trace or `describe()` has them. |
| `history.last` | How many messages are sent, the new one counted: 20, from 1 to 200. |
| `history.maxCharacters` | How many characters they may have: 60,000. The oldest are dropped first, and the new message is always sent. |
| `history.summary` | Sends the `summary` of the thread first. Your own use case writes it: the formula only reads it. |
| `tools` | The ids of the operations the model may call, as `"Orders.find"`. |
| `maxTokens` | The output of one request: 1024. |
| `maxTurns` | The requests of a loop of tools: 5, from 1 to 50. |
| `limits` | `[{ max: 20, window: { hours: 1 } }]`: the messages a caller may send in a window, then a 429. Counted through an output only, as [the limits of a use case](use-cases.md). |

## Limits and callers

The limits are counted and the principal is known only for a call that comes through an output, such as HTTP: `command.run` in process is not limited, and its tools act for an anonymous caller.

## Tools

The model calls them as the caller of `messageSend`: with their principal and the context of the call, so that `access`, validation and masking are those of any call. An output with [`modelTools`](ai.md#operations-as-tools) says which operations there are, and the service `chatTools` gives them to the chat:

<!-- docs:code context
import { modelTools } from "@afora/ai";
import { anthropicModelService } from "@afora/ai/anthropic";
import { applicationOf, commandOf, outputOf } from "@afora/core";
declare const Orders: ReturnType<typeof commandOf>;
declare const Chat: ReturnType<typeof commandOf>;
const models = { fast: { id: "claude-haiku-5-5" } };
-->
```ts
import type { ModelTools } from "@afora/ai";
import { chatToolsOf } from "@afora/ai/chat";

const App = applicationOf({
	name: "shop",
	commands: { Chat, Orders },
	outputs: {
		Assistant: outputOf({
			name: "Assistant",
			commands: [Orders],
			pipe: [modelTools({ include: ["Orders.find"] })],
		}),
	},
	services: {
		model: anthropicModelService({ models }),
		// The return type breaks the circle of `App` naming itself.
		chatTools: chatToolsOf((): ModelTools => App.outputs.Assistant.build()),
	},
});
```

A tool the option does not list is not given to the model, whatever the output has; one it lists and the output lacks fails the call before anything is stored. A part `{ tool }` says which tool starts, and the answer keeps the names in `tools`, never the arguments or the results.

`App.outputs.Assistant` is read at the first call. The tools act on that application: a test that calls through a copy of `testApplicationOf` has tools that write to the original, so test tools on `App` itself.

## The standard operations

The entity of the threads has them for its owner only, none of which `without` can leave out, and their `create` and `update` take none of `owner`, `summary`, `lastMessageAt` and `busyUntil`; a thread made by `create` sorts as the oldest until a message is sent. `owner` and `busyUntil` are sensitive: where a standard answer has them, they are masked. The standard `delete` is not served, since it would leave the messages behind: remove a thread with `threadDelete`, and leave `delete` out of the `actions` of its resource. Those of the entity of the messages know nothing of the owner: serving them goes around it, and reaches the messages of every caller of the tenant. Serve its repository with `actions: []`. Their `update` leaves out the keys of the chat, and `create` cannot be served, since no input gives the place of a message.

**Other formulas.** The chat is closed to a formula it does not know. On the thread, the standard use cases that `publishable`, `archivable`, `taggable`, `searchable` and the rest of `@afora/core` give are for its owner too: another caller gets the same 404, and a search finds the caller's threads only. Any other use case a formula gives, and any job, subscription or view of one, is refused when the chat is declared, whether it is a formula of yours or of a package: it would reach a thread whoever it belongs to. A message takes no other formula that gives any of these. A use case of the chat can be left out of `message` with `without`, but not replaced. The check runs where the use cases of the chat are made, so a repository of threads served without the `resourceOf` of the messages is not checked.

## In afora.json

The formulas are `conversation` and `message`, and `system` is the variable of the environment that holds it: a literal is refused, and `afora env` lists the variable. The service `chatTools` is written by hand, as a file that exports `chatToolsOf(() => App.outputs.Assistant.build())`, and `Assistant` is an output with the stage `modelTools`. [`examples/chat`](../examples/chat/README.md) is the whole of it, tested with a fake model.

```json
{
	"services": {
		"model": { "import": "../model.ts#model" },
		"chatTools": { "import": "../tools.ts#chatTools" }
	},
	"entities": {
		"Thread": { "fields": {}, "formulas": ["conversation"] },
		"Message": {
			"fields": { "thread": "Thread" },
			"formulas": [
				{
					"use": "message",
					"model": "fast",
					"system": { "env": "CHAT_SYSTEM" },
					"tools": ["Desk.create"]
				}
			]
		}
	}
}
```

## Testing

A model is a service, so a test puts [`fakeModel`](ai.md#testing) in its place and needs no network.
