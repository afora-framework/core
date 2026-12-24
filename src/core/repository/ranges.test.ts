import { describe, expect, expectTypeOf, test } from "bun:test";
import { matchesQuery, rowMatcherOf } from "../../adapters";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryQuery,
	inMemoryProvider,
	RepositoryOf,
	type RepositoryRange,
	type RepositoryWhere,
	repositoryOf,
	useCaseOf,
	wrapProvider,
} from "../../index";
import { spyProvider } from "../../testing";

class Order extends entityOf(
	blueprintOf((ctx) => ({
		code: ctx.string,
		status: ctx.enumOf(["open", "paid"]),
		paid: ctx.boolean,
		total: ctx.money({ currency: "BRL" }),
		paidIn: ctx.optionalOf(ctx.money({ currency: ["BRL", "USD"] })),
		weight: ctx.optional.number,
		due: ctx.optional.date,
		at: ctx.optional.dateTime,
		tags: ctx.optionalOf(ctx.listOf(ctx.string)),
		data: ctx.optional.json,
		secret: ctx.optional.string,
	})),
	{ name: "Order", unique: ["code"], sensitive: ["secret"], change: ["total"] },
) {}

const ACTIONS = [
	"create",
	"findByCode",
	"findManyByTotal",
	"findMany",
	"findPage",
	"findCursor",
	"count",
	"exists",
	"explain",
	"patch",
] as const;

const order = (code: string, total: number, rest: object = {}) => ({
	code,
	total,
	status: "open" as const,
	paid: false,
	...rest,
});

function ordersOf(provider = inMemoryProvider()) {
	return repositoryOf({
		entity: Order,
		provider,
		actions: ACTIONS,
		indexes: {
			byStatus: { where: ["status"] },
			byStatusAt: { where: ["status"], orderBy: "at" },
			byTotal: { where: [], orderBy: "total" },
		},
	});
}
const reasonOf = async (call: Promise<unknown>) => {
	const error = await call.then(
		() => undefined,
		(thrown: unknown) => thrown,
	);
	expect(error).toBeInstanceOf(InvalidRepositoryQuery);
	return (error as { details: { reason: string } }).details.reason;
};
const codes = (found: readonly Order[]) => found.map(({ code }) => code);

