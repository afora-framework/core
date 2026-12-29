import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import type { IRepositoryProvider } from "../../adapters";
import {
	eventPolicyDescriptionOf,
	outboxEvents,
	type PublishedDelivery,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	CommandEventFailed,
	commandOf,
	type EventDefinition,
	ExceptionLayers,
	entityOf,
	eventOf,
	eventPolicyOf,
	exceptionOf,
	type IEventPublisher,
	InvalidApplicationDeclaration,
	InvalidCommandDeclaration,
	InvalidEventPolicy,
	inMemoryProvider,
	propertyOf,
	providerFrom,
	repositoryOf,
	StdEventPolicies,
	UnregisteredApplicationReference,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { Password } from "../../std/properties/password";
import { memoryPublisher } from "../../testing/index";

const handled: string[] = [];
let failing: string | undefined;

class Order extends entityOf(
	blueprintOf((ctx) => ({ item: ctx.string, secret: ctx.password })),
	{ onCreate: () => Placed, onUpdate: () => Changed, change: ["item"] },
) {}
const handlerOf = (name: string) => async () => {
	if (failing === name) throw new Error(`${name} failed`);
	handled.push(name);
};
const Placed: EventDefinition = eventOf("placed", Order, handlerOf("placed"));
const Changed: EventDefinition = eventOf(
	"changed",
	Order,
	handlerOf("changed"),
);

const policy = { publisher: "broker", topic: "orders/{id}" };

/** An application whose orders raise `placed`, then `changed` twice. */
function shop(
	events: unknown = outboxEvents(policy),
	{
		provider = inMemoryProvider() as IRepositoryProvider,
		deliveries = undefined as IRepositoryProvider | undefined,
		settings = {} as object,
	} = {},
) {
	const Orders = repositoryOf({
		entity: Order,
		actions: ["create", "update", "count"],
	});
	const Deliveries = deliveriesOf(
		deliveries === undefined ? {} : { provider: deliveries },
	);
	class Place extends useCaseOf({
		name: "Place",
		blueprint: blueprintOf((ctx) => ({
			item: ctx.string,
			fail: ctx.optional.boolean,
			quiet: ctx.optional.boolean,
		})),
		response: blueprintOf((ctx) => ({ id: ctx.optional.id })),
		dependencies: { orders: Orders },
	}) {
		override async execute({ orders = this.dependencies.orders } = {}) {
			if (this.input.quiet) return {};
			const secret = (await Password.hash("Str0ng!Pass")).value;
			const order = await orders.create({ item: this.input.item, secret });
			order.change.item(`${this.input.item}!`);
			await orders.update(order);
			order.change.item(`${this.input.item}!!`);
			await orders.update(order);
			if (this.input.fail) throw new Error("no stock");
			return { id: order.id };
		}
	}
	const Shop = commandOf({
		name: "Shop",
		useCases: { place: Place },
		transaction: true,
		events: events as never,
	});
	const broker = memoryPublisher();
	const declared = {
		name: "shop",
		provider,
		entities: { Order, Delivery },
		repositories: { Orders, Deliveries },
		useCases: { Place },
		commands: { Shop },
		publishers: { broker },
		delivery: { repository: Deliveries },
		...settings,
	};
	const build = () => applicationOf(declared);
	const rows = async (app: ReturnType<typeof build>, queue = "events") => {
		const found = [];
		for (const status of ["pending", "held"] as const) {
			found.push(
				...(await app.repositories.Deliveries.findMany({
					where: { queue, status },
					orderBy: [{ key: "dueAt" }],
				})),
			);
		}
		// The chain of the call: the one that may run, then what follows each.
		const chain = found.filter((row) => row.status === "pending");
		for (const row of chain) {
			const next = found.find((other) => other.id === row.next);
			if (next) chain.push(next);
		}
		expect(chain).toHaveLength(found.length);
		return chain;
	};
	return { build, rows, broker, declared, Shop, Deliveries, Orders };
}

const reset = () => {
	handled.length = 0;
	failing = undefined;
};
const failed = (error: unknown) => error as Error & { details: never };
const never = () => {
	throw new Error("should have thrown");
};

const reasonOf = (build: () => unknown) => {
	try {
		build();
	} catch (error) {
		return error as Error;
	}
	throw new Error("should have thrown");
};

describe("outboxEvents: what a call stores", () => {
	test("one delivery per event, in order, with the published event as payload (#334)", async () => {
		reset();
		const { build, rows, broker } = shop();
		const app = build();
		const { id } = await app.commands.Shop.run("place", { item: "pen" });
		const stored = await rows(app);
		expect(
			stored.map((row) => [row.kind, row.target, row.queue, row.status]),
		).toEqual([
			["publish", "broker", "events", "pending"],
			["publish", "broker", "events", "held"],
			["publish", "broker", "events", "held"],
		]);
		const payloads = stored.map(
			(row) => row.payload as { topic: string; event: { name: string } },
		);
		expect(payloads.map((payload) => payload.event.name)).toEqual([
			"placed",
			"changed",
			"changed",
		]);
		expect(payloads[0]).toMatchObject({
			topic: `orders/${id}`,
			event: {
				command: "Shop",
				operation: "place",
				entity: { id, secret: "********" },
			},
		});
		expect(JSON.stringify(payloads)).not.toContain("argon2");
		// Stored, not published: the deliveries of the application do that.
		expect(broker.published).toEqual([]);
		expect(handled).toEqual(["placed", "changed", "changed"]);
	});

	test("a call whose use case fails stores nothing (#334)", async () => {
		reset();
		const { build, rows } = shop();
		const app = build();
		const error = await app.commands.Shop.run("place", {
			item: "pen",
			fail: true,
		}).then(never, failed);
		expect(error.message).toContain("no stock");
		expect(await rows(app)).toEqual([]);
		expect(handled).toEqual([]);
	});

	test("a commit that fails after the write leaves no row (#334)", async () => {
		reset();
		const inner = inMemoryProvider();
		let written = 0;
		let commits = false;
		// Runs the call to its end, writes included, then fails to commit.
		const provider: IRepositoryProvider = {
			...inner,
			transaction: <Result>(
				work: (scoped: IRepositoryProvider) => Promise<Result>,
			) =>
				(inner.transaction as NonNullable<IRepositoryProvider["transaction"]>)(
					async (scoped) => {
						const counting: IRepositoryProvider = {
							...scoped,
							insert: (context, data) => {
								written += 1;
								return scoped.insert(context, data);
							},
						};
						const value = await work(counting);
						if (!commits) throw new Error("commit failed");
						return value;
					},
				),
		};
		const { build, rows } = shop(undefined, { provider });
		const app = build();
		const error = await app.commands.Shop.run("place", { item: "pen" }).then(
			never,
			failed,
		);
		expect(error.message).toContain("commit failed");
		expect(error).not.toBeInstanceOf(CommandEventFailed);
		// The order and its three deliveries were written before the commit.
		expect(written).toBe(4);
		expect(await rows(app)).toEqual([]);
		expect(await app.repositories.Orders.count()).toBe(0);
		expect(handled).toEqual([]);

		commits = true;
		await app.commands.Shop.run("place", { item: "pen" });
		expect(await rows(app)).toHaveLength(3);
		expect(await app.repositories.Orders.count()).toBe(1);
	});

	test("a failure of inTransaction rolls the call back and passes as it is (#334)", async () => {
		reset();
		const Refused = exceptionOf({
			layer: ExceptionLayers.Event,
			name: "Refused",
			message: "refused",
		});
		const refusing = eventPolicyOf({
			name: "refusing",
			inTransaction: async (events, info) => {
				await info.deliveries.write(
					events.map(() => ({
						kind: "publish",
						queue: "events",
						target: "broker",
						payload: null,
					})),
				);
				throw new Refused({ source: "refusing" });
			},
			handle: () => {
				handled.push("handle");
			},
		});
		const { build, rows } = shop(refusing());
		const app = build();
		const error = await app.commands.Shop.run("place", { item: "pen" }).then(
			never,
			failed,
		);
		expect(error).toBeInstanceOf(Refused);
		expect(await rows(app)).toEqual([]);
		expect(await app.repositories.Orders.count()).toBe(0);
		expect(handled).toEqual([]);
	});

	test("events limits the names, queue names the queue, handle: false skips the handlers (#334)", async () => {
		reset();
		const { build, rows } = shop(
			outboxEvents({
				...policy,
				events: ["placed"],
				queue: "slow",
				handle: false,
			}),
		);
		const app = build();
		await app.commands.Shop.run("place", { item: "pen" });
		expect(await rows(app)).toEqual([]);
		const stored = await rows(app, "slow");
		expect(stored).toHaveLength(1);
		expect(handled).toEqual([]);
	});

	test("a call without events writes nothing, and execute stores nothing (#334)", async () => {
		reset();
		const { build, rows } = shop();
		const app = build();
		await app.commands.Shop.run("place", { item: "pen", quiet: true });
		expect(await rows(app)).toEqual([]);
		const { events } = await app.commands.Shop.execute("place", {
			item: "pen",
		});
		expect(events).toHaveLength(3);
		expect(await rows(app)).toEqual([]);
	});

	test("a handler that fails after the commit keeps the deliveries (#334)", async () => {
		reset();
		failing = "changed";
		const { build, rows } = shop();
		const app = build();
		const error = await app.commands.Shop.run("place", { item: "pen" }).then(
			never,
			failed,
		);
		expect(error).toBeInstanceOf(CommandEventFailed);
		expect(error.details).toEqual({
			operation: "place",
			event: "changed",
			handled: 1,
			remaining: 1,
		} as never);
		expect(await rows(app)).toHaveLength(3);
	});

	test("an application that extends another stores through its delivery (#334)", async () => {
		reset();
		const { build, rows } = shop();
		const base = build();
		const app = applicationOf({
			name: "more",
			extends: [base],
		}) as unknown as typeof base;
		expect(app.describe().delivery).toEqual({
			from: "shop",
			repository: "Deliveries",
		});
		await app.commands.Shop.run("place", { item: "pen" });
		expect(await rows(app)).toHaveLength(3);
	});
});

describe("outboxEvents: what is refused", () => {
	test("a command without transaction: true (#334)", () => {
		const { Shop } = shop();
		const error = reasonOf(() =>
			commandOf({
				name: "Shop",
				useCases: Shop.useCases,
				events: outboxEvents(policy),
			}),
		);
		expect(error).toBeInstanceOf(InvalidCommandDeclaration);
		expect(error.message).toContain("needs transaction: true");
	});

	test("deliveries on another provider than the repositories (#334)", () => {
		const { build } = shop(undefined, { deliveries: inMemoryProvider() });
		const error = reasonOf(build);
		expect(error).toBeInstanceOf(InvalidCommandDeclaration);
		expect(error.message).toContain("share one provider");
	});

	test("a provider without transactions (#334)", () => {
		const { transaction: _, ...rest } = inMemoryProvider();
		const without = {
			...rest,
			capabilities: { ...rest.capabilities, transactions: false },
		} as IRepositoryProvider;
		const error = reasonOf(shop(undefined, { provider: without }).build);
		expect(error).toBeInstanceOf(InvalidCommandDeclaration);
		expect(error.message).toContain("does not support transactions");
	});

	test("a provider made on start without transactions, on start (#334)", async () => {
		const { transaction: _, ...rest } = inMemoryProvider();
		const without = {
			...rest,
			capabilities: { ...rest.capabilities, transactions: false },
		} as IRepositoryProvider;
		const { build } = shop(undefined, {
			provider: providerFrom(() => without) as unknown as IRepositoryProvider,
		});
		const error = await build().start({ register: false }).then(never, failed);
		expect(error).toBeInstanceOf(InvalidCommandDeclaration);
	});

	test("an application without delivery, and a command outside one (#334)", async () => {
		const { build, Shop } = shop(undefined, {
			settings: { delivery: undefined },
		});
		const error = reasonOf(build);
		expect(error).toBeInstanceOf(InvalidCommandDeclaration);
		expect(error.message).toContain("applicationOf({ delivery");
		const alone = await Shop.run("place", { item: "pen" }).then(never, failed);
		expect(alone).toBeInstanceOf(InvalidCommandDeclaration);
		expect(alone.message).toContain("applicationOf({ delivery })");
	});

	test("a publisher the application does not declare (#334)", () => {
		const { build } = shop(undefined, { settings: { publishers: {} } });
		expect(reasonOf(build)).toBeInstanceOf(UnregisteredApplicationReference);
	});

	test("a delivery whose repository cannot store deliveries (#334)", () => {
		const { declared, Orders, Deliveries } = shop();
		const refused = (delivery: unknown, settings: object = {}) =>
			reasonOf(() =>
				applicationOf({ ...declared, ...settings, delivery } as never),
			);
		expect(refused({})).toBeInstanceOf(InvalidApplicationDeclaration);
		expect(refused({ repository: Orders }).message).toContain("not versioned");
		expect(refused({ repository: deliveriesOf() })).toBeInstanceOf(
			UnregisteredApplicationReference,
		);
		const Partial = repositoryOf({ entity: Delivery, actions: ["create"] });
		expect(
			refused(
				{ repository: Partial },
				{ repositories: { Orders, Deliveries: Partial } },
			).message,
		).toContain("it has no findById");
		const Scoped = repositoryOf({
			entity: Delivery,
			actions: deliveriesOf().actions,
			indexes: { byDue: { where: ["queue", "status"], orderBy: "dueAt" } },
			scope: { key: "target", context: "projectId" },
		});
		expect(
			refused(
				{ repository: Scoped },
				{ repositories: { Orders, Deliveries: Scoped } },
			).message,
		).toContain("it has a scope");
		for (const retention of [{ hours: 1 }, { days: -1 }, { weeks: 1 }, 7]) {
			expect(refused({ repository: Deliveries, retention }).message).toContain(
				"at least one day",
			);
		}
	});

	test("a retention under one day or over 100 years (#334)", () => {
		const { declared, Deliveries } = shop();
		const keep = (retention: object) => () =>
			applicationOf({
				...declared,
				delivery: { repository: Deliveries, retention },
			});
		for (const retention of [
			{ hours: 23 },
			{ days: 36_500, seconds: 1 },
			{ days: 1_000_000_000 },
		]) {
			expect(keep(retention)).toThrow(
				"at least one day, and 100 years at most",
			);
		}
		expect(keep({ days: 36_500 })).not.toThrow();
	});

	test("options it does not take (#334)", () => {
		const bad = (options: object, message: string) => {
			const error = reasonOf(() =>
				outboxEvents({ ...policy, ...options } as never),
			);
			expect(error).toBeInstanceOf(InvalidEventPolicy);
			expect(error.message).toContain(message);
		};
		bad({ publisher: "a-b" }, "outboxEvents.publisher");
		bad({ topic: "{nope}" }, "unknown placeholder {nope}");
		bad({ queue: "" }, "outboxEvents.queue");
		bad({ onPublishError: "log" }, 'no option "onPublishError"');
		expect(() =>
			eventPolicyOf({
				name: "bad",
				handle: () => {},
				inTransaction: 1 as never,
			}),
		).toThrow("inTransaction to be a function");
	});
});

describe("outboxEvents: no silent way around it", () => {
	test("a policy called from a handler throws instead of losing the events (#334)", async () => {
		reset();
		const { build } = shop(async (events: never, info: never) => {
			await outboxEvents(policy)(events, info);
		});
		const error = await build()
			.commands.Shop.run("place", { item: "pen" })
			.then(never, failed);
		expect(error).toBeInstanceOf(CommandEventFailed);
		const cause = error.cause as Error;
		expect(cause).toBeInstanceOf(InvalidEventPolicy);
		expect(cause.message).toContain("give it directly as `events`");
		expect(handled).toEqual([]);
	});

	test("so does any policy with inTransaction, and not one without (#334)", async () => {
		reset();
		const ran: string[] = [];
		const storing = eventPolicyOf({
			name: "storing",
			inTransaction: () => {},
			handle: () => void ran.push("storing"),
		});
		const plain = eventPolicyOf({
			name: "plain",
			handle: () => void ran.push("plain"),
		});
		const wrapped = (inner: typeof plain) =>
			shop((events: never, info: never) => inner()(events, info)).build();
		const error = await wrapped(storing)
			.commands.Shop.run("place", { item: "pen" })
			.then(never, failed);
		expect(error.cause).toBeInstanceOf(InvalidEventPolicy);
		await wrapped(plain).commands.Shop.run("place", { item: "pen" });
		await shop(storing()).build().commands.Shop.run("place", { item: "pen" });
		expect(ran).toEqual(["plain", "storing"]);
	});

	test("app.with refuses to replace the repository of delivery (#334)", async () => {
		reset();
		const { build, rows, declared } = shop();
		const app = build();
		const fake = { create: async () => never() } as never;
		const every = Object.fromEntries(
			[
				"findById",
				"findByKey",
				"findMany",
				"count",
				"create",
				"update",
				"delete",
			].map((action) => [action, async () => never()]),
		) as never;
		for (const replace of [
			() => app.with({ repositories: { Deliveries: fake } }),
			() =>
				app.with({ repositories: { Deliveries: every } }, { complete: true }),
			() => app.extend().with({ repositories: { Deliveries: fake } }),
			// Replaced before it became the repository of a delivery.
			() =>
				applicationOf({
					name: "later",
					extends: [
						applicationOf({
							...declared,
							delivery: undefined,
							commands: {},
						} as never).with({
							repositories: { Deliveries: fake },
						} as never),
					],
					delivery: declared.delivery,
				} as never),
		]) {
			const error = reasonOf(replace);
			expect(error).toBeInstanceOf(InvalidApplicationDeclaration);
			expect(error.message).toContain("testApplicationOf");
		}
		const other = app.with({ repositories: { Orders: {} } });
		await other.commands.Shop.run("place", { item: "pen" });
		expect(await rows(app)).toHaveLength(3);
	});

	test("a publisher with a third parameter of its own still implements IEventPublisher (#334)", () => {
		class Mqtt implements IEventPublisher {
			publish(_topic: string, _event: object, _options?: { qos: number }) {}
		}
		class Once implements IEventPublisher {
			publish(_topic: string, _event: object, delivery?: PublishedDelivery) {
				return void delivery?.id;
			}
		}
		const { declared } = shop();
		for (const broker of [new Mqtt(), new Once()]) {
			expect(() =>
				applicationOf({ ...declared, publishers: { broker } }),
			).not.toThrow();
		}
	});

	/** An application whose entity holds any JSON, and what its publisher got. */
	const documents = () => {
		class Doc extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string, data: ctx.json })),
			{ onCreate: () => Written },
		) {}
		const Written: EventDefinition = eventOf("written", Doc);
		const Docs = repositoryOf({ entity: Doc, actions: ["create"] });
		const Deliveries = deliveriesOf();
		/** Returns a new document it never stores, whose events still count. */
		class Make extends useCaseOf({
			name: "make",
			blueprint: blueprintOf((ctx) => ({ title: ctx.string, data: ctx.json })),
			response: blueprintOf(() => ({ doc: Doc })),
			dependencies: { docs: Docs },
		}) {
			override async execute() {
				return { doc: new Doc(this.input) };
			}
		}
		const Write = commandOf({
			name: "Write",
			useCases: (ctx) => ({ write: ctx.create(Docs), make: Make }),
			transaction: true,
			events: outboxEvents(policy),
		});
		const got: { readonly entity: unknown }[] = [];
		const app = applicationOf({
			name: "docs",
			provider: inMemoryProvider(),
			entities: { Doc, Delivery },
			repositories: { Docs, Deliveries },
			commands: { Write },
			publishers: {
				broker: {
					publish: (_topic, event) => {
						got.push(event);
					},
				},
			},
			delivery: { repository: Deliveries },
		});
		return { app, got };
	};

	test("stores text that is not well formed as text a store takes (#334)", async () => {
		const { app, got } = documents();
		// Not stored: a repository refuses to write half a surrogate pair.
		await app.commands.Write.run("make", {
			title: "a\ud800b",
			data: { "k\udfff": "\\ud800 \ud83d\ude00" },
		});
		expect((await app.deliveries.drain()).done).toBe(1);
		expect(got.map(({ entity }) => entity)).toEqual([
			expect.objectContaining({
				title: "a\ufffdb",
				data: { "k\ufffd": "\\ud800 \ud83d\ude00" },
			}),
		]);
	});

	test("an entity as deep as one may be reaches the publisher whole (#334)", async () => {
		const { app, got } = documents();
		const nested = (levels: number) => {
			let value: object = { end: true };
			for (let level = 1; level < levels; level++) value = { a: value };
			return value;
		};
		for (const levels of [997, 998, 1000]) {
			const data = nested(levels);
			await app.commands.Write.run("write", { title: "deep", data } as never);
			expect((await app.deliveries.drain()).done).toBe(1);
			const { entity } = got.at(-1) as { entity: { data: unknown } };
			expect(JSON.stringify(entity.data)).toBe(JSON.stringify(data));
		}
		await expect(
			app.commands.Write.run("write", {
				title: "deeper",
				data: nested(1001),
			} as never),
		).rejects.toThrow();
	});

	test("an entity JSON cannot hold rolls the call back (#334)", async () => {
		const Size = propertyOf({ name: "size", schema: Type.BigInt() });
		class Big extends entityOf(
			blueprintOf(() => ({ size: Size })),
			{
				onCreate: () => Grown,
			},
		) {}
		const Grown: EventDefinition = eventOf("grown", Big);
		const Bigs = repositoryOf({ entity: Big, actions: ["create", "count"] });
		const Deliveries = deliveriesOf();
		const Grow = commandOf({
			name: "Grow",
			useCases: (ctx) => ({ grow: ctx.create(Bigs) }),
			transaction: true,
			events: outboxEvents(policy),
		});
		const app = applicationOf({
			name: "bigs",
			provider: inMemoryProvider(),
			entities: { Big, Delivery },
			repositories: { Bigs, Deliveries },
			commands: { Grow },
			publishers: { broker: memoryPublisher() },
			delivery: { repository: Deliveries },
		});
		await app.commands.Grow.run("grow", { size: 1n } as never).then(
			never,
			failed,
		);
		expect(await app.repositories.Bigs.count()).toBe(0);
	});
});

