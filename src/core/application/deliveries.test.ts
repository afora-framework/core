import { describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../adapters";
import { outboxEvents } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	type IEventPublisher,
	inMemoryProvider,
	memoryLogProvider,
	memoryTracer,
	providerFrom,
	repositoryOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { manualClock, testApplicationOf } from "../../testing/index";
import { InvalidDeliveryRequest } from "../delivery/engine-exceptions";

class Order extends entityOf(
	blueprintOf((ctx) => ({ item: ctx.string })),
	{ onCreate: () => Placed },
) {}
const Placed: EventDefinition = eventOf("placed", Order, async () => {});

/** An application that stores the events of its orders for `broker`. */
function shop(
	settings: object = {},
	queue?: string,
	retention?: { readonly days: number },
) {
	const calls: { topic: string; item: unknown; delivery: unknown }[] = [];
	const broker = {
		publish(topic: string, event: { entity: unknown }, delivery?: unknown) {
			const { item } = event.entity as { item: unknown };
			calls.push({ topic, item, delivery });
		},
	} as unknown as IEventPublisher;
	const Orders = repositoryOf({ entity: Order, actions: ["create"] });
	const Deliveries = deliveriesOf();
	const Shop = commandOf({
		name: "Shop",
		useCases: (ctx) => ({ place: ctx.create(Orders) }),
		transaction: true,
		events: outboxEvents({
			publisher: "broker",
			topic: "orders",
			...(queue === undefined ? {} : { queue }),
		}),
	});
	const App = applicationOf({
		name: "shop",
		provider: inMemoryProvider(),
		entities: { Order, Delivery },
		repositories: { Orders, Deliveries },
		commands: { Shop },
		publishers: { broker },
		delivery: {
			repository: Deliveries,
			...(retention === undefined ? {} : { retention }),
		},
		...settings,
	});
	return { App, calls };
}

describe("app.deliveries", () => {
	test("hands a stored event to its publisher, with the id and the attempt (#334)", async () => {
		const { App, calls } = shop();
		await App.commands.Shop.run("place", { item: "tea" });
		expect(calls).toEqual([]);
		expect((await App.deliveries.drain()).done).toBe(1);
		expect(calls).toEqual([
			{
				topic: "orders",
				item: "tea",
				delivery: { id: expect.any(String), attempt: 1 },
			},
		]);
		expect((await App.deliveries.drain()).done).toBe(0);
	});

	test("a publisher that fails gets the event again, with the same id (#334)", async () => {
		const clock = manualClock();
		const got: unknown[] = [];
		const { App } = shop({
			runtime: { clock },
			publishers: {
				broker: {
					publish: async (
						_topic: string,
						_event: object,
						delivery: unknown,
					) => {
						got.push(delivery);
						if (got.length === 1) throw new Error("the broker is down");
					},
				},
			},
		});
		await App.commands.Shop.run("place", { item: "tea" });
		expect((await App.deliveries.drain()).failed).toBe(1);
		// The clock of the application says when it is due.
		expect((await App.deliveries.drain()).done).toBe(0);
		clock.advance(10_000);
		expect((await App.deliveries.drain()).done).toBe(1);
		const { id } = got[0] as { id: string };
		expect(got).toEqual([
			{ id, attempt: 1 },
			{ id, attempt: 2 },
		]);
	});

	test("works the queue an event policy names (#334)", async () => {
		const { App, calls } = shop({}, "broker-events");
		await App.commands.Shop.run("place", { item: "tea" });
		expect((await App.deliveries.drain({ queues: ["events"] })).done).toBe(0);
		await App.deliveries.drain({ queues: ["broker-events"] });
		expect(calls).toHaveLength(1);
	});

	test("keeps a finished delivery for the retention of the application (#484)", async () => {
		const clock = manualClock();
		for (const [retention, days] of [
			[undefined, 7],
			[{ days: 2 }, 2],
		] as const) {
			const { App } = shop({ runtime: { clock } }, undefined, retention);
			await App.commands.Shop.run("place", { item: "tea" });
			expect((await App.deliveries.drain()).done).toBe(1);
			clock.advance(days * 86_400_000 - 1);
			expect((await App.deliveries.drain()).removed).toBe(0);
			clock.advance(1);
			expect((await App.deliveries.drain()).removed).toBe(1);
		}
	});

	test("logs to the application and makes its spans (#484)", async () => {
		const log = memoryLogProvider();
		const trace = memoryTracer();
		const { App } = shop({
			log: { level: "debug", providers: [log] },
			trace,
		});
		await App.commands.Shop.run("place", { item: "tea" });
		await App.deliveries.drain();
		const line = log.entries.find(({ event }) => event === "delivery-done");
		expect(line?.application).toBe("shop");
		expect(trace.spans.map(({ name }) => name)).toContain(
			"delivery publish broker",
		);
	});

	test("an application that extends it, and one for a test, run their own (#484)", async () => {
		const { App, calls } = shop();
		const Larger = App.extend(applicationOf({ name: "larger" }));
		await App.commands.Shop.run("place", { item: "tea" });
		expect((await Larger.deliveries.drain()).done).toBe(1);

		const isolated = await testApplicationOf(App);
		await isolated.commands.Shop.run("place", { item: "coffee" });
		expect((await App.deliveries.drain()).done).toBe(0);
		expect((await isolated.deliveries.drain()).done).toBe(1);
		await isolated.stop();
		expect(calls.map(({ item }) => item)).toEqual(["tea", "coffee"]);
	});

	test("without a delivery it says what to declare, and stop still works (#484)", async () => {
		const App = applicationOf({ name: "plain" });
		expect(() => App.deliveries.start()).toThrow(
			"applicationOf({ delivery: { repository } })",
		);
		await expect(App.deliveries.drain()).rejects.toThrow(
			InvalidDeliveryRequest,
		);
		await App.deliveries.stop();
		await App.stop();
	});
});

describe("app.stop()", () => {
	test("waits for the delivery that runs and marks it, then closes the provider (#484)", async () => {
		const order: string[] = [];
		const entered = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const inner = inMemoryProvider();
		const provider: IRepositoryProvider = {
			...inner,
			update: async (...args) => {
				await inner.update(...args);
				order.push("marked");
			},
			close: () => {
				order.push("closed");
			},
		};
		const { App } = shop({
			provider: providerFrom([], () => provider),
			publishers: {
				broker: {
					publish: async () => {
						entered.resolve();
						await held.promise;
						order.push("published");
					},
				},
			},
		});
		await App.start({ register: false });
		await App.commands.Shop.run("place", { item: "tea" });
		App.deliveries.start();
		await entered.promise;
		order.length = 0;
		const stopping = App.stop();
		held.resolve();
		await stopping;
		expect(order).toEqual(["published", "marked", "closed"]);
	});

	test("starting the application starts no worker (#484)", async () => {
		const { App, calls } = shop();
		await App.start({ register: false });
		await App.commands.Shop.run("place", { item: "tea" });
		// It would refuse a second one, had `start` made the first.
		App.deliveries.start();
		await App.stop();
		expect(calls.length).toBeLessThanOrEqual(1);
	});
});
