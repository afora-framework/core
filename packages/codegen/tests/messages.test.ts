import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import {
	memoryQueue,
	messages,
	queueBackendOf,
} from "@afora/core/experimental";
import { Value } from "typebox/value";
import {
	type CodegenOptions,
	deriveSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";

const OPTIONS: CodegenOptions = {
	queues: [{ name: "pigeon", module: "@acme/pigeon", export: "pigeonQueue" }],
};
const SINK = {
	queue: "orders",
	operation: "Orders.receive",
	input: {
		orderId: "$message.order.id",
		source: "erp",
		total: { literal: 3 },
	},
	context: { shopId: "$message.shop" },
	principal: { subject: "erp", scopes: ["orders:write"] },
};

/** A spec whose output `Incoming` reads the queue `orders`, with `more` over it. */
const specOf = (options: object = SINK, more: object = {}): Spec =>
	({
		version: 1,
		name: "shop",
		output: { dir: "src" },
		provider: "inMemory",
		queues: { orders: { backend: { use: "pigeon" } } },
		useCases: {
			Receive: {
				input: {
					fields: {
						orderId: "string",
						source: "string",
						total: "integer",
						secret: "password?",
					},
				},
				context: { fields: { shopId: "string" } },
				response: { fields: {} },
				access: { scopes: ["orders:write"] },
				implementation: { steps: [{ return: {} }] },
			},
		},
		commands: {
			Orders: {
				useCases: { receive: "Receive" },
				context: { fields: { shopId: "string" } },
			},
		},
		outputs: {
			Incoming: {
				commands: ["Orders"],
				pipe: [{ sink: "messages", options }],
			},
		},
		...more,
	}) as unknown as Spec;
const issuesOf = (spec: Spec) =>
	validateSpec(spec, {}, OPTIONS).map(
		({ path, code }) => `${code}@${path.join(".")}`,
	);
const AT = "outputs.Incoming.pipe.0.options";
const { principal: _principal, ...nobody } = SINK;
const { context: _context, ...without } = SINK;
const { input: _input, ...plain } = SINK;

describe("the messages of another system in a spec", () => {
	test("it is valid, in the schema, and needs no delivery (#489)", () => {
		expect(issuesOf(specOf())).toEqual([]);
		expect(Value.Check(specSchema as never, specOf())).toBe(true);
		expect(issuesOf(specOf(plain))).toEqual([]);
	});

	test.each([
		[nobody, `missing_principal@${AT}.principal`],
		[
			{ ...SINK, principal: { subject: "erp" } },
			`missing_principal@${AT}.principal`,
		],
		[
			{ ...SINK, principal: { subject: "$message.user" } },
			`invalid_stage_options@${AT}`,
		],
		[{ ...SINK, queue: "nowhere" }, `unknown_queue@${AT}.queue`],
		[
			{ ...SINK, operation: "Orders.none" },
			`unknown_operation@${AT}.operation`,
		],
		[
			{ ...SINK, input: { ...SINK.input, none: 1 } },
			`unknown_key@${AT}.input.none`,
		],
		[
			{ ...SINK, input: { ...SINK.input, secret: "abc" } },
			`sensitive_message_value@${AT}.input.secret`,
		],
		[
			{ ...SINK, input: { orderId: "$input.a" } },
			`invalid_stage_options@${AT}`,
		],
		[
			{ ...SINK, input: { orderId: "$message.a" } },
			`missing_message_input@${AT}.input`,
		],
		[without, `missing_message_context@${AT}.context`],
		[
			{ ...SINK, context: { shopId: "a", none: 1 } },
			`unknown_key@${AT}.context.none`,
		],
		[{ ...SINK, input: { import: "orders" } }, `invalid_import@${AT}.input`],
		[
			{ ...SINK, input: { ...SINK.input, total: "3" } },
			`type_mismatch@${AT}.input.total`,
		],
		[
			{ ...SINK, input: { ...SINK.input, total: null } },
			`type_mismatch@${AT}.input.total`,
		],
		[
			{ ...SINK, input: { ...SINK.input, orderId: { a: 1 } } },
			`type_mismatch@${AT}.input.orderId`,
		],
		[{ ...SINK, context: { shopId: 1 } }, `type_mismatch@${AT}.context.shopId`],
	])("%j is refused (#489)", (options, issue) => {
		expect(issuesOf(specOf(options))).toContain(issue);
	});

	/** The spec with `useCase` and `command` over those it has. */
	const declared = (
		options: object,
		useCase: object,
		command: object = {},
		more: object = {},
	): Spec => {
		const spec = specOf(options, more) as never as {
			useCases: { Receive: object };
			commands: { Orders: object };
		};
		return {
			...spec,
			useCases: { Receive: { ...spec.useCases.Receive, ...useCase } },
			commands: { Orders: { ...spec.commands.Orders, ...command } },
		} as never;
	};

	test("the context is the one of the use case when the command declares none (#489)", () => {
		const command = { context: undefined };
		expect(issuesOf(declared(SINK, {}, command))).toEqual([]);
		expect(issuesOf(declared(without, {}, command))).toContain(
			`missing_message_context@${AT}.context`,
		);
		expect(issuesOf(declared(SINK, { context: undefined }, command))).toContain(
			`invalid_stage_options@${AT}.context`,
		);
		// One the command does not hand to the use case.
		expect(
			issuesOf(
				declared(SINK, {
					context: { fields: { shopId: "string", till: "integer" } },
				}),
			),
		).toContain(`missing_message_context@${AT}.context`);
	});

	test("the context of a standard use case is checked with the application (#489)", () => {
		const spec = specOf({
			queue: "orders",
			operation: "Orders.receive",
			context: { shopId: "s1" },
		}) as never as { useCases: object; commands: { Orders: object } };
		const generic = {
			...spec,
			entities: { Order: { fields: { shopId: "string" } } },
			repositories: { Orders_: { entity: "Order", actions: ["create"] } },
			useCases: {
				Receive: {
					generic: "create",
					repository: "Orders_",
					options: { owner: { key: "shopId", context: "shopId" } },
				},
			},
			commands: { Orders: { useCases: { receive: "Receive" } } },
		} as never as Spec;
		expect(issuesOf(generic).filter((one) => one.includes(AT))).toEqual([]);
	});

	test("a principal no message could run as is refused (#489)", () => {
		const at = `missing_principal@${AT}.principal`;
		const as = (principal: object, more: object = {}) => ({
			...SINK,
			...more,
			principal: { subject: "erp", ...principal },
		});
		const verified = { access: { verified: true } };
		expect(issuesOf(declared(as({}), verified))).toContain(at);
		expect(issuesOf(declared(as({ emailVerified: true }), verified))).toEqual(
			[],
		);
		const filled = { access: { context: { shopId: "claims.shop" } } };
		expect(issuesOf(declared(as({}), filled))).toContain(at);
		expect(issuesOf(declared(as({ claims: { shop: "s1" } }), filled))).toEqual(
			[],
		);
		const owned = { access: { owner: { input: "orderId", claim: "order" } } };
		expect(issuesOf(declared(as({}), owned))).toContain(at);
		expect(issuesOf(declared(as({ claims: { order: "a" } }), owned))).toEqual(
			[],
		);
		const tenant = {
			access: { scopes: ["w"], tenant: { context: "shopId" } },
		};
		const held = { tenants: { s1: ["w"], s2: ["r"] } };
		const constant = (shopId: string) => ({ context: { shopId } });
		for (const options of [
			as({}),
			as({ tenants: { s2: ["r"] } }),
			as(held, constant("s2")),
			as({}, constant("s1")),
		]) {
			expect(issuesOf(declared(options, tenant))).toContain(at);
		}
		for (const options of [
			as(held),
			as({ scopes: ["w"] }),
			as(held, constant("s1")),
		]) {
			expect(issuesOf(declared(options, tenant))).toEqual([]);
		}
	});

	test("a constant is checked at any depth, a sensitive one refused and one beside it not (#489)", () => {
		const Card = { fields: { token: "password?", holder: "string" } };
		const issuesWith = (card: unknown, cards?: unknown) =>
			issuesOf(
				declared(
					{ ...SINK, input: { card, ...(cards ? { cards } : {}) } },
					{ input: { fields: { card: Card, cards: "Card[]?" } } },
					{},
					{ blueprints: { Card } },
				),
			).filter((one) => one.includes(`${AT}.input.card`));
		const holder = "$message.holder";
		const secret = `sensitive_message_value@${AT}.input.card.token`;
		expect(issuesWith({ token: "s3cret", holder })).toEqual([secret]);
		expect(issuesWith({ token: "s3cret", holder: "x" })).toEqual([secret]);
		expect(issuesWith({ token: { literal: "$x" }, holder })).toEqual([secret]);
		expect(issuesWith({ literal: { token: "$x", holder: "x" } })).toEqual([
			`sensitive_message_value@${AT}.input.card.literal.token`,
		]);
		expect(issuesWith({ token: "$message.token", holder: "x" })).toEqual([]);
		expect(issuesWith({ holder: "x" })).toEqual([]);
		expect(issuesWith({ holder: 3 })).toEqual([
			`type_mismatch@${AT}.input.card.holder`,
		]);
		expect(
			issuesWith({ holder: "x" }, [{ holder }, { token: "s3cret", holder }]),
		).toEqual([`sensitive_message_value@${AT}.input.cards.1.token`]);
		expect(issuesWith({ token: "$message.token" })).toEqual([
			`missing_message_input@${AT}.input.card`,
		]);
	});

	test("a queue of the database, one of a job, and one two outputs read (#489)", () => {
		const delivery = { delivery: {} };
		expect(
			issuesOf(specOf(SINK, { ...delivery, queues: { orders: {} } })),
		).toContain(`queue_without_backend@${AT}.queue`);
		expect(
			issuesOf(
				specOf(SINK, {
					...delivery,
					jobs: {
						again: {
							run: "Orders.receive",
							queue: "orders",
							context: { shopId: "a" },
						},
					},
				}),
			),
		).toContain(`queue_conflict@${AT}.queue`);
		const output = {
			commands: ["Orders"],
			pipe: [{ sink: "messages", options: SINK }],
		};
		expect(
			issuesOf(specOf(SINK, { outputs: { Again: output, Incoming: output } })),
		).toContain(`queue_conflict@${AT}.queue`);
	});

	test("queues without a backend, or with jobs, still ask for delivery (#489)", () => {
		expect(issuesOf(specOf(SINK, { queues: { orders: {} } }))).toContain(
			"missing_delivery@queues",
		);
	});

	test("an operation with no access is not said to be open to callers (#489)", () => {
		const { outputs, queues, version, name } = specOf(plain) as never as Record<
			string,
			Record<string, unknown>
		>;
		const receive = {
			input: { fields: { orderId: "string" } },
			response: { fields: {} },
			implementation: { steps: [{ return: {} }] },
		};
		const spec = {
			version,
			name,
			outputs,
			queues,
			useCases: { receiveOrder: receive },
		};
		expect(
			deriveSpec(spec as never, {}, OPTIONS).notes.map(({ code }) => code),
		).not.toContain("served_without_access");
	});

	test("the output is generated, and a function is imported (#489)", () => {
		const text = (spec: Spec) =>
			generate(spec, {}, OPTIONS)
				.map(({ contents }) => contents)
				.join("\n");
		const mapped = text(specOf());
		expect(mapped).toContain("messages({");
		expect(mapped).toContain('orderId: "$message.order.id"');
		expect(mapped).toContain('from "@afora/core/experimental"');
		const converted = text(
			specOf({ ...SINK, input: { import: "./orders.ts#toOrder" } }),
		);
		expect(converted).toMatch(/import \{ toOrder \} from ".*orders(\.ts)?"/);
		expect(converted).toMatch(/\{ input: toOrder \}/);
	});

	test("extraction gives back what a spec says, and asks for the import of a function (#489)", () => {
		const Order = blueprintOf((ctx) => ({ orderId: ctx.string }));
		const declare = (hooks?: object, options: object = {}) => {
			class Receive extends useCaseOf({
				name: "Receive",
				blueprint: Order,
				response: blueprintOf(() => ({})),
			}) {
				async execute() {
					return {};
				}
			}
			const Orders = commandOf({
				name: "Orders",
				useCases: { receive: Receive },
			});
			return applicationOf({
				name: "shop",
				useCases: { Receive },
				commands: { Orders },
				queues: {
					orders: {
						backend: queueBackendOf({
							...memoryQueue(),
							name: "pigeon",
							opaque: false,
						}),
					},
				},
				outputs: {
					Incoming: outputOf({
						name: "Incoming",
						commands: [Orders],
						pipe: [
							messages(
								{
									queue: "orders",
									operation: "Orders.receive",
									...options,
								},
								hooks as never,
							),
						],
					}),
				},
			});
		};
		const imports = {
			"useCases.Receive": "./receive.ts#Receive",
			"outputs.Incoming.pipe.0": "./orders.ts#toOrder",
		};
		const pipeOf = (App: unknown) =>
			(extractSpec(App as never, { imports }) as never as Spec).outputs
				?.Incoming?.pipe;
		const input = { orderId: "$message.order.id" };
		expect(pipeOf(declare(undefined, { input }))).toEqual([
			{
				sink: "messages",
				options: { queue: "orders", operation: "Orders.receive", input },
			},
		] as never);
		expect(pipeOf(declare({ input: () => ({ orderId: "a" }) }))).toEqual([
			{
				sink: "messages",
				options: {
					queue: "orders",
					operation: "Orders.receive",
					input: { import: "./orders.ts#toOrder" },
				},
			},
		] as never);
	});

	test("what applicationOf takes is extracted and valid, with the context of the use case alone (#489)", () => {
		class Receive extends useCaseOf({
			name: "Receive",
			blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
			context: blueprintOf((ctx) => ({ shopId: ctx.string })),
			response: blueprintOf(() => ({})),
		}) {
			async execute() {
				return {};
			}
		}
		const Orders = commandOf({
			name: "Orders",
			useCases: { receive: Receive },
		});
		const options = {
			queue: "orders",
			operation: "Orders.receive",
			input: { orderId: "$message.id" },
			context: { shopId: "s1" },
		};
		const App = applicationOf({
			name: "shop",
			useCases: { Receive },
			commands: { Orders },
			queues: {
				orders: {
					backend: queueBackendOf({
						...memoryQueue(),
						name: "pigeon",
						opaque: false,
					}),
				},
			},
			outputs: {
				Incoming: outputOf({
					name: "Incoming",
					commands: [Orders],
					pipe: [messages(options)],
				}),
			},
		});
		const spec = extractSpec(App as never, {
			imports: { "useCases.Receive": "./receive.ts#Receive" },
		}) as never as Spec;
		expect(spec.outputs?.Incoming?.pipe).toEqual([
			{ sink: "messages", options },
		] as never);
		expect(issuesOf(spec)).toEqual([]);
	});

	test("normalizing keeps it (#489)", () => {
		const once = normalizeSpec(specOf(), {}, OPTIONS);
		expect(once.outputs?.Incoming?.pipe).toEqual([
			{ sink: "messages", options: SINK },
		] as never);
		expect(normalizeSpec(once, {}, OPTIONS)).toEqual(once);
	});
});
