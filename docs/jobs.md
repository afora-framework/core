# Jobs

A job is a use case, or an operation of a command, that runs later and outside the request that asked for it: a receipt by email, a report, a call to a slow API. It is stored in your database and run by the engine of the [deliveries](deliveries.md), or waits in [a queue such as SQS](#a-queue-outside-the-database), so it survives a crash, is tried again when it fails, and is kept as dead, for you to retry or discard, when it keeps failing.

It is experimental: import from `@afora/core/experimental`, whose exports may change in any release (see [API tiers](api-tiers.md)).

## Declaring one

Nothing changes in the use case. `jobs` names it, and `queues` says how many run at once:

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	inMemoryProvider,
	useCaseOf,
} from "@afora/core";
import {
	CurrentDelivery,
	deliveriesOf,
	Delivery,
	jobOf,
} from "@afora/core/experimental";

const Order = blueprintOf((ctx) => ({ orderId: ctx.string }));
const Done = blueprintOf((ctx) => ({ ok: ctx.boolean }));

export class SendReceipt extends useCaseOf({
	name: "SendReceipt",
	blueprint: Order,
	response: Done,
	dependencies: { delivery: CurrentDelivery },
}) {
	async execute({ delivery } = this.dependencies) {
		console.log(`receipt of ${this.input.orderId}`, delivery?.id);
		return { ok: true };
	}
}

export class PlaceOrder extends useCaseOf({
	name: "PlaceOrder",
	blueprint: Order,
	response: Done,
	dependencies: { receipts: jobOf("sendReceipt", SendReceipt) },
}) {
	async execute({ receipts } = this.dependencies) {
		const { orderId } = this.input;
		await receipts.enqueue({ orderId }, { key: orderId });
		return { ok: true };
	}
}

const Deliveries = deliveriesOf();

