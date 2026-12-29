import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	catalog,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

/* `aggregate` of a repository, read by a step of `afora.json` (#663). */

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

type Json = Record<string, unknown>;

const QUERY: Json = {
	where: { shop: "$input.shop", paidAt: { gte: "$input.from" } },
	by: [
		"status",
		{ key: "paidAt", every: "day", zone: "America/Sao_Paulo" },
		{ currency: "tip" },
	],
	give: {
		orders: "count",
		revenue: { sum: "total" },
		tips: { sum: "tip" },
		mean: { avg: "size" },
		shops: { countDistinct: "shop" },
	},
	maxGroups: 500,
};
const ROW = {
	status: "string",
	paidAt: "string?",
	currency: "string?",
	orders: "integer",
	revenue: "integer",
	tips: { money: { currency: ["BRL", "USD"] }, optional: true },
	mean: "number?",
	shops: "integer",
};

const store = (query: unknown = QUERY, row: Json = ROW): Spec =>
	({
		version: 1,
		name: "store",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Order: {
				fields: {
					shop: "string",
					status: "string",
					total: { money: { currency: "BRL" } },
					tip: { money: { currency: ["BRL", "USD"] }, optional: true },
					size: "integer?",
					kind: { enum: ["a", "b"] },
					on: "date?",
					paidAt: "dateTime?",
					secret: "string?",
					tags: { type: "string", list: true, optional: true },
				},
				sensitive: ["secret"],
			},
		},
		repositories: {
			Orders: { entity: "Order", actions: ["create", "aggregate"] },
		},
		blueprints: {
			Row: { fields: row },
			Totals: { fields: { totals: "Row[]" } },
		},
		useCases: {
			Report: {
				input: { fields: { shop: "string", from: "dateTime", key: "string" } },
				response: "Totals",
				route: { method: "POST", path: "/report" },
				dependencies: { orders: "Orders" },
				implementation: {
					steps: [
						{ find: "orders.aggregate", args: [query], as: "totals" },
						{ return: { totals: "$totals" } },
					],
				},
			},
			AddOrder: { generic: "create", repository: "Orders" },
		},
		commands: { Sales: { useCases: { add: "AddOrder", report: "Report" } } },
	}) as unknown as Spec;

const problems = (spec: Spec) =>
	validateSpec(spec).map(
		({ message, path }) => `${path.join(".")}: ${message}`,
	);

test("a step that aggregates is valid, and in the schema (#663)", () => {
	expect(problems(store())).toEqual([]);
	expect(Value.Check(specSchema, store())).toBe(true);
});

test("the project it generates checks, runs and gives the spec back (#663)", async () => {
	const files = generate(store());
	const dir = await makeProject(files);
	projects.push(dir);
	expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
	const { App } = await import(join(dir, "src/domain/index.ts"));
	const { Sales } = App.commands;
	const order = { shop: "a", status: "paid", total: 100, kind: "a" };
	const tip = { amount: 5, currency: "USD" };
	// 02:00 of the 25th is still the 24th in São Paulo.
	const paidAt = "2026-12-25T02:00:00.000Z";
	await Sales.run("add", { ...order, paidAt, tip });
	await Sales.run("add", { ...order, paidAt, tip, size: 3 });
	await Sales.run("add", { ...order, shop: "b", paidAt, tip });
	expect(
		await Sales.run("report", {
			shop: "a",
			from: "2026-12-01T00:00:00Z",
			key: "",
		}),
	).toEqual({
		totals: [
			{
				status: "paid",
				paidAt: "2026-12-24",
				currency: "USD",
				orders: 2,
				revenue: 200,
				tips: { amount: 10, currency: "USD" },
				mean: 3,
				shops: 1,
			},
		],
	});
	expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(store()));
	expect(generate(extractSpec(App))).toEqual(files);
}, 60_000);