describe("a range in where", () => {
	test("reads what is inside its ends, in every query (#659)", async () => {
		const Orders = ordersOf();
		for (const [code, total] of [
			["a", 5],
			["b", 10],
			["c", 20],
		] as const) {
			await Orders.create(order(code, total));
		}
		const where = { total: { gte: 10, lt: 20 } };
		expect(codes(await Orders.findMany({ where }))).toEqual(["b"]);
		expect(await Orders.count({ where: { total: { gt: 5 } } })).toBe(2);
		expect(await Orders.exists({ where: { total: { lt: 5 } } })).toBe(false);
		const page = await Orders.findPage({ where, limit: 1 });
		expect([codes(page.items), page.total]).toEqual([["b"], 1]);
		const first = await Orders.findCursor({
			where: { total: { lte: 10 } },
			orderBy: [{ key: "total" }],
			limit: 1,
		});
		const second = await Orders.findCursor({
			where: { total: { lte: 10 } },
			orderBy: [{ key: "total" }],
			limit: 1,
			after: first.next as string,
		});
		expect([...codes(first.items), ...codes(second.items)]).toEqual(["a", "b"]);
		expect(second.next).toBeUndefined();
	});

	test("a missing value matches nothing, given or stored (#659)", async () => {
		const Orders = ordersOf();
		await Orders.create(order("a", 1, { weight: 2.5 }));
		await Orders.create(order("b", 2));
		expect(
			codes(await Orders.findMany({ where: { weight: { gt: -1 } } })),
		).toEqual(["a"]);
		for (const missing of [undefined, null] as unknown as number[]) {
			for (const total of [
				{ gte: missing },
				{ gte: 0, lt: missing },
				{ in: missing as unknown as number[] },
			]) {
				expect(await Orders.findMany({ where: { total } })).toEqual([]);
				expect(await Orders.count({ where: { total } })).toBe(0);
			}
		}
	});

	test("dates and times compare by time, given in any form of them (#659)", async () => {
		const Orders = ordersOf();
		await Orders.create(order("a", 1, { at: "2027-01-01T03:00:00.000Z" }));
		await Orders.create(order("b", 1, { at: "2027-01-01T04:00:00.000Z" }));
		await Orders.create(order("c", 1, { due: "2027-01-31" }));
		const at = (range: RepositoryRange<string | Date>) =>
			Orders.findMany({ where: { at: range } }).then(codes);
		expect(await at({ gte: "2027-01-01T03:00:00Z" })).toEqual(["a", "b"]);
		expect(await at({ gt: "2027-01-01T00:00:00-03:00" })).toEqual(["b"]);
		expect(await at({ lte: new Date("2027-01-01T03:00:00Z") })).toEqual(["a"]);
		expect(
			codes(
				await Orders.findMany({
					where: { due: { gte: "2027-01-01", lt: "2027-02-01" } },
				}),
			),
		).toEqual(["c"]);
	});

	test("refuses a key without an order, a bound of another type and an unknown operator (#659)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const Orders = ordersOf(spy);
		const cases: readonly (readonly [object, string])[] = [
			[{ status: { gte: "open" } }, '"status" has no order'],
			[{ paid: { gt: false } }, '"paid" has no order'],
			[{ paidIn: { gte: 100 } }, '"paidIn" has no order'],
			[{ tags: { gte: "a" } }, '"tags" has no order'],
			[{ secret: { gte: "a" } }, '"secret" is sensitive'],
			[{ total: { gte: "10" } }, '"gte" of "total" takes an integer'],
			[{ total: { gte: 1.5 } }, '"gte" of "total" takes an integer'],
			[{ weight: { lt: Number.NaN } }, '"lt" of "weight" takes a number'],
			[{ code: { gt: 1 } }, '"gt" of "code" takes a text'],
			[{ due: { gt: new Date() } }, '"gt" of "due" takes a date, YYYY-MM-DD'],
			[
				{ at: { gt: "2027-01-01" } },
				'"gt" of "at" takes an ISO 8601 date and time',
			],
			[{ total: { gt: 1, gte: 1 } }, '"total" takes "gt" or "gte", not both'],
			[{ total: { above: 1 } }, 'not "above"'],
			[{ total: {} }, '"total" takes a value, { in }, { not } or a range'],
			[{ total: { in: [1], gt: 1 } }, "goes with no other operator"],
			[{ total: { in: 1 } }, "takes a list"],
		];
		for (const [where, reason] of cases) {
			expect(await reasonOf(Orders.findMany({ where } as never))).toContain(
				reason,
			);
		}
		expect(await reasonOf(Orders.findByCode({ gt: "a" } as never))).toContain(
			"takes one value, not a range",
		);
		expect(
			await reasonOf(Orders.findManyByTotal({ gt: 1 } as never)),
		).toContain("takes one value, not a range");
		expect(
			await reasonOf(
				Orders.patch(
					"x",
					{ total: 1 },
					{ where: { total: { gt: 1 } } as never },
				),
			),
		).toContain("takes a value or { in } here");
		expect(spy.calls("Order")).toEqual([]);
	});

	test("a patch does not take an operator without a value for a key with none (#659)", async () => {
		const Orders = ordersOf();
		const { id } = await Orders.create(order("a", 1));
		const where = { weight: { in: undefined } } as never;
		expect(await Orders.patch(id, { total: 2 }, { where })).toBeUndefined();
		expect((await Orders.findByCode("a"))?.total).toBe(1);
	});

	test("an object given for a key that holds one is its value (#659)", async () => {
		const Orders = ordersOf();
		await Orders.create(order("a", 1, { data: { gt: 1 } }));
		await Orders.create(order("b", 1, { data: 5 }));
		expect(
			codes(await Orders.findMany({ where: { data: { gt: 1 } } })),
		).toEqual(["a"]);
	});

	test("the bounds are not held to the min and max of the property (#659)", async () => {
		class Item extends entityOf(
			blueprintOf((ctx) => ({ stars: ctx.integer.with({ min: 1, max: 5 }) })),
		) {}
		const Items = repositoryOf({
			entity: Item,
			actions: ["create", "count"],
		});
		await Items.create({ stars: 5 });
		expect(await Items.count({ where: { stars: { gt: 0, lte: 100 } } })).toBe(
			1,
		);
	});

	test("a provider that does not list the operator is not called (#659)", async () => {
		const memory = inMemoryProvider();
		const spy = spyProvider({
			...memory,
			capabilities: { ...memory.capabilities, operators: ["gte"] },
		});
		const Orders = ordersOf(spy as never);
		const where = { total: { gte: 1, lt: 2 } };
		for (const call of [
			Orders.findMany({ where }),
			Orders.findPage({ where }),
			Orders.count({ where }),
			Orders.exists({ where }),
			Orders.explain({ where }),
		]) {
			expect(await reasonOf(call)).toBe(
				'The provider does not serve "lt" (capabilities.operators).',
			);
		}
		expect(spy.calls("Order")).toEqual([]);
		expect(await Orders.count({ where: { total: { gte: 1 } } })).toBe(0);
	});

	test("explain names the index that serves it, and a strict one refuses a scan (#659)", async () => {
		const spy = spyProvider(inMemoryProvider());
		const Orders = repositoryOf({
			entity: Order,
			provider: spy,
			actions: ACTIONS,
			scans: "reject",
			indexes: {
				byStatus: { where: ["status"] },
				byStatusAt: { where: ["status"], orderBy: "at" },
				byTotal: { where: [], orderBy: "total" },
			},
		});
		const at = { gte: "2027-01-01T00:00:00Z" };
		const plan = (where: RepositoryWhere<typeof Order>, by?: "at" | "total") =>
			Orders.explain({ where, ...(by && { orderBy: [{ key: by }] }) });
		const index = (name: string) => ({ access: "index", index: name }) as const;
		expect(await plan({ status: "paid" })).toEqual(index("byStatus"));
		expect(await plan({ status: "paid", at })).toEqual(index("byStatusAt"));
		expect(await plan({ status: "paid", at }, "at")).toEqual(
			index("byStatusAt"),
		);
		expect(await plan({ total: { gt: 1 } })).toEqual(index("byTotal"));
		expect(await plan({ code: { gt: "a" } })).toEqual({ access: "scan" });
		expect(await plan({ at })).toEqual({ access: "scan" });
		// An order is not a condition: reading all in order is a scan.
		expect(await plan({}, "total")).toEqual({ access: "scan" });
		expect(await reasonOf(Orders.findMany({ where: { at } }))).toContain(
			'(scans: "reject")',
		);
		expect(spy.calls("Order")).toEqual([]);
		expect(await Orders.findMany({ where: { total: { gt: 1 } } })).toEqual([]);
	});

	test("explain agrees with a provider that reads a range by its index only (#659)", async () => {
		const plansOf = (capabilities: object) => {
			const provider = inMemoryProvider();
			const Orders = repositoryOf({
				entity: Order,
				provider: Object.create(provider, {
					capabilities: {
						value: { ...provider.capabilities, ...capabilities },
					},
				}),
				actions: ACTIONS,
				indexes: {
					byStatusCode: { where: ["status", "code"] },
					byStatusPaid: { where: ["status", "paid"] },
					byTotal: { where: ["status"], orderBy: "total" },
				},
			});
			return (where: RepositoryWhere<typeof Order>) =>
				Orders.explain({ where });
		};
		const where = { status: "open", paid: true, total: { gte: 1 } } as const;
		const index = (name: string) => ({ access: "index", index: name }) as const;
		const anywhere = plansOf({});
		expect(await anywhere(where)).toEqual(index("byStatusPaid"));
		const indexed = plansOf({ indexedOperators: true });
		expect(await indexed(where)).toEqual(index("byTotal"));
		expect(await indexed({ status: "open", paid: true })).toEqual(
			index("byStatusPaid"),
		);
		expect(await indexed({ ...where, weight: { gt: 1 } })).toEqual({
			access: "scan",
		});
		expect(await indexed({ ...where, code: "a" })).toEqual({
			access: "unique",
		});
		const none = plansOf({ indexedOperators: true, indexes: false });
		expect(await none(where)).toEqual({ access: "scan" });
	});

	test("the where of an include takes one (#659)", async () => {
		class Shop extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
		class Sale extends entityOf(
			blueprintOf((ctx) => ({ shopId: ctx.string, total: ctx.integer })),
		) {}
		const provider = inMemoryProvider();
		const Shops = repositoryOf({
			entity: Shop,
			provider,
			actions: ["create", "findMany"],
		});
		const Sales = repositoryOf({
			entity: Sale,
			provider,
			actions: ["create"],
			parents: { shopId: { repository: Shops, onDelete: "cascade" } },
		});
		for (const [name, totals] of [
			["a", [1, 5, 9]],
			["b", [4]],
		] as const) {
			const { id } = await Shops.create({ name });
			for (const total of totals) await Sales.create({ shopId: id, total });
		}
		const [a, b] = await Shops.findMany(
			{ orderBy: [{ key: "name" }] },
			{
				include: {
					big: { repository: Sales, where: { total: { gte: 5 } } },
					number: {
						repository: Sales,
						where: { total: { gt: 1, lt: 9 } },
						count: true,
					},
				},
			},
		);
		expect(a?.big.map(({ total }) => total).sort()).toEqual([5, 9]);
		expect([a?.number, b?.big, b?.number]).toEqual([1, [], 1]);
		await reasonOf(
			Shops.findMany(
				{},
				{
					include: {
						big: { repository: Sales, where: { total: { gte: "5" as never } } },
					},
				},
			),
		);
	});

	test("goes through wrapProvider (#659)", async () => {
		const Orders = ordersOf(
			wrapProvider(inMemoryProvider(), { around: (_, next) => next() }),
		);
		await Orders.create(order("a", 1));
		expect(await Orders.count({ where: { total: { gte: 1 } } })).toBe(1);
	});

	test("rowMatcherOf reads the operators, matchesQuery only equality and in (#659)", () => {
		const query = { where: { total: { gt: 1 } } };
		expect(rowMatcherOf({ entity: Order }, query)({ total: 2 })).toBe(true);
		expect(rowMatcherOf({ entity: Order }, query)({ total: 1 })).toBe(false);
		expect(matchesQuery({ total: 2 }, query)).toBe(false);
	});

	test("the type takes a range where there is an order (#659)", () => {
		type Where = RepositoryWhere<typeof Order>;
		expectTypeOf<{ total: { gte: number } }>().toExtend<Where>();
		expectTypeOf<{ at: { gte: string; lt: string } }>().toExtend<Where>();
		expectTypeOf<{ at: { gte: Date } }>().toExtend<Where>();
		expectTypeOf<{ total: { gte: Date } }>().not.toExtend<Where>();
		expectTypeOf<{ code: { gt: string } }>().toExtend<Where>();
		expectTypeOf<{ status: { gt: "open" } }>().not.toExtend<Where>();
		expectTypeOf<{ paid: { gt: boolean } }>().not.toExtend<Where>();
		expectTypeOf<{ tags: { gt: string } }>().not.toExtend<Where>();
		expectTypeOf<{ paidIn: { gt: number } }>().not.toExtend<Where>();
		expectTypeOf<{ total: { gte: string } }>().not.toExtend<Where>();
	});
});

