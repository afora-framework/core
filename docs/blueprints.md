# Blueprints

A blueprint picks properties from `Std` and its sources, plugins or other blueprints. A key can also hold another blueprint, validated as a nested object, and `join` merges blueprints:

```ts
import { blueprintOf, listOf, optionalOf } from "@afora/core";

const Address = blueprintOf((ctx) => ({ street: ctx.string, zip: ctx.string }));
const Timestamps = blueprintOf((ctx) => ({ createdAt: ctx.createdAt }));

const User = blueprintOf((ctx) => ({
	name: ctx.string,
	address: Address, // nested object
	billing: optionalOf(Address), // optional nested object
	addresses: listOf(Address), // array of nested objects
	tags: listOf(ctx.string, { maxItems: 5 }), // array of values
}));

const Admin = blueprintOf([User], (ctx) => ({
	name: ctx.name, // picked from User
	role: ctx.string,
}));

const Customer = User.join(Timestamps); // every field of both
```

`ctx.optional.*` and `ctx.list.*` mirror every field: `ctx.list.string` is `listOf(ctx.string)` and `ctx.list.optional.string` an optional list of strings. Every context also has `ctx.listOf`, `ctx.optionalOf`, `ctx.propertyOf` and `ctx.variantOf`, the same functions as the exports, to make fields inline: `ctx.listOf(ctx.string, { maxItems: 5 })`, `ctx.optionalOf(Address)`. `optional`, `list`, `listOf`, `optionalOf`, `propertyOf` and `variantOf` are reserved, so no plugin can declare them: a plugin that does throws `ReservedBlueprintKey`. Nor can a blueprint declare `__proto__`, `constructor` or `prototype`: as keys of a parsed value they would reach its prototype, so `blueprintOf` (and `join`) throws `ReservedBlueprintKey` for them too. Factories such as `ctx.enumOf` are not mirrored under `optional` and `list`, which would lose their literal types; wrap what they return in `ctx.listOf` or `ctx.optionalOf`.

`join` takes any number of blueprints (`A.join(B, C)` is `A.join(B).join(C)`); a later one replaces a key of an earlier one, like plugins do. `listOf` takes a property, a blueprint or another list, and `optionalOf` makes it an optional key.

What `listOf` and `variantOf` return (and their `optionalOf` forms) parse on their own: `safeParse(value)` gives `{ value }` or `{ issues }`, the same as `~standard.validate`, with issue paths that start at the index (`[1, "id"]`) for a list. `parse(value)` is the throwing form, on blueprints too: it gives the value `safeParse` gives, or throws `InvalidBlueprintValue` (layer `blueprint`), whose `details.issues` are the issues of `safeParse` and whose message comes from the first; `statusOf` answers 400 for it. A record class has no `parse`: its constructor throws `InvalidRecordValue`. Code that takes anything that parses, a blueprint, a list, a variant or a record class, can type it as `AnyParsable`, which needs only `safeParse` and `~standard`.

## The type of a value

Every blueprint is a [Standard Schema](standard-schema.md), so `StandardSchemaV1.InferOutput` gives the type of the value it parses, and `StandardSchemaV1.InferInput` the type of what it accepts:

```ts
import { blueprintOf, type StandardSchemaV1 } from "@afora/core";

const Task = blueprintOf((ctx) => ({
	title: ctx.string,
	done: ctx.boolean,
	notes: ctx.optional.string,
}));

type Task = StandardSchemaV1.InferOutput<typeof Task>;
// { title: string; done: boolean; notes?: string | undefined }
type TaskInput = StandardSchemaV1.InferInput<typeof Task>;

const task: Task = { title: "Write the docs", done: false };
```

The two differ when a field is a record: the input also takes the plain object of its blueprint, the value holds an instance of the record. `BlueprintValue` and `BlueprintInput` take a collection of properties (what the function given to `blueprintOf` returns), not a blueprint, so `BlueprintValue<typeof Task>` is not the type of a task.

## One of several blueprints

`variantOf(key, variants)` is a field that holds one of several objects, told apart by the value of one key:

```ts
import { blueprintOf, variantOf } from "@afora/core";

const Card = blueprintOf((ctx) => ({ holder: ctx.text, number: ctx.text }));
const Pix = blueprintOf((ctx) => ({ key: ctx.email }));

const Payment = blueprintOf((ctx) => ({
	amount: ctx.integer,
	by: variantOf("method", { card: Card, pix: Pix }),
	tried: ctx.listOf(ctx.variantOf("method", { card: Card, pix: Pix })),
}));

const result = Payment.safeParse({
	amount: 10,
	by: { method: "pix", key: " Jane@Example.COM " },
	tried: [],
});
if (!result.issues && result.value.by.method === "pix") {
	result.value.by.key; // "jane@example.com": narrowed by the key
}
```

Each variant is a blueprint, named by the value the key has for it. The blueprints do not declare the key: the field adds it, first, so a blueprint can be a variant of several fields and cannot disagree with its name. A blueprint that declares the key, and a field with no variant, throw `InvalidBlueprintVariant` when the field is declared.

A value is handled by the blueprint its key names, exactly as a nested blueprint handles it: its properties run their handlers (the email above is trimmed and lowercased), its issues have their own codes and paths (`required`, `undeclared_key`, `invalid_value` at `by.key`), sensitive properties are masked by `toJSON`, and the result is a copy the caller owns, as for any blueprint (not frozen; a record freezes what it keeps). A value whose key is missing or names no variant gets one issue at the key (`invalid_value`, `must be equal to one of the allowed values`), and a value that is not an object is `invalid_type`.

