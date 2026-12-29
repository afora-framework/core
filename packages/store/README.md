# @afora/store

<!-- maturity:start -->

[![afora: experimental](https://img.shields.io/badge/afora-experimental-E4572E)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

<!-- maturity:end -->

What an [`@afora/core`](../../README.md) application needs to sell, as [formulas](../../docs/formulas.md): products with a price and a stock, carts, and orders paid through [`@afora/payments`](../payments/README.md). Experimental. The whole guide is in [A store](../../docs/store.md), and [`examples/store`](../../examples/store/README.md) is a store with no use case written by hand.

```bash
bun add @afora/core @afora/store @afora/payments
# or: npm install @afora/core @afora/store @afora/payments
```

`@afora/core`, `@afora/payments` and `typebox` are peer dependencies. The package imports no runtime module, so it loads on Bun, Node >= 22, browsers and Workers.

## Example

```ts
import { blueprintOf, entityOf, optionalOf } from "@afora/core";
import { StoreFormulas } from "@afora/store";

const { cart, sellable, stocked } = StoreFormulas.context;

class Product extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		price: ctx.money({ currency: "BRL" }),
		stock: ctx.integer,
	})),
	{
		versioned: true,
		change: ["name", "price", "stock"],
		formulas: [sellable, stocked],
	},
) {}

class Cart extends entityOf(
	blueprintOf(() => ({ product: optionalOf(Product) })),
	{ formulas: [cart] },
) {}
```

In an `afora.json` they are `"formulas": ["sellable", "stocked"]`, once the package is installed.

## What it has

- **`sellable`**: on sale or not, and an earlier price to show.
- **`stocked`**: a stock taken and given back, each by one write that checks what is left. More than there is, is a 409.
- **`cart`**: the cart of a caller, or an anonymous one with a key, which its owner takes over once signed in.
- **`orderable`**: an order made of the cart in one transaction, its payment, its webhook, its refund, and the job that cancels it when nobody pays.
- **`StoreFormulas`**, the catalog of the four, and `formulas`, the same as data for the `--formulas` flag. The record plugins and the use case plugins are exported too, for the code of an [ejected](../../docs/cli.md#afora-eject) formula.
