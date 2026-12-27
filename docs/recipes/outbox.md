# Events that survive a crash

When an order is placed, a broker has to hear about it, even if the process stops right after the order is saved or the broker is down at that moment.

When losing an event now and then is fine, such as for a screen that refreshes by itself, you do not need this: [`publishEvents`](domain-events.md) publishes right after the commit and stores nothing. `outboxEvents` and the deliveries are experimental ([API tiers](../api-tiers.md)).

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	type IEventPublisher,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import { Delivery, deliveriesOf, outboxEvents } from "@afora/core/experimental";

export class Order extends entityOf(
	blueprintOf((ctx) => ({ item: ctx.text })),
	{ onCreate: () => OrderPlaced },
) {}
const OrderPlaced: EventDefinition = eventOf("order.placed", Order);

const Orders = repositoryOf({ entity: Order, actions: ["create", "findById"] });

// Where the events wait: a repository like the others, in the same database
const Deliveries = deliveriesOf();

const Shop = commandOf({
	name: "Shop",
	useCases: (ctx) => ({ place: ctx.create(Orders) }),
	transaction: true, // the order and its events commit together
	events: outboxEvents({ publisher: "broker", topic: "orders/{id}" }),
});

export const appWith = (broker: IEventPublisher) =>
	applicationOf({
		name: "shop",
		entities: { Order, Delivery },
		repositories: { Orders, Deliveries },
		commands: { Shop },
		provider: inMemoryProvider(), // any provider with transactions
		publishers: { broker },
		delivery: { repository: Deliveries },
	});
```

`outboxEvents` stores each event in the transaction of the command, before it commits. A call that rolls back leaves no event, and one that commits cannot lose its events. The publisher gets the order as it was saved, without what the use case changed after that. Nothing is published during the call: each event is a row of `Deliveries`, and [`app.deliveries`](../deliveries.md) gives it to the publisher later, as `publish(topic, event, { id, attempt })`. Call `app.deliveries.start()` in a process that stays up, or `app.deliveries.drain()` from a cron; until one of them runs, the events wait.

The same event can arrive more than once: a process can stop after it published and before it wrote that down. `id` is the same on every attempt, so the consumer keeps the ids it has handled and skips the ones it knows. The events of one call arrive in the order they were raised; events of different calls have no order between them.

The command needs `transaction: true`, and `Deliveries` the provider of the other repositories of the command; `applicationOf` refuses anything else with `InvalidCommandDeclaration`. `@afora/dynamodb` has no transactions, so it cannot hold an outbox. The table of `Delivery` is created and migrated like that of any entity.

More: [Deliveries](../deliveries.md), [Commands](../commands.md#event-policies), [Applications](../applications.md), [afora.json](../afora-json.md#event-policies-and-publishers).
