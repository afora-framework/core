import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	optionalOf,
	repositoryOf,
	type UseCaseMaker,
} from "@afora/core";
import { StoreFormulas } from "../src/index";

const { sellable, stocked, cart, orderable } = StoreFormulas.context;
const plugins = StoreFormulas.useCasePlugins as unknown as Record<
	string,
	{ readonly make: UseCaseMaker }
>;

/** The repositories of a store whose product and order keep `masked` as said. */
function repositoriesOf(
	masked: {
		readonly product?: { readonly [option: string]: readonly string[] };
		readonly order?: { readonly [option: string]: readonly string[] };
	} = {},
) {
	class Product extends entityOf(
		blueprintOf((ctx) => ({
			name: ctx.text,
			price: ctx.money({ currency: "BRL" }),
			stock: ctx.integer,
		})),
		{
			name: "Product",
			versioned: true,
			change: ["stock"],
			formulas: [sellable, stocked],
			...(masked.product as object),
		},
	) {}
	const Products = repositoryOf({
		entity: Product,
		actions: ["findById", "findMany", "update", "incrementMany"],
	});
	class Cart extends entityOf(
		blueprintOf(() => ({ product: optionalOf(Product) })),
		{ name: "Cart", formulas: [cart] },
	) {}
	const Carts = repositoryOf({
		entity: Cart,
		relations: [Products],
		actions: ["findByHolder", "create", "update", "delete"],
	});
	class Order extends entityOf(
		blueprintOf(() => ({ cart: optionalOf(Cart) })),
		{
			name: "Order",
			formulas: [orderable({ returnUrl: "https://store.test/thanks" })],
			...(masked.order as object),
		},
	) {}
	const Orders = repositoryOf({
		entity: Order,
		relations: [Carts],
		actions: ["findById", "findMany", "create", "update"],
	});
	return { Products, Carts, Orders };
}
const making = (
	name: string,
	of: keyof ReturnType<typeof repositoriesOf>,
	masked?: Parameters<typeof repositoriesOf>[0],
) => {
	const { [of]: repository } = repositoriesOf(masked);
	return () => plugins[name]?.make(repository);
};

describe("SEC-137: what a cart shows and an order keeps of a product is not a secret of it", () => {
	const showing = [
		["cartGet", "Carts"],
		["cartGuestGet", "Carts"],
		["cartPut", "Carts"],
		["cartGuestPut", "Carts"],
		["cartClaim", "Carts"],
		["orderPlace", "Orders"],
	] as const;

	test.each(showing)(
		"%s refuses a name or a price that is encrypted or sensitive (SEC-137)",
		(name, of) => {
			expect(making(name, of)).not.toThrow();
			for (const key of ["name", "price"]) {
				expect(making(name, of, { product: { encrypted: [key] } })).toThrow(
					`"${key}" of Product is encrypted`,
				);
				expect(making(name, of, { product: { sensitive: [key] } })).toThrow(
					`"${key}" of Product is sensitive`,
				);
			}
		},
	);
});

describe("SEC-126: the store matches and adds to no encrypted key of a formula", () => {
	test("the stock, for a product and for its orders (SEC-126)", () => {
		const product = { encrypted: ["stock"] };
		for (const [name, of] of [
			["reserve", "Products"],
			["release", "Products"],
			["orderPlace", "Orders"],
			["orderCancel", "Orders"],
			["orderExpire", "Orders"],
			["orderReturnMoney", "Orders"],
			["orderPaid", "Orders"],
		] as const) {
			expect(making(name, of, { product })).toThrow('"stock" is encrypted');
		}
	});

	test("the caller and the payment of an order, by the formula itself (SEC-126)", () => {
		for (const key of ["customerId", "paymentId"]) {
			expect(() => repositoriesOf({ order: { encrypted: [key] } })).toThrow(
				`uses the sensitive key "${key}" of "Order"`,
			);
		}
	});
});
