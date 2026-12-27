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
import {
	Delivery,
	deliveriesOf,
	outboxEvents,
	webhookEndpointOf,
	webhookEndpointsOf,
	webhookPublisher,
} from "@afora/core/experimental";

export class Order extends entityOf(
	blueprintOf((ctx) => ({ shopId: ctx.text, item: ctx.text, note: ctx.text })),
	{ onCreate: () => OrderPlaced },
) {}

// What a shop receives: these keys, and not the note
const OrderPlaced: EventDefinition = eventOf("order.placed", Order, {
	payload: blueprintOf((ctx) => ({
		orderId: ctx.id,
		shopId: ctx.text,
		item: ctx.text,
	})),
	from: { orderId: "id" },
});

// The endpoints of the shops: `tenant` holds the shop
export class WebhookEndpoint extends webhookEndpointOf({ tenant: true }) {}

// The shop of an order is that of the call, never one its input names
const Orders = repositoryOf({
	entity: Order,
	actions: ["create"],
	scope: { key: "shopId", context: "shopId" },
});
const Deliveries = deliveriesOf();

// For the calls of a shop: it reads and writes its own endpoints
const ShopEndpoints = repositoryOf({
	entity: WebhookEndpoint,
	actions: ["create", "findById", "findMany", "update"],
	scope: { key: "tenant", context: "shopId" },
});

// For the publisher, which runs outside of any call
const AllEndpoints = repositoryOf({
	entity: WebhookEndpoint,
	actions: ["findById", "findMany", "update"],
});

export class AddEndpoint extends useCaseOf({
	name: "AddEndpoint",
	blueprint: blueprintOf((ctx) => ({ url: ctx.url })),
	response: blueprintOf((ctx) => ({ id: ctx.id, secret: ctx.text })),
	context: blueprintOf((ctx) => ({ shopId: ctx.text })),
	dependencies: { endpoints: ShopEndpoints },
}) {
	override async execute() {
		const { id, secret } = await this.dependencies.endpoints.create({
			url: this.input.url, // refused unless it is https: and not written as a private host
			topics: ["orders/*"],
		});
		return { id, secret }; // the only time the shop sees the secret
	}
}

const Shop = commandOf({
	name: "Shop",
	useCases: (ctx) => ({ place: ctx.create(Orders), addEndpoint: AddEndpoint }),
	context: blueprintOf((ctx) => ({ shopId: ctx.text })),
	transaction: true,
	events: outboxEvents({ publisher: "webhooks", topic: "orders/{id}" }),
});

export const appWith = (send?: typeof fetch) =>
	applicationOf({
		name: "shops",
		entities: { Order, Delivery, WebhookEndpoint },
		repositories: { Orders, Deliveries, ShopEndpoints, AllEndpoints },
		commands: { Shop },
		provider: inMemoryProvider(), // any provider with transactions
		publishers: {
			webhooks: webhookPublisher({
				// only the endpoints whose tenant is the shopId of the event
				endpoints: webhookEndpointsOf(AllEndpoints, { tenant: "shopId" }),
				...(send ? { fetch: send } : {}),
			}),
		},
		delivery: { repository: Deliveries },
	});
