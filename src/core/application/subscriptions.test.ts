import { describe, expect, test } from "bun:test";
import type { IRepositoryProvider } from "../../adapters";
import {
	CurrentDelivery,
	DeliveryRejected,
	outboxEvents,
	type SubscriptionSettings,
} from "../../experimental";
import {
	ApplicationConflict,
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	ExceptionLayers,
	entityOf,
	eventOf,
	exceptionOf,
	InvalidApplicationDeclaration,
	inMemoryProvider,
	listOf,
	memoryLogProvider,
	publishEvents,
	recordOf,
	repositoryOf,
	StdUseCases,
	UnregisteredApplicationReference,
	useCaseOf,
	useCasePluginOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { manualClock, memoryPublisher } from "../../testing/index";

const Address = recordOf(
	blueprintOf((ctx) => ({ city: ctx.string, door: ctx.string })),
	{ name: "Address", sensitive: ["door"] },
);

class Payment extends entityOf(
	blueprintOf((ctx) => ({
		shopId: ctx.string,
		amount: ctx.integer,
		status: ctx.string,
		card: ctx.string,
		address: ctx.optional.string,
		home: Address,
		lines: listOf(blueprintOf((line) => ({ sku: line.string }))),
	})),
	{
		sensitive: ["card"],
		change: ["status"],
		emits: () => [Paid],
		onCreate: () => Opened,
	},
) {
	pay() {
		this.change.status("paid");
		this.emit(Paid);
	}
	whisper() {
		this.emit(Undeclared);
	}
}
const Paid: EventDefinition = eventOf("paid", Payment, async () => {});
const Opened: EventDefinition = eventOf("opened", Payment, async () => {});
const Undeclared: EventDefinition = eventOf(
	"whispered",
	Payment,
	async () => {},
);

class Receipt extends entityOf(
	blueprintOf((ctx) => ({ paymentId: ctx.string, shopId: ctx.string })),
) {}

class Echo extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.string })),
	{
		onCreate: () => Heard,
	},
) {}
const Heard: EventDefinition = eventOf("heard", Echo, async () => {});

const Stop = exceptionOf({
	layer: ExceptionLayers.Application,
	name: "Stop",
	message: "stop",
});

const CARD = "4242-4242";
const given = {
	shopId: "north",
	amount: 10,
	status: "open",
	card: CARD,
	home: { city: "Recife", door: "7B" },
	lines: [{ sku: "tea" }],
};

/** Payments whose `paid` runs `Receipts.issue`. */
/** A plugin of an application that takes the name of the standard `report`, and writes in a `run`. */
const reportAPost = useCasePluginOf("report", {
	compile: ({ repository }) => ({
		name: "ReportAPost",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf(() => ({})),
		dependencies: { repository },
		steps: [
			{ run: "write", fn: () => ({}), args: [], as: "written" },
			{ return: {} },
		],
	}),
});