`optionalOf` and `listOf` take a variant field, it has a `~standard` of its own, [`toOpenAPI`](openapi.md) gives it as `oneOf` with a `discriminator`, and `describe()` and the [schema lock](schema-evolution.md) hold each variant (a change inside one is told at `by.card.<its key>`).

## A key that `null` clears

`undefined` and a key left out are the same to a blueprint, and `null` is refused. The input of a partial update needs a third answer, "clear it", and `clearableOf` makes the field that gives it:

```ts
import { blueprintOf, clearableOf } from "@afora/core";

const Changes = blueprintOf((ctx) => ({
	name: ctx.optional.text,
	bio: clearableOf(ctx.text),
}));

Changes.safeParse({}); // { value: {} }
Changes.safeParse({ bio: null }); // { value: { bio: null } }
Changes.safeParse({ name: null }); // { issues: [...] } at "name"
```

It takes a property, a list, a variant, a blueprint or a record, and what it gives is always optional. It belongs to inputs: a record or an entity that declares one, itself or through a blueprint, throws `InvalidRecordDeclaration`, since there a key with no value is absent. The standard [`update`](std-use-cases.md) uses it for its optional keys, and the [`change` step](use-cases.md#changing-several-keys) applies it with `clear: "null"`.

A variant can also be a record class, an entity included:

```ts
import { blueprintOf, recordOf, variantOf } from "@afora/core";

const Pix = blueprintOf((ctx) => ({ key: ctx.email }));

class Card extends recordOf(
	blueprintOf((ctx) => ({ holder: ctx.text, number: ctx.text })),
) {}

const Payment = blueprintOf((ctx) => ({
	by: variantOf("method", { card: Card, pix: Pix }),
}));

const result = Payment.safeParse({
	by: { method: "card", holder: "Jane", number: "4111" },
});
if (!result.issues && result.value.by instanceof Card) result.value.by.holder;
```

The value is then an instance of the class, built from the plain value without the key, or the instance that was given. An instance has no key: it is told apart by its class (`instanceof`), so a class can be one variant only. The key is in what is given as a plain value, in `toJSON` (`{ method: "card", ...the record's own JSON }`) and in what is stored. An entity is stored by reference, as `{ [key]: name, id }`, and read back as the entity through the [relations](repositories.md) of the repository, which needs one for each entity class among the variants, as for any entity field; the events of an entity a use case returns inside a variant are collected like any other.

In an `afora.json` the field is `{ "variant": { "key": "method", "of": { "card": "Card", "pix": "Pix" } } }`, generated and extracted by `@afora/codegen` like any other field: see [Variant fields](afora-json.md#variant-fields). Not yet: picking keys inside a variant with `sliceOf` (it can be picked whole), and upgrading the stored value of a variant with the schema evolution options of its own properties (`fill`, `renamedFrom`). A union can also be the schema of one property, when its variants need no properties of their own: see [Unions](properties.md#unions). That one is checked by one compiled function for the whole value, so a valid value takes about half the time it takes as a variant field, whose variants are walked key by key like any blueprint (1.2 µs against 2.1 µs for twelve events of four variants, where Zod 4 takes 2.5 µs); rejected values take the same.

`blueprintOf` is `blueprintBuilderOf(Std)`. To build blueprints from other properties, without `Std`, make a builder of your own:

```ts
import { blueprintBuilderOf, blueprintPluginOf, Text } from "@afora/core";

const Title = Text.with({ max: 120 });
const Body = Text;

const contentBlueprintOf = blueprintBuilderOf(
	blueprintPluginOf("content", { title: Title, body: Body }),
);
const Post = contentBlueprintOf((ctx) => ({
	title: ctx.title,
	body: ctx.body,
}));
```

### In a client

An interface that validates a form needs blueprints and parsing, not records, repositories or use cases. `@afora/core/client` exports `blueprintOf`, `listOf`, `optionalOf`, `variantOf`, `clearableOf`, `enumOf`, `propertyOf`, `exceptionOf`, `ExceptionLayers` and the Standard Schema and parse types, with `contractOf` and `recordJsonOf` to call a use case through its contract ([Contracts](use-cases.md#contracts)), and reaches none of the modules only a server runs:

```ts
import { blueprintOf, listOf } from "@afora/core/client";

const Tag = blueprintOf((ctx) => ({ label: ctx.string }));
const Signup = blueprintOf((ctx) => ({ email: ctx.email, tags: listOf(Tag) }));

Signup.safeParse({ email: "ADA@example.com", tags: [] }).issues; // undefined
```

They are the objects of `@afora/core`: a blueprint made from either entry is a field, a list item or a record of the other, so a project can declare its blueprints once and import them from the API and the interface. See [API tiers](api-tiers.md#the-tiers).

Blueprints, lists, variants and records are told apart by a brand, not by their shape: each carries the `Kind` symbol (exported by `@afora/core/adapters`, for code that walks fields), so a plain object with a `schema` key is never taken for a blueprint.

A plugin can also take factories, functions that make a field from their arguments, as `Std` does with `enumOf`: `blueprintPluginOf("content", { title: Title }, { enumOf })` gives `ctx.enumOf`. A factory replaces a field with the same name.
