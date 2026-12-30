import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	checkSpec,
	compactSpec,
	deriveSpec,
	diagramOf,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	specWarnings,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** Each payment of a shop gets a receipt, kept in the shop the payment names. */
const shop: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "main",
	providers: { main: "inMemory" },
	delivery: { provider: "main" },
	queues: { receipts: { concurrency: 2 } },
	subscriptions: {
		issueOnPaid: {
			on: "Payment.paid",
			run: "Desk.issue",
			input: {
				paymentId: "$event.id",
				city: "$event.address.city",
				note: { literal: "$5 off" },
			},
			context: { shopId: "$event.shopId" },
			queue: "receipts",
		},
	},
	records: {
		Address: { fields: { city: "text", door: "text" }, sensitive: ["door"] },
	},
	entities: {
		Payment: {
			fields: {
				shopId: "text",
				card: "text",
				address: "Address",
				tags: "text[]",
			},
			sensitive: ["card"],
			events: { onCreate: ["paid"] },
		},
		Receipt: {
			fields: { shopId: "text", paymentId: "text", city: "text", note: "text" },
		},
	},
	repositories: {
		Payments: { entity: "Payment", actions: ["create", "findById"] },
		Receipts: {
			entity: "Receipt",
			actions: ["create", "findMany"],
			scope: { key: "shopId", context: "shopId" },
		},
	},
	useCases: {
		Pay: {
			input: { fields: { shopId: "text" } },
			response: { fields: { id: "text" } },
			dependencies: { payments: "Payments" },
			implementation: {
				steps: [
					{
						build: "Payment",
						values: {
							shopId: "$input.shopId",
							card: "4242",
							address: { city: "Recife", door: "7B" },
							tags: [],
						},
						as: "payment",
					},
					{ create: "payments", value: "$payment", as: "saved" },
					{ return: { id: "$saved.id" } },
				],
			},
		},
		Issue: {
			input: { fields: { paymentId: "text", city: "text", note: "text" } },
			response: { fields: { id: "text" } },
			context: { fields: { shopId: "text" } },
			dependencies: { receipts: "Receipts" },
			implementation: {
				steps: [
					{
						build: "Receipt",
						values: {
							shopId: "$context.shopId",
							paymentId: "$input.paymentId",
							city: "$input.city",
							note: "$input.note",
						},
						as: "receipt",
					},
					{ create: "receipts", value: "$receipt", as: "saved" },
					{ return: { id: "$saved.id" } },
				],
			},
		},
		Issued: {
			input: { fields: {} },
			response: { fields: { receipts: "Receipt[]" } },
			context: { fields: { shopId: "text" } },
			dependencies: { receipts: "Receipts" },
			implementation: {
				steps: [
					{ find: "receipts.findMany", as: "found" },
					{ return: { receipts: "$found" } },
				],
			},
		},
		GetPayment: {
			input: { fields: { id: "text" } },
			response: { fields: { payment: "Payment?" } },
			dependencies: { payments: "Payments" },
			implementation: {
				steps: [
					{ find: "payments.findById", args: ["$input.id"], as: "payment" },
					{ return: { payment: "$payment" } },
				],
			},
		},
	},
	commands: {
		Cashier: { useCases: { pay: "Pay" }, transaction: true },
		Desk: { useCases: { issue: "Issue", issued: "Issued" } },
		// It only reads payments, so it needs no transaction.
		Office: { useCases: { payment: "GetPayment" } },
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Any = any;
const edit = (change: (copy: Any) => void, from: Spec = shop): Spec => {
	const copy = JSON.parse(JSON.stringify(from));
	change(copy);
	return copy;
};
const codes = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended).map((i) => `${i.code}@${i.path.join(".")}`);
const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));

