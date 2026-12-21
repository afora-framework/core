import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	compactSpec,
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

const shop: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	provider: "main",
	providers: { main: "inMemory" },
	idempotency: { provider: "main", retention: { hours: 12 } },
	entities: { Order: { fields: { item: "text" }, change: ["item"] } },
	repositories: {
		Orders: { entity: "Order", actions: ["findById", "create"] },
	},
	useCases: {
		Place: {
			idempotent: true,
			route: { method: "post", path: "/orders", status: 201 },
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
		CreateOrder: { generic: "create", repository: "Orders", idempotent: true },
	},
	commands: {
		Shop: {
			useCases: { place: "Place", create: "CreateOrder" },
			transaction: true,
		},
	},
	outputs: { Api: { commands: ["Shop"], pipe: [] } },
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

describe("idempotency: validation", () => {
	test("the fixture is valid and fits the schema (#371)", () => {
		expect(validateSpec(shop)).toEqual([]);
		expect(Value.Check(specSchema, shop)).toBe(true);
		expect(codes(edit((c) => (c.idempotency = {})))).toEqual([]);
	});

	const table: [string, (copy: Any) => void, string][] = [
		[
			"an idempotent use case without idempotency",
			(c) => delete c.idempotency,
			"missing_idempotency@commands.Shop.useCases",
		],
		[
			"an idempotency that is not an object",
			(c) => (c.idempotency = "main"),
			"invalid_idempotency@idempotency",
		],
		[
			"an unknown key of idempotency",
			(c) => (c.idempotency.repository = "Keys"),
			"unknown_key@idempotency.repository",
		],
		[
			"a provider that is not a key of providers",
			(c) => (c.idempotency.provider = "inMemory"),
			"unknown_provider@idempotency.provider",
		],
		[
			"a retention under one minute",
			(c) => (c.idempotency.retention = { seconds: 59 }),
			"invalid_idempotency@idempotency.retention",
		],
		[
			"a retention over 100 years",
			(c) => (c.idempotency.retention = { days: 36_501 }),
			"invalid_idempotency@idempotency.retention",
		],
		[
			"a transaction on another provider than the answers",
			(c) => {
				c.providers.other = "inMemory";
				c.idempotency.provider = "other";
			},
			"invalid_idempotency@idempotency",
		],
		[
			"a declaration with the name of the generated repository",
			(c) => (c.blueprints = { IdempotencyKeys: { fields: { a: "text" } } }),
			"name_collision@idempotency",
		],
		[
			"an idempotent that is not a boolean",
			(c) => (c.useCases.Place.idempotent = "yes"),
			"invalid_idempotent@useCases.Place.idempotent",
		],
		[
			"a get",
			(c) => (c.useCases.Place.route = { method: "GET", path: "/orders" }),
			"invalid_idempotent@useCases.Place.idempotent",
		],
		[
			"a sensitive input",
			(c) => (c.useCases.Place.input.fields.secret = "password"),
			"invalid_idempotent@useCases.Place.idempotent",
		],
		[
			"a use case that gives tokens",
			(c) => (c.useCases.CreateOrder.generic = "login"),
			"invalid_idempotent@useCases.CreateOrder.idempotent",
		],
	];
	for (const [name, change, expected] of table) {
		test(`${name} (#371)`, () => {
			expect(codes(edit(change))).toContain(expected);
		});
	}

	test("it may come from an extended spec, and only one (#371)", () => {
		const base: Spec = {
			version: 1,
			name: "base",
			providers: { main: "inMemory" },
			idempotency: { provider: "main" },
		};
		const extended = { "../base/afora.json": { spec: base } };
		const child = (change: (copy: Any) => void) =>
			edit((c) => {
				c.extends = ["../base/afora.json"];
				delete c.providers;
				change(c);
			});
		expect(
			codes(
				child((c) => delete c.idempotency),
				extended,
			),
		).toEqual([]);
		expect(
			codes(
				child(() => {}),
				extended,
			),
		).toEqual(["idempotency_conflict@idempotency"]);
	});
});

describe("idempotency: generation", () => {
	test("the repository, its registration and the setting (#371)", () => {
		expect(fileOf(shop, "repositories.ts")).toContain(
			"export const IdempotencyKeys = idempotencyKeysOf({",
		);
		const app = fileOf(shop, "application.ts");
		expect(app).toContain("entities: { IdempotencyKey, Order }");
		expect(app).toContain("repositories: { IdempotencyKeys, Orders }");
		expect(app).toContain(
			"idempotency: { repository: IdempotencyKeys, retention: { hours: 12 } }",
		);
		expect(
			fileOf(shop, "use-cases.ts").match(/idempotent: true/g),
		).toHaveLength(2);
	});

	test("a spec without it generates what it did, and idempotent: false says nothing (#371)", () => {
		const plain = edit((c) => {
			delete c.idempotency;
			delete c.useCases.Place.idempotent;
			delete c.useCases.CreateOrder.idempotent;
		});
		const off = edit((c) => {
			delete c.idempotency;
			c.useCases.Place.idempotent = false;
			delete c.useCases.CreateOrder.idempotent;
		});
		expect(JSON.stringify(generate(plain))).not.toContain("dempoten");
		expect(canonical(off)).toEqual(canonical(plain));
	});

	test("a contract and the client of a spec carry it (#371)", () => {
		const contract = edit((c) => {
			delete c.useCases.Place.implementation;
			delete c.useCases.Place.dependencies;
			c.commands.Shop.useCases = { create: "CreateOrder" };
		});
		expect(validateSpec(contract)).toEqual([]);
		expect(fileOf(contract, "use-cases.ts")).toMatch(
			/Place = contractOf\(\{[\s\S]*?idempotent: true/,
		);
	});

	test("a catalog provider that makes tables gets that of the keys (#371)", () => {
		const providers = [
			{
				name: "sql",
				module: "@acme/sql",
				export: "sqlProvider",
				tables: { export: "tableOf", dialect: "sqlite" },
			},
		];
		const schema = fileOf(
			edit((c) => (c.providers.main = { use: "sql" })),
			"schema.ts",
			{ providers },
		);
		expect(schema).toContain("export const idempotencyKeyTable = tableOf(");
		expect(schema).toContain("IdempotencyKey: idempotencyKeyTable");
	});
});

describe("idempotency: round trip", () => {
	for (const [name, spec] of [
		["with a provider and a retention", shop],
		["with neither", edit((c) => (c.idempotency = {}))],
	] as const) {
		test(`JSON -> generate -> run -> extract is equal, ${name} (#371)`, async () => {
			const dir = await makeProject(generate(spec));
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
			const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
			expect(tsc.output).toBe("");
			const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
			const place = App.outputs.Api.operations.find(
				({ id }: Any) => id === "Shop.place",
			);
			const call = () =>
				place.invoke({ item: "pen" }, { idempotencyKey: "a-key-of-the-test" });
			const first = JSON.stringify(await call());
			expect(JSON.stringify(await call())).toBe(first);
			expect(canonical(extractSpec(App))).toEqual(canonical(spec));
		}, 120_000);
	}
});
