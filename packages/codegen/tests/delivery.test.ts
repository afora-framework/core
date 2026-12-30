import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	catalog,
	compactSpec,
	deriveSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { BIOME, makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const BROKER_TS = `export const broker = { publish() {} };
`;

/** Orders stores its events in its transaction, for the broker. */
const shop: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "main",
	providers: { main: "inMemory" },
	publishers: { broker: { import: "../broker#broker" } },
	delivery: { provider: "main", retention: { days: 30 } },
	entities: {
		Order: { fields: { item: "text" }, events: { onCreate: ["placed"] } },
	},
	repositories: {
		Orders: { entity: "Order", actions: ["findById", "create"] },
	},
	useCases: {
		Place: {
			input: { fields: { item: "text" } },
			response: { fields: { order: "Order" } },
			dependencies: { orders: "Orders" },
			implementation: {
				steps: [
					{ build: "Order", values: { item: "$input.item" }, as: "order" },
					{ create: "orders", value: "$order", as: "saved" },
					{ return: { order: "$saved" } },
				],
			},
		},
	},
	commands: {
		Shop: {
			useCases: { place: "Place" },
			transaction: true,
			events: {
				policy: "outboxEvents",
				options: { publisher: "broker", topic: "orders/{id}" },
			},
		},
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Any = any;
const edit = (change: (copy: Any) => void): Spec => {
	const copy = JSON.parse(JSON.stringify(shop));
	change(copy);
	return copy;
};
const codes = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended).map((i) => `${i.code}@${i.path.join(".")}`);
const canonical = (spec: Spec) => compactSpec(normalizeSpec(spec));
const fileOf = (spec: Spec, name: string, options = {}) =>
	generate(spec, {}, options).find((file) => file.path.endsWith(name))
		?.contents as string;

describe("delivery: validation", () => {
	test("the fixture is valid, fits the schema and the catalog lists outboxEvents (#334)", () => {
		expect(validateSpec(shop)).toEqual([]);
		expect(Value.Check(specSchema, shop)).toBe(true);
		expect(catalog().policies).toContainEqual({
			name: "outboxEvents",
			builtin: true,
		});
		expect(codes(edit((c) => (c.delivery = {})))).toEqual([]);
	});

	const table: [string, (copy: Any) => void, string][] = [
		[
			"outboxEvents without transaction",
			(c) => delete c.commands.Shop.transaction,
			"policy_requires_transaction@commands.Shop.events",
		],
		[
			"outboxEvents without delivery",
			(c) => delete c.delivery,
			"missing_delivery@commands.Shop.events",
		],
		[
			"an option of publishEvents outboxEvents does not take",
			(c) => (c.commands.Shop.events.options.onPublishError = "log"),
			"invalid_event_policy_options@commands.Shop.events.options",
		],
		[
			"a publisher that is not declared",
			(c) => (c.commands.Shop.events.options.publisher = "nope"),
			"unknown_publisher@commands.Shop.events.options.publisher",
		],
		[
			"a delivery that is not an object",
			(c) => (c.delivery = "main"),
			"invalid_delivery@delivery",
		],
		[
			"an unknown key of delivery",
			(c) => (c.delivery.repository = "Deliveries"),
			"unknown_key@delivery.repository",
		],
		[
			"a provider that is not a key of providers",
			(c) => (c.delivery.provider = "inMemory"),
			"unknown_provider@delivery.provider",
		],
		[
			"a retention under one day",
			(c) => (c.delivery.retention = { hours: 23 }),
			"invalid_delivery@delivery.retention",
		],
		[
			"a retention over 100 years",
			(c) => (c.delivery.retention = { days: 36_501 }),
			"invalid_delivery@delivery.retention",
		],
		[
			"a declaration with the name of the generated repository",
			(c) => (c.blueprints = { Deliveries: { fields: { a: "text" } } }),
			"name_collision@delivery",
		],
	];
	const other = (c: Any) => {
		c.providers.other = "inMemory";
	};
	table.push(
		[
			"a delivery on another provider than the repository",
			(c) => {
				other(c);
				c.delivery.provider = "other";
			},
			"invalid_delivery@delivery",
		],
		[
			"a repository on another provider than the delivery",
			(c) => {
				other(c);
				c.repositories.Orders.provider = "other";
				c.delivery = {};
			},
			"invalid_delivery@delivery",
		],
		[
			"a repository reached through another use case",
			(c) => {
				other(c);
				c.delivery.provider = "other";
				c.useCases.Outer = {
					input: { fields: {} },
					response: { fields: {} },
					dependencies: { place: "Place" },
					implementation: { import: "../outer#Outer" },
				};
				c.commands.Shop.useCases = { outer: "Outer" };
			},
			"invalid_delivery@delivery",
		],
		[
			"Deliveries as a dependency without delivery",
			(c) => {
				delete c.delivery;
				c.useCases.Place.dependencies.stored = "Deliveries";
			},
			"unknown_dependency@useCases.Place.dependencies.stored",
		],
	);
	for (const [name, change, expected] of table) {
		test(`${name} (#334)`, () => {
			expect(codes(edit(change))).toContain(expected);
		});
	}

	test("a provider named or by default is the same one, and a command that stores nothing is free (#334)", () => {
		expect(
			codes(edit((c) => (c.repositories.Orders.provider = "main"))),
		).toEqual([]);
		expect(
			codes(
				edit((c) => {
					c.providers.other = "inMemory";
					c.delivery.provider = "other";
					delete c.commands.Shop.events;
				}),
			),
		).toEqual([]);
	});

	test("outboxEvents without transaction says what to set, derived or not (#334)", () => {
		const spec = edit((c) => delete c.commands.Shop.transaction);
		const { spec: derived } = deriveSpec(spec);
		const found = validateSpec(derived).find(
			({ code }) => code === "policy_requires_transaction",
		);
		expect(found?.message).toContain('set "transaction": true on the command');
	});

	test("a delivery may come from an extended spec, and only one (#334)", () => {
		const base: Spec = {
			version: 1,
			name: "base",
			providers: { main: "inMemory" },
			delivery: { provider: "main" },
		};
		const extended = { "../base/afora.json": { spec: base } };
		const child = edit((c) => {
			c.extends = ["../base/afora.json"];
			delete c.providers;
			delete c.delivery;
		});
		expect(validateSpec(child, extended)).toEqual([]);
		const both = edit((c) => {
			c.extends = ["../base/afora.json"];
			delete c.providers;
		});
		expect(codes(both, extended)).toEqual(["delivery_conflict@delivery"]);
	});
});

describe("delivery: generation", () => {
	test("the repository, its registration and the policy (#334)", () => {
		expect(fileOf(shop, "repositories.ts")).toContain(
			"export const Deliveries = deliveriesOf({ provider: Providers.main });",
		);
		expect(
			fileOf(
				edit((c) => (c.delivery = {})),
				"repositories.ts",
			),
		).toContain("export const Deliveries = deliveriesOf();");
		expect(fileOf(shop, "commands.ts")).toContain(
			'import { outboxEvents } from "@afora/core/experimental";',
		);
		const app = fileOf(shop, "application.ts");
		expect(app).toContain("entities: { Delivery, Order }");
		expect(app).toContain("repositories: { Deliveries, Orders }");
		expect(app).toContain(
			"delivery: { repository: Deliveries, retention: { days: 30 } }",
		);
	});

	test("a catalog provider that makes tables gets that of the deliveries (#334)", () => {
		const providers = [
			{
				name: "sql",
				module: "@acme/sql",
				export: "sqlProvider",
				tables: { export: "tableOf", dialect: "sqlite" },
			},
		];
		const stored = edit((c) => (c.providers.main = { use: "sql" }));
		const schema = fileOf(stored, "schema.ts", { providers });
		expect(schema).toContain(
			"export const deliveryTable = tableOf(Delivery, {",
		);
		expect(schema).toContain(
			'byDue: { where: ["queue", "status"], orderBy: "dueAt" }',
		);
		expect(schema).toContain("Delivery: deliveryTable");
	});

	test("the generated code is clean for Biome and type-checks (#334)", async () => {
		const dir = await makeProject(generate(shop), {
			"src/broker.ts": BROKER_TS,
		});
		projects.push(dir);
		await Bun.write(
			join(dir, "biome.json"),
			JSON.stringify({
				formatter: { indentStyle: "tab" },
				javascript: { formatter: { quoteStyle: "double" } },
				linter: { rules: { preset: "recommended" } },
				assist: { actions: { source: { organizeImports: "on" } } },
			}),
		);
		const biome = await run(
			dir,
			BIOME,
			"check",
			`--config-path=${dir}`,
			join(dir, "src/domain"),
		);
		expect(biome.output).not.toContain("error");
		expect(biome.code).toBe(0);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 120_000);
});

describe("delivery: round trip", () => {
	test("a use case may depend on Deliveries (#334)", async () => {
		const spec = edit((c) => {
			c.useCases.Place.dependencies.stored = "Deliveries";
		});
		expect(validateSpec(spec)).toEqual([]);
		const dir = await makeProject(generate(spec), {
			"src/broker.ts": BROKER_TS,
		});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const extracted = extractSpec(App, {
			imports: { "publishers.broker": "../broker#broker" },
		});
		expect(canonical(extracted)).toEqual(canonical(spec));
	}, 120_000);

	for (const [name, spec] of [
		["with a provider and a retention", shop],
		["with neither", edit((c) => (c.delivery = {}))],
		[
			"with queues, one that no policy names",
			edit((c) => {
				c.delivery = {};
				c.queues = { mail: {}, "order-events": { concurrency: 2 } };
			}),
		],
	] as const) {
		test(`JSON -> generate -> run -> extract is equal, ${name} (#334)`, async () => {
			const dir = await makeProject(generate(spec), {
				"src/broker.ts": BROKER_TS,
			});
			projects.push(dir);
			const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
			await App.commands.Shop.run("place", { item: "pen" });
			const stored = await App.repositories.Deliveries.findMany({
				where: { queue: "events", status: "pending" },
				orderBy: [{ key: "dueAt" }],
			});
			expect(
				stored.map((row: Any) => [row.target, row.payload.event.name]),
			).toEqual([["broker", "placed"]]);
			expect(App.describe().commands.Shop.events).toEqual({
				kind: "policy",
				name: "outboxEvents",
				options: { publisher: "broker", topic: "orders/{id}" },
			});
			const extracted = extractSpec(App, {
				imports: { "publishers.broker": "../broker#broker" },
			});
			expect(canonical(extracted)).toEqual(canonical(spec));
		});
	}
});

describe("delivery.queues, removed", () => {
	const REMOVED = "delivery.queues was removed: declare the queue in `queues`.";
	const withQueues = edit(
		(c) => (c.delivery.queues = { events: { concurrency: 2 } }),
	);

	test("delivery.queues is an unknown key with where it goes (#670)", () => {
		expect(validateSpec(withQueues)).toMatchObject([
			{ path: ["delivery", "queues"], code: "unknown_key", message: REMOVED },
		]);
	});

	test("delivery.queues of an extended spec is refused too (#670)", () => {
		const base: Spec = {
			version: 1,
			name: "base",
			providers: { main: "inMemory" },
			delivery: {
				provider: "main",
				queues: { events: { concurrency: 2 } },
			} as Any,
		};
		const child = edit((c) => {
			c.extends = ["../base/afora.json"];
			delete c.providers;
			delete c.delivery;
		});
		expect(
			validateSpec(child, { "../base/afora.json": { spec: base } }),
		).toMatchObject([
			{ path: ["extends"], code: "unknown_key", message: `"base": ${REMOVED}` },
		]);
	});

	test("queues generates and extracts back equal (#670)", async () => {
		const spec = edit((c) => {
			c.delivery = {};
			c.queues = { "order-events": { concurrency: 2 } };
		});
		const dir = await makeProject(generate(spec), {
			"src/broker.ts": BROKER_TS,
		});
		projects.push(dir);
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const extracted = extractSpec(App, {
			imports: { "publishers.broker": "../broker#broker" },
		});
		expect(extracted.queues).toEqual(spec.queues);
		expect(extracted.delivery).not.toHaveProperty("queues");
	});
});
