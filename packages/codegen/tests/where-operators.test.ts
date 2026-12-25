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
	specWarnings,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

type Json = Record<string, unknown>;

const FILTER = [
	"status",
	{ key: "total", range: true },
	{ key: "createdAt", range: true },
];

/** Orders of a shop, listed with filters, and read in steps by `where`. */
function shop({
	where = {
		status: "$input.status",
		total: { gte: "$input.from", lt: 100 },
		sentAt: { gt: "2027-01-01T00:00:00Z" },
	},
	list = { where: ["shop"], filter: FILTER, orderBy: [{ key: "total" }] },
	patch = {},
	include = {},
	indexes = { byTotal: { where: [], orderBy: "total" } },
	input = {},
}: {
	where?: Json;
	list?: Json;
	patch?: Json;
	include?: Json;
	indexes?: Json;
	input?: Json;
} = {}): Spec {
	return {
		version: 1,
		name: "shop",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Order: {
				fields: {
					shop: "string",
					status: { enum: ["open", "paid"] },
					total: { money: { currency: "BRL" } },
					weight: "number?",
					paid: "boolean",
					sentAt: "dateTime?",
					due: "date?",
					data: "json?",
					secret: "string?",
					tags: { type: "string", list: true },
				},
				sensitive: ["secret"],
				change: ["status"],
				plugins: ["ownable"],
			},
			Line: { fields: { orderId: "string", units: "integer" } },
		},
		repositories: {
			Orders: {
				entity: "Order",
				actions: ["create", "findById", "findMany", "findPage", "patch"],
				indexes,
			},
			Lines: {
				entity: "Line",
				actions: ["create", "findMany"],
				parents: { orderId: { repository: "Orders", onDelete: "cascade" } },
			},
		},
		exceptions: { OrderNotFound: { layer: "use-case", status: 404 } },
		useCases: {
			AddOrder: { generic: "create", repository: "Orders" },
			ListOrders: { generic: "list", repository: "Orders", options: list },
			FindOrders: {
				input: {
					fields: {
						status: { enum: ["open", "paid"] },
						from: "integer",
						...input,
					},
				},
				response: { fields: { totals: { type: "Order", list: true } } },
				dependencies: { orders: "Orders" },
				implementation: {
					steps: [
						{ find: "orders.findMany", args: [{ where }], as: "found" },
						{ return: { totals: "$found" } },
					],
				},
			},
			PayOrder: {
				errors: ["OrderNotFound"],
				input: { fields: { id: "string" } },
				response: { fields: { lines: { type: "Line", list: true } } },
				dependencies: { orders: "Orders", lines: "Lines" },
				implementation: {
					steps: [
						{
							patch: "orders",
							id: "$input.id",
							set: { status: "paid" },
							where: patch,
							as: "paid",
						},
						{
							find: "orders.findById",
							args: ["$input.id"],
							include: { lines: { where: { units: { gt: 1 }, ...include } } },
							as: "order",
						},
						{ ensure: "exists", value: "$order", error: "OrderNotFound" },
						{ return: { lines: "$order.lines" } },
					],
				},
			},
		},
		commands: {
			Shop: {
				useCases: {
					add: "AddOrder",
					list: "ListOrders",
					find: "FindOrders",
					pay: "PayOrder",
				},
			},
		},
	} as unknown as Spec;
}

const issuesOf = (spec: Spec) =>
	validateSpec(spec).map(
		({ code, path }) => `${code}@${path.slice(1).join(".")}`,
	);

