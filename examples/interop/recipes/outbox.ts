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
