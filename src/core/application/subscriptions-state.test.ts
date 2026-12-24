import { describe, expect, spyOn, test } from "bun:test";
import { Type } from "typebox";
import type { IRepositoryProvider } from "../../adapters";
import {
	jobOf,
	outboxEvents,
	type SubscriptionSettings,
} from "../../experimental";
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
	TenantMismatch,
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

describe("the tenant of a stored event (#202)", () => {
	const ScopedSales = repositoryOf({
		entity: Sale,
		actions: ["create", "update", "count"],
		scope: { key: "shopId", context: "shopId" },
	});
	const response = blueprintOf(() => ({ sale: Sale }));
	const context = blueprintOf((ctx) => ({ shopId: ctx.string }));
	const policies = {
		subscriptions: {
			events: undefined,
			subscriptions: { noteOnPaid: onPaid },
		},
		outboxEvents: {
			events: outboxEvents({ publisher: "broker", topic: "sales" }),
			subscriptions: {},
		},
		nothing: { events: undefined, subscriptions: {} },
	};

	/** A call of the shop `north` that runs `act`, itself or in a use case it calls. */
	function north(
		act: (sales: Writes) => Promise<Sale>,
		policy: keyof typeof policies,
		{
			outer = false,
			repository = ScopedSales as unknown as typeof Sales,
			scopedToo = false,
		} = {},
	) {
		class Sell extends useCaseOf({
			name: "Sell",
			blueprint: nothing,
			response,
			context,
			dependencies: {
				sales: repository,
				...(scopedToo ? { scoped: ScopedSales } : {}),
			} as { sales: typeof repository },
		}) {
			override async execute({ sales = this.dependencies.sales } = {}) {
				return { sale: await act(sales as unknown as Writes) };
			}
		}
		/** Raises the event itself, with no repository of its own. */
		class Outer extends useCaseOf({
			name: "Outer",
			blueprint: nothing,
			response,
			context,
			dependencies: { sell: Sell },
		}) {
			override async execute({ sell = this.dependencies.sell } = {}) {
				const { sale } = await sell({});
				const own = sale as Sale;
				own.change.shopId("south");
				own.paid();
				return { sale: own };
			}
		}
		class Keep extends useCaseOf({
			name: "Keep",
			blueprint: blueprintOf((ctx) => ({ status: ctx.string })),
			response: done,
			context,
		}) {
			override async execute() {
				return { done: true };
			}
		}
		const { events, subscriptions } = policies[policy];
		const App = applicationOf({
			name: "north",
			provider: inMemoryProvider(),
			records: { Home },
			entities: { Sale, Delivery },
			repositories: {
				Sales: repository,
				Deliveries,
				...(scopedToo ? { ScopedSales } : {}),
			},
			useCases: { Sell },
			commands: {
				Till: commandOf({
					name: "Till",
					useCases: { sell: outer ? Outer : Sell },
					transaction: true,
					...(events === undefined ? {} : { events }),
				}),
				Desk: commandOf({ name: "Desk", useCases: { keep: Keep } }),
			},
			publishers: { broker: memoryPublisher() },
			delivery: { repository: Deliveries },
			subscriptions: subscriptions as Record<string, SubscriptionSettings>,
		} as never) as unknown as {
			commands: {
				Till: { run(op: string, input: object, o: object): Promise<unknown> };
			};
			repositories: {
				Deliveries: { findMany(query: object): Promise<unknown[]> };
			};
		};
		const run = () =>
			App.commands.Till.run("sell", {}, { context: { shopId: "north" } });
		const deliveries = async () =>
			(
				await Promise.all(
					["default", "events"].map((queue) =>
						App.repositories.Deliveries.findMany({
							where: { queue, status: "pending" },
						}),
					),
				)
			).flat().length;
		return { run, deliveries };
	}

	const moved = {
		"a change while the create is pending": async (sales: Writes) => {
			const sale = new Sale(given);
			sale.paid();
			const pending = sales.create(sale);
			await 0;
			sale.change.shopId("south");
			await pending;
			return new Sale(given);
		},
		"a change while the update is pending": async (sales: Writes) => {
			const sale = new Sale(given);
			await sales.create(sale);
			sale.paid();
			const pending = sales.update(sale);
			await 0;
			sale.change.shopId("south");
			await pending;
			return new Sale(given);
		},
		"a change after the write, on the entity it returns": async (
			sales: Writes,
		) => {
			const sale = new Sale(given);
			await sales.create(sale);
			sale.change.shopId("south");
			sale.paid();
			return sale;
		},
		"a change whose error the use case catches": async (sales: Writes) => {
			const sale = new Sale(given);
			sale.paid();
			const pending = sales.create(sale);
			await 0;
			sale.change.shopId("south");
			try {
				await pending;
			} catch {}
			return new Sale(given);
		},
	};
	const stay = async (sales: Writes) => {
		const sale = new Sale(given);
		sale.paid();
		return sales.create(sale);
	};

	for (const policy of ["subscriptions", "outboxEvents"] as const) {
		for (const [name, act] of Object.entries(moved)) {
			test(`${policy}: ${name} rolls the call back (#202)`, async () => {
				const { run, deliveries } = north(act, policy);
				const error = await run().then(
					() => undefined,
					(thrown: unknown) => thrown,
				);
				expect(error).toBeInstanceOf(TenantMismatch);
				expect(await deliveries()).toBe(0);
			});
		}
		test(`${policy}: so does one in a use case that only calls another (#202)`, async () => {
			const { run, deliveries } = north(stay, policy, { outer: true });
			await expect(run()).rejects.toThrow(TenantMismatch);
			expect(await deliveries()).toBe(0);
		});
		test(`${policy}: the events of the tenant of the call are stored (#202)`, async () => {
			const { run, deliveries } = north(stay, policy);
			await run();
			expect(await deliveries()).toBeGreaterThan(0);
		});
	}

	test("a call that stores no event is left as it was (#202)", async () => {
		const act = moved["a change after the write, on the entity it returns"];
		const { run } = north(act, "nothing");
		expect(await run()).toBeDefined();
	});

	test("an entity an unscoped repository wrote is not refused for a scoped one of its class (#202)", async () => {
		const act = moved["a change after the write, on the entity it returns"];
		const { run, deliveries } = north(act, "subscriptions", {
			repository: Sales,
			scopedToo: true,
		});
		await run();
		expect(await deliveries()).toBe(1);
	});

	test("refusing an event of another tenant says so (#202)", async () => {
		const { run } = north(stay, "subscriptions", { outer: true });
		await expect(run()).rejects.toThrow(/event/);
	});

	test("an unscoped repository does not say the tenant (#202)", async () => {
		const act = moved["a change after the write, on the entity it returns"];
		const { run, deliveries } = north(act, "subscriptions", {
			repository: Sales,
		});
		await run();
		expect(await deliveries()).toBe(1);
	});
});

