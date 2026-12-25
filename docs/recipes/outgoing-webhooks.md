# Sending webhooks

The shops on your platform want to hear in their own systems when an order is placed. Each registers a URL, and gets a signed request for each of its orders and of no other shop.

`webhookPublisher` and `WebhookEndpoint` are experimental ([API tiers](../api-tiers.md)).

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
```

Call `app.deliveries.start()` in a process that stays up, or `app.deliveries.drain()` from a cron. Each endpoint has a delivery of its own, tried up to 10 times with a growing wait, always with the same `webhook-id`. A failure of one shop does not send again to the others, and after 5 deliveries given up on in a row its endpoint is set inactive.

**Slow endpoints delay the others.** All of them share the places of their queue, 5 per process by default, and each holds one until it answers or `timeout` ends, 10 seconds by default. Give `webhookPublisher` a shorter `timeout`, and the webhooks a queue of their own with more places: `outboxEvents({ publisher: "webhooks", topic: "orders/{id}", queue: "webhooks" })`, and `delivery: { repository: Deliveries, queues: { webhooks: { concurrency: 50 } } }`.

**The shop of an order comes from who calls.** The event goes to the endpoints of its `shopId`, so the scope of `Orders` fills it from the context, and the input of `place` has no such key.

The shop checks the signature with any library of [Standard Webhooks](https://www.standardwebhooks.com) and the secret it was given, and skips an `id` it has already handled.

**The URLs come from your users**, so mind where they lead. A URL that is not `https:`, that holds a user or a password, or whose host is written as a private one is refused when it is saved and again when it is called, and redirects are not followed. A public name can still resolve to a private address, which afora does not see: send the requests through a proxy that refuses those, with `fetch`, or from a network that reaches nothing private.

**The secret is stored as it is**, since each request is signed with it: it is masked in every output, and whoever reads the table can sign for that shop. To change it, set a new one with `change.secret`.

In development, `webhookEndpointOf({ tenant: true, allowPrivate: true })` and `webhookPublisher({ allowPrivate: true })` accept `http://localhost`.

More: [Webhooks](../commands.md#webhooks), [Deliveries](../deliveries.md), [Tenants](../repositories.md#tenants).
