import { describe, expect, test } from "bun:test";
import { blueprintOf, entityOf, optionalOf, repositoryOf } from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { cartOpen, orderPay, reserve, StoreFormulas } from "../src/index";
import {
	entities,
	productOf,
	refusalOf,
	stockOf,
	storeOf,
} from "./store.fixtures";

const { sellable, stocked, cart, orderable } = StoreFormulas.context;

describe("a product", () => {
	test("reserve takes units and release gives them back; past zero is a 409 and takes none (#656)", async () => {
		const store = storeOf();
		const id = await productOf(store, { stock: 3 });
		expect((await store.run("reserve", { id, quantity: 2 })).item.stock).toBe(
			1,
		);
		expect(
			statusOf(await refusalOf(store.run("reserve", { id, quantity: 2 }))),
		).toBe(409);
		expect(await stockOf(store, id)).toBe(1);
		expect((await store.run("release", { id, quantity: 2 })).item.stock).toBe(
			3,
		);
		expect(
			statusOf(
				await refusalOf(
					store.run("reserve", {
						id: "01a2b61f-144c-7054-b5c2-19ca2c3a98d9",
						quantity: 1,
					}),
				),
			),
		).toBe(404);
		// A negative or fractional quantity would turn one into the other.
		for (const quantity of [-1, 0, 1.5]) {
			expect(
				statusOf(await refusalOf(store.run("reserve", { id, quantity }))),
			).toBe(400);
		}
	});

	test("an update that read the stock before a reservation does not write it back (#656)", async () => {
		const store = storeOf();
		const id = await productOf(store, { stock: 3 });
		const { Products } = store.repositories;
		const read = await Products.findById(id);
		if (!read) throw new Error("not stored");
		await store.run("reserve", { id, quantity: 2 });
		read.change.name("Cup");
		expect(await refusalOf(Products.update(read))).toBeDefined();
		expect(await stockOf(store, id)).toBe(1);
	});

	test("offer and withdraw decide whether it can be put in a cart (#656)", async () => {
		const store = storeOf();
		const id = await productOf(store);
		await store.run("withdraw", { id });
		expect(
			statusOf(
				await refusalOf(
					store.run("cartPut", { productId: id, quantity: 1 }, "ana"),
				),
			),
		).toBe(404);
	});
});

describe("what each formula requires", () => {
	const refused = (declare: () => unknown): string => {
		try {
			declare();
		} catch (error) {
			return (error as Error).message;
		}
		return "accepted";
	};

	test("an entity without the key is refused, and the message names it (#656)", () => {
		const Text = blueprintOf((ctx) => ({
			name: ctx.text,
			price: ctx.integer,
			stock: ctx.text,
		}));
		const of = (formula: never) => () =>
			entityOf(Text, { name: "Thing", formulas: [formula] });
		expect(refused(of(sellable as never))).toContain('"price"');
		expect(refused(of(stocked as never))).toContain('"stock"');
		expect(refused(of(cart as never))).toContain('"product"');
		expect(refused(of(orderable({}) as never))).toContain('"cart"');
	});

	test("a stock an update could write back, or no write could add to, is refused (#656)", () => {
		const Stock = blueprintOf((ctx) => ({ stock: ctx.integer }));
		const reserving = (options: object) => () =>
			reserve.make(
				repositoryOf({
					entity: class extends entityOf(Stock, {
						name: "Thing",
						formulas: [stocked],
						...options,
					} as never) {} as never,
					actions: ["findById", "incrementMany"] as never,
				}),
			);
		expect(refused(reserving({ change: ["stock"] }))).toContain("versioned");
		expect(refused(reserving({ versioned: true }))).toContain("change");
	});

	test("a stock with bounds that what comes back could cross is refused (#656)", () => {
		const reserving =
			(...bounds: [{ min?: number; max?: number; multipleOf?: number }?]) =>
			() =>
				reserve.make(
					repositoryOf({
						entity: class extends entityOf(
							blueprintOf((ctx) => ({ stock: ctx.integer(...bounds) })),
							{
								name: "Thing",
								versioned: true,
								change: ["stock"],
								formulas: [stocked],
							} as never,
						) {} as never,
						actions: ["findById", "incrementMany"] as never,
					}),
				);
		for (const bounds of [
			{ min: 0, max: 100 },
			{ min: 1 },
			{ multipleOf: 5 },
		]) {
			expect(refused(reserving(bounds))).toContain("from 0 up");
		}
		expect(refused(reserving({ min: 0 }))).toBe("accepted");
		expect(refused(reserving())).toBe("accepted");
	});

	test("an answer that is for one caller is not stored to be given again (#656)", () => {
		const { Carts, Orders } = storeOf().repositories;
		const options = { idempotent: true, access: { public: true } };
		expect(
			refused(() => cartOpen.make(Carts as never, options as never)),
		).toContain("idempotent");
		expect(
			refused(() =>
				orderPay.make(
					Orders as never,
					{ ...options, returnUrl: "https://store.test/thanks" } as never,
				),
			),
		).toContain("idempotent");
	});

	test("the guarantees cannot be left out (#656)", () => {
		const Fields = blueprintOf(() => ({ cart: optionalOf(entities.Cart) }));
		for (const part of [
			"create",
			"orderExpire",
			"expire",
			"orderPaid",
			"orderReturnMoney",
			"returnMoney",
		]) {
			expect(
				refused(() =>
					entityOf(Fields, {
						name: "Order",
						formulas: [{ use: orderable({}), without: [part] }],
					} as never),
				),
			).toContain(part);
		}
	});
});