describe("a range in the steps of a use case", () => {
	const Orders = ordersOf();
	const settings = {
		name: "FindOrders",
		blueprint: blueprintOf((ctx) => ({
			from: ctx.optional.integer,
			code: ctx.string,
		})),
		response: blueprintOf((ctx) => ({ count: ctx.integer })),
		dependencies: { orders: Orders },
		strictSteps: true,
	} as const;

	test("takes references, and one that gives nothing matches nothing (#659)", async () => {
		class CountOrders extends useCaseOf({
			...settings,
			steps: [
				{
					find: "orders.count",
					args: [{ where: { total: { gte: "$input.from", lt: 100 } } }],
					as: "count",
				},
				{ return: { count: "$count" } },
			],
		}) {}
		for (const total of [1, 10, 100])
			await Orders.create(order(`${total}`, total));
		const run = (from?: number) => CountOrders.run({ code: "", from });
		expect(await run(5)).toEqual({ count: 1 });
		expect(await run()).toEqual({ count: 0 });
	});

	test("strictSteps checks each end (#659)", () => {
		useCaseOf({
			...settings,
			steps: [
				{
					find: "orders.count",
					// @ts-expect-error code is a text, and total an integer
					args: [{ where: { total: { gte: "$input.code" } } }],
					as: "count",
				},
				{ return: { count: "$count" } },
			],
		});
		useCaseOf({
			...settings,
			steps: [
				{
					find: "orders.count",
					// @ts-expect-error paid has no order
					args: [{ where: { paid: { gte: true } } }],
					as: "count",
				},
				{ return: { count: "$count" } },
			],
		});
	});
});