describe("what a step aggregates is told when the spec is checked (#663)", () => {
	const at = "useCases.Report.implementation.steps.0.args.0";
	test.each<[string, Json, string]>([
		["a key", { by: ["stat"] }, `${at}.by.0: "stat" is not a key of "Order"`],
		["a sensitive key", { by: ["secret"] }, '"secret" is sensitive'],
		[
			"a sensitive value",
			{ give: { a: { max: "secret" } } },
			'"secret" is sensitive',
		],
		["a reference", { by: ["$input.key"] }, "written out, not a reference"],
		["a reference to by", { by: "$input.key" }, '"by" is a list'],
		[
			"a reference in give",
			{ give: { a: { sum: "$input.key" } } },
			"written out",
		],
		["a list", { by: ["tags"] }, '"tags" does not hold a scalar'],
		["an amount", { by: ["tip"] }, 'by its currency: { "currency": "tip" }'],
		[
			"a currency of none",
			{ by: [{ currency: "total" }] },
			"no amount with its currency",
		],
		[
			"a period of no date",
			{ by: [{ key: "shop", every: "day" }] },
			"holds no date",
		],
		[
			"the hour of a date",
			{ by: [{ key: "on", every: "hour" }] },
			'takes no "hour"',
		],
		[
			"a zone of a date",
			{ by: [{ key: "on", every: "day", zone: "UTC" }] },
			'takes no "zone"',
		],
		[
			"a period",
			{ by: [{ key: "paidAt", every: "decade" }] },
			'"every" is one of',
		],
		[
			"a zone",
			{ by: [{ key: "paidAt", every: "day", zone: "Mars/Base" }] },
			"name of a time zone",
		],
		["a group", { by: [{ key: "paidAt" }] }, "A group is a key"],
		[
			"one name twice",
			{ by: ["shop"], give: { shop: "count" } },
			'gives "shop" twice',
		],
		["no give", { give: {} }, '"give" is an object of 1 to 32'],
		[
			"a function",
			{ give: { a: { median: "size" } } },
			'"a" is "count" or one of',
		],
		[
			"a sum of text",
			{ give: { a: { sum: "shop" } } },
			'no number, so it has no "sum"',
		],
		[
			"the largest of an enum",
			{ give: { a: { max: "kind" } } },
			"no value with an order",
		],
		[
			"distinct amounts",
			{ give: { a: { countDistinct: "tip" } } },
			"holds no scalar",
		],
		["a limit", { maxGroups: 0 }, "from 1 to 10000"],
		["an option", { limit: 2 }, '"limit" is not a query option of "aggregate"'],
		["a key of where", { where: { nope: 1 } }, '"nope" is not a key'],
	])("%s", (_, change, message) => {
		const found = problems(store({ by: [], give: { n: "count" }, ...change }));
		expect(found.join("\n")).toContain(message);
	});

	test("a query that is a whole reference", () => {
		expect(problems(store("$input.key")).join("\n")).toContain(
			"takes its query written out",
		);
	});
});

test("what it gives has a type: a response that takes less is told (#663)", () => {
	const wrong = (row: Json) => problems(store(QUERY, { ...ROW, ...row }));
	expect(wrong({ orders: "string" })).toHaveLength(1);
	expect(wrong({ paidAt: "string" })).toHaveLength(1);
	expect(wrong({ tips: "integer?" })).toHaveLength(1);
	// Without groups there may be no row to add up.
	const { by: _, ...whole } = QUERY;
	const only = {
		orders: "integer",
		revenue: "integer",
		tips: ROW.tips,
		mean: "number?",
		shops: "integer",
	};
	expect(problems(store(whole, only))).toHaveLength(1);
	expect(problems(store(whole, { ...only, revenue: "integer?" }))).toEqual([]);
});

test("the catalog names the action (#663)", () => {
	expect(JSON.stringify(catalog())).toContain('"aggregate"');
});

/** The standard `report` over the entity of `store`, of one owner in one tenant. */
const reporting = (options: unknown = REPORT): Spec => {
	const spec = JSON.parse(JSON.stringify(store())) as Json & {
		entities: { Order: { fields: Json; encrypted?: string[] } };
		repositories: { Orders: Json };
		useCases: Json;
		commands: { Sales: { useCases: Json } };
		blueprints?: unknown;
	};
	delete spec.blueprints;
	spec.entities.Order.fields.ownerId = "id";
	spec.repositories.Orders = {
		entity: "Order",
		actions: ["create", "aggregate"],
		scope: { key: "shop", context: "shop" },
	};
	spec.useCases = {
		AddOrder: { generic: "create", repository: "Orders" },
		ReportOrders: {
			generic: "report",
			repository: "Orders",
			options,
		},
	};
	spec.commands.Sales.useCases = { add: "AddOrder", report: "ReportOrders" };
	return spec as unknown as Spec;
};

