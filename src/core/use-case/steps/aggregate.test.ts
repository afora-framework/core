import { expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryQuery,
	repositoryOf,
	useCaseOf,
} from "../../../index";

/* `aggregate` of a repository, read by a step (#663). */

class Order extends entityOf(
	blueprintOf((ctx) => ({
		shop: ctx.string,
		status: ctx.string,
		total: ctx.money({ currency: "BRL" }),
		paidAt: ctx.optional.dateTime,
	})),
) {}

const Orders = () =>
	repositoryOf({ entity: Order, actions: ["create", "aggregate"] });

const Totals = blueprintOf((ctx) => ({
	totals: ctx.listOf(
		blueprintOf((ctx) => ({
			status: ctx.string,
			orders: ctx.integer,
			revenue: ctx.optional.integer,
		})),
	),
}));

const reportOf = (orders: ReturnType<typeof Orders>) =>
	useCaseOf({
		name: "Report",
		blueprint: blueprintOf((ctx) => ({
			shop: ctx.string,
			from: ctx.dateTime,
		})),
		response: Totals,
		dependencies: { orders },
		strictSteps: true,
		steps: [
			{
				find: "orders.aggregate",
				args: [
					{
						where: { shop: "$input.shop", paidAt: { gte: "$input.from" } },
						by: ["status"],
						give: { orders: "count", revenue: { sum: "total" } },
					},
				],
				as: "totals",
			},
			{ return: { totals: "$totals" } },
		],
	});

test("a step reads aggregate, and its where is that of a query (#663)", async () => {
	const orders = Orders();
	const paidAt = "2026-12-25T10:00:00.000Z";
	for (const [shop, status, total] of [
		["a", "paid", 100],
		["a", "paid", 250],
		["a", "refunded", 40],
		["b", "paid", 999],
	] as const)
		await orders.create(new Order({ shop, status, total, paidAt }));
	await orders.create(new Order({ shop: "a", status: "open", total: 7 }));
	const Report = reportOf(orders);
	expect(
		await new Report({ shop: "a", from: "2026-01-01T00:00:00Z" }).execute(),
	).toEqual({
		totals: [
			{ status: "paid", orders: 2, revenue: 350 },
			{ status: "refunded", orders: 1, revenue: 40 },
		],
	});
});

test("what a step gives wrong is refused by the repository (#663)", async () => {
	const Wrong = useCaseOf({
		name: "Wrong",
		blueprint: blueprintOf(() => ({})),
		response: Totals,
		dependencies: { orders: Orders() },
		strictSteps: true,
		steps: [
			{
				find: "orders.aggregate",
				// @ts-expect-error "status" holds no number
				args: [{ by: ["status"], give: { orders: { sum: "status" } } }],
				as: "totals",
			},
			{ return: { totals: "$totals" } },
		],
	});
	await expect(new Wrong({}).execute()).rejects.toBeInstanceOf(
		InvalidRepositoryQuery,
	);
});

test("the rows of a step are typed by its by and give (#663)", () => {
	useCaseOf({
		name: "Typed",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ orders: ctx.optional.integer })),
		dependencies: { orders: Orders() },
		strictSteps: true,
		steps: [
			{
				find: "orders.aggregate",
				args: [{ give: { orders: "count" } }],
				as: "totals",
			},
			{ return: { orders: "$totals.0.orders" } },
		],
	});
	useCaseOf({
		name: "Misread",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ orders: ctx.optional.integer })),
		dependencies: { orders: Orders() },
		strictSteps: true,
		steps: [
			{
				find: "orders.aggregate",
				args: [{ give: { orders: "count" } }],
				as: "totals",
			},
			// @ts-expect-error the rows hold no "revenue"
			{ return: { orders: "$totals.0.revenue" } },
		],
	});
});