describe("subscriptions in afora.json: validation", () => {
	test("the fixture is valid, fits the schema and has no warning (#202)", () => {
		expect(validateSpec(shop)).toEqual([]);
		expect(specWarnings(shop)).toEqual([]);
		expect(Value.Check(specSchema, shop)).toBe(true);
	});

	const on = "subscriptions.issueOnPaid";
	const table: [string, (c: Any, s: Any) => void, string][] = [
		[
			"a list",
			(c) => (c.subscriptions = []),
			"invalid_subscription@subscriptions",
		],
		[
			"a text",
			(c) => (c.subscriptions.issueOnPaid = "x"),
			`invalid_subscription@${on}`,
		],
		[
			"a name that is no identifier",
			(c, s) => (c.subscriptions["a-b"] = s),
			"invalid_subscription@subscriptions.a-b",
		],
		["an unknown key", (_, s) => (s.when = "now"), `unknown_key@${on}.when`],
		[
			"an empty queue",
			(_, s) => (s.queue = ""),
			`invalid_subscription@${on}.queue`,
		],
		[
			"an event with no entity",
			(_, s) => (s.on = "paid"),
			`invalid_subscription@${on}.on`,
		],
		[
			"an entity that is not declared",
			(_, s) => (s.on = "Paiment.paid"),
			`unknown_entity@${on}.on`,
		],
		[
			"an event the entity does not declare",
			(_, s) => (s.on = "Payment.payed"),
			`unknown_event@${on}.on`,
		],
		[
			"a use case in place of an operation",
			(_, s) => (s.run = "Issue"),
			`invalid_subscription@${on}.run`,
		],
		[
			"a command that is not declared",
			(_, s) => (s.run = "Dask.issue"),
			`unknown_command@${on}.run`,
		],
		[
			"an operation the command does not have",
			(_, s) => (s.run = "Desk.isue"),
			`unknown_operation@${on}.run`,
		],
		[
			"an input the operation does not take",
			(_, s) => (s.input.amount = 1),
			`unknown_key@${on}.input.amount`,
		],
		[
			"a required input left out",
			(_, s) => delete s.input.city,
			`invalid_subscription@${on}.input`,
		],
		[
			"a required context left out",
			(_, s) => delete s.context,
			`invalid_subscription@${on}.context`,
		],
		[
			"a context key of the use case the command does not declare",
			(c, s) => {
				c.commands.Desk.context = { fields: { region: "text" } };
				s.context = { region: "north" };
			},
			`invalid_subscription@${on}.context`,
		],
		[
			"an input that is a list",
			(_, s) => (s.input = []),
			`invalid_subscription@${on}.input`,
		],
		[
			"a reference to another root",
			(_, s) => (s.input.city = "$input.city"),
			`invalid_reference@${on}.input.city`,
		],
		[
			"the whole event",
			(_, s) => (s.input.city = "$event"),
			`invalid_reference@${on}.input.city`,
		],
		[
			"a malformed reference",
			(_, s) => (s.input.city = "$event..a"),
			`invalid_reference@${on}.input.city`,
		],
		[
			"a key the entity does not have",
			(_, s) => (s.input.city = "$event.town"),
			`unknown_key@${on}.input.city`,
		],
		[
			"a nested key that does not exist",
			(_, s) => (s.input.city = "$event.address.town"),
			`unknown_key@${on}.input.city`,
		],
		[
			"a key of a text",
			(_, s) => (s.input.city = "$event.shopId.x"),
			`unknown_key@${on}.input.city`,
		],
		[
			"a sensitive key",
			(_, s) => (s.input.city = "$event.card"),
			`invalid_subscription@${on}.input.city`,
		],
		[
			"a nested sensitive key",
			(_, s) => (s.input.city = "$event.address.door"),
			`invalid_subscription@${on}.input.city`,
		],
		[
			"a record that holds a sensitive key",
			(_, s) => (s.input.city = "$event.address"),
			`invalid_subscription@${on}.input.city`,
		],
		[
			"a sensitive key inside a list of values",
			(_, s) => (s.input.city = [{ a: "$event.card" }]),
			`invalid_subscription@${on}.input.city`,
		],
		[
			"no delivery",
			(c) => {
				delete c.delivery;
				delete c.queues;
			},
			"missing_delivery@subscriptions",
		],
		[
			"a command that may raise it without a transaction",
			(c) => delete c.commands.Cashier.transaction,
			"subscription_requires_transaction@commands.Cashier",
		],
		[
			"a delivery on another provider than the repository",
			(c) => {
				c.providers.other = "inMemory";
				c.delivery.provider = "other";
			},
			"invalid_delivery@delivery",
		],
	];
	for (const [name, change, expected] of table) {
		test(`refuses ${name} (#202)`, () => {
			const spec = edit((c) => change(c, c.subscriptions.issueOnPaid));
			expect(codes(spec)).toEqual([expected]);
		});
	}

	test("takes identity keys and items of a list, and suggests a close name (#202)", () => {
		const valid = edit((c) => {
			c.subscriptions.issueOnPaid.input.city = "$event.createdAt";
			c.useCases.Issue.input.fields.tag = "text?";
			c.subscriptions.issueOnPaid.input.tag = "$event.tags.0";
		});
		expect(validateSpec(valid)).toEqual([]);
		const [found] = validateSpec(
			edit((c) => (c.subscriptions.issueOnPaid.on = "Payment.pad")),
		);
		expect(found?.suggestion).toBe("paid");
	});

	test("refuses a value the event may not have, for a required key (#202)", () => {
		for (const text of [
			"$event.memo",
			"$event.address.floor",
			"$event.tags.0",
			"$event.updatedAt",
		]) {
			const spec = (change: (c: Any) => void) =>
				edit((c) => {
					c.entities.Payment.fields.memo = "text?";
					c.records.Address.fields.floor = "text?";
					c.useCases.Issue.input.fields.extra = "text?";
					c.useCases.Issue.input.fields.list = "text[]?";
					change(c.subscriptions.issueOnPaid);
				});
			expect(codes(spec((s) => (s.input.city = text)))).toEqual([
				"invalid_subscription@subscriptions.issueOnPaid.input.city",
			]);
			expect(codes(spec((s) => (s.context.shopId = text)))).toEqual([
				"invalid_subscription@subscriptions.issueOnPaid.context.shopId",
			]);
			expect(codes(spec((s) => (s.input.list = [text])))).toEqual([
				"invalid_subscription@subscriptions.issueOnPaid.input.list",
			]);
			expect(codes(spec((s) => (s.input.extra = text)))).toEqual([]);
		}
	});

	test("takes the date of an event only a change or a delete raises (#202)", () => {
		const of = (event: string, key: string) =>
			codes(
				edit((c) => {
					c.entities.Payment.change = ["shopId"];
					c.entities.Payment.events = {
						onCreate: ["paid", "mixed"],
						onUpdate: ["changed", "mixed", "told"],
						onDelete: ["gone"],
						emits: ["told"],
					};
					c.subscriptions.issueOnPaid.on = `Payment.${event}`;
					c.subscriptions.issueOnPaid.input.city = `$event.${key}`;
				}),
			);
		const refused = [
			"invalid_subscription@subscriptions.issueOnPaid.input.city",
		];
		expect(of("changed", "updatedAt")).toEqual([]);
		expect(of("gone", "deletedAt")).toEqual([]);
		expect(of("changed", "deletedAt")).toEqual(refused);
		expect(of("gone", "updatedAt")).toEqual(refused);
		expect(of("mixed", "updatedAt")).toEqual(refused);
		expect(of("told", "updatedAt")).toEqual(refused);
	});

	test("a command that only reads needs no transaction (#202)", () => {
		const of = (useCase: object, actions?: string[]) =>
			codes(
				edit((c) => {
					c.repositories.Found = {
						entity: "Payment",
						...(actions === undefined ? {} : { actions }),
					};
					c.useCases.GetPayment = useCase;
				}),
			);
		const code = {
			input: { fields: {} },
			response: { fields: { ok: "boolean" } },
			dependencies: { payments: "Found" },
			implementation: { import: "../look#Look" },
		};
		const refused = ["subscription_requires_transaction@commands.Office"];
		expect(of(code, ["findById", "findManyByCard", "count"])).toEqual([]);
		expect(of(code, ["findById", "update"])).toEqual(refused);
		expect(of({ generic: "get", repository: "Payments" }, ["count"])).toEqual(
			[],
		);
		expect(
			of({ generic: "create", repository: "Payments" }, ["count"]),
		).toEqual(refused);
	});

	test("a report starts in a command without transaction over a subscribed entity (#663)", () => {
		const of = (useCase: object) =>
			codes(
				edit((c) => {
					c.repositories.Payments.actions.push("aggregate");
					c.useCases.GetPayment = useCase;
				}),
			);
		const report = {
			generic: "report",
			repository: "Payments",
			options: { give: { payments: "count" } },
		};
		expect(of(report)).toEqual([]);
		expect(of({ generic: "create", repository: "Payments" })).toEqual([
			"subscription_requires_transaction@commands.Office",
		]);
	});

	test("the command only subscriptions run is internal, and not served (#202)", () => {
		const notesOf = (useCases: Record<string, string>) =>
			deriveSpec(
				edit((c) => {
					c.outputs = { Api: { pipe: [] } };
					c.commands.Desk.useCases = useCases;
				}),
			)
				.notes.filter(({ path }) => ["Desk", "Issue"].includes(String(path[1])))
				.map(({ code, path }) => `${code}@${path.join(".")}`);
		expect(notesOf({ issue: "Issue" })).toEqual([
			"internal_use_case@useCases.Issue",
		]);
		// One with an operation something else may call is still told.
		expect(notesOf({ issue: "Issue", issued: "Issued" })).toEqual([
			"command_not_served@commands.Desk",
		]);
	});

	test("an operation of a standard use case is left to the application (#202)", () => {
		const spec = edit((c) => {
			c.useCases.Issue = { generic: "create", repository: "Receipts" };
		});
		expect(codes(spec)).toEqual([]);
	});

	test("a class written by hand may raise an event it does not declare: a warning (#202)", () => {
		const spec = edit((c) => {
			c.entities.Payment.implementation = { import: "../payment#Payment" };
			c.subscriptions.issueOnPaid.on = "Payment.refunded";
		});
		const { issues, warnings } = checkSpec(spec);
		expect(issues).toEqual([]);
		expect(
			warnings.map(({ code, path }) => `${code}@${path.join(".")}`),
		).toEqual(["subscription_event_undeclared@subscriptions.issueOnPaid.on"]);
	});

	test("operations that always start one another are refused (#202)", () => {
		const spec = edit((c) => {
			c.entities.Receipt.events = { onCreate: ["issued"] };
			c.commands.Desk.transaction = true;
			c.subscriptions.payAgain = {
				on: "Receipt.issued",
				run: "Cashier.pay",
				input: { shopId: "$event.shopId" },
			};
		});
		expect(codes(spec)).toEqual([
			"subscription_cycle@subscriptions.issueOnPaid",
		]);
	});

	test("subscriptions are inherited, and a name is declared once (#202)", () => {
		const extended = { "../shop/afora.json": { spec: shop } };
		const child = {
			version: 1,
			name: "outer",
			extends: ["../shop/afora.json"],
			commands: { Till: { useCases: { pay: "Pay" } } },
		};
		expect(codes(child, extended)).toEqual([
			"subscription_requires_transaction@commands.Till",
		]);
		const fixed = edit(
			(c) => (c.commands.Till.transaction = true),
			child as Spec,
		);
		expect(codes(fixed, extended)).toEqual([]);
		const twice = edit((c) => (c.subscriptions = shop.subscriptions), fixed);
		expect(codes(twice, extended)).toEqual([
			"subscription_conflict@subscriptions.issueOnPaid",
		]);
	});
});