function shop({
	subscriptions = {
		issueOnPaid: {
			on: "Payment.paid",
			run: "Receipts.issue",
			input: { paymentId: "$event.id" },
			context: { shopId: "$event.shopId" },
		},
	} as unknown,
	provider = inMemoryProvider() as IRepositoryProvider,
	deliveries = undefined as IRepositoryProvider | undefined,
	transaction = true,
	events = undefined as unknown,
	settings = {} as object,
	fail = () => undefined as Error | undefined,
	scoped = false,
	reports = false,
	ownReport = false,
	deskContext = blueprintOf((ctx) => ({ shopId: ctx.string })) as object,
} = {}) {
	const ran: { input: unknown; context: unknown; delivery: unknown }[] = [];
	const Payments = repositoryOf({
		entity: Payment,
		actions: ["create", "update", "findById", "count", "aggregate"],
	});
	const Receipts = repositoryOf({
		entity: Receipt,
		actions: ["create", "count"],
		...(scoped ? { scope: { key: "shopId", context: "shopId" } } : {}),
	});
	const Deliveries = deliveriesOf(
		deliveries === undefined ? {} : { provider: deliveries },
	);
	class Open extends useCaseOf({
		name: "Open",
		blueprint: blueprintOf((ctx) => ({ times: ctx.optional.integer })),
		response: blueprintOf((ctx) => ({ id: ctx.string })),
		dependencies: { payments: Payments },
	}) {
		override async execute({ payments = this.dependencies.payments } = {}) {
			const { id } = await payments.create(given);
			return { id };
		}
	}
	class Pay extends useCaseOf({
		name: "Pay",
		blueprint: blueprintOf((ctx) => ({
			id: ctx.string,
			times: ctx.optional.integer,
			fail: ctx.optional.boolean,
			whisper: ctx.optional.boolean,
		})),
		response: blueprintOf((ctx) => ({ done: ctx.boolean })),
		dependencies: { payments: Payments },
	}) {
		override async execute({ payments = this.dependencies.payments } = {}) {
			const payment = await payments.findById(this.input.id);
			if (!payment) throw new Error("not found");
			for (let i = 0; i < (this.input.times ?? 1); i++) payment.pay();
			if (this.input.whisper) payment.whisper();
			await payments.update(payment);
			if (this.input.fail) throw new Error("no");
			return { done: true };
		}
	}
	class Issue extends useCaseOf({
		name: "Issue",
		blueprint: blueprintOf((ctx) => ({
			paymentId: ctx.string,
			count: ctx.optional.integer,
			note: ctx.optional.string,
			nested: ctx.optional.string,
		})),
		response: blueprintOf((ctx) => ({ done: ctx.boolean })),
		context: blueprintOf((ctx) => ({ shopId: ctx.string })),
		dependencies: { receipts: Receipts, delivery: CurrentDelivery },
	}) {
		override async execute({
			receipts = this.dependencies.receipts,
			delivery = this.dependencies.delivery,
		} = {}) {
			ran.push({
				input: JSON.parse(JSON.stringify(this.input)),
				context: { shopId: this.context.shopId },
				delivery: { id: delivery?.id, attempt: delivery?.attempt },
			});
			const error = fail();
			if (error) throw error;
			await receipts.create({
				paymentId: this.input.paymentId,
				shopId: this.context.shopId,
			});
			return { done: true };
		}
	}
	/** How many receipts the shop of the call sees. */
	class Issued extends useCaseOf({
		name: "Issued",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ count: ctx.integer })),
		context: blueprintOf((ctx) => ({ shopId: ctx.string })),
		dependencies: { receipts: Receipts },
	}) {
		override async execute({ receipts = this.dependencies.receipts } = {}) {
			return { count: await receipts.count() };
		}
	}
	const Cashier = commandOf({
		name: "Cashier",
		useCases: { open: Open, pay: Pay },
		...(transaction ? { transaction: true } : {}),
		...(events === undefined ? {} : { events: events as never }),
	});
	const Desk = commandOf({
		name: "Receipts",
		useCases: { issue: Issue },
		context: deskContext as never,
	});
	const log = memoryLogProvider();
	const broker = memoryPublisher();
	const clock = manualClock();
	const App = applicationOf({
		name: "shop",
		provider,
		records: { Address },
		entities: { Payment, Receipt, Delivery },
		repositories: { Payments, Receipts, Deliveries },
		useCases: { Open, Pay, Issue, Issued },
		commands: {
			Cashier,
			Receipts: Desk,
			...(reports
				? {
						// No transaction: it only reads.
						Reports: commandOf({
							name: "Reports",
							useCases: {
								report: StdUseCases.context.report(Payments, {
									by: ["status"],
									give: { total: { sum: "amount" } },
								}),
							},
						}),
					}
				: {}),
		},
		...(ownReport
			? {
					commands: {
						Cashier,
						Receipts: Desk,
						Posts: commandOf({
							name: "Posts",
							useCases: { report: reportAPost.make(Payments, {}) },
						}),
					},
				}
			: {}),
		publishers: { broker },
		delivery: { repository: Deliveries },
		log: { providers: [log], level: "debug" },
		runtime: { clock },
		subscriptions: subscriptions as Record<string, SubscriptionSettings>,
		...settings,
	});
	const rows = async () =>
		(
			await Promise.all(
				["default", "events"].flatMap((queue) =>
					(["pending", "held", "done", "dead"] as const).map((status) =>
						App.repositories.Deliveries.findMany({
							where: { queue, status },
							limit: 100,
						}),
					),
				),
			)
		).flat();
	const opened = async () =>
		(await App.commands.Cashier.execute("open", {})).value.id;
	const issued = async (shopId: string) =>
		(await App.run(Issued, {}, { context: { shopId } })).count;
	return { App, ran, log, broker, clock, rows, opened, issued };
}

