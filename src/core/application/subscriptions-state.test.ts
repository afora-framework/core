import { describe, expect, spyOn, test } from "bun:test";
import { Type } from "typebox";
import type { IRepositoryProvider } from "../../adapters";
import { outboxEvents, type SubscriptionSettings } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	CommandEventFailed,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	listOf,
	propertyOf,
	publishEvents,
	recordOf,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { memoryPublisher } from "../../testing/index";

const handled: string[] = [];
const Home = recordOf(
	blueprintOf((ctx) => ({ city: ctx.string, note: ctx.optional.string })),
	{ name: "Home" },
);

class Sale extends entityOf(
	blueprintOf((ctx) => ({
		shopId: ctx.string,
		status: ctx.string,
		note: ctx.optional.string,
		home: Home,
		lines: listOf(blueprintOf((line) => ({ sku: line.string }))),
	})),
	{
		change: ["shopId", "status"],
		emits: () => [Paid],
		onCreate: () => Opened,
	},
) {
	paid() {
		this.emit(Paid);
	}
	whisper() {
		this.emit(Whispered);
	}
}
const handlerOf = (name: string) => async () => {
	handled.push(name);
};
const Paid: EventDefinition = eventOf("paid", Sale, handlerOf("paid"));
const Opened: EventDefinition = eventOf("opened", Sale, handlerOf("opened"));
const Whispered: EventDefinition = eventOf(
	"whispered",
	Sale,
	handlerOf("whispered"),
);
/** A sale of a kind of its own, which raises the events of any sale. */
class BulkSale extends Sale {}

class Note extends entityOf(
	blueprintOf((ctx) => ({ shopId: ctx.string, status: ctx.string })),
) {}

const given = {
	shopId: "north",
	status: "open",
	home: { city: "Recife" },
	lines: [{ sku: "tea" }],
};

const Sales = repositoryOf({
	entity: Sale,
	actions: ["create", "update", "findById", "count"],
});
const SalesRead = repositoryOf({ entity: Sale, actions: ["findById"] });
const BulkSales = repositoryOf({ entity: BulkSale, actions: ["create"] });
const Notes = repositoryOf({
	entity: Note,
	actions: ["create", "count"],
	scope: { key: "shopId", context: "shopId" },
});
const Deliveries = deliveriesOf();
const nothing = blueprintOf(() => ({}));
const done = blueprintOf((ctx) => ({ done: ctx.boolean }));

type Writes = {
	create(sale: Sale): Promise<Sale>;
	update(sale: Sale): Promise<Sale>;
};

const onPaid = {
	on: "Sale.paid",
	run: "Desk.keep",
	input: { status: "$event.status" },
	context: { shopId: "$event.shopId" },
};