describe("subscriptions beside jobs (#202)", () => {
	const ran: string[] = [];
	class Print extends useCaseOf({
		name: "Print",
		blueprint: blueprintOf((ctx) => ({ status: ctx.string })),
		response: done,
	}) {
		override async execute() {
			ran.push(this.input.status);
			return { done: true };
		}
	}
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: nothing,
		response: done,
		dependencies: { print: jobOf("print", Print), sales: Sales },
		steps: [
			{ enqueue: "print", input: { status: { literal: "asked" } } },
			{ return: { done: true } },
		],
	}) {}
	class Pay extends useCaseOf({
		name: "Pay",
		blueprint: nothing,
		response: done,
		dependencies: { print: jobOf("print", Print), sales: Sales },
	}) {
		override async execute({
			sales = this.dependencies.sales,
			print = this.dependencies.print,
		} = {}) {
			const sale = new Sale(given);
			sale.paid();
			await sales.create(sale);
			await print.enqueue({ status: "paid" });
			return { done: true };
		}
	}

	test("a call stores both in its transaction, and a drain runs both (#202)", async () => {
		ran.length = 0;
		const App = applicationOf({
			name: "both",
			provider: inMemoryProvider(),
			records: { Home },
			entities: { Sale, Delivery },
			repositories: { Sales, Deliveries },
			useCases: { Print },
			commands: {
				// Its steps raise no event, so it needs no transaction.
				Asks: commandOf({ name: "Asks", useCases: { ask: Ask } }),
				Pays: commandOf({
					name: "Pays",
					useCases: { pay: Pay },
					transaction: true,
				}),
				Prints: commandOf({ name: "Prints", useCases: { print: Print } }),
			},
			delivery: { repository: Deliveries },
			queues: { slow: { concurrency: 1 } },
			jobs: { print: { run: Print, queue: "slow" } },
			subscriptions: {
				printOnPaid: {
					on: "Sale.paid",
					run: "Prints.print",
					input: { status: "$event.status" },
					queue: "mail",
				},
			},
		});
		await App.commands.Asks.run("ask", {});
		await App.commands.Pays.run("pay", {});
		expect(await App.deliveries.drain()).toMatchObject({ done: 3, dead: 0 });
		expect(ran.sort()).toEqual(["asked", "open", "paid"]);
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

describe("the dates of an event only a change or a delete raises (#202)", () => {
	class Bill extends entityOf(
		blueprintOf((ctx) => ({ status: ctx.string })),
		{
			change: ["status"],
			onCreate: () => Mixed,
			onUpdate: () => [Changed, Mixed, Told],
			onDelete: () => Gone,
			emits: () => Told,
		},
	) {}
	const Changed: EventDefinition = eventOf("changed", Bill);
	const Gone: EventDefinition = eventOf("gone", Bill);
	const Mixed: EventDefinition = eventOf("mixed", Bill);
	const Told: EventDefinition = eventOf("told", Bill);
	const Bills = repositoryOf({
		entity: Bill,
		actions: ["create", "update", "delete"],
	});
	const at: string[] = [];
	class Mark extends useCaseOf({
		name: "Mark",
		blueprint: blueprintOf((ctx) => ({ at: ctx.string })),
		response: done,
	}) {
		override async execute() {
			at.push(this.input.at);
			return { done: true };
		}
	}
	class Work extends useCaseOf({
		name: "Work",
		blueprint: nothing,
		response: done,
		dependencies: { bills: Bills },
	}) {
		override async execute({ bills = this.dependencies.bills } = {}) {
			const bill = await bills.create({ status: "open" });
			bill.change.status("paid");
			await bills.update(bill);
			await bills.delete(bill);
			return { done: true };
		}
	}
	const declare = (event: string, key: string) =>
		applicationOf({
			name: "bills",
			provider: inMemoryProvider(),
			entities: { Bill, Delivery },
			repositories: { Bills, Deliveries },
			commands: {
				Work: commandOf({
					name: "Work",
					useCases: { work: Work },
					transaction: true,
				}),
				Desk: commandOf({ name: "Desk", useCases: { mark: Mark } }),
			},
			delivery: { repository: Deliveries },
			subscriptions: {
				mark: {
					on: `Bill.${event}`,
					run: "Desk.mark",
					input: { at: `$event.${key}` },
				},
			},
		});

	test.each([
		["changed", "updatedAt"],
		["gone", "deletedAt"],
	])("%s takes %s, and the operation gets it (#202)", async (event, key) => {
		at.length = 0;
		const App = declare(event, key);
		await App.commands.Work.run("work", {});
		expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
		expect(at).toEqual([expect.stringMatching(/^\d{4}-/)]);
	});
	test.each([
		["changed", "deletedAt"],
		["gone", "updatedAt"],
		["mixed", "updatedAt"],
		["told", "updatedAt"],
	])("%s does not take %s (#202)", (event, key) => {
		expect(() => declare(event, key)).toThrow(/may not have/);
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