export const App = applicationOf({
	name: "shop",
	provider: inMemoryProvider(),
	entities: { Delivery },
	repositories: { Deliveries },
	useCases: { SendReceipt },
	commands: {
		Orders: commandOf({
			name: "Orders",
			useCases: { place: PlaceOrder },
			transaction: true,
		}),
	},
	delivery: { repository: Deliveries },
	queues: { emails: { concurrency: 5 } },
	jobs: {
		sendReceipt: {
			run: SendReceipt,
			queue: "emails",
			maxAttempts: 5,
			lease: { minutes: 2 },
			backoff: { first: { seconds: 30 }, factor: 2, max: { hours: 1 } },
		},
	},
});
```

In an `afora.json`, the same is [`jobs` and `queues`](afora-json.md#jobs-and-queues).

`delivery` says [where jobs are stored](deliveries.md#where-they-are-stored), and is required. The keys of a job:

| Key           | What it is                                                                                        | Default                                                      |
| ------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `run`         | A registered use case, or an operation of a registered command, as `"<Command>.<operation>"`.     | Required                                                     |
| `queue`       | The queue it waits in.                                                                            | `"default"`                                                  |
| `maxAttempts` | How many times it is tried before it is dead.                                                     | `10`                                                         |
| `lease`       | How long one attempt may take.                                                                    | `{ minutes: 5 }`                                             |
| `backoff`     | The wait after a failure: `first`, then `factor` times the one before it, up to `max`.            | `{ first: { seconds: 10 }, factor: 2, max: { hours: 1 } }`   |
| `context`     | The context of what it runs, fixed or [taken from the input](#who-it-runs-as).                    | None                                                         |

`lease` and the durations of `backoff` are 100 years at most.

Prefer an operation in `run` when the job writes or raises events: it runs with the `transaction` and the `events` of its command. A use case given alone has neither, and nothing handles the events it raises.

## Enqueuing

`enqueue(input, options?)` stores the job and gives `{ id, stored }`. The input is typed by the use case, and checked by its blueprint there and then: one that does not fit throws `InvalidUseCaseInput` with its issues, and nothing is stored.

| Option  | What it does                                                                                              |
| ------- | --------------------------------------------------------------------------------------------------------- |
| `delay` | Waits before it may run: `{ minutes: 5 }`.                                                                |
| `at`    | Runs from a date on: a `Date`, or ISO 8601 text with its offset. Not with `delay`. A past date means now, and a day that does not exist is refused. |
| `key`   | Stores it once: while a job of the same name and key is stored, `enqueue` gives that one, `stored: false`. |

On MySQL and MariaDB, two enqueues of one `key` at once can deadlock in the database. Outside a command with `transaction: true` the `enqueue` is made again by itself; inside one, the command ends in `RepositoryDeadlock` with nothing stored, and is run again: give the `call` a `retry` that names it.

There are three places to call it from:

- **A use case**, through the dependency `jobOf("sendReceipt", SendReceipt)`, as above. The use case says what the job runs, which types its input, and `applicationOf` refuses a name that is not in `jobs` or that runs another use case. A test replaces it as any dependency: `execute({ receipts: { enqueue } })`.
- **A step**, `{ enqueue: "sendReceipt", input: { orderId: "$input.orderId" }, key: "$input.orderId" }` (see [Steps](use-cases.md#steps)).
- **Code outside a use case**, such as a script: `app.jobs.sendReceipt.enqueue({ orderId })`.

In a command with `transaction: true`, the first two store the job in the transaction of the call: a call that rolls back leaves no job, and one that commits leaves it. `Deliveries` then needs the provider of the other repositories of the command. Without a transaction, as always with a provider that has none (`@afora/dynamodb`), the job is stored on its own: it may stay when what follows in the call fails.

`app.jobs` is never part of a transaction. Do not call it inside one: use `jobOf`. With a provider that runs one transaction at a time, as `inMemoryProvider` does, neither the call nor the transaction would end.

The input is stored as JSON, in clear, so a job whose use case takes a sensitive key, at any depth, is refused when the application is declared. A standard use case takes those the entity declares, and `login`, `changePassword`, `refresh` and `logout` take a password or a token. An input that has keys of its own, as the `limit` of `list` or the `email` and `role` of `teamInvite`, is not refused for a key the entity calls the same. Enqueue the id of what holds the value. The job of `emailLinkSend` is the exception: its input keeps the email it sends to, also when the entity declares `email` sensitive.

## Running

A stored job runs when the application works its deliveries: `app.deliveries.start()` in a process that stays up, `app.deliveries.drain()` in a cron or a function. See [Running them](deliveries.md#running-them). A [schedule](schedules.md) enqueues a job by itself, every so often or by a cron expression.

<!-- docs:code continue -->
```ts
await App.commands.Orders.run("place", { orderId: "42" });
await App.deliveries.drain(); // runs SendReceipt
```

A job runs **at least once**: a process may stop between the effect and the mark that it was done. `CurrentDelivery` tells a use case which delivery it runs for, as `{ id, attempt }`, with the same `id` on every attempt; it is `undefined` when the use case was called in another way. Hand the `id` to the service you call as its idempotency key. A step reads `$delivery.id` and `$delivery.attempt`.

Keep the worst case of a job under its `lease`, which is not renewed: past it, another process may run the job too.

The input is checked again when the job runs, since the code may have changed since it was stored. One that no longer fits makes the job dead at the first attempt.

### Who it runs as

Nobody. A job has no user: the `access` of the operation is not checked, and the context of the call that enqueued it is not kept. `context` gives what the use case needs, and a required context key that is not there is refused when the application is declared, also one the use case requires and its command does not hand it: a command gives its use case only the keys both declare. A sensitive context key cannot be given: `app.describe()` shows `context`.

What depends on the call, such as a tenant, is taken from the input: `"$input.<key>"` in `context` is the value of that key, once parsed. The key has to be a required one of the input of `run`. A text that starts with `$` is written `{ literal: "$5" }`.

<!-- docs:code skip: the jobs of an application, shown alone -->
```ts
jobs: {
	closeMonth: {
		run: "Billing.close",
		context: { actor: "system", projectId: "$input.projectId" },
	},
},
```

A [scoped repository](repositories.md#tenants) then reads and writes in the project of each job. A value the context refuses throws `InvalidUseCaseContext` at `enqueue`.

**Whoever enqueues the job chooses the tenant,** and nothing checks it again when the job runs. Take it from a checked context, as `receipts.enqueue({ projectId: this.context.projectId })` does, or `"$context.projectId"` in a step, and never from what a user sent.

## Failing

After `maxAttempts` the job is dead: an application with a [`log`](logging.md) logs it as an error (without one nothing is written), and it stays stored, with its last error. `app.deliveries.retry(id)` runs it again, with all its attempts, and `app.deliveries.discard(id)` lets it go. A job that can never succeed throws `DeliveryRejected`, and is dead at once. See [Failing](deliveries.md#failing).

A key is taken for as long as its job is stored: `retention` days after it is done, and until `discard` when it is dead. Keys are global to the application: with [tenants](repositories.md#tenants), make the tenant a part of them.

## Queues

Each queue runs up to `concurrency` jobs at once **in each process**, 5 unless it says otherwise, and a full queue does not hold the others. `default` and `events` (the one of [`outboxEvents`](recipes/outbox.md)) always exist; a job that names any other queue has to find it declared.

`app.deliveries.start({ queues: ["emails"] })` works only some, to keep slow jobs in a process of their own.

`queues` is the one place where a queue is declared. [Renaming a queue](deliveries.md#order-and-concurrency) needs the old name for a while.

## A queue outside the database

Experimental. A queue waits in the database of `delivery` unless it has a `backend`, chosen queue by queue. `@afora/sqs` has the one of Amazon SQS:

<!-- docs:code skip: the queues and the jobs of an application, shown alone -->
```ts
import { sqsQueue } from "@afora/sqs";

