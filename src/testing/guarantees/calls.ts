import { applicationOf } from "../../core/application/application";
import { commandOf } from "../../core/command/command";
import { DEFAULT_ATTEMPTS } from "../../core/delivery/backoff";
import { CurrentDelivery } from "../../core/delivery/current";
import { jobOf } from "../../core/delivery/job";
import { outboxEvents } from "../../core/event-policy/outbox";
import type { IEventPublisher } from "../../core/event-policy/types/event-policy.interface";
import { outputOf } from "../../core/output/output";
import type { OperationDescriptor } from "../../core/output/types/output.interface";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { useCaseOf } from "../../core/use-case/use-case";
import { blueprintOf } from "../../std/blueprint";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { IdempotencyKey, idempotencyKeysOf } from "../../std/idempotency";
import { type ManualClock, manualClock } from "../clock";
import { Effect, Order } from "./entities";
import {
	at,
	interrupted,
	looking,
	meeting,
	opening,
	QUEUES,
	refusedOnlyBy,
	same,
	succeeded,
	together,
} from "./support";
import type { Guarantee } from "./types";

const Nothing = blueprintOf(() => ({}));
/** How long a call holds its key when its process stops. */
const KEY_LEASE = 60_000;
const { lease: LEASE } = DEFAULT_ATTEMPTS;
const KEY = "0f5c2a9e-7a31-4a55-9d0c-3b8f1c1d2e4f";

const ordersOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Order, provider, actions: ["create", "count"] });
const effectsOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Effect,
		provider,
		actions: ["create", "findMany", "count"],
	});

interface ShopSettings {
	readonly clock?: ManualClock;
	readonly transaction?: boolean;
	readonly idempotent?: boolean;
	/** What an order placed starts: nothing, an event for a publisher, or a subscription. */
	readonly events?: "outbox" | "subscription";
	/** The key of the job `ask` stores; none without one. */
	readonly keyed?: boolean;
	/** Whether the job runs by a schedule too. */
	readonly scheduled?: boolean;
}