const one = (over: object = {}) => ({
	issue: {
		on: "Payment.paid",
		run: "Receipts.issue",
		input: { paymentId: "$event.id" },
		context: { shopId: "$event.shopId" },
		...over,
	},
});

/** The reason an application with `subscriptions` is refused. */
function refused(
	subscriptions: unknown,
	options: object = {},
	type: { new (...args: never[]): Error } = InvalidApplicationDeclaration,
): string {
	let thrown: unknown;
	try {
		shop({ subscriptions, ...options });
	} catch (error) {
		thrown = error;
	}
	expect(thrown).toBeInstanceOf(type);
	return (thrown as Error).message;
}

describe("subscriptions: running", () => {
	test("an event runs the operation, with its input, its context and the delivery (#202)", async () => {
		const { App, ran, opened, rows } = shop();
		const id = await opened();
		await App.commands.Cashier.run("pay", { id });
		expect(ran).toEqual([]);
		expect((await rows()).map((row) => row.toJSON())).toMatchObject([
			{ kind: "subscription", target: "issueOnPaid", queue: "default" },
		]);
		expect((await App.deliveries.drain()).done).toBe(1);
		const [row] = await rows();
		expect(ran).toEqual([
			{
				input: { paymentId: id },
				context: { shopId: "north" },
				delivery: { id: row?.id, attempt: 1 },
			},
		]);
		expect(await App.repositories.Receipts.count()).toBe(1);
	});

	test("a scoped repository takes its tenant from the event (#202)", async () => {
		const { App, opened, issued } = shop({ scoped: true });
		await App.commands.Cashier.run("pay", { id: await opened() });
		expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
		expect(await issued("north")).toBe(1);
		expect(await issued("south")).toBe(0);
	});

	test("a call that fails, or whose commit fails, leaves neither the change nor the delivery (#202)", async () => {
		const memory = inMemoryProvider() as IRepositoryProvider;
		let broken = false;
		const provider = new Proxy(memory, {
			get(target, key, receiver) {
				if (key !== "transaction") return Reflect.get(target, key, receiver);
				return (run: (inside: unknown) => Promise<unknown>) =>
					(target.transaction as (run: unknown) => Promise<unknown>)(
						async (inside: unknown) => {
							const value = await run(inside);
							if (broken) throw new Error("the store is down");
							return value;
						},
					);
			},
		});
		const { App, opened, rows } = shop({ provider });
		const id = await opened();
		await expect(
			App.commands.Cashier.run("pay", { id, fail: true }),
		).rejects.toThrow();
		broken = true;
		await expect(App.commands.Cashier.run("pay", { id })).rejects.toThrow();
		broken = false;
		expect((await App.repositories.Payments.findById(id))?.status).toBe("open");
		expect(await rows()).toEqual([]);
		await App.commands.Cashier.run("pay", { id });
		expect(await rows()).toHaveLength(1);
	});

	test("`execute` stores nothing (#202)", async () => {
		const { App, opened, rows } = shop();
		await App.commands.Cashier.execute("pay", { id: await opened() });
		expect(await rows()).toEqual([]);
	});

	test("each subscription to an event has its own delivery, and one that fails leaves the other alone (#202)", async () => {
		let failing = true;
		const { App, ran, opened, rows, clock } = shop({
			subscriptions: {
				first: one().issue,
				second: {
					...one().issue,
					input: { paymentId: "$event.id", note: "second" },
				},
			},
			fail: () => (failing && ran.length === 1 ? new Error("down") : undefined),
		});
		await App.commands.Cashier.run("pay", { id: await opened() });
		const report = await App.deliveries.drain();
		expect(report).toMatchObject({ done: 1, failed: 1 });
		failing = false;
		clock.advance({ minutes: 5 });
		expect((await App.deliveries.drain()).done).toBe(1);
		expect(ran.map(({ delivery }) => delivery)).toContainEqual({
			id: expect.any(String),
			attempt: 2,
		});
		expect((await rows()).map(({ status }) => String(status))).toEqual([
			"done",
			"done",
		]);
	});

	test("the events of one call are delivered in the order they were raised (#202)", async () => {
		const { App, ran, opened, rows } = shop();
		await App.commands.Cashier.run("pay", { id: await opened(), times: 3 });
		const stored = await rows();
		expect(stored.map(({ status }) => String(status)).sort()).toEqual([
			"held",
			"held",
			"pending",
		]);
		expect((await App.deliveries.drain()).done).toBe(3);
		expect(ran).toHaveLength(3);
	});

	test("subscriptions work beside every policy (#202)", async () => {
		const handled: string[] = [];
		const options = { publisher: "broker", topic: "payments" };
		for (const [events, kinds] of [
			["after-commit", ["subscription"]],
			["manual", ["subscription"]],
			[
				async (raised: readonly { name: string }[]) => {
					handled.push(...raised.map(({ name }) => name));
				},
				["subscription"],
			],
			[publishEvents(options), ["subscription"]],
			[outboxEvents(options), ["publish", "subscription"]],
		] as const) {
			const { App, ran, opened, rows } = shop({ events });
			await App.commands.Cashier.run("pay", { id: await opened() });
			expect((await rows()).map(({ kind }) => String(kind)).sort()).toEqual([
				...kinds,
			]);
			await App.deliveries.drain();
			expect(ran).toHaveLength(1);
		}
		expect(handled).toEqual(["paid"]);
	});

	test("what an operation raises may start another subscription (#202)", async () => {
		const { App, opened, rows } = shop({
			subscriptions: {
				payOnOpened: {
					on: "Payment.opened",
					run: "Cashier.pay",
					input: { id: "$event.id" },
				},
				...one(),
			},
		});
		await App.commands.Cashier.run("open", {});
		await App.deliveries.drain();
		await App.deliveries.drain();
		expect(await App.repositories.Receipts.count()).toBe(1);
		expect(await rows()).toHaveLength(2);
		await opened();
	});

	test("an event raised without being declared is stored after the call, with a warning (#202)", async () => {
		const { App, ran, opened, log, rows } = shop({
			subscriptions: one({ on: "Payment.whispered" }),
			transaction: false,
		});
		await App.start();
		expect(log.entries.map(({ event }) => event)).toContain(
			"subscription-event-undeclared",
		);
		const id = await opened();
		await App.commands.Cashier.run("pay", { id, whisper: true });
		expect(await rows()).toHaveLength(1);
		expect(
			log.entries.filter(({ event }) => event === "subscription-not-atomic"),
		).toHaveLength(1);
		await App.deliveries.drain();
		expect(ran).toHaveLength(1);
		await App.stop();
	});

	test("input that can never fit is given up on at once, without its values in the row (#202)", async () => {
		const { App, ran, opened, rows } = shop({
			subscriptions: one({
				input: { paymentId: "$event.id", count: "$event.status" },
			}),
		});
		await App.commands.Cashier.run("pay", { id: await opened() });
		expect((await App.deliveries.drain()).dead).toBe(1);
		expect(ran).toEqual([]);
		const [row] = await rows();
		expect(String(row?.status)).toBe("dead");
		expect(String(row?.lastError)).toContain("count");
		expect(String(row?.lastError)).not.toContain('"paid"');
		expect(DeliveryRejected).toBeDefined();
	});

	test("no sensitive value is stored with the event (#202)", async () => {
		const { App, opened, rows } = shop();
		await App.commands.Cashier.run("pay", { id: await opened() });
		const stored = JSON.stringify(await rows());
		expect(stored).not.toContain(CARD);
		expect(stored).not.toContain("7B");
	});

	test("its queue needs no settings, and can have them (#202)", async () => {
		const { App, ran, opened } = shop({
			subscriptions: one({ queue: "receipts" }),
		});
		await App.commands.Cashier.run("pay", { id: await opened() });
		expect((await App.deliveries.drain({ queues: ["receipts"] })).done).toBe(1);
		expect(ran).toHaveLength(1);
	});

	test("values nest, with constants and `literal` (#202)", async () => {
		const { App, ran, opened } = shop({
			subscriptions: one({
				input: {
					paymentId: "$event.id",
					count: 3,
					note: { literal: "$event.id" },
					nested: "$event.lines.0.sku",
				},
			}),
		});
		const id = await opened();
		await App.commands.Cashier.run("pay", { id });
		await App.deliveries.drain();
		expect(ran[0]?.input).toEqual({
			paymentId: id,
			count: 3,
			note: "$event.id",
			nested: "tea",
		});
	});
});