describe("subscriptions in afora.json: generation", () => {
	test("JSON -> generate -> run -> extract is equal, and the event runs the operation in its tenant (#202)", async () => {
		const dir = await makeProject(generate(shop));
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const { id } = await App.commands.Cashier.run("pay", { shopId: "north" });
		expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
		const issued = async (shopId: string) =>
			(await App.commands.Desk.run("issued", {}, { context: { shopId } }))
				.receipts;
		expect(await issued("north")).toMatchObject([
			{ paymentId: id, city: "Recife", note: "$5 off" },
		]);
		expect(await issued("south")).toEqual([]);
		expect(canonical(extractSpec(App))).toEqual(canonical(shop));
	}, 120_000);

	test("a use case may depend on CurrentDelivery (#202)", async () => {
		const spec = edit((c) => {
			c.useCases.Issue.dependencies.delivery = "CurrentDelivery";
		});
		expect(validateSpec(spec)).toEqual([]);
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		expect(canonical(extractSpec(App))).toEqual(canonical(spec));
	}, 120_000);

	test("the canonical form leaves out what says nothing (#202)", () => {
		const spec = edit((c) => {
			c.subscriptions.issueOnPaid.queue = "default";
			c.subscriptions.issueOnPaid.input = {};
		});
		expect(normalizeSpec(spec).subscriptions?.issueOnPaid).toEqual({
			on: "Payment.paid",
			run: "Desk.issue",
			context: { shopId: "$event.shopId" },
		});
	});

	test("the diagram of events shows what a subscription runs (#202)", () => {
		expect(diagramOf(shop, { view: "events" })).toContain("issueOnPaid: issue");
	});
});
