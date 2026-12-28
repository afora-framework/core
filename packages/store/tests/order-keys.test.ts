/** What `orderPlace` takes from its input: no key a formula keeps from `create`. */
import { expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { formulaOf } from "@afora/core/experimental";
import { memoryGateway } from "@afora/payments/testing";
import { StoreFormulas } from "../src/index";
import { Cart, orderOf, productOf, refusalOf, storeOf } from "./store.fixtures";

const { orderable } = StoreFormulas.context;

/** A formula nothing of this package knows: one key it keeps, one it fills. */
const sealed = formulaOf("sealed", {
	operations: {
		create: { omit: ["seal"], values: { origin: "$shop" } },
	},
});

class Order extends entityOf(
	blueprintOf((ctx) => ({
		cart: optionalOf(Cart),
		number: ctx.sequence(),
		note: ctx.optional.text,
		seal: ctx.optional.string,
		origin: ctx.optional.string,
	})),
	{
		name: "Order",
		formulas: [orderable({ returnUrl: "https://store.test/thanks" }), sealed],
	},
) {}

test("orderPlace takes no key a formula keeps from create, and fills what one fills (#656)", async () => {
	const store = storeOf(inMemoryProvider(), memoryGateway(), Order as never);
	const productId = await productOf(store);
	await store.run("cartPut", { productId, quantity: 1 }, "ana");
	for (const extra of [{ seal: "mine" }, { origin: "mine" }]) {
		const call = store.run("orderPlace", extra, "ana");
		expect(statusOf(await refusalOf(call))).toBe(400);
	}
	const { item } = await store.run("orderPlace", { note: "Ring" }, "ana");
	const stored = (await orderOf(store, item.id)).toJSON();
	expect(stored).toMatchObject({ note: "Ring", origin: "$shop" });
	expect(stored).not.toHaveProperty("seal");
});
