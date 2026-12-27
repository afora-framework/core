import { afterAll, describe, expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import {
	charged,
	placed,
	productOf,
	refusalOf,
	stockOf,
	storeOf,
} from "./store.fixtures";
import { databases, type TestDatabase } from "./stores.fixtures";

const BUYERS = 12;
const buyers = Array.from({ length: BUYERS }, (_, index) => `buyer-${index}`);

async function opened(database: TestDatabase) {
	const store = storeOf(await database.make());
	await store.App.migrate({ mode: "apply" });
	return store;
}

for (const database of databases) {
	describe(`calls at once on ${database.name}`, () => {
		afterAll(() => database.close());

		test("of the buyers of the last unit one wins, and the others get a 409 (#656)", async () => {
			const store = await opened(database);
			const id = await productOf(store, { stock: 1 });
			for (const buyer of buyers) {
				await store.run("cartPut", { productId: id, quantity: 1 }, buyer);
			}
			const statuses = await Promise.all(
				buyers.map(async (buyer) => {
					const error = await refusalOf(store.run("orderPlace", {}, buyer));
					return error === undefined ? 201 : statusOf(error);
				}),
			);
			expect(statuses.filter((status) => status === 201)).toHaveLength(1);
			expect(statuses.filter((status) => status === 409)).toHaveLength(
				BUYERS - 1,
			);
			expect(await stockOf(store, id)).toBe(0);
			const orders = await store.repositories.Orders.findMany({});
			expect(orders).toHaveLength(1);
			expect(orders[0]?.number).toBe(1);
		});

		test("orders of two products in any order take each whole or not at all, and leave nothing reserved (#656)", async () => {
			const store = await opened(database);
			const plenty = await productOf(store, { stock: 100 });
			const scarce = await productOf(store, { stock: 5 });
			for (const [index, buyer] of buyers.entries()) {
				const ids = index % 2 === 0 ? [plenty, scarce] : [scarce, plenty];
				for (const productId of ids) {
					await store.run("cartPut", { productId, quantity: 2 }, buyer);
				}
			}
			const errors = await Promise.all(
				buyers.map((buyer) => refusalOf(store.run("orderPlace", {}, buyer))),
			);
			const won = errors.filter((error) => error === undefined).length;
			expect(won).toBe(2);
			for (const error of errors) {
				if (error !== undefined) expect(statusOf(error)).toBe(409);
			}
			expect(await stockOf(store, scarce)).toBe(1);
			expect(await stockOf(store, plenty)).toBe(100 - 2 * won);
		});

		test("reserve never takes the stock below zero (#656)", async () => {
			const store = await opened(database);
			const id = await productOf(store, { stock: 5 });
			const errors = await Promise.all(
				buyers.map(() => refusalOf(store.run("reserve", { id, quantity: 2 }))),
			);
			expect(errors.filter((error) => error === undefined)).toHaveLength(2);
			expect(await stockOf(store, id)).toBe(1);
		});

		test("one cart ordered twice at once is one order (#656)", async () => {
			const store = await opened(database);
			const id = await productOf(store, { stock: 5 });
			await store.run("cartPut", { productId: id, quantity: 1 }, "ana");
			const errors = await Promise.all(
				[1, 2, 3].map(() => refusalOf(store.run("orderPlace", {}, "ana"))),
			);
			expect(errors.filter((error) => error === undefined)).toHaveLength(1);
			expect(await stockOf(store, id)).toBe(4);
		});

		test("the first cart of a caller made by two calls at once is one cart (#656)", async () => {
			const store = await opened(database);
			const ids = [await productOf(store), await productOf(store)];
			await Promise.all(
				ids.map((productId) =>
					store.run("cartPut", { productId, quantity: 1 }, "ana"),
				),
			);
			expect((await store.run("cartGet", {}, "ana")).items).toHaveLength(2);
		});

		test("an anonymous cart claimed by two callers at once goes to one (#656)", async () => {
			const store = await opened(database);
			const productId = await productOf(store);
			const { key } = await store.run("cartOpen");
			await store.run("cartGuestPut", { key, productId, quantity: 1 });
			const errors = await Promise.all(
				["ana", "bia"].map((user) =>
					refusalOf(store.run("cartClaim", { key }, user)),
				),
			);
			expect(errors.filter((error) => error === undefined)).toHaveLength(1);
			const carts = await Promise.all(
				["ana", "bia"].map((user) => store.run("cartGet", {}, user)),
			);
			expect(carts.flatMap((cart) => cart.items)).toHaveLength(1);
		});

		test("when a payment, an expiry and a cancellation meet, the first wins and the stock goes back at most once (#656)", async () => {
			const store = await opened(database);
			const id = await productOf(store, { stock: 10 });
			for (let round = 0; round < 4; round++) {
				const before = await stockOf(store, id);
				const order = await placed(store, id, { quantity: 2 });
				const { paymentId, body } = await charged(store, order);
				store.gateway.pay(paymentId);
				store.clock.advance({ hours: 1 });
				const errors = await Promise.all([
					refusalOf(store.run("orderPaid", body)),
					store.App.deliveries.drain(),
					refusalOf(store.run("orderCancel", { id: order.id }, "ana")),
					refusalOf(store.run("orderPaid", body)),
				]);
				expect([errors[0], errors[3]]).toEqual([undefined, undefined]);
				await store.jobs();
				const { status } = (
					await store.run("orderMineGet", { id: order.id }, "ana")
				).item;
				const { status: payment } = await store.gateway.find(paymentId);
				expect([status, payment, await stockOf(store, id)]).toEqual(
					status === "paid"
						? ["paid", "paid", before - 2]
						: ["cancelled", "refunded", before],
				);
			}
		});
	});
}
