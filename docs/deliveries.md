# Deliveries

An event stored with [`outboxEvents`](recipes/outbox.md) is a row in your database until something hands it to its publisher. `app.deliveries` does that: it claims each stored delivery, runs it, tries again when it fails, gives up when it cannot succeed and removes it once it is old.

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

`Deliveries` belongs to no tenant: it holds the events of all of them, and the `scope` of your other repositories ([Tenants](repositories.md#tenants)) does not limit a read of it. A use case that depends on it reads the payloads of every tenant, so keep it to the code that runs the application.

The table is created and migrated like that of any entity. The engine reads it through one index, `DeliveryIndexes` (`queue` and `status`, in the order of `dueAt`), and never by a scan. With `@afora/drizzle`, give the index to the table: `drizzleTableOf(Delivery, { dialect, indexes: DeliveryIndexes })`.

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
	return report.more; // it stopped before the end: there may be more
}
```

`until` (a `Date`, epoch milliseconds or a function) is when the pass stops claiming. What already runs is waited for, so leave it time to end before the limit of the platform. `queues` limits both calls to some queues. `drain` rejects when the store fails, once what was running ends; a worker logs the failure and goes on.

Several processes may run at once, with no coordinator: each delivery is claimed by a write that only one of them wins.

### Stopping

`await app.stop()` stops the worker first: it claims nothing more, waits up to 25 seconds for what runs, then closes the providers. `app.deliveries.stop({ grace })` does only the first part, with a wait of your own. What is still running after that is not cancelled; its delivery is claimed again when its lease ends.

## At least once

A delivery runs **at least once**. A process can stop after the publisher got the event and before that was written down, so the same delivery can come again. The publisher gets `{ id, attempt }` as its third argument (declare it as `delivery?: PublishedDelivery`), and `id` is the same on every attempt: keep the ids you handled, or hand the id to a service that takes an idempotency key.

A claimed delivery is held for **5 minutes**, its lease, which is not renewed. If the process stops, another one claims the delivery once the lease ends. A handler that takes longer than the lease runs twice at the same time, so keep its worst case under it, with a timeout on what it calls. On a platform that limits how long a function runs, that limit has to be under 5 minutes too.

## Failing

A delivery that fails waits 10 seconds, then 20, then 40, up to an hour between two attempts. After 10 attempts it is dead: it is logged as an error, stays stored with its last error, and nothing removes it.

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

A delivery to a publisher this process does not have, as happens while a new version rolls out, is put off with a warning and never dies for it.

`lastError` and the log hold the name and the message of the error, up to 1 KiB, and not the payload. Keep secrets out of the messages your publishers throw.

## Order and concurrency

The events of one call go to a publisher in the order they were raised: the next waits until the one before it is delivered or dead. Deliveries of different calls have no order between them.

Each queue runs up to 5 deliveries at once **in each process**: three processes run up to 15. `delivery: { repository, queues: { events: { concurrency: 2 } } }` sets another number for a queue. A queue whose places are all taken does not hold the others.

## Keys and retention

A delivery that is done is kept for `retention`, 7 days by default and one day at least, then removed. A delivery stored with a `key` is stored once for as long as the row exists. A dead one exists until you `discard` it, so its key is held until then.

## What you can see

Each attempt writes one [log line](logging.md#what-afora-logs) and, with a `trace`, makes one [span](tracing.md#spans-and-attributes). To count what is dead, read the repository: `Deliveries.count({ where: { queue: "events", status: "dead" } })`.

## A provider of your own

`deliveryContract` runs the engine over a provider: the race of two workers, the lease, the retries, the chains, the removal. Pass it your runner and a function that gives a fresh provider, as with [`providerContract`](repositories.md#testing-a-provider):

```ts
import { describe, expect, it } from "bun:test";
import { inMemoryProvider } from "@afora/core";
import { deliveryContract } from "@afora/core/experimental";

deliveryContract({ describe, it, expect }, () => inMemoryProvider());
```

More: [Events that survive a crash](recipes/outbox.md), [Commands](commands.md#event-policies), [Applications](applications.md), [Logging](logging.md).