describe("subscriptions: declaration", () => {
	test("a command that may raise the event needs a transaction (#202)", () => {
		expect(refused(one(), { transaction: false })).toContain(
			'The command "Cashier" may raise "Payment.paid"',
		);
	});

	test("a report starts in a command without transaction over a subscribed entity (#663)", async () => {
		const { App, opened } = shop({ reports: true });
		await opened();
		const answered = await App.commands.Reports?.execute("report", {});
		expect(answered?.value.items).toEqual([{ status: "open", total: 10 }]);
	});

	test("a plugin named report is not taken for the standard one (#663)", () => {
		expect(refused(one(), { ownReport: true })).toContain(
			'The command "Posts" may raise "Payment.paid"',
		);
	});

	test("subscriptions need `delivery` (#202)", () => {
		expect(refused(one(), { settings: { delivery: undefined } })).toContain(
			"delivery: { repository }",
		);
	});

	test("what is not registered is refused (#202)", () => {
		const of = (over: object) =>
			refused(one(over), {}, UnregisteredApplicationReference);
		expect(of({ on: "Nothing.paid" })).toContain('entity "Nothing"');
		expect(of({ run: "Nothing.issue" })).toContain('command "Nothing"');
		expect(refused(one({ run: "Receipts.burn" }))).toContain(
			'no operation "burn"',
		);
	});

	test.each([
		["no event", { on: "Payment" }, '"<Entity>.<event>"'],
		["no operation", { run: "Receipts." }, '"<Command>.<operation>"'],
		["an unknown key", { when: 1 }, 'no "when"'],
		["an empty queue", { queue: "" }, "name of a queue"],
		[
			"a key the operation has not",
			{ input: { paymentId: "$event.id", nope: 1 } },
			"input.nope is not a key",
		],
		[
			"a required key left out",
			{ input: {} },
			'"Receipts.issue" requires input.paymentId',
		],
		[
			"a key the entity has not",
			{ input: { paymentId: "$event.nope" } },
			'names "nope"',
		],
		[
			"a key of a text",
			{ input: { paymentId: "$event.status.x" } },
			'names "x"',
		],
		["the whole event", { input: { paymentId: "$event" } }, "$event.<key>"],
		[
			"another root",
			{ input: { paymentId: "$input.id" } },
			"not a value of the event",
		],
		[
			"a sensitive key",
			{ input: { paymentId: "$event.card" } },
			"is sensitive",
		],
		[
			"a sensitive key inside a record",
			{ input: { paymentId: "$event.home.door" } },
			"is sensitive",
		],
		[
			"a record that holds a sensitive key",
			{ input: { paymentId: "$event.home" } },
			"holds a sensitive value",
		],
		[
			"a constant the key does not take",
			{ input: { paymentId: "$event.id", count: "three" } },
			"input.count is not a value",
		],
		[
			"a required context left out",
			{ context: undefined },
			"requires context.shopId",
		],
	])("%s is refused (#202)", (_name, over, reason) => {
		expect(refused(one(over))).toContain(reason);
	});

	test("a use case context the command cannot give is refused (#202)", () => {
		const declared = refused(one({ context: { region: "$event.shopId" } }), {
			deskContext: blueprintOf((ctx) => ({ region: ctx.string })),
		});
		expect(declared).toContain("requires context.shopId");
		expect(declared).toContain('command "Receipts" does not declare');
		expect(
			refused(one({ context: {} }), {
				deskContext: blueprintOf((ctx) => ({ shopId: ctx.optional.string })),
			}),
		).toContain("requires context.shopId");
	});

	test("the message never shows the value of a constant (#202)", () => {
		expect(
			refused(one({ input: { paymentId: "$event.id", count: "s3cret" } })),
		).not.toContain("s3cret");
	});

	test("operations that always start one another are refused (#202)", () => {
		const Receipts = repositoryOf({ entity: Echo, actions: ["create"] });
		const Deliveries = deliveriesOf();
		const declare = (guarded: boolean) => {
			const Echoes = commandOf({
				name: "Echoes",
				useCases: {
					echo: useCaseOf({
						name: "EchoIt",
						blueprint: blueprintOf((ctx) => ({ text: ctx.string })),
						response: blueprintOf((ctx) => ({ text: ctx.string })),
						dependencies: { echoes: Receipts },
						errors: [Stop],
						steps: [
							...(guarded
								? [
										{
											ensure: "equals",
											value: "$input.text",
											other: "go",
											error: Stop,
										},
									]
								: []),
							{ build: Echo, values: { text: "$input.text" }, as: "echo" },
							{ create: "echoes", value: "$echo" },
							{ return: { text: "$echo.text" } },
						] as never,
					}) as never,
				},
				transaction: true,
			});
			return applicationOf({
				name: "echo",
				provider: inMemoryProvider(),
				entities: { Echo, Delivery },
				repositories: { Receipts, Deliveries },
				commands: { Echoes },
				delivery: { repository: Deliveries },
				subscriptions: {
					again: {
						on: "Echo.heard",
						run: "Echoes.echo",
						input: { text: "$event.text" },
					},
				},
			} as never);
		};
		expect(() => declare(false)).toThrow(/"again" -> "again".*without end/);
		expect(() => declare(true)).not.toThrow();
	});
});