/** `act` writes sales in the use case of a call; `keep` writes a note in the shop of the event. */
function shop(
	act: (sales: Writes) => Promise<void>,
	{
		subscriptions = { noteOnPaid: onPaid } as Record<string, object>,
		events = undefined as unknown,
		transaction = true,
		nested = false,
		deliveries = Deliveries,
		provider = inMemoryProvider() as IRepositoryProvider,
	} = {},
) {
	class Act extends useCaseOf({
		name: "Act",
		blueprint: nothing,
		response: done,
		dependencies: { sales: Sales },
	}) {
		override async execute({ sales = this.dependencies.sales } = {}) {
			await act(sales as unknown as Writes);
			return { done: true };
		}
	}
	class Outer extends useCaseOf({
		name: "Outer",
		blueprint: nothing,
		response: done,
		dependencies: { act: Act },
	}) {
		override async execute({ act = this.dependencies.act } = {}) {
			return act({});
		}
	}
	class Keep extends useCaseOf({
		name: "Keep",
		blueprint: blueprintOf((ctx) => ({
			status: ctx.string,
			extra: ctx.optional.string,
			list: ctx.list.optional.string,
		})),
		response: done,
		context: blueprintOf((ctx) => ({ shopId: ctx.string })),
		dependencies: { notes: Notes },
	}) {
		override async execute({ notes = this.dependencies.notes } = {}) {
			await notes.create({
				shopId: this.context.shopId,
				status: this.input.status,
			});
			return { done: true };
		}
	}
	class Kept extends useCaseOf({
		name: "Kept",
		blueprint: nothing,
		response: blueprintOf((ctx) => ({ count: ctx.integer })),
		context: blueprintOf((ctx) => ({ shopId: ctx.string })),
		dependencies: { notes: Notes },
	}) {
		override async execute({ notes = this.dependencies.notes } = {}) {
			return { count: await notes.count() };
		}
	}
	const Till = commandOf({
		name: "Till",
		useCases: { act: nested ? Outer : Act },
		...(transaction ? { transaction: true } : {}),
		...(events === undefined ? {} : { events: events as never }),
	});
	const Desk = commandOf({ name: "Desk", useCases: { keep: Keep } });
	const broker = memoryPublisher();
	const App = applicationOf({
		name: "shop",
		provider,
		records: { Home },
		entities: { Sale, BulkSale, Note, Delivery },
		repositories: { Sales, Notes, Deliveries: deliveries },
		useCases: { Act, Kept },
		commands: { Till, Desk },
		publishers: { broker },
		delivery: { repository: deliveries },
		subscriptions: subscriptions as Record<string, SubscriptionSettings>,
	});
	/** The entity of each delivery of `queue`, in the order they may run. */
	const stored = async (queue = "default") => {
		const rows = (
			await Promise.all(
				(["pending", "held"] as const).map((status) =>
					App.repositories.Deliveries.findMany({
						where: { queue, status },
					}),
				),
			)
		).flat();
		const chain = rows.filter(({ status }) => status === "pending");
		for (const row of chain) {
			const next = rows.find(({ id }) => id === row.next);
			if (next) chain.push(next);
		}
		return chain.map(
			({ payload }) =>
				(payload as { event: { entity: Record<string, unknown> } }).event
					.entity,
		);
	};
	const kept = async (shopId: string) =>
		(await App.run(Kept, {}, { context: { shopId } })).count;
	const run = () => App.commands.Till.run("act", {});
	return { App, broker, stored, kept, run };
}

/** A sale changed after the write that collected its events. */
const changedAfter = async (sales: Writes) => {
	const sale = new Sale(given);
	sale.paid();
	await sales.create(sale);
	sale.change.status("unsaved");
	sale.change.shopId("south");
};

