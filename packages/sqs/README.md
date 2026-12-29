# @afora/sqs

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

Runs the jobs of an [`@afora/core`](../../README.md) application on Amazon SQS, in place of the database. A queue of the application takes `sqsQueue` as its `backend`; the use cases and what they enqueue stay as they are. It speaks to SQS over `fetch`, signed with SigV4, with no AWS SDK. Experimental. The guide is in [A queue outside the database](../../docs/jobs.md#a-queue-outside-the-database).

```bash
bun add @afora/core @afora/sqs
# or: npm install @afora/core @afora/sqs
```

`@afora/core` and `typebox` are peer dependencies. No module of the package imports a module of a given runtime, so it loads on Bun, Node >= 22 and Workers.

## Example

```ts
import {
	applicationOf,
	blueprintOf,
	inMemoryProvider,
	useCaseOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { sqsQueue } from "@afora/sqs";

class SendReceipt extends useCaseOf({
	name: "SendReceipt",
	blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
	response: blueprintOf(() => ({})),
}) {
	async execute() {
		console.log(`receipt of ${this.input.orderId}`);
		return {};
	}
}

const Deliveries = deliveriesOf();

export const App = applicationOf({
	name: "shop",
	provider: inMemoryProvider(),
	entities: { Delivery },
	repositories: { Deliveries },
	useCases: { SendReceipt },
	delivery: { repository: Deliveries },
	queues: {
		emails: {
			concurrency: 20,
			backend: sqsQueue({
				url: "https://sqs.us-east-1.amazonaws.com/123456789012/emails",
			}),
		},
	},
	jobs: { sendReceipt: { run: SendReceipt, queue: "emails" } },
});

/** What a worker runs. */
export async function work() {
	await App.start();
	App.deliveries.start(); // sends the jobs of transactions, after the commit
	App.queues.start(); // receives and runs them
}
```

In an `afora.json`: `"emails": { "backend": { "use": "sqs", "options": { "url": "https://..." } } }`.

Each queue of each application needs an SQS queue of its own: a consumer leaves the jobs it does not know, and that spends their receives. Two queues of one application with the same `url` are refused.

## Options

| Option | What it is |
| --- | --- |
| `url` | The URL of a standard queue. `https`, or `http` on loopback. |
| `region` | The region requests are signed for. Read from `url` when it is one of AWS. |
| `maxBytes` | The most bytes of a message, 262144 by default and 1048576 at most. Keep it within the `MaximumMessageSize` of the queue. |
| `credentials` | A function that gives `{ accessKeyId, secretAccessKey, sessionToken? }` for each request. |
| `fetch` | The `fetch` to call. |
| `insecure` | Accepts `http` on another host, in the clear: only for a test server on a network you control. |

## Credentials

Without `credentials`, they are read on first use from `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN`, as AWS Lambda sets them. A value in the declaration is refused, and none is in an error or a log. On a machine whose role gives credentials that rotate, such as EC2 or ECS, give a function: the package does not look the role up.

They need `sqs:SendMessage` to enqueue. To run jobs they need `sqs:ReceiveMessage`, `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility` and `sqs:GetQueueAttributes` on the queue, and `sqs:SendMessage` on its dead-letter queue.

## The queue

- **Give it a dead-letter queue.** SQS owns the attempts: a job that fails comes back after the visibility timeout, and moves there after the `maxReceiveCount` of the redrive policy. Without one, a message that no attempt can run stays until its retention ends.
- **The visibility timeout is the wait between attempts,** and how soon the job of a process that stopped runs elsewhere. A job may take longer: its message is held again while it runs. 30 seconds or more suits most queues.
- **A standard queue keeps no order and has no unique keys,** and holds a message back for 15 minutes at most. A job that asks for more is refused. FIFO queues are not supported.

The package is tested against ElasticMQ, a local server that speaks the protocol of SQS, not against AWS itself.