describe("outboxEvents: tenants and queues", () => {
	test("a use case on a scoped repository stores the events of its tenant (#334)", async () => {
		class Entry extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string, slug: ctx.string })),
			{ unique: ["slug"], onCreate: () => Added },
		) {}
		const Added: EventDefinition = eventOf("added", Entry);
		const Entries = repositoryOf({
			entity: Entry,
			actions: ["create", "count"],
			scope: { key: "projectId", context: "projectId" },
		});
		const Deliveries = deliveriesOf();
		const context = blueprintOf((ctx) => ({ projectId: ctx.string }));
		class AddEntry extends useCaseOf({
			name: "AddEntry",
			blueprint: blueprintOf((ctx) => ({ slug: ctx.string })),
			response: blueprintOf(() => ({ entry: Entry })),
			context,
			dependencies: { entries: Entries },
		}) {
			override async execute() {
				return { entry: await this.dependencies.entries.create(this.input) };
			}
		}
		const Blog = commandOf({
			name: "Blog",
			useCases: { add: AddEntry },
			context,
			transaction: true,
			events: outboxEvents(policy),
		});
		const broker = memoryPublisher();
		const app = applicationOf({
			name: "blog",
			provider: inMemoryProvider(),
			entities: { Entry, Delivery },
			repositories: { Entries, Deliveries },
			useCases: { AddEntry },
			commands: { Blog },
			publishers: { broker },
			delivery: { repository: Deliveries },
		});
		const add = (projectId: string) =>
			app.commands.Blog.run(
				"add",
				{ slug: "home" },
				{ context: { projectId } },
			);
		await add("p1");
		await add("p2");
		// The unique key of the tenant refuses the row: its event goes with it.
		await add("p1").then(never, failed);
		const stored = await app.repositories.Deliveries.findMany({
			where: { queue: "events", status: "pending" },
			orderBy: [{ key: "dueAt" }],
		});
		const tenants = stored.map(
			(row) =>
				(row.payload as { event: { entity: { projectId: string } } }).event
					.entity.projectId,
		);
		expect(tenants.sort()).toEqual(["p1", "p2"]);
		expect((await app.deliveries.drain()).done).toBe(2);
		expect(broker.published).toHaveLength(2);
	});

	test("queues takes a concurrency by name, inherited and described (#334)", () => {
		const { declared, Deliveries } = shop();
		const withQueues = (queues: unknown) =>
			applicationOf({
				...declared,
				delivery: { repository: Deliveries, queues },
			} as never);
		const queues = { events: { concurrency: 2 }, mail: {} };
		const app = withQueues(queues);
		expect(app.describe().delivery?.queues).toEqual(queues);
		expect(app.extend().describe().delivery?.queues).toEqual(queues);
		for (const bad of [
			[],
			{ "": {} },
			{ events: 2 },
			{ events: { concurrency: 0 } },
			{ events: { concurrency: 1.5 } },
			{ events: { limit: 1 } },
		]) {
			const error = reasonOf(() => withQueues(bad));
			expect(error).toBeInstanceOf(InvalidApplicationDeclaration);
			expect(error.message).toContain("delivery.queues");
		}
	});
});

describe("outboxEvents: describe", () => {
	test("the policy by name and options, and the delivery of the application (#334)", () => {
		const { build } = shop(undefined, {});
		const description = build().describe();
		expect(description.commands.Shop?.events).toEqual({
			kind: "policy",
			name: "outboxEvents",
			options: policy,
		});
		expect(description.delivery).toEqual({
			from: "shop",
			repository: "Deliveries",
		});
		const resolved = StdEventPolicies.resolve("outboxEvents", policy);
		expect(eventPolicyDescriptionOf(resolved)).toEqual({
			kind: "policy",
			name: "outboxEvents",
			options: policy,
		});
	});

	test("the retention, when declared (#334)", () => {
		const { declared, Deliveries } = shop();
		const app = applicationOf({
			...declared,
			delivery: { repository: Deliveries, retention: { days: 30 } },
		});
		expect(app.describe().delivery).toEqual({
			from: "shop",
			repository: "Deliveries",
			retention: { days: 30 },
		});
	});
});