describe("subscriptions: an application", () => {
	test("describe gives them, and an application without any gives none (#202)", () => {
		const { App } = shop({ subscriptions: one({ queue: "receipts" }) });
		expect(App.describe().subscriptions).toEqual({
			issue: { ...one({ queue: "receipts" }).issue, from: "shop" },
		});
		expect(
			shop({ subscriptions: undefined }).App.describe().subscriptions,
		).toBeDefined();
		expect("subscriptions" in shop({ subscriptions: {} }).App.describe()).toBe(
			false,
		);
	});

	test("one that extends another inherits its subscriptions (#202)", async () => {
		const { App } = shop();
		const Outer = applicationOf({
			name: "outer",
			provider: inMemoryProvider(),
			extends: [App],
		});
		expect(Outer.describe().subscriptions).toMatchObject({
			issueOnPaid: { from: "shop" },
		});
		const { id } = (await Outer.commands.Cashier.run("open", {})) as {
			id: string;
		};
		await Outer.commands.Cashier.run("pay", { id });
		expect((await Outer.deliveries.drain()).done).toBe(1);
		expect(await Outer.repositories.Receipts.count()).toBe(1);
	});

	test("a name two applications declare is refused (#202)", () => {
		const { App } = shop();
		expect(() =>
			applicationOf({
				name: "outer",
				provider: inMemoryProvider(),
				extends: [App],
				subscriptions: { issueOnPaid: one().issue },
			}),
		).toThrow(ApplicationConflict);
	});
});
