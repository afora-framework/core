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
	useCaseOf,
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
	queues?: object,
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
		...(queues === undefined ? {} : { queues: queues as never }),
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

	test("works a queue no policy names any more, when it is declared (#484)", async () => {
		const provider = inMemoryProvider();
		const before = shop({ provider }, "mail");
		await before.App.commands.Shop.run("place", { item: "tea" });
		const renamed = shop({ provider }, "emails", undefined, { mail: {} });
		expect((await renamed.App.deliveries.drain()).done).toBe(1);
		expect(renamed.calls.map(({ item }) => item)).toEqual(["tea"]);
		expect(renamed.App.describe().queues).toEqual({ mail: { from: "shop" } });
	});

	test("runs as many of a queue at once as it declares (#484)", async () => {
		let running = 0;
		let most = 0;
		const publish = async () => {
			most = Math.max(most, ++running);
			await Promise.resolve();
			running--;
		};
		const { App } = shop(
			{ publishers: { broker: { publish } } },
			undefined,
			undefined,
			{ events: { concurrency: 1 } },
		);
		for (const item of ["a", "b", "c"]) {
			await App.commands.Shop.run("place", { item });
		}
		expect((await App.deliveries.drain()).done).toBe(3);
		expect(most).toBe(1);
	});

	test("refuses queues it cannot work (#484)", () => {
		for (const queues of [
			[],
			"mail",
			{ "": {} },
			{ mail: 2 },
			{ mail: { concurrency: 0 } },
			{ mail: { concurrency: 1.5 } },
			{ mail: { limit: 2 } },
		]) {
			expect(() => shop({}, undefined, undefined, queues as object)).toThrow(
				/`queues|queues\./,
			);
		}
	});

	test("stores and runs the events of a call scoped to a tenant (#484)", async () => {
		class Invoice extends entityOf(
			blueprintOf((ctx) => ({ item: ctx.string, shopId: ctx.id })),
			{ onCreate: () => Issued },
		) {}
		const Issued: EventDefinition = eventOf("issued", Invoice, async () => {});
		const Invoices = repositoryOf({
			entity: Invoice,
			actions: ["create"],
			scope: { key: "shopId", context: "shopId" },
		});
		const Deliveries = deliveriesOf();
		const published: unknown[] = [];
		class Issue extends useCaseOf({
			name: "Issue",
			blueprint: blueprintOf((ctx) => ({
				item: ctx.string,
				fail: ctx.optional.boolean,
			})),
			context: blueprintOf((ctx) => ({ shopId: ctx.id })),
			response: blueprintOf((ctx) => ({ id: ctx.id })),
			dependencies: { invoices: Invoices },
		}) {
			override async execute({ invoices = this.dependencies.invoices } = {}) {
				const { id } = await invoices.create({
					item: this.input.item,
					shopId: this.context.shopId,
				});
				if (this.input.fail) throw new Error("no paper");
				return { id };
			}
		}
		const Billing = commandOf({
			name: "Billing",
			context: blueprintOf((ctx) => ({ shopId: ctx.id })),
			useCases: { issue: Issue },
			transaction: true,
			events: outboxEvents({ publisher: "broker", topic: "invoices" }),
		});
		const App = applicationOf({
			name: "billing",
			provider: inMemoryProvider(),
			entities: { Invoice, Delivery },
			repositories: { Invoices, Deliveries },
			useCases: { Issue },
			commands: { Billing },
			publishers: {
				broker: {
					publish: (_topic: string, event: { readonly entity?: unknown }) => {
						published.push((event.entity as { item: unknown }).item);
					},
				} as unknown as IEventPublisher,
			},
			delivery: { repository: Deliveries },
		});
		const shops = [
			"01890000-0000-7000-8000-000000000001",
			"01890000-0000-7000-8000-000000000002",
		];
		for (const shopId of shops) {
			await App.commands.Billing.run("issue", { item: shopId }, {
				context: { shopId },
			} as never);
		}
		await expect(
			App.commands.Billing.run("issue", { item: "x", fail: true }, {
				context: { shopId: shops[0] },
			} as never),
		).rejects.toThrow();
		expect((await App.deliveries.drain()).done).toBe(2);
		expect(published.sort()).toEqual(shops);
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

	test("refuses to run deliveries while it stops, and runs them after (#484)", async () => {
		const entered = Promise.withResolvers<void>();
		const held = Promise.withResolvers<void>();
		const { App } = shop({
			publishers: {
				broker: {
					publish: async () => {
						entered.resolve();
						await held.promise;
					},
				},
			},
		});
		await App.start({ register: false });
		await App.commands.Shop.run("place", { item: "tea" });
		App.deliveries.start();
		await entered.promise;
		const stopping = App.stop();
		expect(() => App.deliveries.start()).toThrow("The application is stopping");
		await expect(App.deliveries.drain()).rejects.toThrow(
			InvalidDeliveryRequest,
		);
		held.resolve();
		await stopping;
		App.deliveries.start();
		await App.stop();
	});

	test("a start during the stop makes the application run again (#484)", async () => {
		const open = new Set<object>();
		const { App } = shop({
			provider: providerFrom([], () => {
				const provider: IRepositoryProvider = {
					...inMemoryProvider(),
					close: () => {
						open.delete(provider);
					},
				};
				open.add(provider);
				return provider;
			}),
		});
		await App.start({ register: false });
		const stopping = App.stop();
		const starting = App.start({ register: false });
		await Promise.all([stopping, starting]);
		expect([App.started, open.size]).toEqual([true, 1]);
		await App.commands.Shop.run("place", { item: "tea" });
		expect((await App.deliveries.drain()).done).toBe(1);
		await App.stop();
		expect([App.started, open.size]).toEqual([false, 0]);
	});

	test("while a provider closes nothing is delivered, until a start ends (#484)", async () => {
		const closing = Promise.withResolvers<void>();
		let made = 0;
		const { App } = shop({
			provider: providerFrom([], () => {
				const first = ++made === 1;
				return {
					...inMemoryProvider(),
					close: () => (first ? closing.promise : undefined),
				};
			}),
		});
		await App.start({ register: false });
		const stopping = App.stop();
		await Bun.sleep(1);
		expect(() => App.deliveries.start()).toThrow("The application is stopping");
		await App.start({ register: false });
		await App.commands.Shop.run("place", { item: "tea" });
		expect((await App.deliveries.drain()).done).toBe(1);
		closing.resolve();
		await stopping;
		expect(App.started).toBe(true);
		await App.stop();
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