describe("what is stored with an event (#202)", () => {
	for (const nested of [false, true]) {
		test(`a change made after the write does not reach the operation${nested ? ", in a use case another one runs" : ""} (#202)`, async () => {
			const { App, stored, kept, run } = shop(changedAfter, { nested });
			await run();
			expect(await stored()).toMatchObject([
				{ shopId: "north", status: "open" },
			]);
			expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
			expect(await kept("north")).toBe(1);
			expect(await kept("south")).toBe(0);
		});
	}

	test("the events of one write carry the stored state, those of two writes each its own (#202)", async () => {
		const { App, stored, run } = shop(
			async (sales) => {
				const sale = new Sale(given);
				sale.paid();
				sale.change.status("first");
				sale.paid();
				await sales.create(sale);
				sale.change.status("second");
				sale.paid();
				await sales.update(sale);
				sale.change.status("unsaved");
			},
			{ subscriptions: { noteOnPaid: onPaid } },
		);
		await run();
		expect((await stored()).map(({ status }) => status)).toEqual([
			"first",
			"first",
			"second",
		]);
		const [sale] = await stored();
		const row = await App.repositories.Sales.findById(sale?.id as string);
		expect(row?.status).toBe("second");
	});

	test("outboxEvents stores the same state, with its topic (#202)", async () => {
		const { App, broker, stored, run } = shop(changedAfter, {
			subscriptions: {},
			events: outboxEvents({ publisher: "broker", topic: "sales/{id}" }),
		});
		await run();
		expect(await stored("events")).toMatchObject([
			{ shopId: "north", status: "open" },
			{ shopId: "north", status: "open" },
		]);
		await App.deliveries.drain();
		expect(broker.published.map(({ event }) => event.entity)).toMatchObject([
			{ shopId: "north", status: "open" },
			{ shopId: "north", status: "open" },
		]);
	});

	test("publishEvents publishes the entity as it is after the call, as before (#202)", async () => {
		const { broker, run } = shop(changedAfter, {
			events: publishEvents({ publisher: "broker", topic: "sales" }),
		});
		await run();
		expect(broker.published.map(({ event }) => event.entity)).toMatchObject([
			{ status: "unsaved" },
			{ status: "unsaved" },
		]);
	});

	test("an application that stores no event does not read the entity again (#202)", async () => {
		const reads = async (subscriptions: Record<string, object>) => {
			const spy = spyOn(Sale.prototype, "toJSON");
			try {
				await shop(changedAfter, { subscriptions }).run();
				return spy.mock.calls.length;
			} finally {
				spy.mockRestore();
			}
		};
		const without = await reads({});
		expect(await reads({ noteOnPaid: onPaid })).toBe(without + 1);
		expect(await reads({ noteOnOther: { ...onPaid, on: "Sale.sent" } })).toBe(
			without,
		);
	});

	test("an entity JSON cannot hold rolls the call back, even when the use case catches its errors (#202)", async () => {
		const Size = propertyOf({ name: "size", schema: Type.BigInt() });
		class Big extends entityOf(
			blueprintOf(() => ({ size: Size })),
			{ onCreate: () => Grown },
		) {}
		const Grown: EventDefinition = eventOf("grown", Big);
		const Bigs = repositoryOf({ entity: Big, actions: ["create", "count"] });
		class Grow extends useCaseOf({
			name: "Grow",
			blueprint: nothing,
			response: done,
			dependencies: { bigs: Bigs },
		}) {
			override async execute({ bigs = this.dependencies.bigs } = {}) {
				try {
					await bigs.create({ size: 1n } as never);
				} catch {}
				return { done: true };
			}
		}
		const App = applicationOf({
			name: "bigs",
			provider: inMemoryProvider(),
			entities: { Big, Delivery },
			repositories: { Bigs, Deliveries },
			commands: {
				Grow: commandOf({
					name: "Grow",
					useCases: { grow: Grow },
					transaction: true,
					events: outboxEvents({ publisher: "broker", topic: "bigs" }),
				}),
			},
			publishers: { broker: memoryPublisher() },
			delivery: { repository: Deliveries },
		});
		await expect(App.commands.Grow.run("grow", {})).rejects.toThrow();
		expect(await App.repositories.Bigs.count()).toBe(0);
	});
});

describe("a delivery that cannot be stored after the commit (#202)", () => {
	const whispers = async (sales: Writes) => {
		const sale = new Sale(given);
		sale.whisper();
		await sales.create(sale);
	};
	const down = () => {
		const memory = inMemoryProvider() as IRepositoryProvider;
		const provider = new Proxy(memory, {
			get: (target, key, receiver) =>
				key === "insert"
					? async () => {
							throw new Error("the store is down");
						}
					: Reflect.get(target, key, receiver),
		});
		return deliveriesOf({ provider });
	};
	const options = {
		subscriptions: { noteOnWhisper: { ...onPaid, on: "Sale.whispered" } },
		transaction: false,
	};
	const failureOf = async (run: () => Promise<unknown>) => {
		try {
			await run();
		} catch (error) {
			return error as Error & {
				details: { handled: number; remaining: number };
				cause: unknown;
			};
		}
		throw new Error("should have thrown");
	};

	test("the handlers of the command run, and the error names the subscription (#202)", async () => {
		handled.length = 0;
		const { run } = shop(whispers, { ...options, deliveries: down() });
		const error = await failureOf(run);
		expect(error).toBeInstanceOf(CommandEventFailed);
		expect(handled.toSorted()).toEqual(["opened", "whispered"]);
		expect(error.message).toContain('"noteOnWhisper"');
		expect(error.message).not.toContain("event handler");
		expect(error.details).toMatchObject({
			subscriptions: ["noteOnWhisper"],
			handled: 2,
			remaining: 0,
		});
	});

	test("with a policy that fails too, the error has both causes (#202)", async () => {
		const { run } = shop(whispers, {
			...options,
			deliveries: down(),
			events: async () => {
				throw new Error("the handler failed");
			},
		});
		const error = await failureOf(run);
		expect(error.message).toContain('"noteOnWhisper"');
		expect(error.details).toMatchObject({ handled: 0, remaining: 2 });
		expect(error.cause).toBeInstanceOf(AggregateError);
		expect((error.cause as AggregateError).errors).toHaveLength(2);
	});
});