queues: {
	reports: { concurrency: 5 }, // the database
	emails: {
		concurrency: 20,
		backend: sqsQueue({
			url: "https://sqs.us-east-1.amazonaws.com/123456789012/emails",
		}),
	},
},
jobs: { sendReceipt: { run: SendReceipt, queue: "emails" } },
```

The use case, its input and every `enqueue` stay as they are. What changes is who holds the job:

| | The database | A backend |
| --- | --- | --- |
| Without a transaction, `enqueue` | Stores the job. | Sends it at once, and [rejects](#when-a-send-fails) when it got no answer. |
| In a transaction, `enqueue` | Stores it with what the call writes. | The same. `app.deliveries` sends it after the commit. |
| What runs it | `app.deliveries` | `app.queues` |
| Attempts and the wait between them | `maxAttempts` and `backoff` of the job | The settings of the queue |
| A long job | Must end within its `lease`. | Its message is held for longer while it runs. |
| Dead jobs | `app.deliveries.retry(id)` and `discard(id)` | The dead messages of the queue, and in the database those it [could not send](#when-a-send-fails) |

`delivery` is still required: it keeps the job of a call until its commit. A call that rolls back sends nothing, and one that commits sends its job also when the process stops right after, since another process finds it stored. A [schedule](schedules.md) stores its jobs first too.

The `id` that `enqueue` gives travels in the message, and `CurrentDelivery` gives it on every attempt. A job still runs **at least once**: a message may be sent or received twice.

**Each queue of each application needs a queue of its own.** Two of one application with the same `backend` are refused. Two applications cannot see each other: each would receive the jobs of the other, leave them, and spend their attempts until they are dead.

### When a send fails

- **Without a transaction,** an `enqueue` that rejects may have sent the job: the queue took it, and the answer was lost. Asking again sends another, with another `id`. Where that matters, give the input an id of your own and check it in the use case, or enqueue in a transaction.
- **In a transaction,** the job is stored, and `app.deliveries` tries to send it ten times, over close to two hours. After that it is dead in the database, not in the queue: `app.deliveries.retry(id)` tries again. When a process stops while it sends one, another sends it once its lease of five minutes ends.

### Running its jobs

Work both, in the same process or in two:

<!-- docs:code skip: the start of a worker, shown alone -->
```ts
await App.start();
App.deliveries.start(); // sends what was stored, and runs the jobs of the database
App.queues.start(); // runs the jobs of the queues with a backend
```

| Method | What it does |
| --- | --- |
| `app.queues.start({ queues? })` | Receives messages in the background, never more than `concurrency` has room for. |
| `app.queues.drain({ queues?, until? })` | Runs what is there now, and gives `{ done, failed, rejected }`. |
| `app.queues.deliver(event, { until? })` | Runs the messages of an event a platform calls a function with, and gives the ids of those that `failed`. After `until` it starts none, and answers with those that still run among the failed: they may finish, and run again. |
| `app.queues.stop({ grace? })` | Receives nothing more, gives back what it had not started, and waits up to 25 seconds for what runs. `app.stop()` does it too. |

While a job runs its message is held again and again, halfway through each hold, and sooner after a try that failed. If the hold is lost all the same, the queue gives the message again: this process does not run it twice at once, and another one may.

Nothing ends a job that never settles. It keeps its place in `concurrency`, and the log says `queue-overdue` once, after ten holds. Give what it waits for a timeout, such as `AbortSignal.timeout`. SQS holds a message for 12 hours at most, so a job that takes longer runs again.

A job that fails is left, and comes back when its hold ends; the queue counts how often. After a `stop` that gave up waiting, it is no longer held.

### What a message is trusted for

Nothing. Anyone who may write to the queue wrote it, so its input is checked by the blueprint of the job as any other. A message that is no job, or whose input does not fit, goes to the dead messages at once; where the queue has none it stays, and is never removed without being kept. One for a job that this queue does not have, as while two versions run, goes back. The log names the queue and the message, and which keys of the input were wrong: never its body, nor any other text from it.

A job in a message says nothing of who asked for it. [Whoever enqueues the job chooses the tenant](#who-it-runs-as), and so does whoever may write to the queue.

### What it cannot do

A backend declares what it can do, and the rest is refused, not ignored:

- `maxAttempts`, `lease` and `backoff` on a job of its queue, when the application is declared.
- A `key` where it has no unique keys, and a `delay` or an `at` beyond its longest delay: when the application is declared for what a step says, and with `InvalidDeliveryRequest` at `enqueue` otherwise, in a transaction or not.
- An input that makes a message larger than it takes, with `InvalidDeliveryRequest` at `enqueue`: store it, and give the job its id.
- Events. A [subscription](subscriptions.md) or an [`outboxEvents`](recipes/outbox.md) that names the queue is refused, and `events` takes no backend.

### Changing the backend of a queue

- **From the database to a backend:** the jobs still stored are sent to it by `app.deliveries`.
- **From a backend to the database:** no process receives what is still in the queue. Empty it first.

### A backend of your own

`queueBackendOf` makes one from functions that `send`, `receive`, `extend`, `release`, `reject` and say that a message is `done`; it carries text and knows nothing of jobs. `queueContract` checks it, with the same cases the database and `sqsQueue` pass (the latter on ElasticMQ, a local server that speaks the protocol of SQS):

<!-- docs:code skip: the test of a backend that does not exist -->
```ts
import { describe, expect, it } from "bun:test";
import { queueContract } from "@afora/core/experimental";

