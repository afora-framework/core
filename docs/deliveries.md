# Deliveries

An event stored with [`outboxEvents`](recipes/outbox.md) is a row in your database until something hands it to its publisher. `app.deliveries` does that: it claims each stored delivery, runs it, tries again when it fails, and removes it some days after it was delivered. One that keeps failing stays stored until you decide what to do with it.

The events a [subscription](subscriptions.md) listens to are stored and run the same way, an operation of the application taking the place of the publisher, and so are [jobs](jobs.md): a use case that runs later. What this page says of a delivery holds for the three. [Schedules](schedules.md) enqueue jobs while these run.

For events, you need it only for those stored that way. When losing an event now and then is fine, [`publishEvents`](commands.md#event-policies) publishes right after the commit, with nothing to store or run.

It is experimental: import from `@afora/core/experimental`, whose exports may change in any release (see [API tiers](api-tiers.md)).

## Where they are stored

`Delivery` is an entity and `deliveriesOf()` its repository. Register both, and name the repository in `delivery`:

```ts
import { applicationOf, inMemoryProvider } from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";

const Deliveries = deliveriesOf();

export const App = applicationOf({
	name: "shop",
	entities: { Delivery },
	repositories: { Deliveries },
	provider: inMemoryProvider(), // any provider with versions
	delivery: { repository: Deliveries, retention: { days: 7 } },
});
```

The provider has to keep versions for the deliveries to run, and to have transactions for `outboxEvents` to store them: `inMemoryProvider` and `@afora/drizzle` have both, and `@afora/dynamodb` has no transactions.

`Deliveries` belongs to no tenant and cannot have a `scope`: it holds the events of all of them, and the `scope` of your other repositories ([Tenants](repositories.md#tenants)) does not limit a read of it. A use case that depends on it reads the payloads of every tenant, so keep it to the code that runs the application.

The table is created and migrated like that of any entity. The engine reads it through one index, `DeliveryIndexes` (`queue` and `status`, in the order of `dueAt`), and never by a scan. With `@afora/drizzle`, give the index to the table: `drizzleTableOf(Delivery, { dialect, indexes: DeliveryIndexes })`.

**Give each application a table of its own.** Two unrelated applications on one table claim the deliveries of each other, and a key, or the tick of a schedule, that one stored is taken for the other. If they must share it, give their jobs, schedules, subscriptions, publishers and keys distinct names; each then puts off by a minute, with a warning, what it claims of the other. Several processes of one application share its table, as they should.

## Running them

Storing a delivery does not run it, and `app.start()` does not either. One of two calls does:

| Call                     | For                                                          | What it does                                                                          |
| ------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `app.deliveries.start()` | A process that stays up.                                     | Reads each queue every second (`every`, in milliseconds) until it is stopped.         |
| `app.deliveries.drain()` | A cron, or a function of a platform that runs one at a time. | One pass: delivers what is due now, waits for it to end and says what it did.         |

<!-- docs:code continue -->
```ts
export async function tick() {
	const deadline = Date.now() + 20_000;
	const report = await App.deliveries.drain({ until: deadline });
	// { done, failed, dead, lost, removed, more }
	return report.more; // there may be more due
}
```

`until` (a `Date`, epoch milliseconds or a function) is when the pass stops claiming. What already runs is waited for, so leave it time to end before the limit of the platform, and give every call of a publisher a timeout: one that never settles holds the pass. `queues` limits both calls to some queues, one at least.

`more` is `true` when the pass ended by `until` or `stop`, or when it read deliveries that are due and could claim none, as happens while other processes take them or an index is behind. To drain in a loop, call again while `more` is `true`, and wait a second or more whenever a pass did nothing (`done`, `failed` and `dead` are all 0): calling again at once would read the same.

A delivery the store refuses to claim is logged with its id and left alone for 10 seconds, and the others go on. `drain` then rejects with the first failure of the store, once what was running ends; a worker logs it and goes on.

A stored row that cannot be read, such as one a newer version wrote, stays where it is: it is logged once in each process as `delivery-unreadable`, with its id when the provider could give it, and the rest of the queue goes on. `drain` does not reject for it, and it does not count for `more`. Once repaired it is delivered, though a process that knows it may take a minute to look again, or longer when there are many.

Do not call `drain` inside a transaction, such as the one of a command. With a provider that runs one transaction at a time, as `inMemoryProvider` does, the pass waits for the transaction and the transaction for the pass, and neither ends. afora cannot detect it.

Several processes may run at once, with no coordinator: each delivery is claimed by a write that only one of them wins.

A job of [a queue with a backend](jobs.md#a-queue-outside-the-database), such as SQS, is delivered once it is sent: `app.deliveries` hands it over, and `app.queues` runs it.

### Stopping

`await app.stop()` stops the worker first: it claims nothing more, waits up to 25 seconds for what runs, then closes the providers. `app.deliveries.stop({ grace })` does only the first part, with a wait of your own. What is still running after that is not cancelled; its delivery is claimed again when its lease ends. While the application stops, `app.deliveries.start()` and `drain()` throw `InvalidDeliveryRequest`: catch it where a shutdown can meet them, such as a cron that calls `drain()`. `app.start()` waits for the stop and then starts it again.

## At least once

A delivery runs **at least once**. A process can stop after the publisher got the event and before that was written down, so the same delivery can come again. The publisher gets `{ id, attempt }` as its third argument (declare it as `delivery?: PublishedDelivery`), and `id` is the same on every attempt: keep the ids you handled, or hand the id to a service that takes an idempotency key.

A claimed delivery is held for **5 minutes**, its lease, which is not renewed. If the process stops, another one claims the delivery once the lease ends. The process that runs a delivery does not claim it again, even after the lease: it logs `delivery-overdue` once, and marks the delivery when the handler ends. Another process can claim it, and then both run it at the same time, so keep the worst case of a handler under the lease, with a timeout on what it calls. On a platform that limits how long a function runs, that limit has to be under 5 minutes too.

## Failing

A delivery that fails waits 10 seconds, then 20, then 40, up to an hour between two attempts. A [job](jobs.md) may say otherwise. After 10 attempts it is dead: it is logged as an error, stays stored with its last error, and nothing removes it.

<!-- docs:code continue -->
```ts
export const again = (id: string) => App.deliveries.retry(id); // all its attempts, from now
export const giveUp = (id: string) => App.deliveries.discard(id); // the next pass removes it
```

Both take a dead delivery only. A publisher that knows an event can never be published throws `DeliveryRejected`, and the delivery is dead at the first attempt:

<!-- docs:code continue -->
```ts
import type { IEventPublisher } from "@afora/core";
import { DeliveryRejected } from "@afora/core/experimental";

export const broker: IEventPublisher = {
	async publish(topic) {
		if (topic.length > 255) {
			throw new DeliveryRejected({
				source: "broker",
				details: { reason: "the topic is too long" },
			});
		}
	},
};
```

A delivery to a publisher this process does not have, as happens while a new version rolls out, is put off for a minute with a warning. That spends none of its attempts.

`lastError` and the log hold the name and the message of the error, up to 1 KiB, and not the payload. Keep secrets out of the messages your publishers throw.

A publisher that sends to several places, such as [`webhookPublisher`](commands.md#webhooks), gets one delivery for each: the delivery of the event stores them, with the key `<id>:<hash>`, the SHA-256 in hex of the URL or the `id` of the endpoint, and is done. Each is then tried alone, so one that fails does not send again to the others. They have no order between them, and share the places of their queue: slow endpoints delay the others.

## Order and concurrency

The events of one call go to a publisher in the order they were raised: the next waits until the one before it is delivered or dead. The exception is a lease that ends while its handler still runs: two processes then run the same delivery, the first to end lets the next go, and the other may publish the earlier event again after it. Deliveries of different calls have no order between them.

When the store fails to let the next one go, or cannot read it, the one before it is marked all the same and is not published again. Later passes, in any process, try to let the next one go until they can; the one before it is not removed until then.

Each queue runs up to 5 deliveries at once **in each process**: three processes run up to 15. `queues: { events: { concurrency: 2 } }` sets another number for a queue. A queue whose places are all taken does not hold the others.

An application works the queues `default` and `events`, those its event policies and [subscriptions](subscriptions.md) name and those of its [`queues`](jobs.md#queues), the one place where a queue is declared:

```ts
import type { QueueSettings } from "@afora/core/experimental";

export const queues: Record<string, QueueSettings> = {
	events: { concurrency: 10 },
	mail: {}, // no policy names it any more, but it may still hold deliveries
};
```

Give it in `applicationOf({ queues })`. **To rename a queue**, declare the old name there before the policy changes, and keep it until `Deliveries.count({ where: { queue: "mail", status: "pending" } })` and the same count of `"held"` are 0. Deliveries in a queue that no policy names and nothing declares are not run, and nothing warns about them.

## Keys and retention

A delivery that is done is kept for `retention`, 7 days by default, one day at least and 100 years at most, then removed. A delivery stored with a `key` is stored once for as long as the row exists. A dead one exists until you `discard` it, so its key is held until then; that of a [tick](schedules.md#clocks) stays for the `retention` after it. The key of `info.deliveries.write` is global, one for the whole application: with [tenants](repositories.md#tenants), make the tenant a part of it (`` `${projectId}:${orderId}` ``).

## What is stored

Experimental. A delivery is a row, and it outlives the release that stored it. Its `payload` depends on its `kind`:

| `kind`         | `payload`                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------- |
| `job`          | the input of the job                                                                          |
| `publish`      | `{ topic, event }`; for each place of a [webhook publisher](commands.md#webhooks), `endpoint` and `occurredAt` too |
| `subscription` | `{ topic, event }`, the topic being `<Entity>.<event>`                                        |

An event whose entity, or payload, is nested too deep for the store keeps it as text, in `entity` or `payload` beside `event`.

The payload of a job is validated against the input of its use case when it runs, so **change that input as you would a stored entity:** add keys as optional, and do not rename or remove one, or change its type, while rows of the job are waiting.

The keys `Delivery` and `IdempotencyKey` are the names of afora's entities: name an entity of your own otherwise.

## What you can see

Each attempt writes one [log line](logging.md#what-afora-logs) and, with a `trace`, makes one [span](tracing.md#spans-and-attributes), which can link to [the call that stored it](tracing.md#across-a-queue). To count what is dead, read the repository: `Deliveries.count({ where: { queue: "events", status: "dead" } })`.

## A provider of your own

`deliveryContract` runs the engine over a provider: the race of two workers, the lease, the retries, the chains, the removal. Pass it your runner and a function that gives a fresh provider, as with [`providerContract`](repositories.md#testing-a-provider):

```ts
import { describe, expect, it } from "bun:test";
import { inMemoryProvider } from "@afora/core";
import { deliveryContract } from "@afora/core/experimental";

deliveryContract({ describe, it, expect }, () => inMemoryProvider());
```

More: [Subscriptions](subscriptions.md), [Jobs](jobs.md), [Events that survive a crash](recipes/outbox.md), [Commands](commands.md#event-policies), [Applications](applications.md), [Logging](logging.md).
