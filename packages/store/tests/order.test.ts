import { expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import {
	placed,
	productOf,
	refusalOf,
	stockOf,
	storeOf,
} from "./store.fixtures";

test("an order copies the stored price, takes the stock and empties the cart (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 5 });
	await store.run("cartPut", { productId: id, quantity: 2 }, "ana");
	await store.run("update", { id, price: { amount: 1700, currency: "BRL" } });
	const { item } = await store.run("orderPlace", { note: "Ring" }, "ana");
	expect(item).toMatchObject({
		number: 1,
		total: 3400,
		currency: "BRL",
		status: "pending",
		note: "Ring",
	});
	expect(await stockOf(store, id)).toBe(3);
	expect((await store.run("cartGet", {}, "ana")).items).toEqual([]);
	expect(statusOf(await refusalOf(store.run("orderPlace", {}, "ana")))).toBe(
		409,
	);
	// What the product costs later does not change what was ordered.
	await store.run("update", { id, price: { amount: 1, currency: "BRL" } });
	expect(
		(await store.run("orderMineGet", { id: item.id }, "ana")).item.total,
	).toBe(3400);
	expect((await placed(store, id)).number).toBe(2);
});

test("an order that asks for its own total, price or status is refused, and nothing is taken (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 5 });
	for (const extra of [
		{ total: 1 },
		{ currency: "USD" },
		{ status: "paid" },
		{ customerId: "bia" },
		{
			lines: [
				{ productId: id, name: "Mug", unitPrice: 1, quantity: 1, amount: 1 },
			],
		},
	]) {
		await store.run("cartPut", { productId: id, quantity: 1 }, "ana");
		expect(
			statusOf(await refusalOf(store.run("orderPlace", extra, "ana"))),
		).toBe(400);
	}
	expect(
		statusOf(
			await refusalOf(
				store.run("cartPut", { productId: id, quantity: 1, price: 1 }, "ana"),
			),
		),
	).toBe(400);
	expect(await stockOf(store, id)).toBe(5);
	expect((await store.run("orderMine", {}, "ana")).items).toEqual([]);
});

test("an order that fails half way leaves nothing: no stock taken, no order, the cart as it was (#656)", async () => {
	const store = storeOf();
	const ids = [
		await productOf(store, { stock: 5 }),
		await productOf(store, { stock: 1 }),
	];
	for (const productId of ids) {
		await store.run("cartPut", { productId, quantity: 2 }, "ana");
	}
	expect(statusOf(await refusalOf(store.run("orderPlace", {}, "ana")))).toBe(
		409,
	);
	expect(await stockOf(store, ids[0] as string)).toBe(5);
	expect(await stockOf(store, ids[1] as string)).toBe(1);
	expect((await store.run("cartGet", {}, "ana")).items).toHaveLength(2);
	expect((await store.run("orderMine", {}, "ana")).items).toEqual([]);

	// Taken off sale after it was put in the cart: the stock it took goes back.
	await store.run("release", { id: ids[1], quantity: 5 });
	await store.run("withdraw", { id: ids[1] });
	expect(statusOf(await refusalOf(store.run("orderPlace", {}, "ana")))).toBe(
		409,
	);
	expect(await stockOf(store, ids[0] as string)).toBe(5);
	expect(await stockOf(store, ids[1] as string)).toBe(6);
});

test("an order of more than one currency is refused, and takes no stock (#656)", async () => {
	const store = storeOf();
	const ids = [await productOf(store), await productOf(store)];
	for (const productId of ids) {
		await store.run("cartPut", { productId, quantity: 1 }, "ana");
	}
	await store.run("update", {
		id: ids[1],
		price: { amount: 5, currency: "USD" },
	});
	expect(statusOf(await refusalOf(store.run("orderPlace", {}, "ana")))).toBe(
		409,
	);
	expect(await stockOf(store, ids[0] as string)).toBe(10);
});

test("a total past the integers a number holds exactly is refused (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, {
		amount: Number.MAX_SAFE_INTEGER,
		stock: 5,
	});
	await store.run("cartPut", { productId: id, quantity: 1 }, "ana");
	expect(
		statusOf(
			await refusalOf(
				store.run("cartPut", { productId: id, quantity: 2 }, "ana"),
			),
		),
	).toBe(409);
});

test("an order belongs to who placed it: nobody else reads, pays or cancels it (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store);
	const order = await placed(store, id);
	for (const operation of ["orderMineGet", "orderPay", "orderCancel"]) {
		expect(
			statusOf(await refusalOf(store.run(operation, { id: order.id }, "bia"))),
		).toBe(404);
	}
	expect((await store.run("orderMine", {}, "bia")).items).toEqual([]);
	expect((await store.run("orderMine", {}, "ana")).items).toHaveLength(1);
});

test("cancelling gives the stock back once (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 5 });
	const order = await placed(store, id, { quantity: 2 });
	expect(
		(await store.run("orderCancel", { id: order.id }, "ana")).item.status,
	).toBe("cancelled");
	expect(
		statusOf(
			await refusalOf(store.run("orderCancel", { id: order.id }, "ana")),
		),
	).toBe(409);
	expect(await stockOf(store, id)).toBe(5);
	store.clock.advance({ hours: 1 });
	await store.App.deliveries.drain();
	expect(await stockOf(store, id)).toBe(5);
});

test("an order nobody pays is cancelled when its time is over, not before (#656)", async () => {
	const store = storeOf();
	const id = await productOf(store, { stock: 5 });
	const order = await placed(store, id, { quantity: 2 });
	store.clock.advance({ minutes: 29 });
	await store.App.deliveries.drain();
	expect(await stockOf(store, id)).toBe(3);
	store.clock.advance({ minutes: 2 });
	expect(
		statusOf(await refusalOf(store.run("orderPay", { id: order.id }, "ana"))),
	).toBe(409);
	await store.App.deliveries.drain();
	await store.App.deliveries.drain();
	expect(await stockOf(store, id)).toBe(5);
	expect(
		(await store.run("orderMineGet", { id: order.id }, "ana")).item.status,
	).toBe("cancelled");
	// Only its job runs it.
	expect(
		statusOf(await refusalOf(store.run("orderExpire", { id: order.id }))),
	).toBe(404);
});
