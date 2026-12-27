import { expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { productOf, refusalOf, storeOf } from "./store.fixtures";

test("a cart shows the prices of now, and stores none (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { amount: 1000 });
	const view = await store.run(
		"cartPut",
		{ productId: id, quantity: 3 },
		"ana",
	);
	expect(view).toMatchObject({ total: 3000, currency: "BRL" });
	await store.run("update", { id, price: { amount: 900, currency: "BRL" } });
	expect((await store.run("cartGet", {}, "ana")).total).toBe(2700);
	await store.run("cartPut", { productId: id, quantity: 0 }, "ana");
	expect((await store.run("cartGet", {}, "ana")).items).toEqual([]);
});

test("a caller has a cart of their own, and an id written as one of a key opens none (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store);
	await store.run("cartPut", { productId: id, quantity: 1 }, "ana");
	expect((await store.run("cartGet", {}, "bia")).items).toEqual([]);
	expect((await store.run("cartGet", {}, "u:ana")).items).toEqual([]);
	expect((await store.run("cartGet", {}, "ana")).items).toHaveLength(1);
});

test("the store makes the key of an anonymous cart, and one it did not make opens nothing (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store);
	const { key } = await store.run("cartOpen");
	const other = await store.run("cartOpen");
	expect(key).toMatch(/^[\w-]{43}$/);
	expect(other.key).not.toBe(key);
	await store.run("cartGuestPut", { key, productId: id, quantity: 2 });
	expect((await store.run("cartGuestGet", { key })).items).toHaveLength(1);
	expect((await store.run("cartGuestGet", other)).items).toEqual([]);
	const made = "a".repeat(43);
	for (const call of [
		store.run("cartGuestGet", { key: made }),
		store.run("cartGuestPut", { key: made, productId: id, quantity: 1 }),
		store.run("cartClaim", { key: made }, "ana"),
	]) {
		expect(statusOf(await refusalOf(call))).toBe(404);
	}
	// Stored as a hash: who reads the table opens no cart with it.
	expect(JSON.stringify(store.repositories.Carts)).not.toContain(key);
});

test("a caller takes over an anonymous cart once, with what theirs had, and takes nobody else's (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store);
	await store.run("cartPut", { productId: id, quantity: 1 }, "ana");
	await store.run("cartPut", { productId: id, quantity: 5 }, "bia");
	const { key } = await store.run("cartOpen");
	await store.run("cartGuestPut", { key, productId: id, quantity: 2 });

	expect((await store.run("cartClaim", { key }, "ana")).items[0].quantity).toBe(
		3,
	);
	// The key ended with the claim, for the one who has it and for anyone else.
	for (const call of [
		store.run("cartClaim", { key }, "ana"),
		store.run("cartClaim", { key }, "bia"),
		store.run("cartGuestGet", { key }),
		store.run("cartClaim", { key: "u:ana" }, "bia"),
	]) {
		expect([400, 404]).toContain(statusOf(await refusalOf(call)));
	}
	expect((await store.run("cartGet", {}, "bia")).items[0].quantity).toBe(5);
});

test("a cart holds products of one currency (#656)", async () => {
	const store = storeOf();
	const real = await productOf(store);
	const dollar = await productOf(store, { currency: "USD" });
	await store.run("cartPut", { productId: real, quantity: 1 }, "ana");
	expect(
		statusOf(
			await refusalOf(
				store.run("cartPut", { productId: dollar, quantity: 1 }, "ana"),
			),
		),
	).toBe(409);
});

test("what is out of stock is shown and is not in the total (#656)", async () => {
	const store = storeOf();
	const mug = await productOf(store, { stock: 3 });
	const cup = await productOf(store, { stock: 5, amount: 200 });
	await store.run("cartPut", { productId: mug, quantity: 3 }, "ana");
	await store.run("cartPut", { productId: cup, quantity: 2 }, "ana");
	await store.run("reserve", { id: mug, quantity: 1 });
	const view = await store.run("cartGet", {}, "ana");
	expect(view).toMatchObject({ total: 400, currency: "BRL" });
	const [item] = view.items.filter(
		({ productId }: { productId: string }) => productId === mug,
	);
	expect(item).toMatchObject({ available: false, price: 1500, quantity: 3 });
	expect(item.amount).toBeUndefined();
});
