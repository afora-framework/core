import { expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { productOf, refusalOf, storeOf } from "./store.fixtures";

test("an order copies the stored price, takes the stock and empties the cart (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 5 });
	await store.run("cartPut", { productId: id, quantity: 2 }, "ana");
	const { item } = await store.run("orderPlace", { note: "Ring" }, "ana");
	expect(item).toMatchObject({
		number: 1,
		total: 3000,
		currency: "BRL",
		status: "pending",
		note: "Ring",
	});
	expect((await store.run("get", { id })).item.stock).toBe(3);
	expect((await store.run("cartGet", {}, "ana")).items).toEqual([]);
	expect(statusOf(await refusalOf(store.run("orderPlace", {}, "ana")))).toBe(
		409,
	);
});
