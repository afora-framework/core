# Messages from another system

Another system writes to a queue, and each message has to run something here: an order to take in, a payment that settled. The `messages` sink is the output that does it. It reads one queue, maps the message to the input of one operation, and runs it, as an HTTP sink does with a request.

It is experimental: import from `@afora/core/experimental`, whose exports may change in any release (see [API tiers](api-tiers.md)). For work this application gives itself, use [jobs](jobs.md).

## Declaring one

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { memoryQueue, messages } from "@afora/core/experimental";

class ReceiveOrder extends useCaseOf({
	name: "ReceiveOrder",
	blueprint: blueprintOf((ctx) => ({
		orderId: ctx.string,
		total: ctx.integer,
	})),
	response: blueprintOf(() => ({})),
	access: { scopes: ["orders:write"] },
}) {
	async execute() {
		console.log(`order ${this.input.orderId}`);
		return {};
	}
}

const Orders = commandOf({
	name: "Orders",
	useCases: { receive: ReceiveOrder },
});

export const App = applicationOf({
	name: "shop",
	useCases: { ReceiveOrder },
	commands: { Orders },
	// In production, sqsQueue({ url }) of @afora/sqs.
	queues: { orders: { concurrency: 10, backend: memoryQueue() } },
	outputs: {
		Incoming: outputOf({
			name: "Incoming",
			commands: [Orders],
			pipe: [
				messages({
					queue: "orders",
					operation: "Orders.receive",
					input: {
						orderId: "$message.order.id",
						total: "$message.order.total",
					},
					principal: { subject: "orders-queue", scopes: ["orders:write"] },
				}),
			],
		}),
	},
});
```

| Option | What it is |
| --- | --- |
| `queue` | A queue of `queues` with a [`backend`](jobs.md#a-queue-outside-the-database). No job waits in it, and no other output reads it. |
| `operation` | The operation each message runs, `"<Command>.<operation>"`. |
| `input` | The input, by key: `"$message.<path>"` is what the message has there (`$message.items.0.id` in a list), and anything else is a constant. `{ literal: "$5" }` is a text that starts with `$`. A path the message does not have leaves its key out. Without `input`, the message is the input. |
| `context` | The context of the operation, in the same way, when its command declares one. |
| `principal` | Who the messages run as: `{ subject, scopes?, tenants?, emailVerified?, claims? }`. |

What cannot work is refused when the application is declared: an operation or a queue that is not there, a key the operation does not take or requires and is not given, a constant of the wrong type, in `input` and in `context`, and a principal that its [`access`](auth.md) would refuse for every message. A constant for a [sensitive](records.md) key is refused too, at any depth, since `app.describe()` would show it. In an `afora.json`, the same is [a sink of the pipe](afora-json.md#messages-from-another-system).

An application that only receives needs no `delivery`: nothing is stored.

### When copying fields is not enough

A function makes the input, in place of `input`:

<!-- docs:code continue -->
```ts
messages(
	{ queue: "orders", operation: "Orders.receive" },
	{
		input: (message: { ref: string; cents: string }) => ({
			orderId: message.ref.toUpperCase(),
			total: Number(message.cents),
		}),
	},
);
```

It only converts. What it gives is checked as any input, and when it throws the message is not valid.

## Running

`app.queues` receives the messages, with the [same methods](jobs.md#running-its-jobs) that run the jobs of a queue:

<!-- docs:code continue -->
```ts
await App.start();
App.queues.start();
```

On AWS Lambda, [`lambdaQueueHandler`](recipes/lambda.md#messages-of-a-queue) of `@afora/lambda/queue` takes the batch, and answers with the messages that failed. It answers before the invocation ends, with those that still run among them.

## What a message is trusted for

Nothing. Whoever may write to the queue wrote it.

- **It is checked first.** The body is JSON no larger than the queue takes, and a key named `__proto__` refuses it. The blueprint of the operation checks the input before anything runs.
- **It does not say who it is from.** An operation with an [`access`](auth.md) is refused by `applicationOf` until `principal` says who its messages run as, with the scopes it asks for. It is always the same one, and never read from the message.
- **A `context` taken from the message is chosen by its writer.** With `shopId: "$message.shop"`, whoever may write to the queue may write for any shop. Give a constant, or a queue to each, where that is not meant.

## Failing

| What happened | What becomes of the message |
| --- | --- |
| It is not valid: not JSON, or an input or a context the operation refuses. | It goes to the dead messages at once. No attempt could run it. |
| Anything else: the operation threw, or refused the call. | It stays in the queue, which gives it again, and moves it to the dead ones after the attempts it allows. |

The line of an invalid message says which keys of the input were wrong and how, `orderId (required)`, and never a value, nor the name of a key the blueprint does not have. The `queue-failed` line of one that failed has the names of the errors, not their text. The `use-case-failed` line keeps the text of what the use case threw, as for any call, and so does `queue-rejected` when the operation itself throws `DeliveryRejected`: do not quote the input in an exception. A queue without dead messages keeps an invalid one, and gives it again until it expires: configure them.

An operation with [`limits`](auth.md#limiting-calls) refuses the calls over them, and each refusal spends an attempt of the message: a burst sends valid messages to the dead ones. All of them run as one `principal`, so a limit per `subject` is one count for the whole queue. To slow a queue down, set its `concurrency`.

## At least once

A message may be delivered twice, also after it ran. It is removed only after the operation ends, its commit included, so a process that stops in between runs it again. On Lambda, so does one that still ran when the batch was answered: it may finish all the same.

- [`CurrentDelivery`](deliveries.md) gives the use case the `id` of the message, the same each time, and the `attempt`.
- An [idempotent](idempotency.md) operation gets a key made of the queue and that id (a digest, `message:<hex>`), so a message that comes again gets the answer of the first and changes nothing, for as long as the answers are kept.
- Any other operation runs again: make it harmless to repeat.

The id is the queue's. A system that sends the same order twice makes two messages with two ids: use a key of the business, such as the number of the order, to tell them.

## Testing

`build()` gives what handles a message, without a queue:

<!-- docs:code continue -->
```ts
import { testApplicationOf } from "@afora/core/testing";

const test = await testApplicationOf(App);
const incoming = test.outputs.Incoming.build();
await incoming.handle({
	id: "m1",
	body: JSON.stringify({ order: { id: "42", total: 10 } }),
});
```

`handle` rejects with `DeliveryRejected` for a message that is not valid, and with what the operation throws otherwise. It also serves a broker that has no backend here: give it the `id` that broker keeps for the message, since one that is empty is refused.

More: [Jobs](jobs.md), [Outputs](outputs.md), [Access](auth.md), [Running on AWS Lambda](recipes/lambda.md).