/** One process of an application over `provider`: another one starts when it is made again. */
function shopOf(provider: IRepositoryProvider, settings: ShopSettings = {}) {
	const { clock, transaction = false, idempotent = false, events } = settings;
	const { keyed = true, scheduled = false } = settings;
	const Orders = repositoryOf({ entity: Order, actions: ["create"] });
	const Effects = repositoryOf({ entity: Effect, actions: ["create"] });
	const Deliveries = deliveriesOf();
	const IdempotencyKeys = idempotencyKeysOf();

	class Place extends useCaseOf({
		name: "GuaranteePlace",
		blueprint: blueprintOf((ctx) => ({ item: ctx.string, fails: ctx.boolean })),
		response: blueprintOf((ctx) => ({ id: ctx.string })),
		dependencies: { orders: Orders },
		...(idempotent ? { idempotent: true as const } : {}),
		route: { method: "post", path: "/orders" },
	}) {
		override async execute({ orders } = this.dependencies) {
			const { id } = await orders.create({ item: this.input.item });
			if (this.input.fails) throw new Error("refused after the write");
			return { id };
		}
	}
	/** What a job and a subscription run: it stores that it did. */
	class Handle extends useCaseOf({
		name: "GuaranteeHandle",
		blueprint: blueprintOf((ctx) => ({ of: ctx.string })),
		response: Nothing,
		dependencies: { effects: Effects, delivery: CurrentDelivery },
	}) {
		override async execute({ effects } = this.dependencies) {
			await effects.create({ of: this.input.of });
			return {};
		}
	}
	class Ask extends useCaseOf({
		name: "GuaranteeAsk",
		blueprint: blueprintOf((ctx) => ({ of: ctx.string })),
		response: Nothing,
		dependencies: { handle: jobOf("handle", Handle) },
	}) {
		override async execute({ handle } = this.dependencies) {
			const { of } = this.input;
			await handle.enqueue({ of }, keyed ? { key: of } : {});
			return {};
		}
	}
	const broker = {
		publish: async (_topic: string, event: { entity: { item: string } }) => {
			await effectsOf(provider).create({ of: event.entity.item });
		},
	} as unknown as IEventPublisher;
	const Shop = commandOf({
		name: "GuaranteeShop",
		useCases: { place: Place, ask: Ask },
		transaction,
		...(events === "outbox"
			? { events: outboxEvents({ publisher: "broker", topic: "orders" }) }
			: {}),
	});
	const Effecting = commandOf({
		name: "GuaranteeEffects",
		useCases: { handle: Handle },
	});
	const app = applicationOf({
		name: "guarantee-shop",
		provider,
		entities: {
			GuaranteeOrder: Order,
			GuaranteeEffect: Effect,
			Delivery,
			IdempotencyKey,
		},
		repositories: { Orders, Effects, Deliveries, IdempotencyKeys },
		useCases: { GuaranteeHandle: Handle },
		commands: { GuaranteeShop: Shop, GuaranteeEffects: Effecting },
		outputs: { Api: outputOf({ name: "Api", commands: [Shop] }) },
		publishers: { broker },
		delivery: { repository: Deliveries },
		idempotency: { repository: IdempotencyKeys },
		jobs: { handle: { run: Handle } },
		...(scheduled
			? {
					schedules: {
						tick: {
							job: "handle",
							input: { of: "tick" },
							every: { minutes: 5 },
						},
					},
				}
			: {}),
		...(events === "subscription"
			? {
					subscriptions: {
						onPlaced: {
							on: "GuaranteeOrder.placed",
							run: "GuaranteeEffects.handle",
							input: { of: "$event.item" },
						},
					},
				}
			: {}),
		...(clock === undefined ? {} : { runtime: { clock } }),
	} as never);
	const { GuaranteeShop } = app.commands as unknown as {
		GuaranteeShop: {
			run(operation: string, input: unknown): Promise<unknown>;
		};
	};
	const [place] = (
		app.outputs as unknown as {
			Api: { operations: readonly OperationDescriptor[] };
		}
	).Api.operations;
	return {
		place: (item: string, fails = false) =>
			GuaranteeShop.run("place", { item, fails }),
		placeWithKey: (item: string) =>
			(place as OperationDescriptor).invoke(
				{ item, fails: false },
				{ idempotencyKey: KEY },
			),
		ask: (of: string) => GuaranteeShop.run("ask", { of }),
		tickNow: () =>
			(
				app as unknown as {
					schedules: { tick: { run(): Promise<unknown> } };
				}
			).schedules.tick.run(),
		drain: async () => {
			// A pass that found another process at work says there may be more.
			for (let pass = 0; pass < 50; pass++) {
				const { more } = await app.deliveries.drain();
				if (!more) return;
				await new Promise((resolve) => setTimeout(resolve, 10));
			}
		},
	};
}

/** The stored deliveries, of any queue the checks use, by status. */
async function deliveriesIn(provider: IRepositoryProvider) {
	const Deliveries = deliveriesOf({ provider });
	const found = await Promise.all(
		QUEUES.flatMap((queue) =>
			(["pending", "held", "done", "dead"] as const).map((status) =>
				Deliveries.findMany({ where: { queue, status } }),
			),
		),
	);
	return found.flat();
}
const statusesIn = async (provider: IRepositoryProvider) =>
	(await deliveriesIn(provider)).map(({ status }) => status);

/** What was handled, sorted, with one entry for each time. */
const effectsIn = async (provider: IRepositoryProvider) =>
	(await effectsOf(provider).findMany()).map(({ of }) => of).sort();

const names = (count: number) =>
	Array.from({ length: count }, (_, n) => `item-${n}`).sort();

/**
 * A worker written without the engine: `mark` before what it does or after,
 * and nothing that says another one has the delivery.
 */