queueContract({ describe, it, expect }, { backend: () => myQueue(freshQueue()) });
```

A package lists its function in the `queues` of its [`"afora"` field](cli.md#catalogs), so that an `afora.json` can name it.

## Several applications

`extends` inherits jobs and queues. An inherited job keeps its queue, also when the application has a `delivery` of its own. Two jobs with one name throw `ApplicationConflict`, and a queue of the application wins over an inherited one, its `backend` included. A job keeps its `run`, so replacing what it depends on with `app.with` reaches it too.

## Testing

`testApplicationOf` gives the application a store of its own, and `manualClock` moves the time a delay or a retry waits for:

<!-- docs:code continue -->
```ts
import { manualClock, testApplicationOf } from "@afora/core/testing";

const clock = manualClock("2027-01-01T09:00:00Z");
const test = await testApplicationOf(App, { runtime: { clock } });

await test.jobs.sendReceipt.enqueue(
	{ orderId: "42" },
	{ delay: { minutes: 5 } },
);
await test.deliveries.drain(); // { done: 0, ... }
clock.advance({ minutes: 5 });
await test.deliveries.drain(); // { done: 1, ... }
```

A test application never reaches the `backend` of a queue. It has a queue in memory in its place, with the same limits: run its jobs with `test.queues.drain()`, after `test.deliveries.drain()` for those of a transaction. `memoryQueue()` is that queue, and shows what is `waiting` and `dead`.

More: [Messages from another system](queue-messages.md), [Schedules](schedules.md), [Deliveries](deliveries.md), [Use cases](use-cases.md), [Commands](commands.md), [Applications](applications.md).
