import { describe, expect, it, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
} from "@afora/core";
import { formulaContract } from "@afora/core/testing";
import { formulas, StoreFormulas } from "../src/index";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const Goods = blueprintOf((ctx) => ({
	name: ctx.text,
	price: ctx.money({ currency: "BRL" }),
	stock: ctx.integer,
}));
const { sellable, cart } = StoreFormulas.context;
class Product extends entityOf(Goods, {
	name: "Product",
	formulas: [sellable],
}) {}
const provider = inMemoryProvider();
const Products = repositoryOf({
	entity: Product,
	provider,
	actions: ["findMany", "incrementMany"] as never,
});
class Cart extends entityOf(
	blueprintOf(() => ({ product: optionalOf(Product) })),
	{ name: "Cart", formulas: [cart] },
) {}
const Carts = repositoryOf({
	entity: Cart,
	provider,
	relations: [Products],
	actions: ["findByHolder", "create", "update", "delete"],
});

formulaContract({ describe, it, expect }, StoreFormulas, {
	entries: manifest.afora.formulas,
	cases: {
		sellable: {
			entity: (formulas: never) =>
				entityOf(Goods, { name: "Mug", versioned: true, formulas }),
		},
		stocked: {
			entity: (formulas: never) =>
				entityOf(Goods, {
					name: "Mug",
					versioned: true,
					change: ["stock"],
					formulas,
				}),
		},
		cart: {
			entity: (formulas: never) =>
				entityOf(
					blueprintOf(() => ({ product: optionalOf(Product) })),
					{ name: "Basket", formulas },
				),
			repository: (entity: never) =>
				repositoryOf({
					entity,
					provider: inMemoryProvider(),
					relations: [Products],
					actions: ["findByHolder", "create", "update", "delete"] as never,
				}),
		},
		orderable: {
			entity: (formulas: never) =>
				entityOf(
					blueprintOf(() => ({ cart: optionalOf(Cart) })),
					{ name: "Purchase", formulas },
				),
			options: { returnUrl: "https://store.test/thanks" },
			repository: (entity: never) =>
				repositoryOf({
					entity,
					provider: inMemoryProvider(),
					relations: [Carts],
					actions: ["findById", "findMany", "create", "update"] as never,
				}),
		},
	},
} as never);

test('the "afora" field of package.json is what the package exports (#656)', () => {
	expect(manifest.afora).toEqual({
		formulas: JSON.parse(JSON.stringify(formulas)),
	});
});

test("no module imports a runtime: it loads in a browser and on Workers (#656)", () => {
	const imports = readdirSync(join(root, "src")).flatMap((file) => {
		const text = readFileSync(join(root, "src", file), "utf8");
		return [...text.matchAll(/from "([^."][^"]*)"/g)].map((match) => match[1]);
	});
	expect([...new Set(imports)].sort()).toEqual([
		"@afora/core",
		"@afora/core/adapters",
		"@afora/core/experimental",
		"@afora/payments",
	]);
});
