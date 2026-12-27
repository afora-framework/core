import { expect, test } from "bun:test";
import { commandOf, repositoryOf, resourceOf } from "@afora/core";
import { entities } from "./store.fixtures";

test("a command without a transaction cannot serve what holds a cart or an order (#656)", () => {
	const Products = repositoryOf({
		entity: entities.Product,
		actions: ["findMany", "incrementMany"],
	});
	const Carts = repositoryOf({
		entity: entities.Cart,
		relations: [Products],
		actions: ["findByHolder", "create", "update", "delete"],
	});
	const Orders = repositoryOf({
		entity: entities.Order,
		relations: [Carts],
		actions: ["findById", "findMany", "create", "update"],
	});
	const useCases = commandOf({
		name: "Orders",
		transaction: true,
		useCases: resourceOf(Orders, {
			path: "/orders",
			actions: [],
			access: { orderPaid: { public: true }, orderRefund: { public: true } },
		}),
	}).useCases as unknown as Record<string, never>;
	for (const operation of [
		"orderPlace",
		"orderPay",
		"orderCancel",
		"orderPaid",
		"orderRefund",
		"orderExpire",
	]) {
		expect(() =>
			commandOf({
				name: "Bare",
				useCases: { [operation]: useCases[operation] as never },
			}),
		).toThrow("transaction: true");
	}
});
