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

const entities = { Product, Cart, Order };

/** A store over `provider`, with a gateway in memory. */
export function storeOf(
	provider: IRepositoryProvider = inMemoryProvider(),
	gateway: MemoryGateway = memoryGateway(),
) {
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
		entity: Order,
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
		entities: { ...entities, Delivery },
		provider,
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
	return { App, repositories: App.repositories, gateway, run };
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