describe("a value the event may not have (#202)", () => {
	const declare = (over: object) => () =>
		shop(async () => {}, {
			subscriptions: { noteOnPaid: { ...onPaid, ...over } },
		});
	test.each([
		["an optional key", "$event.note"],
		["an optional key of a record", "$event.home.note"],
		["an item of a list", "$event.lines.0.sku"],
		["a date only a change sets", "$event.updatedAt"],
	])(
		"%s is refused for a required key, and taken by an optional one (#202)",
		(_name, text) => {
			expect(declare({ input: { status: text } })).toThrow(
				/input\.status.*may not have/,
			);
			expect(declare({ context: { shopId: text } })).toThrow(
				/context\.shopId.*may not have/,
			);
			expect(declare({ input: { status: "paid", list: ["a", text] } })).toThrow(
				/input\.list\.1.*may not have/,
			);
			expect(declare({ input: { status: "paid", extra: text } })).not.toThrow();
		},
	);
	test("a key the event always has is taken (#202)", () => {
		expect(declare({ input: { status: "$event.home.city" } })).not.toThrow();
		expect(declare({ input: { status: "$event.createdAt" } })).not.toThrow();
	});
});

describe("a class that extends the entity of a subscription (#202)", () => {
	test("its events reach the subscriptions of both (#202)", async () => {
		const { App, stored, run } = shop(
			async (sales) => {
				const sale = new BulkSale(given);
				sale.paid();
				await sales.create(sale);
			},
			{
				subscriptions: {
					noteOnPaid: onPaid,
					noteOnBulk: { ...onPaid, on: "BulkSale.paid" },
				},
			},
		);
		await run();
		expect(await stored()).toHaveLength(2);
		expect(await App.deliveries.drain()).toMatchObject({ done: 2, dead: 0 });
	});

	test("the events of the base do not reach a subscription to the class (#202)", async () => {
		const { stored, run } = shop(changedAfter, {
			subscriptions: { noteOnBulk: { ...onPaid, on: "BulkSale.paid" } },
		});
		await run();
		expect(await stored()).toEqual([]);
	});
});

describe("the commands that need a transaction (#202)", () => {
	const declare = (repository: object, standard?: "get" | "create") => {
		class Look extends useCaseOf({
			name: "Look",
			blueprint: nothing,
			response: done,
			dependencies: { sales: repository as typeof Sales },
		}) {
			override async execute() {
				return { done: true };
			}
		}
		class Keep extends useCaseOf({
			name: "Keep",
			blueprint: nothing,
			response: done,
		}) {
			override async execute() {
				return { done: true };
			}
		}
		const Office = commandOf({
			name: "Office",
			useCases: (ctx) => ({
				look:
					standard === undefined
						? Look
						: standard === "get"
							? (ctx.get(repository as typeof Sales) as never)
							: (ctx.create(repository as typeof Sales) as never),
			}),
		});
		return () =>
			applicationOf({
				name: "office",
				provider: inMemoryProvider(),
				records: { Home },
				entities: { Sale, BulkSale, Delivery },
				repositories: { Deliveries, Found: repository as typeof Sales },
				commands: {
					Office,
					Desk: commandOf({ name: "Desk", useCases: { keep: Keep } }),
				},
				delivery: { repository: Deliveries },
				subscriptions: { keepOnPaid: { on: "Sale.paid", run: "Desk.keep" } },
			} as never);
	};

	test("a repository with no action that writes needs none (#202)", () => {
		expect(declare(SalesRead)).not.toThrow();
	});
	test("neither does a standard use case that reads (#202)", () => {
		expect(declare(Sales, "get")).not.toThrow();
	});
	test("one that may write does, and the error says both ways out (#202)", () => {
		expect(declare(Sales)).toThrow(
			/transaction: true.*only reads.*another command/,
		);
		expect(declare(Sales, "create")).toThrow(/transaction: true/);
	});
	test("so does a repository of a class that extends the entity (#202)", () => {
		expect(declare(BulkSales)).toThrow(/transaction: true/);
	});
});
