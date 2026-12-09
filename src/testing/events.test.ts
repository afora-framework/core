import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	publishEvents,
	repositoryOf,
} from "../index";
import { testApplicationOf } from "./application";
import { eventsOf, expectEvents } from "./events";
import { UnexpectedEvents } from "./exceptions";
import { memoryPublisher } from "./memory-publisher";

class Order extends entityOf(
	blueprintOf((ctx) => ({ item: ctx.text })),
	{ onCreate: () => OrderPlaced, change: ["item"] },
) {
	ship(): void {
		this.emit(OrderShipped);
	}
}
const OrderPlaced: EventDefinition = eventOf("order.placed", Order);
const OrderShipped: EventDefinition = eventOf("order.shipped", Order);

describe("eventsOf", () => {
	test("takes the events of an entity as { name, payload } (#310)", () => {
		const order = new Order({ item: "mug" });
		order.ship();

		expect(eventsOf(order)).toEqual([
			{ name: "order.placed", payload: order },
			{ name: "order.shipped", payload: order },
		]);
		expect(order.pullEvents()).toEqual([]);
	});

	test("takes what a memory publisher was given, with its topic (#310)", async () => {
		const bus = memoryPublisher();
		const Orders = repositoryOf({ entity: Order, actions: ["create"] });
		const Shop = commandOf({
			name: "Shop",
			useCases: (ctx) => ({ place: ctx.create(Orders) }),
			events: publishEvents({ publisher: "bus", topic: "orders/{event}" }),
		});
		await using app = await testApplicationOf(
			applicationOf({
				name: "shop",
				entities: { Order },
				repositories: { Orders },
				commands: { Shop },
				publishers: { bus },
			}),
		);
		await app.commands.Shop.run("place", { item: "mug" });

		const events = eventsOf(bus);
		expect(events.map(({ name, topic }) => ({ name, topic }))).toEqual([
			{ name: "order.placed", topic: "orders/order.placed" },
		]);
		expect(events[0]?.payload).toMatchObject({ item: "mug" });
		expect(bus.published).toEqual([]);
	});
});

describe("expectEvents", () => {
	test("passes on the names in order and leaves the queue empty (#310)", () => {
		const order = new Order({ item: "mug" });
		order.ship();

		const events = expectEvents(order, ["order.placed", OrderShipped]);
		expect(events).toHaveLength(2);
		expect(order.pullEvents()).toEqual([]);
		expectEvents(order, []);
	});

	test("fails with a readable list of what was raised (#310)", () => {
		const order = new Order({ item: "mug" });
		const failure = (() => {
			try {
				expectEvents(order, ["order.created"]);
			} catch (error) {
				return error;
			}
		})();

		expect(failure).toBeInstanceOf(UnexpectedEvents);
		expect((failure as Error).message).toBe(
			'Expected the events ["order.created"], but ["order.placed"] were raised.',
		);
		expect(order.pullEvents()).toEqual([]);
	});

	test("asserts the order test of docs/testing.md (#310)", () => {
		const order = new Order({ item: "mug" });
		expectEvents(order, ["order.placed"]);
		expect(order.pullEvents()).toEqual([]);
	});
});