describe("ranges and filters in a spec", () => {
	test("validate and fit the schema (#659)", () => {
		expect(validateSpec(shop())).toEqual([]);
		expect(Value.Check(specSchema, shop())).toBe(true);
		expect(specWarnings(shop())).toEqual([]);
		expect(
			catalog().useCases.find((u) => u.name === "list")?.options,
		).toContain("filter");
	});

	test("generate, type-check, run and extract back unchanged (#659)", async () => {
		const input = shop();
		const files = generate(input);
		const dir = await makeProject(files);
		projects.push(dir);
		const checked = await run(dir, "bun", "check");
		expect(checked).toMatchObject({ code: 0 });
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { Orders, Lines } = App.repositories;
		const base = {
			shop: "s",
			paid: false,
			tags: [],
			ownerId: "0190a6a0-0000-7000-8000-00000000000a",
			sentAt: "2027-01-02T00:00:00Z",
		};
		const [first] = [
			await Orders.create({ ...base, status: "open", total: 10 }),
			await Orders.create({ ...base, status: "open", total: 50 }),
			await Orders.create({ ...base, status: "paid", total: 60 }),
			await Orders.create({ ...base, status: "open", total: 100 }),
		];
		const { Shop } = App.commands;
		const totals = (found: readonly { total: number }[]) =>
			found.map(({ total }) => total);
		expect(
			totals((await Shop.run("find", { status: "open", from: 20 })).totals),
		).toEqual([50]);
		expect(
			totals(
				(await Shop.run("list", { shop: "s", "total.gt": 10, status: "open" }))
					.items,
			),
		).toEqual([50, 100]);
		for (const units of [1, 2])
			await Lines.create({ orderId: first.id, units });
		const { lines } = await Shop.run("pay", { id: first.id });
		expect(lines.map(({ units }: { units: number }) => units)).toEqual([2]);

		expect(App.describe().useCases.ListOrders.generic.options.filter).toEqual(
			FILTER,
		);
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(input));
		expect(generate(extractSpec(App))).toEqual(generate(input));
	}, 60_000);

	test("a where says what is wrong, and where (#659)", () => {
		const at = "FindOrders.implementation.steps.0.args.0.where";
		for (const [where, code, path] of [
			[{ status: { gte: "open" } }, "invalid_where", "status"],
			[{ paid: { gt: false } }, "invalid_where", "paid"],
			[{ secret: { gt: "a" } }, "invalid_where", "secret"],
			[{ ownerId: { gt: "a" } }, "invalid_where", "ownerId"],
			[{ total: { gt: 1, gte: 1 } }, "invalid_where", "total"],
			[{ total: { gt: 1, above: 1 } }, "invalid_where", "total.above"],
			[{ total: { gt: 1, in: [1] } }, "invalid_where", "total.in"],
			[{ total: { gt: 1.5 } }, "invalid_where", "total.gt"],
			[{ total: { gt: "1" } }, "type_mismatch", "total.gt"],
			[{ total: { gt: "$input.status" } }, "type_mismatch", "total.gt"],
			[{ due: { gt: "2027-01-01T00:00:00Z" } }, "invalid_where", "due.gt"],
			[{ sentAt: { gt: "2027-01-01" } }, "invalid_where", "sentAt.gt"],
			[{ total: { gt: "$input.none" } }, "unknown_reference", "total.gt"],
		] as const) {
			const found = issuesOf(shop({ where }));
			expect(found.map((one) => one.split("@")[1])).toEqual([`${at}.${path}`]);
			if (code !== "unknown_reference") {
				expect(found).toEqual([`${code}@${at}.${path}`]);
			}
		}
		// An object is a value of a key that holds one.
		expect(issuesOf(shop({ where: { data: { gt: 1 } } }))).toEqual([]);
		expect(issuesOf(shop({ patch: { total: { gt: 1 } } }))).toEqual([
			"invalid_where@PayOrder.implementation.steps.0.where.total",
		]);
		expect(issuesOf(shop({ include: { units: { gt: "2" } } }))).toEqual([
			"type_mismatch@PayOrder.implementation.steps.1.include.lines.where.units.gt",
		]);
	});

	test("or and not validate, generate and are extracted back unchanged (#661)", async () => {
		const where = {
			or: [
				{ status: "$input.status", total: { gte: "$input.from" } },
				{ weight: { not: { in: [1, 2] } } },
			],
			shop: { not: "closed" },
			paid: { not: true },
		};
		const input = shop({ where, include: { or: [{ units: 2 }] } });
		expect(validateSpec(input)).toEqual([]);
		expect(Value.Check(specSchema, input)).toBe(true);
		const dir = await makeProject(generate(input));
		projects.push(dir);
		expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const { Orders } = App.repositories;
		for (const [status, total, weight, shop] of [
			["open", 10, undefined, "s"],
			["open", 1, undefined, "s"],
			["paid", 2, 3, "s"],
			["paid", 3, 2, "s"],
			["open", 11, 3, "closed"],
		] as const) {
			await Orders.create({
				...{ status, total, weight, shop, paid: false, tags: [] },
				ownerId: "0190a6a0-0000-7000-8000-00000000000a",
			});
		}
		const { totals } = await App.commands.Shop.run("find", {
			status: "open",
			from: 5,
		});
		expect(totals.map(({ total }: { total: number }) => total)).toEqual([
			10, 2,
		]);
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(input));
		expect(generate(extractSpec(App))).toEqual(generate(input));
	}, 60_000);

	test("or and not say what is wrong, and where (#661)", () => {
		const at = "FindOrders.implementation.steps.0.args.0.where";
		for (const [where, code, path] of [
			[{ or: { paid: true } }, "invalid_where", "or"],
			[{ or: "$input.status" }, "invalid_where", "or"],
			[{ or: [{}] }, "invalid_where", "or.0"],
			[{ or: [{ paid: true }, "paid"] }, "invalid_where", "or.1"],
			[{ or: [{ or: [{ paid: true }] }] }, "invalid_where", "or.0.or"],
			[{ or: [{ nope: 1 }] }, "unknown_key", "or.0.nope"],
			[{ or: [{ total: "a" }] }, "type_mismatch", "or.0.total"],
			[{ or: [{ paid: { gt: false } }] }, "invalid_where", "or.0.paid"],
			[{ total: { not: "a" } }, "type_mismatch", "total.not"],
			[{ total: { not: { in: ["a"] } } }, "type_mismatch", "total.not.in"],
			[{ total: { not: 1, gt: 2 } }, "invalid_where", "total"],
			[{ total: { not: { gt: 2 } } }, "invalid_where", "total.not"],
		] as const) {
			const found = issuesOf(shop({ where }));
			expect(found).toHaveLength(1);
			expect(found[0]).toStartWith(`${code}@${at}.${path}`);
		}
		for (const patch of [{ or: [{ paid: true }] }, { total: { not: 1 } }]) {
			expect(issuesOf(shop({ patch }))).toHaveLength(1);
		}
		const include = "PayOrder.implementation.steps.1.include";
		for (const [given, code] of [
			[{ or: [{ orderId: "x" }] }, "invalid_include"],
			[{ or: [{ nope: "x" }] }, "unknown_key"],
			[{ or: [{}] }, "invalid_include"],
		] as const) {
			const found = issuesOf(shop({ include: given }));
			expect(found).toHaveLength(1);
			expect(found[0]).toStartWith(`${code}@${include}`);
		}
		// A key of that name is not the operator.
		const own = shop({ where: { or: "a" } }) as unknown as {
			entities: { Order: { fields: Json } };
		};
		own.entities.Order.fields.or = "string";
		expect(issuesOf(own as unknown as Spec)).toEqual([]);
	});

	test("warns of a not the caller may leave out (#661)", () => {
		const spec = shop({
			where: { total: { not: "$input.but" } },
			input: { but: "integer?" },
		});
		expect(validateSpec(spec)).toEqual([]);
		expect(specWarnings(spec).map(({ code }) => code)).toEqual([
			"optional_bound",
		]);
	});

	test("optional_bound looks inside the branches of an or (#661)", () => {
		const spec = shop({
			where: { or: [{ paid: true }, { total: { gte: "$input.least" } }] },
			input: { least: "integer?" },
		});
		expect(validateSpec(spec)).toEqual([]);
		const [warning, ...others] = specWarnings(spec);
		expect(others).toEqual([]);
		expect(warning?.code).toBe("optional_bound");
		expect(warning?.path.slice(-5)).toEqual(["where", "or", 1, "total", "gte"]);
	});

	test("a json of the input is no value of a key that holds scalars (#659)", () => {
		const at = "FindOrders.implementation.steps.0.args.0.where";
		const input = { body: "json", deep: { type: "json", optional: true } };
		const told = (where: Json) => issuesOf(shop({ where, input }));
		for (const [where, path] of [
			[{ shop: "$input.body" }, "shop"],
			[{ shop: "$input.body.shop" }, "shop"],
			[{ shop: "$input.deep.a.0" }, "shop"],
			[{ secret: "$input.body.secret" }, "secret"],
			[{ total: { gte: "$input.body.from" } }, "total.gte"],
			[{ shop: { expr: { coalesce: ["$input.deep.a", "s"] } } }, "shop"],
			[{ secret: { not: "$input.body.secret" } }, "secret.not"],
			[{ or: [{ paid: true }, { shop: "$input.body.s" }] }, "or.1.shop"],
		] as const) {
			expect(told(where)).toEqual([`type_mismatch@${at}.${path}`]);
		}
		expect(told({ data: "$input.body.data" })).toEqual([]);
		expect(told({ shop: { in: "$input.body.shops" } })).toEqual([]);
		const inIncludeOrPatch = (more: Json) => {
			const spec = shop(more) as unknown as {
				useCases: { PayOrder: { input: { fields: Json } } };
			};
			spec.useCases.PayOrder.input.fields.body = "json";
			return issuesOf(spec as unknown as Spec);
		};
		expect(inIncludeOrPatch({ include: { units: "$input.body" } })).toEqual([
			"type_mismatch@PayOrder.implementation.steps.1.include.lines.where.units",
		]);
		expect(inIncludeOrPatch({ patch: { shop: "$input.body.s" } })).toEqual([
			"type_mismatch@PayOrder.implementation.steps.0.where.shop",
		]);
	});

	test("warns of a json that is a whole condition, or whose type is not known to fit (#661)", () => {
		const input = { body: "json", names: "json" };
		const told = (spec: Spec) => {
			expect(validateSpec(spec)).toEqual([]);
			return specWarnings(spec).map(
				({ code, path }) => `${code}@${path.slice(4).join(".")}`,
			);
		};
		/** `shop()` whose first steps of `FindOrders` are `steps`, with a json in its context. */
		const found = (...steps: Json[]) => {
			const spec = shop({ input }) as unknown as {
				useCases: { FindOrders: Json };
			};
			spec.useCases.FindOrders.context = {
				fields: { claims: "json", userId: "string" },
			};
			spec.useCases.FindOrders.implementation = {
				steps: [...steps, { return: { totals: "$found" } }],
			};
			return told(spec as unknown as Spec);
		};
		const many = (args: unknown) => ({
			find: "orders.findMany",
			args,
			as: "found",
		});
		const first = { find: "orders.findById", args: ["$context.userId"] };
		const order = [
			{ ...first, as: "order" },
			{ ensure: "exists", value: "$order", error: "OrderNotFound" },
		];
		for (const [args, path] of [
			["$input.body", "args"],
			[["$input.body"], "args.0"],
			[["$input.body.query"], "args.0"],
			[[{ where: "$input.body" }], "args.0.where"],
			[[{ where: "$context.claims.where" }], "args.0.where"],
			[[{ where: { shop: { in: "$input.names" } } }], "args.0.where.shop"],
			[
				[{ where: { shop: { not: { in: "$input.names" } } } }],
				"args.0.where.shop.not",
			],
			[[{ where: { shop: "$context.claims.shop" } }], "args.0.where.shop"],
			[
				[{ where: { total: { gte: "$context.claims.from" } } }],
				"args.0.where.total.gte",
			],
		] as const) {
			expect(found(many(args))).toEqual([`json_in_where@0.${path}`]);
		}
		const spec = shop() as unknown as { useCases: { FindOrders: Json } };
		spec.useCases.FindOrders.errors = ["OrderNotFound"];
		spec.useCases.FindOrders.implementation = {
			steps: [
				{ ...order[0], args: ["$input.status"] },
				order[1],
				many([{ where: { shop: "$order.data.shop" } }]),
				{ return: { totals: "$found" } },
			],
		};
		expect(told(spec as unknown as Spec)).toEqual([
			"json_in_where@2.args.0.where.shop",
		]);
		// What the type of the key takes, and a value of no known type.
		expect(found(many([{ where: { data: "$context.claims" } }]))).toEqual([]);
		expect(found(many([{ where: { shop: "$context.userId" } }]))).toEqual([]);
		expect(
			found(
				{ run: "shopOf", fn: { import: "./shop.ts#shopOf" }, as: "shop" },
				many([{ where: { shop: "$shop.name" } }]),
			),
		).toEqual([]);
	});

	test("a filter says what is wrong (#659)", () => {
		for (const filter of [
			"status",
			["nope"],
			[{ key: "total" }],
			[{ key: "total", range: false }],
			["secret"],
			["tags"],
			["data"].concat("tags"),
			["status", "status"],
			["shop"],
			[{ key: "status", range: true }],
			[{ key: "paid", range: true }],
		]) {
			expect(issuesOf(shop({ list: { where: ["shop"], filter } }))).toContain(
				"invalid_generic_option@ListOrders.options.filter",
			);
		}
		expect(
			issuesOf(
				shop({ list: { filter: ["ownerId"], owner: { context: "userId" } } }),
			),
		).toEqual(["invalid_generic_option@ListOrders.options.filter"]);
	});

	test("where of list takes only keys that hold a scalar, as filter does", () => {
		const messages = (where: string) =>
			validateSpec(shop({ list: { where: [where] } })).map(
				({ message }) => message,
			);
		for (const key of ["data", "tags"]) {
			expect(messages(key)).toEqual([
				`"${key}" does not hold a scalar value, which the input can match by equality.`,
			]);
		}
		for (const key of ["shop", "status"]) {
			expect(messages(key)).toEqual([]);
		}
		expect(issuesOf(shop({ list: { filter: ["data"] } }))).toEqual([
			"invalid_generic_option@ListOrders.options.filter",
		]);
	});

	test("the key of the scope is no filter (#659)", () => {
		const spec = shop({ list: { filter: ["shop"] } }) as unknown as {
			repositories: { Orders: Json };
			useCases: Json;
			commands: { Shop: { useCases: Json } };
		};
		spec.repositories.Orders.scope = { key: "shop", context: "shop" };
		expect(issuesOf(spec as unknown as Spec)).toContain(
			"invalid_generic_option@ListOrders.options.filter",
		);
	});

	test("an index needs a key or an order (#659)", () => {
		expect(issuesOf(shop({ indexes: { none: { where: [] } } }))).toEqual([
			"invalid_index@Orders.indexes.none",
		]);
	});

	test("warns of a bound the caller may leave out (#659)", () => {
		const where = { total: { gte: "$input.least" } };
		const optional = shop({ where, input: { least: "integer?" } });
		expect(validateSpec(optional)).toEqual([]);
		expect(
			specWarnings(optional).map(({ code, path }) => [code, path]),
		).toEqual([
			[
				"optional_bound",
				[
					...["useCases", "FindOrders", "implementation", "steps", 0],
					...["args", 0, "where", "total", "gte"],
				],
			],
		]);
		expect(specWarnings(shop({ where, input: { least: "integer" } }))).toEqual(
			[],
		);
	});
});
