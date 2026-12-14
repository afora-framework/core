# A custom property

You have a value with its own rules, a product code, and want every blueprint to normalize and check it the same way.

```ts
import {
	blueprintBuilderOf,
	blueprintPluginOf,
	propertyOf,
	Std,
} from "@afora/core";
import { Type } from "typebox";

// A property: normalize first, check the schema, then adjust the result
export const Sku = propertyOf({
	name: "sku",
	schema: Type.String({ pattern: "^[A-Z]{3}-[0-9]{4}$" }),
	preHandle: (value) => value.trim().toUpperCase(),
	unique: true, // a record lists its key in options.unique
	default: "MUG-0001", // what Sku.demo() gives
});

// A builder whose ctx has everything of Std plus ctx.sku
export const shopBlueprintOf = blueprintBuilderOf(
	Std,
	blueprintPluginOf("shop", { sku: Sku }),
);

export const Product = shopBlueprintOf((ctx) => ({
	sku: ctx.sku,
	name: ctx.text,
}));
```

`propertyOf` runs `preHandle`, then validates the value against the TypeBox schema, then `afterHandle` (not used here). The handler gets a value of the type of the schema. `unique: true` makes a record list the key in `options.unique`, as `Slug` does; `sensitive: true` makes `toJSON` mask it. `blueprintBuilderOf(Std, blueprintPluginOf(...))` makes a `blueprintOf` whose `ctx` has everything of `Std` plus `ctx.sku`; without `Std` the `ctx` would hold only your properties.

A property is also usable directly as a field (`sku: Sku`) in any blueprint, with no plugin.

## Check it

`propertyContract` of `@afora/core/testing` checks what a record and a store rely on: each valid input is accepted and stored the same way by the constructor, `safeParse` and `~standard.validate`, the stored value is accepted again unchanged (as reading a row back does), each invalid input is refused with `InvalidPropertyValue` (`PropertyRequired` for `undefined`), `Sku.demo()` is valid, `Sku.with(...)` keeps `unique`, and the JSON Schema written for OpenAPI accepts what it stores. `recipes.test.ts` runs it:

<!-- docs:code continue -->
```ts
import { describe, expect, it } from "bun:test";
import { propertyContract } from "@afora/core/testing";

propertyContract({ describe, it, expect }, Sku, {
	valid: ["MUG-0001", " cup-1234 "],
	invalid: [undefined, "MUG-1", 42],
	stored: [[" cup-1234 ", "CUP-1234"]], // the input and what it stores
});
```

A `preHandle` that changes a value it already stored (one that hashes again, or adds a prefix again) fails the case `the stored value is accepted again and stays equal`, with a message that names the property. See [Testing](../testing.md#properties-and-use-case-plugins).

To publish a property as a package, `afora new package afora-plugin-<name> --kind property` writes one with its blueprint plugin and `propertyContract` already passing ([Command line](../cli.md#afora-new-package)).

More: [Properties](../properties.md), [Blueprints](../blueprints.md) (plugins, builders), [Records](../records.md).