describe("a range and the tenant", () => {
	class Bill extends entityOf(
		blueprintOf((ctx) => ({ tenant: ctx.string, total: ctx.integer })),
		{ name: "Bill" },
	) {}
	const Nothing = blueprintOf(() => ({}));

	test("a range, on the key of the tenant too, never gives a row of another one (#659)", async () => {
		const Declared = repositoryOf({
			entity: Bill,
			actions: [
				"create",
				"findMany",
				"findPage",
				"findCursor",
				"count",
				"exists",
			],
			scope: { key: "tenant", context: "tenant" },
		});
		class Bills extends RepositoryOf(Declared) {
			/** A method written by hand, over the provider. */
			raw(where: object) {
				return this.provider.findMany(this.context, { where });
			}
		}
		const bills = new Bills();
		const seen: string[] = [];
		class Read extends useCaseOf({
			name: "Read",
			blueprint: Nothing,
			response: Nothing,
			context: blueprintOf((ctx) => ({ tenant: ctx.string })),
			dependencies: { bills },
		}) {
			override async execute() {
				const { bills } = this.dependencies;
				await bills.create({ total: 1 });
				await bills.create({ total: 2 });
				const wide = { tenant: { gte: "" }, total: { gte: 0 } };
				const other = { tenant: { gt: "m" } };
				const tenants = (rows: readonly { tenant?: unknown }[]) =>
					rows.map(({ tenant }) => tenant).join();
				seen.push(
					tenants(await bills.findMany({ where: wide })),
					tenants((await bills.findPage({ where: wide })).items),
					tenants((await bills.findCursor({ where: wide })).items),
					tenants(await bills.raw(wide)),
					String(await bills.count({ where: wide })),
					// Its own tenant is inside this range, or it is not.
					String(await bills.count({ where: other })),
					String(await bills.exists({ where: other })),
					String((await bills.raw(other)).length),
				);
				return {};
			}
		}
		await Read.run({}, { context: { tenant: "a" } });
		await Read.run({}, { context: { tenant: "z" } });
		expect(seen).toEqual([
			...["a,a", "a,a", "a,a", "a,a", "2", "0", "false", "0"],
			...["z,z", "z,z", "z,z", "z,z", "2", "2", "true", "2"],
		]);
	});
});
