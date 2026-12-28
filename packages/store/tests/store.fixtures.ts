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
import type { IRepositoryProvider } from "@afora/core/adapters";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
import { manualClock } from "@afora/core/testing";
import { type MemoryGateway, memoryGateway } from "@afora/payments/testing";
import { StoreFormulas } from "../src/index";

const { sellable, stocked, cart, orderable } = StoreFormulas.context;

class Product extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		price: ctx.money({ currency: ["BRL", "USD"] }),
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
	blueprintOf(() => ({ product: optionalOf(Product) })),
	{ name: "Cart", formulas: [cart] },
) {}

class Order extends entityOf(
	blueprintOf((ctx) => ({
		cart: optionalOf(Cart),
		number: ctx.sequence(),
		note: ctx.optional.text,
	})),
	{
		name: "Order",
		formulas: [orderable({ returnUrl: "https://store.test/thanks" })],
	},
) {}

export const entities = { Product, Cart, Order };
export { Cart };

/** A store over `provider`, with a gateway in memory. */
export function storeOf(
	provider: IRepositoryProvider = inMemoryProvider(),
	gateway: MemoryGateway = memoryGateway(),
	/** An order with more than the one above. */
	Placed: typeof Order = Order,
) {
	const clock = manualClock();
	const Products = repositoryOf({
		entity: Product,
		actions: [
			"findById",
			"findMany",
			"findPage",
			"create",
			"update",
			"incrementMany",
		],
	});
	const Carts = repositoryOf({
		entity: Cart,
		relations: [Products],
		actions: ["findByHolder", "create", "update", "delete"],
	});
	const Orders = repositoryOf({
		entity: Placed,
		relations: [Carts],
		actions: ["findById", "findMany", "create", "update"],
	});
	const Deliveries = deliveriesOf();
	const staff = { scopes: ["staff"] };
	const Shop = commandOf({
		name: "Shop",
		transaction: true,
		context: blueprintOf((ctx) => ({ userId: ctx.optional.string })),
		useCases: (ctx) => ({
			...resourceOf(Products, {
				path: "/products",
				actions: ["create", "get", "list", "update"],
				access: {
					create: staff,
					update: staff,
					get: { public: true },
					list: { public: true },
					offer: staff,
					withdraw: staff,
					reserve: staff,
					release: staff,
				},
			})(ctx),
			...resourceOf(Carts, {
				path: "/cart",
				actions: [],
				access: {
					cartOpen: { public: true },
					cartGuestGet: { public: true },
					cartGuestPut: { public: true },
				},
			})(ctx),
			...resourceOf(Orders, {
				path: "/orders",
				actions: [],
				access: { orderPaid: { public: true }, orderRefund: staff },
			})(ctx),
		}),
	});
	const App = applicationOf({
		name: "store",
		commands: { Shop },
		repositories: { Products, Carts, Orders, Deliveries },
		entities: { ...entities, Order: Placed, Delivery },
		provider,
		runtime: { clock },
		services: { payments: () => gateway },
		delivery: { repository: Deliveries },
	});
	/** Runs an operation, as `userId` when there is one. */
	const run = async (
		operation: string,
		input: object = {},
		userId?: string,
		// biome-ignore lint/suspicious/noExplicitAny: the answer of any operation
	): Promise<any> =>
		App.commands.Shop.run(
			operation as never,
			input as never,
			{
				context: userId === undefined ? {} : { userId },
			} as never,
		);
	/** Runs the jobs that are due: refunds asked for, orders whose time is over. */
	const jobs = () => App.deliveries.drain();
	return { App, repositories: App.repositories, gateway, clock, run, jobs };
}

export type Store = ReturnType<typeof storeOf>;

/** A product on sale, of `stock` units. */
export async function productOf(
	{ run }: Store,
	{
		stock = 10,
		amount = 1500,
		currency = "BRL",
		name = "Mug",
	}: {
		stock?: number;
		amount?: number;
		currency?: string;
		name?: string;
	} = {},
): Promise<string> {
	const { item } = await run("create", {
		name,
		price: { amount, currency },
		stock,
	});
	await run("offer", { id: item.id });
	return item.id;
}

/** The name and the message of what a call threw; `undefined` for one that ended well. */
export const refusalOf = (call: Promise<unknown>) =>
	call.then(
		() => undefined,
		(error: Error) => error,
	);

/** An order of `userId` for `quantity` of a product, pending. */
export async function placed(
	store: Store,
	productId: string,
	{ userId = "ana", quantity = 1 }: { userId?: string; quantity?: number } = {},
) {
	await store.run("cartPut", { productId, quantity }, userId);
	return (await store.run("orderPlace", {}, userId)).item;
}

/** How many of a product are in stock. */
export const stockOf = async ({ run }: Store, id: string): Promise<number> =>
	(await run("get", { id })).item.stock;

/** Pays an order at the gateway, and gives the body of the webhook that tells it. */
export async function charged(
	store: Store,
	order: { id: string },
	userId = "ana",
) {
	await store.run("orderPay", { id: order.id }, userId);
	const { paymentId } = (
		await store.run("orderMineGet", { id: order.id }, userId)
	).item;
	return { paymentId, body: { events: [{ paymentId }] } };
}

/** The order as it is stored. */
export async function orderOf(store: Store, id: string) {
	const order = await store.repositories.Orders.findById(id);
	if (order === undefined) throw new Error("no such order");
	return order;
}

/** Orders and pays: an order that is paid, and its payment. */
export async function paid(store: Store, productId: string, quantity = 1) {
	const order = await placed(store, productId, { quantity });
	const { paymentId, body } = await charged(store, order);
	store.gateway.pay(paymentId);
	await store.run("orderPaid", body);
	return { id: order.id, paymentId, body };
}
