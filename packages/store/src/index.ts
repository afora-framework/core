/**
 * `@afora/store`: a store as formulas. `sellable` and `stocked` for a
 * product, `cart` for its cart and `orderable` for its order, which is paid
 * through `@afora/payments`. Stock is taken by atomic conditional writes,
 * and totals are computed on the server. Experimental.
 */
import { enumOf, JsonProperty, listOf, StringProperty } from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
} from "@afora/core/experimental";
import {
	cartClaim,
	cartGet,
	cartGuestGet,
	cartGuestPut,
	cartOpen,
	cartPut,
} from "./cart";
import {
	ORDER_KEYS,
	orderCancel,
	orderExpire,
	orderMine,
	orderMineGet,
	orderPaid,
	orderPay,
	orderPlace,
	orderRefund,
	orderReturnMoney,
} from "./orders";
import { offer, release, reserve, withdraw } from "./products";
import { Cart, Orderable, Sellable, Stocked } from "./records";
import { inputs } from "./shared";

export { CartView } from "./cart";
export {
	Cart,
	CartLine,
	CartRecord,
	MAX_LINES,
	MAX_QUANTITY,
	Orderable,
	OrderableRecord,
	OrderLine,
	OrderRefund,
	OrderStatus,
	Sellable,
	SellableRecord,
	Stocked,
	StockedRecord,
} from "./records";
export {
	cartClaim,
	cartGet,
	cartGuestGet,
	cartGuestPut,
	cartOpen,
	cartPut,
	offer,
	orderCancel,
	orderExpire,
	orderMine,
	orderMineGet,
	orderPaid,
	orderPay,
	orderPlace,
	orderRefund,
	orderReturnMoney,
	release,
	reserve,
	withdraw,
};

const CALLER = { context: { userId: "subject" } } as const;
const KEY = { key: "cart-key" } as const;
const post = <const Path extends string>(path: Path) =>
	({ method: "post", path }) as const;

/** A product with a price: when it is for sale, and an earlier price to show. */
export const sellable = formulaOf("sellable", {
	version: "1.0.0",
	description:
		"A product with a price: put on sale and taken off it, with an earlier price to show.",
	requires: { keys: { name: "text", price: "money" } },
	plugins: [Sellable],
	useCases: {
		offer: { plugin: offer, route: post("/{id}/offer") },
		withdraw: { plugin: withdraw, route: post("/{id}/withdraw") },
	},
	operations: { create: { omit: ["offeredAt"] } },
});

/** A product with a stock, taken and given back by atomic writes. */
export const stocked = formulaOf("stocked", {
	version: "1.0.0",
	description:
		"A stock taken and given back by atomic conditional writes, never below zero.",
	requires: { keys: { stock: "integer" } },
	plugins: [Stocked],
	useCases: {
		reserve: { plugin: reserve, route: post("/{id}/reserve") },
		release: { plugin: release, route: post("/{id}/release") },
	},
});

/** The cart of a caller, or of an anonymous key. */
export const cart = formulaOf("cart", {
	version: "1.0.0",
	description:
		"The cart of a caller, or of an anonymous key the store makes, which a caller can take over.",
	requires: { keys: { product: "entity" } },
	plugins: [Cart],
	sensitive: {
		holder: "Finds the cart of a caller or of a key; no answer shows it.",
	},
	// A cart made by an input could name another holder.
	keeps: ["create"],
	useCases: {
		cartGet: {
			plugin: cartGet,
			route: { method: "get", path: "" },
			access: CALLER,
		},
		cartPut: {
			plugin: cartPut,
			route: { method: "put", path: "/items/{productId}" },
			access: CALLER,
		},
		cartOpen: { plugin: cartOpen, route: { ...post("/guest"), status: 201 } },
		cartGuestGet: {
			plugin: cartGuestGet,
			route: { method: "get", path: "/guest", headers: KEY },
		},
		cartGuestPut: {
			plugin: cartGuestPut,
			route: { method: "put", path: "/guest/items/{productId}", headers: KEY },
		},
		cartClaim: {
			plugin: cartClaim,
			route: { ...post("/claim"), headers: KEY },
			access: CALLER,
		},
	},
	operations: { create: { omit: ["holder", "lines"] } },
});

/** An order made of the cart, and its payment. */
export const orderable = formulaOf("orderable", {
	version: "1.0.0",
	description:
		"An order made of the cart of the caller in one transaction, paid through @afora/payments, and cancelled when its time to pay is over.",
	options: {
		returnUrl: { type: "value", field: StringProperty, optional: true },
		method: {
			type: "value",
			field: enumOf(["card", "pix"] as const),
			optional: true,
		},
		expiresIn: {
			type: "value",
			field: inputs.minutes,
			optional: true,
		},
		webhook: {
			type: "value",
			field: listOf(StringProperty, { minItems: 1 }),
			optional: true,
		},
		jobContext: { type: "value", field: JsonProperty, optional: true },
	},
	requires: { keys: { cart: "entity" } },
	plugins: [Orderable],
	sensitive: {
		instructions: "Given to the caller who pays the order, and to nobody else.",
	},
	// create: an input could choose the total. orderExpire and expire: stock
	// would stay taken by orders nobody pays. orderPaid, orderReturnMoney and
	// returnMoney: money would be kept for orders that are not paid.
	keeps: [
		"create",
		"orderExpire",
		"expire",
		"orderPaid",
		"orderReturnMoney",
		"returnMoney",
	],
	useCases: {
		orderPlace: {
			plugin: orderPlace,
			options: { expiresIn: formulaOption("expiresIn") },
			route: { ...post(""), status: 201 },
			access: CALLER,
		},
		orderMine: {
			plugin: orderMine,
			route: { method: "get", path: "/mine" },
			access: CALLER,
		},
		orderMineGet: {
			plugin: orderMineGet,
			route: { method: "get", path: "/mine/{id}" },
			access: CALLER,
		},
		orderPay: {
			plugin: orderPay,
			options: {
				method: formulaOption("method"),
				returnUrl: formulaOption("returnUrl"),
			},
			route: post("/{id}/pay"),
			access: CALLER,
		},
		orderCancel: {
			plugin: orderCancel,
			route: post("/{id}/cancel"),
			access: CALLER,
		},
		orderPaid: {
			plugin: orderPaid,
			options: { webhook: formulaOption("webhook") },
			route: post("/webhook"),
		},
		orderRefund: { plugin: orderRefund, route: post("/{id}/refund") },
		// Only its job runs each: called otherwise, it answers that there is nothing.
		orderExpire: { plugin: orderExpire, access: { public: true } },
		orderReturnMoney: { plugin: orderReturnMoney, access: { public: true } },
	},
	operations: { create: { omit: ORDER_KEYS } },
	jobs: {
		expire: { run: "orderExpire", context: formulaOption("jobContext") },
		returnMoney: {
			run: "orderReturnMoney",
			context: formulaOption("jobContext"),
		},
	},
} as const);

/**
 * The formulas of a store, the export the package.json names: in an
 * `afora.json`, `"formulas": ["sellable", "stocked"]`; in TypeScript,
 * `formulas: [StoreFormulas.context.sellable]`. After a change, run
 * `bun run catalog`, which writes it in the package.json as data.
 */
export const StoreFormulas = formulaCatalogOf(
	sellable,
	stocked,
	cart,
	orderable,
);

/**
 * The same formulas as data, for the `--formulas` flag of codegen: what the
 * `"afora"` field of the package.json holds.
 */
export const formulas = formulaEntriesOf(StoreFormulas, {
	module: "@afora/store",
	export: "StoreFormulas",
});