const REPORT: Json = {
	owner: { context: "userId" },
	where: ["status"],
	filter: [{ key: "paidAt", range: true }],
	by: ["kind", { key: "paidAt", every: "month" }],
	give: { orders: "count", revenue: { sum: "total" } },
	maxGroups: 50,
};

test("report validates, generates, type-checks, runs and extracts back (#663)", async () => {
	expect(problems(reporting())).toEqual([]);
	expect(Value.Check(specSchema, reporting())).toBe(true);
	const files = generate(reporting());
	const dir = await makeProject(files, {
		"src/use.ts": `import { App } from "./domain/index.ts";

export const read = async (): Promise<number | undefined> => {
	const { items } = await App.commands.Sales.run(
		"report",
		{ status: "paid" },
		{ context: { shop: "a", userId: "u" } },
	);
	const [first] = items;
	const kind: "a" | "b" | undefined = first?.kind;
	const month: string | undefined = first?.paidAt;
	return kind && month ? first?.revenue : first?.orders;
};
`,
	});
	projects.push(dir);
	expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
	const { App } = await import(join(dir, "src/domain/index.ts"));
	const { Sales } = App.commands;
	const ana = "01890000-0000-7000-8000-000000000001";
	const eva = "01890000-0000-7000-8000-000000000002";
	const order = {
		status: "paid",
		total: 100,
		kind: "a",
		paidAt: "2026-12-25T12:00:00.000Z",
	};
	const of = (shop = "a") => ({ context: { shop } });
	const as = (userId: string) => ({ context: { userId, shop: "a" } });
	await Sales.run("add", { ...order, ownerId: ana }, of());
	await Sales.run("add", { ...order, ownerId: ana, total: 50 }, of());
	await Sales.run("add", { ...order, ownerId: eva }, of());
	await Sales.run("add", { ...order, ownerId: ana }, of("b"));
	expect(await Sales.run("report", { status: "paid" }, as(ana))).toEqual({
		items: [{ kind: "a", paidAt: "2026-12", orders: 2, revenue: 150 }],
	});
	const extracted = normalizeSpec(extractSpec(App));
	expect(extracted.useCases?.ReportOrders).toEqual(
		normalizeSpec(reporting()).useCases?.ReportOrders,
	);
	expect(generate(extractSpec(App))).toEqual(files);
}, 60_000);

test("a sensitive key is refused at check (#663)", () => {
	const told = (change: Json, spec = reporting({ ...REPORT, ...change })) =>
		problems(spec).join("\n");
	expect(told({ by: ["secret"] })).toContain('"secret" is sensitive');
	expect(told({ by: [{ key: "secret", every: "day" }] })).toContain(
		'"secret" is sensitive',
	);
	expect(told({ give: { a: { max: "secret" } } })).toContain(
		'"secret" is sensitive',
	);
	expect(told({ where: ["secret"] })).toContain('"secret" is sensitive');
	expect(told({ filter: ["secret"] })).toContain('"secret" is sensitive');
	const hidden = JSON.parse(
		JSON.stringify(reporting({ give: { n: "count" }, by: ["status"] })),
	);
	hidden.entities.Order.encrypted = ["status"];
	for (const options of [
		{ by: ["status"], give: { n: "count" } },
		{ give: { n: { countDistinct: "status" } } },
		{ where: ["status"], give: { n: "count" } },
		{ filter: ["status"], give: { n: "count" } },
	]) {
		hidden.useCases.ReportOrders.options = options;
		expect(problems(hidden).join("\n")).toContain('"status" is sensitive');
	}
});

test("what a report takes is told when the spec is checked (#663)", () => {
	const told = (options: unknown) => problems(reporting(options)).join("\n");
	const bare = JSON.parse(JSON.stringify(reporting()));
	delete bare.useCases.ReportOrders.options;
	expect(problems(bare).join("\n")).toContain('"give" is an object');
	expect(told({ by: ["kind"] })).toContain('"give" is an object');
	expect(told({ ...REPORT, by: ["nope"] })).toContain('"nope" is not a key');
	expect(told({ ...REPORT, by: ["tip"] })).toContain("by its currency");
	expect(told({ ...REPORT, maxGroups: 0 })).toContain("from 1 to 10000");
	expect(told({ ...REPORT, where: ["shop"] })).toContain("scope key");
	expect(told({ ...REPORT, filter: ["ownerId"] })).toContain('key of "owner"');
	expect(told({ ...REPORT, limit: 1 })).toContain('"limit"');
});
