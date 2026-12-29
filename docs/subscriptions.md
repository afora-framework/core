# Subscriptions

A payment is paid, and a booking has to be confirmed by another command. A subscription says so in the application: when this event is raised, run that operation. The event is stored in the transaction of the command that raised it, so a commit cannot lose it, and [`app.deliveries`](deliveries.md) runs the operation afterwards, at least once.

Subscriptions are for the operations of one application. To tell something outside it, such as a broker or a hub, use an [event policy](commands.md#event-policies). When both changes must commit together, or the caller needs the result, call the second use case from the first instead.

It is experimental and may change in any release (see [API tiers](api-tiers.md)).

## Declaring one

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";

class Payment extends entityOf(
	blueprintOf((ctx) => ({ shopId: ctx.text, bookingId: ctx.text })),
	{ onCreate: () => Paid },
) {}
const Paid: EventDefinition = eventOf("paid", Payment);

const Payments = repositoryOf({ entity: Payment, actions: ["create"] });
const Deliveries = deliveriesOf();

class ConfirmBooking extends useCaseOf({
	name: "ConfirmBooking",
	blueprint: blueprintOf((ctx) => ({ bookingId: ctx.text })),
	context: blueprintOf((ctx) => ({ shopId: ctx.text })),
	response: blueprintOf((ctx) => ({ confirmed: ctx.boolean })),
}) {
	override async execute() {
		return { confirmed: true }; // change the booking of the shop here
	}
}

const Cashier = commandOf({
	name: "Cashier",
	useCases: (ctx) => ({ pay: ctx.create(Payments) }),
	transaction: true, // the payment and its event commit together
});
const Bookings = commandOf({
	name: "Bookings",
	useCases: { confirm: ConfirmBooking },
});

export const App = applicationOf({
	name: "shop",
	entities: { Payment, Delivery },
	repositories: { Payments, Deliveries },
	commands: { Cashier, Bookings },
	provider: inMemoryProvider(), // any but @afora/dynamodb
	delivery: { repository: Deliveries },
	subscriptions: {
		confirmOnPaid: {
			on: "Payment.paid",
			run: "Bookings.confirm",
			input: { bookingId: "$event.bookingId" },
			context: { shopId: "$event.shopId" },
		},
	},
});
```

| Key       | What it is                                                                                                                       |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `on`      | `"<Entity>.<event>"`, cut at the first dot: the name the entity is registered under, then the name of the event.                 |
| `run`     | `"<Command>.<operation>"`. It runs as `app.commands.<Command>.run` does, with the transaction and the event policy of its command. |
| `input`   | The input of the operation: `"$event.<key>"` is a value of the entity that raised the event, anything else is a constant.         |
| `context` | The context of the operation, written the same way.                                                                              |
| `queue`   | The queue its deliveries wait in, `"default"` unless said. It needs no settings ([queues](deliveries.md#order-and-concurrency)). |

Nothing runs until `app.deliveries.start()` or `drain()` is called ([Running them](deliveries.md#running-them)).

**The name is stored.** `confirmOnPaid` is written in each delivery, and shown in the log and the trace. Rename it only when none of its deliveries is waiting: a process that does not know the name puts them off and logs `delivery-unknown-target`.

**What `$event` gives** is the entity, as `toJSON` gives it, as the repository call that collected the event left it: the state that call stored, and not what the use case changed afterwards or what it is when the operation runs. Two events collected by one call carry the same state, even when the entity changed between them. An event raised after the last write, on an entity the use case returns, carries the entity as it is returned. Await a write before changing its entity again: a change made while the write is pending may reach the event and not the store.

When the entity has a [scoped repository](repositories.md#tenants) in the call, its scope key must still be the tenant of the call when the event is collected. Otherwise `run` throws `TenantMismatch` and nothing of the call is saved. A repository without a `scope` cannot tell the tenant, so nothing checks the key there: a use case that declares an unscoped repository may write an entity of any tenant through it, and so raise its events. The check follows the repository that collected the event, so a scoped repository that collects the same entity later in the call still refuses it.

When the event declares a [payload](entities.md#the-payload-of-an-event), `$event` gives the keys of the payload and not those of the entity, as they were when the event was emitted. An event stored before the payload was declared still runs: its payload is made from the stored entity. When the entity does not give what the payload needs, such as a required key that is sensitive, which is stored masked, the delivery is dead, and `lastError` says so. Let the waiting deliveries run before you declare such a payload.

A path goes into records and lists (`$event.address.city`, `$event.lines.0.sku`). A text that starts with `$` is written `{ literal: "$5 off" }`.

**A value the event may not have** (an optional key, an item of a list, `updatedAt`, `deletedAt`) can only fill an optional key. `updatedAt` is always there for an event that only `onUpdate`, `onRestore` or the two raise, and `deletedAt` for one that only `onDelete` raises, so those take it. For a required one, take a key the entity always has, or let the operation read the entity by its id.

**A sensitive value is refused**, and so is a record or a list that holds one: the event carries it masked. Give the operation the id and let it read the entity.

**No user calls the operation**, so `context` gives each key it requires. That is how a [scoped repository](repositories.md#tenants) gets its tenant: the event names it. The `access` of the operation is checked by outputs only, so it does not apply here.

## Writing the operation

It runs **at least once**: the process may stop after the operation committed and before the delivery was marked. Make it safe to repeat. Either check what is already done (a booking that is confirmed stays so), or keep the id of the delivery, the same on every attempt, as a unique key:

<!-- docs:code continue -->
```ts
import { CurrentDelivery } from "@afora/core/experimental";

export class SendReceipt extends useCaseOf({
	name: "SendReceipt",
	blueprint: blueprintOf((ctx) => ({ paymentId: ctx.text })),
	response: blueprintOf((ctx) => ({ key: ctx.text })),
	dependencies: { delivery: CurrentDelivery },
}) {
	override async execute({ delivery = this.dependencies.delivery } = {}) {
		// undefined when something else runs the use case
		return { key: delivery?.id ?? this.input.paymentId };
	}
}
```

When it fails, it is tried again with a growing wait, and kept as dead after 10 attempts ([Failing](deliveries.md#failing)). The call that raised the event has already committed and does not fail with it. An event that no longer fits the input or the context, as after a deploy that changed them, is dead at once, with the keys that do not fit in `lastError` and not their values.

The events of a class that extends the entity reach its subscriptions too: `Payment.paid` also hears a `CardPayment extends Payment`, as a publisher does. A subscription to `CardPayment.paid` hears only that class.

Each subscription to an event has a delivery of its own, so one that fails does not run the others again. The events of one call reach a subscription in the order they were raised; those of different calls have no order between them.

What the operation raises may start other subscriptions, as long as its command has a transaction too.

## What is checked

`applicationOf` throws when a subscription cannot work:

| What                                                                                                         | Exception                          |
| ------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| An entity or a command that is not registered                                                                | `UnregisteredApplicationReference` |
| An operation the command does not have, a key or a constant that does not fit, a required key nobody gives, or one the use case requires that its command does not declare | `InvalidApplicationDeclaration`    |
| A `$event` key the entity, or the payload of the event, does not have, a sensitive one, or one it may lack for a required key              | `InvalidApplicationDeclaration`    |
| No `delivery`                                                                                                | `InvalidApplicationDeclaration`    |
| A command that may raise the event, without `transaction: true`                                              | `InvalidApplicationDeclaration`    |
| Operations made of steps that always start one another                                                       | `InvalidApplicationDeclaration`    |
| Two applications that declare different subscriptions with one name                                          | `ApplicationConflict`              |

A command may raise an event when one of its use cases is given a repository of the entity that has an action that writes (`create`, `update`, `delete`, `restore`, `increment`, `patch`), deletes the entity by cascade or builds it in a step. A use case whose steps only read does not count, and neither do the standard `get` and `list`. One written by hand counts, whatever it does with such a repository: when it only reads, put it in another command, with a repository that has no action that writes, or give the command a transaction.

The entity says which events it raises in `onCreate`, `onUpdate`, `onDelete`, `onRestore` and `emits`. One raised by a method and named in none of them escapes the check. In a command without a transaction, it is stored after the commit, with the warning `subscription-not-atomic`, and a crash between the two loses it: name it in [`emits`](entities.md). When storing it fails there, the event policy of the command still runs, and `run` then throws `CommandEventFailed` with the names in `details.subscriptions`; the change is saved. `app.start()` also warns of a subscription to such an event (`subscription-event-undeclared`), as it may be a misspelled one that never runs.

`execute` of a command gives its events to the caller and runs nothing after the call, so it stores nothing for subscriptions. Neither does `app.run(UseCase, input)`, which runs no command: raise the event through `app.commands`.

`@afora/dynamodb` has no transactions, so subscriptions do not run on it.

## Inheriting and describing

An application inherits the subscriptions of those it extends, and its own commands then need a transaction to raise their events. `app.describe().subscriptions` gives each one by name, with `from`, the application that declared it.

In an [`afora.json`](afora-json.md#subscriptions) it is the top-level `subscriptions`, with the same keys.

More: [Deliveries](deliveries.md), [Commands](commands.md#event-policies), [Events that survive a crash](recipes/outbox.md), [Applications](applications.md).
