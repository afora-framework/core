import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { memoryGateway } from "@afora/payments/testing";
import { StoreFormulas } from "../src/index";
import { refusalOf } from "./store.fixtures";

const { sellable, stocked, cart, orderable } = StoreFormulas.context;
const scope = { key: "shopId", context: "shopId" } as const;

class Product extends entityOf(
	blueprintOf((ctx) => ({
		shopId: ctx.string,
		name: ctx.text,
		price: ctx.money({ currency: "BRL" }),
		stock: ctx.integer,
	})),
	{
		name: "Product",
		versioned: true,
		change: ["name", "price", "stock"],
		formulas: [sellable, stocked],
	},
) {}
class Cart extends entityOf(
	blueprintOf((ctx) => ({ shopId: ctx.string, product: optionalOf(Product) })),
	{ name: "Cart", formulas: [cart] },
) {}
class Order extends entityOf(
	blueprintOf((ctx) => ({ shopId: ctx.string, cart: optionalOf(Cart) })),
	{
		name: "Order",
		formulas: [
			orderable({
				method: "pix",
				expiresIn: 10,
				jobContext: { shopId: "$input.tenant" },
			}),
		],
	},
) {}

type Scope = { key: string; context: string } | undefined;

function shops(
	of: { products?: Scope; carts?: Scope; orders?: Scope } = {
		products: scope,
		carts: scope,
		orders: scope,
	},
) {
	const Products = repositoryOf({
		entity: Product,
		...(of.products === undefined
			? {}
			: { scope: of.products as typeof scope }),
		actions: ["findById", "findMany", "create", "update", "incrementMany"],
	});
	const Carts = repositoryOf({
		entity: Cart,
		...(of.carts === undefined ? {} : { scope: of.carts as typeof scope }),
		relations: [Products],
		actions: ["findByHolder", "create", "update", "delete"],
	});
	const Orders = repositoryOf({
		entity: Order,
		...(of.orders === undefined ? {} : { scope: of.orders as typeof scope }),
		relations: [Carts],
		actions: ["findById", "findMany", "create", "update"],
	});
	const Deliveries = deliveriesOf();
	const open = { public: true } as const;
	const clock = manualClock();
	const gateway = memoryGateway();
	const Shop = commandOf({
		name: "Shop",
		transaction: true,
		context: blueprintOf((ctx) => ({
			shopId: ctx.string,
			userId: ctx.optional.string,
		})),
		useCases: (ctx) => ({
			...resourceOf(Products, {
				path: "/products",
				actions: ["create", "get"],
				access: {
					create: open,
					get: open,
					offer: open,
					withdraw: open,
					reserve: open,
					release: open,
				},
			})(ctx),
			...resourceOf(Carts, {
				path: "/cart",
				actions: [],
				access: { cartOpen: open, cartGuestGet: open, cartGuestPut: open },
			})(ctx),
			...resourceOf(Orders, {
				path: "/orders",
				actions: [],
				access: { orderPaid: open, orderRefund: open },
			})(ctx),
		}),
	});
	const App = applicationOf({
		name: "shops",
		commands: { Shop },
		entities: { Product, Cart, Order, Delivery },
		repositories: {
			Products,
			Carts,
			Orders,
			Deliveries,
		},
		provider: inMemoryProvider(),
		runtime: { clock },
		services: { payments: () => gateway },
		delivery: { repository: Deliveries },
	} as never) as unknown as {
		commands: {
			Shop: { run(...args: unknown[]): Promise<never> };
		};
		deliveries: { drain(): Promise<unknown> };
	};
	const run = (
		shopId: string,
		operation: string,
		input: object = {},
		userId = "ana",
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Shop.run(operation, input, { context: { shopId, userId } });
	return { App, clock, gateway, run };
}

test("tenants do not mix: products, carts, keys, orders and payments of one are not in another (#656)", async () => {
	const { run, gateway } = shops();
	const { item } = await run("a", "create", {
		name: "Mug",
		price: 1500,
		stock: 5,
	});
	await run("a", "offer", { id: item.id });
	const put = { productId: item.id, quantity: 1 };
	expect(statusOf(await refusalOf(run("b", "cartPut", put)))).toBe(404);
	expect(
		statusOf(
			await refusalOf(run("b", "reserve", { id: item.id, quantity: 1 })),
		),
	).toBe(404);
	// The same caller has a cart in each.
	await run("a", "cartPut", put);
	expect((await run("b", "cartGet")).items).toEqual([]);

	const { key } = await run("a", "cartOpen");
	for (const operation of ["cartGuestGet", "cartClaim"]) {
		expect(statusOf(await refusalOf(run("b", operation, { key })))).toBe(404);
	}

	const { item: order } = await run("a", "orderPlace");
	expect((await run("b", "orderMine")).items).toEqual([]);
	expect(
		statusOf(await refusalOf(run("b", "orderPay", { id: order.id }))),
	).toBe(404);
	await run("a", "orderPay", { id: order.id });
	const { paymentId } = (await run("a", "orderMineGet", { id: order.id })).item;
	gateway.pay(paymentId);
	const body = { events: [{ paymentId }] };
	expect((await run("b", "orderPaid", body)).outcomes).toEqual([]);
	expect((await run("a", "orderPaid", body)).outcomes).toEqual(["paid"]);
	expect((await run("a", "get", { id: item.id })).item.stock).toBe(4);
});

test("an order expires in its own tenant (#656)", async () => {
	const { App, clock, run } = shops();
	const { item } = await run("a", "create", {
		name: "Mug",
		price: 1500,
		stock: 5,
	});
	await run("a", "offer", { id: item.id });
	await run("a", "cartPut", { productId: item.id, quantity: 2 });
	const { item: order } = await run("a", "orderPlace");
	clock.advance({ minutes: 11 });
	await App.deliveries.drain();
	expect((await run("a", "orderMineGet", { id: order.id })).item.status).toBe(
		"cancelled",
	);
	expect((await run("a", "get", { id: item.id })).item.stock).toBe(5);
});

test("a cart or an order whose tenant is not the one of its products is refused (#656)", () => {
	const message = (of: Parameters<typeof shops>[0]): string => {
		try {
			shops(of);
		} catch (error) {
			return (error as Error).message;
		}
		return "accepted";
	};
	const other = { key: "shopId", context: "userId" };
	for (const of of [
		{ products: scope, orders: scope },
		{ products: scope, carts: other, orders: other },
		{ products: scope, carts: scope },
		{ products: scope, carts: scope, orders: other },
	]) {
		expect(message(of)).toContain("scope");
	}
	// One catalog for every tenant.
	expect(message({ carts: scope, orders: scope })).toBe("accepted");
});
