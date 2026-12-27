import { describe, expect, test } from "bun:test";
import {
	CurrentDelivery,
	IdempotencyKey,
	idempotencyKeysOf,
	type MessagesOptions,
	memoryQueue,
	messages,
	queueBackendOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	inMemoryProvider,
	memoryLogProvider,
	memoryTracer,
	outputOf,
	type Principal,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { testApplicationOf } from "../../testing/index";

const Nothing = blueprintOf(() => ({}));
const Line = blueprintOf((ctx) => ({ sku: ctx.string, amount: ctx.integer }));
const Order = blueprintOf((ctx) => ({
	orderId: ctx.string,
	total: ctx.optional.integer,
	source: ctx.optional.string,
	lines: ctx.optionalOf(ctx.listOf(Line)),
}));

interface Ran {
	readonly input: Readonly<Record<string, unknown>>;
	readonly context: unknown;
	readonly id?: string;
	readonly attempt?: number;
}

const mapped = {
	queue: "orders",
	operation: "Orders.receive",
	input: { orderId: "$message.order.id", total: "$message.order.total" },
} satisfies MessagesOptions;

/** An application that receives the orders another system publishes. */
function shop({
	options = mapped as object,
	hooks = undefined as object | undefined,
	backend = memoryQueue(),
	handler = async (_id: string): Promise<void> => {},
	useCase = {},
	command = {},
	settings = {},
	outputs = {},
} = {}) {
	const ran: Ran[] = [];
	class Receive extends useCaseOf({
		name: "Receive",
		blueprint: Order,
		response: Nothing,
		dependencies: { delivery: CurrentDelivery },
		...(useCase as object),
	}) {
		async execute({ delivery } = this.dependencies) {
			const input = this.input as never as Ran["input"];
			ran.push({
				input,
				context: (this as never as { context: unknown }).context,
				...delivery,
			});
			await handler(input.orderId as string);
			return {};
		}
	}
	const Orders = commandOf({
		name: "Orders",
		useCases: { receive: Receive },
		...(command as object),
	});
	const log = memoryLogProvider();
	const trace = memoryTracer();
	const App = applicationOf({
		name: "shop",
		provider: inMemoryProvider(),
		log: { level: "debug", providers: [log] },
		trace,
		useCases: { Receive },
		commands: { Orders },
		queues: { orders: { backend } },
		outputs: {
			Incoming: outputOf({
				name: "Incoming",
				commands: [Orders],
				pipe: [messages(options as never, hooks as never)],
			}),
			...outputs,
		},
		...settings,
	} as never) as never as ReturnType<typeof applicationOf> & {
		readonly outputs: {
			readonly Incoming: {
				build(): {
					readonly queue: string;
					readonly operation: string;
					handle(message: {
						id: string;
						body: string;
						attempt?: number;
					}): Promise<void>;
				};
			};
		};
	};
	const send = (body: unknown) =>
		backend.send({
			id: "theirs",
			body: typeof body === "string" ? body : JSON.stringify(body),
		});
	const written = () =>
		JSON.stringify([
			log.entries,
			trace.spans.map(({ parent: _, ...span }) => span),
		]);
	return { App, ran, log, backend, send, written, Orders };
}

const order = (id: string) => ({ order: { id, total: 3 }, more: "ignored" });

describe("messages of another system", () => {
	test("each one runs the operation, with the fields mapped to its input (#489)", async () => {
		const { App, ran, send, backend } = shop();
		await send(order("a"));
		expect(await App.queues.drain()).toEqual({
			done: 1,
			failed: 0,
			rejected: 0,
		});
		expect(ran.map(({ input }) => ({ ...input }))).toEqual([
			{ orderId: "a", total: 3 },
		] as never);
		expect(backend.waiting).toEqual([]);
	});

	test("without a mapping the body is the input, constants and lists are mapped, and what is missing is left out (#489)", async () => {
		const plain = shop({
			options: { queue: "orders", operation: "Orders.receive" },
		});
		await plain.send({ orderId: "a" });
		await plain.App.queues.drain();
		expect(plain.ran[0]?.input.orderId).toBe("a");

		const given = shop({
			options: {
				...mapped,
				input: {
					orderId: "$message.items.0.id",
					total: "$message.nothing.here",
					source: { literal: "$erp" },
				},
			},
		});
		await given.send({ items: [{ id: "b" }] });
		await given.App.queues.drain();
		expect(given.ran[0]?.input.orderId).toBe("b");
		expect(given.ran[0]?.input.total).toBeUndefined();
		expect(given.ran[0]?.input.source).toBe("$erp");
	});

	test("a function converts what a mapping cannot (#489)", async () => {
		const { App, ran, send, backend, written } = shop({
			options: { queue: "orders", operation: "Orders.receive" },
			hooks: {
				input: (message: { code: string }) => {
					if (message.code === "secret-code") throw new Error(message.code);
					return { orderId: message.code.toUpperCase() };
				},
			},
		});
		await send({ code: "a" });
		await send({ code: "secret-code" });
		expect(await App.queues.drain()).toMatchObject({ done: 1, rejected: 1 });
		expect(ran[0]?.input.orderId).toBe("A");
		expect(backend.dead.length).toBe(1);
		expect(written()).not.toContain("secret-code");
	});

	test("an invalid message is dead at once, and nothing it says is in the log or a span (#489)", async () => {
		const deep = `${"[".repeat(200_000)}${"]".repeat(200_000)}`;
		const bodies = [
			"hush{",
			'"hush"',
			"null",
			deep,
			'{"order":{"id":"hush","total":"hush"}}',
			'{"order":{"id":["hush"]}}',
			'{"__proto__":{"order":{"id":"hush"}}}',
			'{"order":{"id":"hush"},"x":{"\\u005f_proto__":{"hush":1}}}',
			"{}",
		];
		const { App, ran, send, backend, written, log } = shop();
		for (const body of bodies) await send(body);
		expect(await App.queues.drain()).toEqual({
			done: 0,
			failed: 0,
			rejected: bodies.length,
		});
		expect(ran).toEqual([]);
		expect(backend.dead.length).toBe(bodies.length);
		expect(written()).not.toContain("hush");
		const text = JSON.stringify(log.entries);
		expect(text).toContain("orderId (required)");
		expect(text).toContain("total (invalid_value)");
	});

	test("the names of undeclared keys are not in the log either (#489)", async () => {
		const { App, send, written, backend } = shop({
			options: { queue: "orders", operation: "Orders.receive" },
		});
		await send({ orderId: "a", "ana@hush.com": 1, lines: [{ hush: 1 }] });
		await App.queues.drain();
		expect(backend.dead.length).toBe(1);
		expect(written()).not.toContain("hush");
		expect(written()).toContain("lines.0.sku (required)");
		expect(written()).toContain("lines.0.* (undeclared_key)");
	});

	test("a message larger than the queue takes is not read (#489)", async () => {
		const { App, send, backend, ran } = shop({
			backend: memoryQueue({ maxBytes: 60 }),
		});
		await send(order("é".repeat(30)));
		expect((await App.queues.drain()).rejected).toBe(1);
		expect(backend.dead.length).toBe(1);
		expect(ran).toEqual([]);
	});

	test("the line of a message that failed, and its spans, have the names of the errors only (#489)", async () => {
		const { App, send, written } = shop({
			handler: async (id) => {
				throw new TypeError(`no order ${id}`);
			},
		});
		await send(order("hush"));
		expect((await App.queues.drain()).failed).toBe(1);
		const lines = JSON.parse(written())[0] as {
			event: string;
			fields: { error?: string };
		}[];
		const failed = lines.find(({ event }) => event === "queue-failed");
		expect(failed?.fields.error).toBe("UnexpectedError: TypeError");
		expect(JSON.stringify(JSON.parse(written())[1])).not.toContain("hush");
	});

	test("any other failure goes back, and gives the same id again (#489)", async () => {
		let times = 0;
		const { App, ran, send, backend } = shop({
			backend: memoryQueue({ heldFor: 20 }),
			handler: async () => {
				if (++times < 3) throw new Error("down");
			},
		});
		await send(order("a"));
		for (let pass = 0; pass < 3; pass++) {
			await App.queues.drain();
			await Bun.sleep(30);
		}
		expect(ran.map(({ attempt }) => attempt)).toEqual([1, 2, 3]);
		expect(new Set(ran.map(({ id }) => id)).size).toBe(1);
		expect(ran[0]?.id).toBeString();
		expect(backend.waiting).toEqual([]);
		expect(backend.dead).toEqual([]);
	});

	test("in a batch only the message that failed is delivered again (#489)", async () => {
		const backend = queueBackendOf({
			...memoryQueue(),
			name: "platform",
			messagesOf: (event) =>
				(event as { ids?: string[] }).ids?.map((id) => ({
					id,
					body: JSON.stringify(order(id)),
					attempt: 1,
					receipt: "",
					heldFor: 0,
				})),
		});
		const { App, ran } = shop({
			backend: backend as never,
			handler: async (id) => {
				if (id === "b") throw new Error("no");
			},
		});
		expect(await App.queues.deliver({ ids: ["a", "b", "c"] })).toEqual({
			failed: ["b"],
		});
		expect(ran.map(({ id }) => id)).toEqual(["a", "b", "c"]);
	});

	test("a batch is answered in time: what still runs is among the failed, and holds no other back (#489)", async () => {
		const platform = (heldFor = 0) =>
			queueBackendOf({
				...memoryQueue(),
				name: "platform",
				messagesOf: (event) =>
					(event as { ids?: string[] }).ids?.map((id) => ({
						id,
						body: JSON.stringify(id === "bad" ? {} : order(id)),
						attempt: 1,
						receipt: "",
						heldFor,
					})),
			});
		let end = () => {};
		const slow = new Promise<void>((resolve) => {
			end = resolve;
		});
		const { App, ran, log } = shop({
			backend: platform() as never,
			handler: async (id) => {
				if (id === "slow") await slow;
				if (id === "down") throw new Error("no");
			},
			settings: {},
		});
		let over = false;
		const until = () => over;
		const first = App.queues.deliver(
			{ ids: ["a", "slow", "bad", "down", "b"] },
			{ until },
		);
		while (ran.length < 4) await Bun.sleep(1);
		await Bun.sleep(5);
		over = true;
		expect(await first).toEqual({ failed: ["slow", "down"] });
		// The process is used again: it does not wait for the old one, nor runs it twice.
		over = false;
		expect(
			await App.queues.deliver({ ids: ["slow", "c", "d", "e", "f", "g"] }),
		).toEqual({ failed: ["slow"] });
		expect(ran.filter(({ id }) => id === "slow").length).toBe(1);
		end();
		await App.stop();
		expect(
			log.entries.filter(({ event }) => event === "queue-done").length,
		).toBe(8);
	});

	test("a message that still runs does not keep the next of a full queue waiting past the end (#489)", async () => {
		const backend = queueBackendOf({
			...memoryQueue(),
			name: "platform",
			messagesOf: () =>
				["slow", "a"].map((id) => ({
					id,
					body: JSON.stringify(order(id)),
					attempt: 1,
					receipt: "",
					heldFor: 0,
				})),
		});
		let end = () => {};
		const slow = new Promise<void>((resolve) => {
			end = resolve;
		});
		const { App, ran } = shop({
			handler: () => slow,
			settings: { queues: { orders: { backend, concurrency: 1 } } },
		});
		let over = false;
		const answer = App.queues.deliver({}, { until: () => over });
		while (ran.length === 0) await Bun.sleep(1);
		over = true;
		expect(await answer).toEqual({ failed: ["slow", "a"] });
		expect(ran.length).toBe(1);
		end();
	});

	test("an idempotent operation makes its change once for each message (#489)", async () => {
		const Keys = idempotencyKeysOf();
		const { App, ran } = shop({
			useCase: { idempotent: true },
			settings: {
				entities: { IdempotencyKey },
				repositories: { Keys },
				idempotency: { repository: Keys },
			},
		});
		const { handle } = App.outputs.Incoming.build();
		const body = JSON.stringify(order("a"));
		await handle({ id: "m1", body });
		await handle({ id: "m1", body, attempt: 2 });
		await handle({ id: "m2", body });
		expect(ran.map(({ id }) => id)).toEqual(["m1", "m2"]);
	});

	test("an idempotent operation takes any id and any queue, and no message without an id (#489)", async () => {
		const Keys = idempotencyKeysOf();
		const { App, ran } = shop({
			options: { ...mapped, queue: "mail" },
			useCase: { idempotent: true },
			settings: {
				entities: { IdempotencyKey },
				repositories: { Keys },
				idempotency: { repository: Keys },
				queues: { mail: { backend: memoryQueue() } },
			},
		});
		const { handle } = App.outputs.Incoming.build();
		const body = JSON.stringify(order("a"));
		const ids = ["1", "a b", "é", "x".repeat(300)];
		for (const id of ids) await handle({ id, body });
		expect(ran.map(({ id }) => id)).toEqual(ids);
		await expect(handle({ id: "", body })).rejects.toThrow("id");
		await expect(handle({ body } as never)).rejects.toThrow("id");
		expect(ran.length).toBe(ids.length);
	});

	test("two queues in memory never give the same id (#489)", async () => {
		const idOf = async () => {
			const backend = memoryQueue();
			await backend.send({ id: "x", body: "{}" });
			const [message] = await backend.receive({
				max: 1,
				wait: 0,
				signal: new AbortController().signal,
			});
			return message?.id;
		};
		expect(await idOf()).not.toBe((await idOf()) as string);
	});
});

describe("who a message runs as", () => {
	const access = { scopes: ["orders:write"] };
	const principal: Principal = { subject: "erp", scopes: ["orders:write"] };

	test("an operation with an access and no principal is refused by applicationOf (#489)", () => {
		expect(() => shop({ useCase: { access } })).toThrow("principal");
		expect(() => shop({ useCase: { access: {} } })).toThrow("principal");
		expect(() => shop({ useCase: { access: { public: true } } })).not.toThrow();
	});

	test("it is the declared one, whatever the message says (#489)", async () => {
		const { App, ran, send } = shop({
			useCase: { access: { ...access, context: { actor: "subject" } } },
			command: { context: blueprintOf((ctx) => ({ actor: ctx.string })) },
			options: { ...mapped, principal },
		});
		await send({
			...order("a"),
			principal: { subject: "root", scopes: ["*"] },
			context: { actor: "root" },
			actor: "root",
		});
		expect((await App.queues.drain()).done).toBe(1);
		expect(ran.length).toBe(1);
	});

	test("one that lacks a scope, or is taken from the message, is refused at declaration (#489)", () => {
		const declare = (given: unknown) =>
			shop({
				useCase: { access },
				options: { ...mapped, principal: given },
			});
		expect(() => declare(principal)).not.toThrow();
		expect(() => declare({ subject: "erp" })).toThrow("orders:write");
		expect(() =>
			declare({ subject: "$message.user", scopes: ["orders:write"] }),
		).toThrow("never from the message");
		expect(() => declare({ subject: "" })).toThrow("principal");
		expect(() => declare({ ...principal, admin: true })).toThrow("principal");
	});

	test("one no message could run as is refused at declaration (#489)", () => {
		const context = blueprintOf((ctx) => ({ shopId: ctx.string }));
		const declare = (
			asks: object,
			more: object,
			options: object = {},
			command: object = {},
		) =>
			shop({
				useCase: { access: asks },
				command,
				options: {
					...mapped,
					principal: { subject: "erp", ...more },
					...options,
				},
			});
		// A proven email.
		expect(() => declare({ verified: true }, {})).toThrow("emailVerified");
		expect(() =>
			declare({ verified: true }, { emailVerified: true }),
		).not.toThrow();

		// A claim that fills the context.
		const filled = { context: { shopId: "claims.shop" } };
		expect(() => declare(filled, {}, {}, { context })).toThrow("shopId");
		expect(() =>
			declare(
				filled,
				{},
				{ context: { shopId: "$message.shop" } },
				{ context },
			),
		).toThrow("shopId");
		expect(() =>
			declare(filled, { claims: { shop: { a: 1 } } }, {}, { context }),
		).toThrow("shopId");
		expect(() =>
			declare(filled, { claims: { shop: "s1" } }, {}, { context }),
		).not.toThrow();

		// The claim, or the subject, that owns.
		const owned = { owner: { input: "orderId", claim: "order" } };
		expect(() => declare(owned, {})).toThrow("owner");
		expect(() => declare(owned, { claims: { order: "a" } })).not.toThrow();
		const constant = { input: { orderId: "a" } };
		expect(() =>
			declare({ owner: { input: "orderId" } }, {}, constant),
		).toThrow("owner");
		expect(() =>
			declare(owned, { claims: { order: "a" } }, constant),
		).not.toThrow();

		// A tenant.
		const tenant = { scopes: ["w"], tenant: { context: "shopId" } };
		const at = (shopId: string) => ({ context: { shopId } });
		const held = { tenants: { s1: ["w"], s2: ["r"] } };
		for (const [more, options] of [
			[{}, at("s1")],
			[held, at("s2")],
			[held, at("")],
			[{}, at("$message.shop")],
			[{ tenants: { s2: ["r"] } }, at("$message.shop")],
		] as const) {
			expect(() => declare(tenant, more, options, { context })).toThrow('"w"');
		}
		for (const [more, options] of [
			[held, at("s1")],
			[held, at("$message.shop")],
			[{ scopes: ["w"] }, at("$message.shop")],
		] as const) {
			expect(() => declare(tenant, more, options, { context })).not.toThrow();
		}
	});

	test("a context the command does not hand to the use case is refused, and a message checked by both (#489)", async () => {
		const own = blueprintOf((ctx) => ({
			shopId: ctx.string,
			till: ctx.integer,
		}));
		expect(() =>
			shop({
				useCase: { context: own },
				command: { context: blueprintOf((ctx) => ({ shopId: ctx.string })) },
				options: { ...mapped, context: { shopId: "s1" } },
			}),
		).toThrow("till");
		const { App, ran, send } = shop({
			useCase: { context: own },
			options: {
				...mapped,
				context: { shopId: "s1", till: "$message.till" },
			},
		});
		await send({ ...order("a"), till: 1 });
		await send({ ...order("b"), till: "one" });
		expect(await App.queues.drain()).toMatchObject({ done: 1, rejected: 1 });
		expect(ran.length).toBe(1);
	});

	test("the context is declared, or taken from the message and checked (#489)", async () => {
		const context = blueprintOf((ctx) => ({
			shopId: ctx.string,
			actor: ctx.string,
		}));
		const with_ = (given: object | undefined) =>
			shop({
				command: { context },
				options: { ...mapped, ...(given ? { context: given } : {}) },
			});
		expect(() => with_(undefined)).toThrow("context");
		expect(() => with_({ shopId: "$message.shop" })).toThrow("actor");
		expect(() => with_({ shopId: "$message.shop", actor: 3 })).toThrow("actor");
		expect(() =>
			with_({ shopId: "$message.shop", actor: "erp", other: 1 }),
		).toThrow("other");
		const { App, send, backend } = with_({
			shopId: "$message.shop",
			actor: "erp",
		});
		await send({ ...order("a"), shop: "s1" });
		await send(order("b"));
		expect(await App.queues.drain()).toMatchObject({ done: 1, rejected: 1 });
		expect(backend.dead.length).toBe(1);
	});
});

describe("what applicationOf refuses of an output of messages", () => {
	test.each([
		[{ ...mapped, queue: "nowhere" }, '"nowhere"'],
		[{ ...mapped, operation: "Orders.nothing" }, '"Orders.nothing"'],
		[{ ...mapped, input: { nothing: "$message.a" } }, '"nothing"'],
		[{ ...mapped, input: { total: "$message.total" } }, "orderId (required)"],
		[{ ...mapped, input: { ...mapped.input, total: "3" } }, "total"],
		[
			{ ...mapped, input: { orderId: "a", lines: [{ sku: "$message.sku" }] } },
			"lines.0.amount (required)",
		],
		[{ ...mapped, input: { orderId: "$input.a" } }, "$message"],
		[{ ...mapped, input: { orderId: "$message..a" } }, "$message"],
		[{ ...mapped, input: [] }, "input"],
		[{ ...mapped, principals: {} }, '"principals"'],
		[{ operation: "Orders.receive" }, "queue"],
		[{ queue: "orders" }, "operation"],
	])("%j (#489)", (options, reason) => {
		expect(() => shop({ options })).toThrow(reason);
	});

	test("a queue of the database, one with jobs, and one two outputs read (#489)", () => {
		const Deliveries = deliveriesOf();
		const stored = {
			entities: { Delivery },
			repositories: { Deliveries },
			delivery: { repository: Deliveries },
		};
		expect(() =>
			shop({ settings: { ...stored, queues: { orders: {} } } }),
		).toThrow("no backend");
		expect(() =>
			shop({
				settings: {
					...stored,
					jobs: { again: { run: "Orders.receive", queue: "orders" } },
				},
			}),
		).toThrow('the job "again" waits');
		const { Orders } = shop();
		expect(() =>
			shop({
				outputs: {
					Again: outputOf({
						name: "Again",
						commands: [Orders],
						pipe: [messages(mapped)],
					}),
				},
			}),
		).toThrow('"Again"');
	});

	test("both a mapping and a function (#489)", () => {
		expect(() => shop({ hooks: { input: () => ({}) } })).toThrow("input");
	});

	test("a constant for a sensitive key, which describe() would show (#489)", () => {
		expect(() =>
			shop({
				command: {
					context: blueprintOf((ctx) => ({ token: ctx.password })),
				},
				options: { ...mapped, context: { token: "abc" } },
			}),
		).toThrow('"token"');
	});
});

describe("a sensitive constant", () => {
	const Card = blueprintOf((ctx) => ({
		token: ctx.optional.password,
		holder: ctx.string,
	}));
	const declare = (card: unknown, cards?: unknown) =>
		shop({
			useCase: {
				blueprint: blueprintOf((ctx) => ({
					card: Card,
					cards: ctx.optionalOf(ctx.listOf(Card)),
				})),
			},
			options: { ...mapped, input: { card, ...(cards ? { cards } : {}) } },
		});

	test("is refused at any depth, whatever is beside it, and is in no error (#489)", () => {
		const holder = "$message.holder";
		for (const [given, others, path] of [
			[{ token: "s3cret", holder }, undefined, "card.token"],
			[{ token: "s3cret", holder: "x" }, undefined, "card.token"],
			[{ token: { literal: "$s3cret" }, holder }, undefined, "card.token"],
			[{ holder }, [{ holder }, { token: "s3cret", holder }], "cards.1.token"],
		] as const) {
			let text = "";
			try {
				declare(given, others);
			} catch (error) {
				text = String(error);
			}
			expect(text).toContain(`"${path}"`);
			expect(text).not.toContain("s3cret");
		}
	});

	test("what is taken from the message, and the constants beside a sensitive key, are not (#489)", () => {
		expect(() =>
			declare({ token: "$message.token", holder: "x" }),
		).not.toThrow();
		expect(() => declare({ holder: "x" })).not.toThrow();
	});
});

describe("around an output of messages", () => {
	test("describe() shows the queue, the operation, the mapping and the principal (#489)", () => {
		const principal = { subject: "erp", scopes: [] };
		const { App } = shop({ options: { ...mapped, principal } });
		expect(App.describe().outputs.Incoming?.pipe).toEqual([
			{ kind: "sink", name: "messages", options: { ...mapped, principal } },
		]);
	});

	test("a test hands it a message, and an application that only receives needs no delivery (#489)", async () => {
		const { App, ran } = shop();
		const app = (await testApplicationOf(App as never)) as never as typeof App;
		const incoming = app.outputs.Incoming.build();
		expect(incoming).toMatchObject({
			queue: "orders",
			operation: "Orders.receive",
		});
		await incoming.handle({ id: "m1", body: JSON.stringify(order("a")) });
		expect(ran[0]).toMatchObject({ id: "m1", attempt: 1 });
		await expect(incoming.handle({ id: "m2", body: "{}" })).rejects.toThrow(
			"orderId (required)",
		);
		await app.stop();
	});

	test("a worker receives them until the application stops (#489)", async () => {
		const { App, ran, send, backend } = shop();
		await App.start();
		App.queues.start();
		await send(order("a"));
		while (ran.length === 0) await Bun.sleep(1);
		await App.stop();
		expect(backend.waiting).toEqual([]);
	});
});