async function carelessWorker(
	provider: IRepositoryProvider,
	mark: "before" | "after",
	meet: () => Promise<void> = async () => {},
) {
	const Deliveries = deliveriesOf({ provider });
	const Effects = effectsOf(provider);
	const due = await Deliveries.findMany({
		where: { queue: "default", status: "pending" },
	});
	await meet();
	for (const delivery of due) {
		const done = async () => {
			delivery.change.status("done");
			// Another worker marked it first: this one goes on all the same.
			refusedOnlyBy(
				await together(1, () => Deliveries.update(delivery)),
				"RepositoryConcurrencyConflict",
			);
		};
		if (mark === "before") await done();
		const { input } = delivery.payload as { input?: { of?: string } };
		await Effects.create({ of: input?.of ?? "" });
		if (mark === "after") await done();
	}
}

const isOrder = ({ entity }: { readonly entity: string }) =>
	entity === "GuaranteeOrder";

export const callGuarantees: readonly Guarantee[] = [
	{
		id: "idempotent-calls",
		states:
			"A call to an `idempotent` operation repeated with its key changes the data once.",
		docs: "idempotency.md",
		needs: ["versioning"],
		limits: "idempotency.md#exactly-once-or-almost",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"One key sent many times at once, to two processes, places one order.",
				careless: "is not `idempotent`",
				async run({ provider, crowd, callers, careless }) {
					const over = crowd(at("IdempotencyKey", "insert"));
					const shops = [1, 2].map(() =>
						shopOf(over, { idempotent: !careless }),
					);
					succeeded(
						await together(callers, async (n) =>
							shops[n % 2]?.placeWithKey("tea"),
						),
					);
					same("orders", await ordersOf(provider).count(), 1);
				},
			},
			{
				id: "stopped-after-commit",
				kind: "failure",
				needs: ["transactions"],
				holds:
					"A process that stops once the order is stored, before it answers, leaves the answer to the call sent again.",
				careless:
					"stores the order and its answer apart, without a transaction",
				async run({ provider, careless }) {
					const clock = manualClock();
					const settings = { clock, idempotent: true, transaction: !careless };
					await interrupted(
						provider,
						{ at: "after-commit", on: isOrder },
						(over) => shopOf(over, settings).placeWithKey("tea"),
					);
					clock.advance(KEY_LEASE);
					await shopOf(provider, settings).placeWithKey("tea");
					same("orders", await ordersOf(provider).count(), 1);
				},
			},
			{
				id: "stopped-before-commit",
				kind: "failure",
				holds:
					"A process that stops before the order is stored does not keep the key: the call sent again places it.",
				careless: "stores that the key was used, then the order",
				async run({ provider, careless }) {
					const clock = manualClock();
					const transaction = provider.capabilities?.transactions === true;
					const settings = { clock, idempotent: true, transaction };
					const place = async (over: IRepositoryProvider) => {
						if (!careless) return shopOf(over, settings).placeWithKey("tea");
						const used = await effectsOf(over).count({ where: { of: KEY } });
						if (used > 0) return undefined;
						await effectsOf(over).create({ of: KEY });
						return ordersOf(over).create({ item: "tea" });
					};
					await interrupted(
						provider,
						{ at: "before-commit", on: isOrder },
						place,
					);
					clock.advance(KEY_LEASE);
					await place(provider);
					same("orders", await ordersOf(provider).count(), 1);
				},
			},
		],
	},
	{
		id: "outbox",
		states:
			"With `outboxEvents`, a change and its events are stored together, so a commit never loses one.",
		docs: "recipes/outbox.md",
		needs: ["transactions", "versioning"],
		limits: "deliveries.md#where-they-are-stored",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"With half of the calls refused after their write, there is one event for each order stored, and each is published.",
				careless: "stores the event first, and the order in a write of its own",
				async run({ provider, crowd, callers, careless }) {
					const shop = shopOf(crowd(opening), {
						transaction: true,
						events: "outbox",
					});
					await together(callers, async (n) => {
						const fails = n % 2 === 1;
						if (!careless) return shop.place(`item-${n}`, fails);
						await shop.ask(`item-${n}`);
						if (fails) throw new Error("refused");
						return ordersOf(provider).create({ item: `item-${n}` });
					});
					await shop.drain();
					const orders = await ordersOf(provider).count();
					same("orders", orders, Math.ceil(callers / 2));
					const events = await deliveriesIn(provider);
					same("stored events", events.length, orders);
					same("published events", (await effectsIn(provider)).length, orders);
				},
			},
			{
				id: "stopped-after-commit",
				kind: "failure",
				holds:
					"A process that stops right after the commit leaves the event, and the next one publishes it.",
				careless: "publishes after the commit",
				async run({ provider, careless }) {
					const settings: ShopSettings = {
						transaction: true,
						events: "outbox",
					};
					await interrupted(
						provider,
						{ at: "after-commit", on: isOrder },
						async (over) => {
							if (!careless) return shopOf(over, settings).place("tea");
							await ordersOf(over).create({ item: "tea" });
							return effectsOf(over).create({ of: "tea" });
						},
					);
					await shopOf(provider, settings).drain();
					same("orders", await ordersOf(provider).count(), 1);
					same("published events", await effectsIn(provider), ["tea"]);
				},
			},
			{
				id: "stopped-before-commit",
				kind: "failure",
				holds: "A process that stops before the commit leaves neither.",
				careless: "stores the event first, and the order in a write of its own",
				async run({ provider, careless }) {
					const settings: ShopSettings = {
						transaction: true,
						events: "outbox",
					};
					await interrupted(
						provider,
						{ at: "before-commit", on: isOrder },
						async (over) => {
							const shop = shopOf(over, settings);
							if (!careless) return shop.place("tea");
							await shop.ask("tea");
							return ordersOf(over).create({ item: "tea" });
						},
					);
					same("orders", await ordersOf(provider).count(), 0);
					same("stored events", await statusesIn(provider), []);
				},
			},
		],
	},
	{
		id: "subscriptions",
		states:
			"An operation subscribed to an event runs after the commit, also when the process stops there.",
		docs: "subscriptions.md",
		needs: ["transactions", "versioning"],
		limits: "deliveries.md#where-they-are-stored",
		checks: [
			{
				id: "stopped-after-commit",
				kind: "failure",
				holds:
					"A process that stops right after the commit leaves the operation to run, and the next one runs it.",
				careless: "calls the second operation once the first one ends",
				async run({ provider, careless }) {
					const settings: ShopSettings = {
						transaction: true,
						...(careless ? {} : { events: "subscription" }),
					};
					await interrupted(
						provider,
						{ at: "after-commit", on: isOrder },
						async (over) => {
							await shopOf(over, settings).place("tea");
							if (careless) await effectsOf(over).create({ of: "tea" });
						},
					);
					await shopOf(provider, settings).drain();
					same("orders", await ordersOf(provider).count(), 1);
					same("operations run", await effectsIn(provider), ["tea"]);
				},
			},
		],
	},
	{
		id: "deliveries",
		states:
			"A stored delivery runs at least once, and one worker at a time has it while its lease lasts.",
		docs: "deliveries.md#at-least-once",
		needs: ["versioning"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds: "Workers at once, none of which stops, run each delivery once.",
				careless: "reads what is pending and runs it, without claiming it",
				async run({ provider, crowd, callers, careless }) {
					const shop = shopOf(provider);
					const items = names(callers);
					succeeded(await together(callers, (n) => shop.ask(`item-${n}`)));
					const meet = meeting(4);
					const over = crowd(looking, { callers: 4 * QUEUES.length });
					succeeded(
						await together(4, () =>
							careless
								? carelessWorker(provider, "after", meet)
								: shopOf(over).drain(),
						),
					);
					same("times each one ran", await effectsIn(provider), items);
					const done = items.map(() => "done");
					same("deliveries", await statusesIn(provider), done);
				},
			},
			{
				id: "stopped-before-it-ran",
				kind: "failure",
				holds:
					"A worker that stops with a delivery in hand leaves it to another one, once its lease ends.",
				careless: "marks the delivery done, then runs it",
				async run({ provider, careless }) {
					const clock = manualClock();
					await shopOf(provider, { clock }).ask("tea");
					await interrupted(
						provider,
						{
							at: "before-commit",
							on: ({ entity }) => entity === "GuaranteeEffect",
						},
						(over) =>
							careless
								? carelessWorker(over, "before")
								: shopOf(over, { clock }).drain(),
					);
					clock.advance(LEASE);
					await shopOf(provider, { clock }).drain();
					same("what ran", await effectsIn(provider), ["tea"]);
					same("deliveries", await statusesIn(provider), ["done"]);
				},
			},
			{
				id: "stopped-before-the-mark",
				kind: "failure",
				holds:
					"A worker that stops after it ran a delivery, before it marked it, has it run again: twice and not lost.",
				careless: "takes the delivery out of the queue, then runs it",
				async run({ provider, careless }) {
					const clock = manualClock();
					const Deliveries = (over: IRepositoryProvider) =>
						deliveriesOf({ provider: over });
					const { ask } = shopOf(provider, { clock });
					await ask("tea");
					if (careless) {
						const [delivery] = await deliveriesIn(provider);
						await interrupted(
							provider,
							{ at: "after-commit" },
							async (over) => {
								await Deliveries(over).delete(delivery as never);
								await effectsOf(over).create({ of: "tea" });
							},
						);
					} else {
						await interrupted(
							provider,
							{
								at: "before-commit",
								on: ({ entity, args }) =>
									entity === "Delivery" &&
									(args[0] as { status?: string })?.status === "done",
							},
							(over) => shopOf(over, { clock }).drain(),
						);
					}
					clock.advance(LEASE);
					await shopOf(provider, { clock }).drain();
					same("what ran", await effectsIn(provider), ["tea", "tea"]);
					same("deliveries", await statusesIn(provider), ["done"]);
				},
			},
		],
	},
	{
		id: "job-keys",
		states: "A job enqueued with a `key` is stored once while it is kept.",
		docs: "jobs.md#enqueuing",
		needs: ["versioning"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds: "One key enqueued many times at once is one job, run once.",
				careless: "enqueues without a key",
				async run({ provider, crowd, callers, careless }) {
					const shop = shopOf(crowd(at("Delivery", "findOne")), {
						keyed: !careless,
					});
					succeeded(await together(callers, () => shop.ask("tea")));
					same("stored jobs", await statusesIn(provider), ["pending"]);
					succeeded(await together(2, () => shopOf(provider).drain()));
					same("what ran", await effectsIn(provider), ["tea"]);
				},
			},
			{
				id: "lost-answer",
				kind: "failure",
				holds: "An enqueue whose answer was lost, sent again, is one job.",
				careless: "enqueues without a key",
				async run({ provider, careless }) {
					const settings = { keyed: !careless };
					await interrupted(
						provider,
						{ at: "after-commit", as: "error" },
						(over) => shopOf(over, settings).ask("tea"),
					);
					await shopOf(provider, settings).ask("tea");
					same("stored jobs", await statusesIn(provider), ["pending"]);
				},
			},
		],
	},
	{
		id: "schedules",
		states: "The job of a tick is stored once, however many processes run.",
		docs: "schedules.md#running",
		needs: ["versioning"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"Processes that look at the clock at once store and run one job.",
				careless: "has each process enqueue the job when it is time",
				async run({ provider, crowd, careless }) {
					const over = crowd(at("Delivery", "findOne"), { callers: 4 });
					const clock = manualClock("2027-01-01T12:00:00Z");
					const shops = [1, 2, 3, 4].map(() =>
						shopOf(over, { clock, scheduled: true }),
					);
					succeeded(
						await together(shops.length, async (n) => {
							if (careless) await shops[n]?.tickNow();
							else await shops[n]?.drain();
						}),
					);
					same("stored ticks", (await statusesIn(provider)).length, 1);
					await shops[0]?.drain();
					same("what ran", await effectsIn(provider), ["tick"]);
				},
			},
		],
	},
];
