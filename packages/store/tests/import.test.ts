import { describe, expect, test } from "bun:test";
import { repositoryOf, resourceOf, StdUseCases } from "@afora/core";
import { entities } from "./store.fixtures";

// #665: an import takes as columns what the create of a resource takes: no
// key that a formula of the store leaves out of it.

// The entities and their use cases are read as data.
type Loose = ReturnType<typeof JSON.parse>;

const staff = { scopes: ["staff"] };
const open = { public: true };

describe("the columns of an import, with the formulas of a store (#665)", () => {
	const repositories = () => {
		const Products = repositoryOf({
			entity: entities.Product,
			actions: ["findById", "create", "update", "incrementMany"],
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
		return { Products, Carts, Orders };
	};

	for (const [formulas, name, access, left] of [
		[
			"sellable and stocked",
			"Products",
			{ create: staff, offer: staff, withdraw: staff },
			["offeredAt"],
		],
		[
			"cart",
			"Carts",
			{ create: open, cartOpen: open, cartGuestGet: open, cartGuestPut: open },
			["holder", "lines"],
		],
		["orderable", "Orders", { create: staff, orderPaid: open }, ["total"]],
	] as const) {
		test(`are those of create, with ${formulas} (#665)`, () => {
			const repository = repositories()[name] as Loose;
			const extra =
				name === "Products"
					? { reserve: staff, release: staff }
					: name === "Orders"
						? { orderRefund: staff }
						: {};
			// A create that cannot be made takes no column.
			let input: string[] = [];
			try {
				const { create } = (resourceOf as Loose)(repository, {
					path: "/items",
					actions: ["create"],
					access: { ...access, ...extra },
				})(StdUseCases.context);
				input = Object.keys(create.blueprint.properties);
			} catch (error) {
				expect(String(error)).toContain('"create"');
			}
			const entity = entities[
				name.slice(0, -1) as "Product" | "Cart" | "Order"
			] as Loose;
			const taken = Object.keys(entity.blueprint.properties)
				.flatMap((key) => [key, `${key}Id`])
				.filter((column) => {
					try {
						(StdUseCases.context.import as Loose)(repository, {
							columns: [column],
						});
						return true;
					} catch {
						return false;
					}
				});
			expect(taken.sort()).toEqual(input.sort());
			for (const key of left) expect(taken).not.toContain(key);
		});
	}
});
