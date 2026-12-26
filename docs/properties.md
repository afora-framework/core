# Properties

A property is a class that validates and normalizes one value, through `preHandle -> validation -> afterHandle`; the current step is exposed on `property.definition[State]`.

```ts
import { Type } from "typebox";
import { propertyOf } from "@afora/core";

const Name = propertyOf({
	name: "name",
	schema: Type.String({ minLength: 3 }),
	preHandle: (value) => value.trim(),
	default: "Jane", // used by Name.demo()
});

new Name("  Alice ").value; // "Alice"
new Name("a"); // throws: Invalid value for property "name": ...
Name.demo().value; // "Jane"
```

`propertyOf` returns a class whose instances are `DeclaredProperty<Schema, Value>`; extend it to add behavior, as `Id` does with `generate()`. `undefined` given to a property that is not optional throws `PropertyRequired`, and a value its rules reject throws `InvalidPropertyValue`, both with the property name as `source`. The `Demo` symbol (from `@afora/core/adapters`), given to the constructor in place of a value, builds the instance from the `default`, as `demo()` does: `new Name(Demo).value` is `"Jane"`.

A handler rejects a value by throwing. An `Exception` it throws goes up as it is. Any other error becomes an `InvalidPropertyValue` with the error as its `cause`, and the issue `safeParse` (or `~standard.validate`) gives has the error's message as it is, since its `path` already names the property; this is how a property gives its own message:

```ts
import { Type } from "typebox";
import { propertyOf } from "@afora/core";

const PostSlug = propertyOf({
	name: "slug",
	schema: Type.String(),
	afterHandle: (value) => {
		if (!/^[a-z0-9-]+$/.test(value)) {
			throw new Error("Use lowercase letters, numbers and hyphens.");
		}
		return value;
	},
});

PostSlug.safeParse("Not A Slug"); // { issues: [...] }
// issues: [{ code: "invalid_value", path: [], message: "Use lowercase letters, numbers and hyphens.", ... }]
new PostSlug("Not A Slug"); // throws: Invalid value for property "slug": Use lowercase letters, numbers and hyphens.
```

In a blueprint the issue is at the key (`path: ["slug"]`), and a problem+json response lists it with that message. The exception the constructor throws, which logs and traces show, keeps the property name in its message.

A handler only gets a value of the types of the schema: before `preHandle` runs, the value is checked against the schema without its constraints (`minLength`, `format`...), and one of another type is rejected there. A property with no `preHandle` has no such step, its value goes straight to validation.

Pass `optional: true` to accept `undefined`, `sensitive: true` to have records mask it (as `Password` does) and `unique: true` to have records list its key in `options.unique` (as `Slug` does). To store a value encrypted, list its key in the [`encrypted`](entities.md#encrypted-keys) of the entity: it is an option of the entity, not of the property, since the value is bound to both. `Std` ships `Id`, `Slug`, `Email`, `Phone`, `Url`, `Ip`, `Password`, strings, numbers, booleans, date properties and [JSON](#json); [Std properties](std-properties.md) lists each one with what it validates and transforms.

A property whose callers give another form of its value than the one it stores says so with a static under the `PropertyInput` symbol: `{ accepts, convert }`, the property that validates what a caller gives (of the same value type) and the function that turns it into what is stored. `Password` declares `{ accepts: PlainPassword, convert }`, a plain password checked by the password rules and hashed, so what derives inputs from an entity, as the [standard use cases](std-use-cases.md) do, takes a plain password for a `Password` key and stores its hash. `propertyInputOf(field)` reads it (`undefined` for a property that takes its value as it stores it); a class extending or refining the property keeps it. `PlainPassword` is exported; it is not in the `Std` context.

`Property.with(options)` gives a subclass narrowed and documented by `options`. In a blueprint, every property of the context can be called for the same thing, as `ctx.number({ min: 1 })`; used as it is, `ctx.number` is still the class:

```ts
import { blueprintOf, Integer } from "@afora/core";

const Age = Integer.with({ min: 0, max: 150, description: "In years" });

const Product = blueprintOf((ctx) => ({
	name: ctx.text({ max: 80, description: "Shown in the catalog" }),
	price: ctx.number({ min: 1, examples: [1990] }),
	sku: ctx.string({ pattern: /^[A-Z]{3}-\d{4}$/, examples: ["MUG-0001"] }),
	stock: ctx.optional.integer({ min: 0 }),
	status: ctx.enumOf(["draft", "published"]).with({ deprecated: true }),
}));

Product.schema.toString(); // JSON Schema, with each description, example and bound
```

Every property takes `title`, `description`, `examples`, `deprecated`, `readOnly` and `writeOnly`, which go to its JSON Schema as they are (for OpenAPI and other docs) and change nothing in validation, and `default`, its demo value, which is not written to the schema; without `default`, the demo is the first of `examples` the property accepts, or else the one it had. When the new constraints reject that one, it becomes the closest value within them: a number inside the bounds and `multipleOf`, a text padded or cut to the length. A `default` is kept as given, and when no value can be found (a `pattern`, for one), `demo()` throws `InvalidPropertyValue` and asks for a `default`. Strings also take `min` and `max` (`minLength`/`maxLength`) and `pattern` (a string or a `RegExp`, whose flags are not kept); numbers and integers take `min`, `max`, `exclusiveMin`, `exclusiveMax` and `multipleOf`. Constraints only narrow a property: `ctx.text({ min: 0 })` keeps the `minLength: 1` of `Text`, and a pattern given to `Phone` is checked along with its own, under `allOf`. Handlers, flags (`sensitive`, `unique`) and statics are kept, so `ctx.id({ description })` still has `generate()` and `ctx.slug({ max: 40 })` is still unique. Factories such as `ctx.enumOf` return a class, so use `.with` on what they return.

`enumOf` declares a property that holds one of a list of strings or numbers; its demo is the first value unless `default` is given. In a blueprint it is `ctx.enumOf`:

```ts
import { blueprintOf, enumOf } from "@afora/core";

const Status = enumOf(["draft", "published"], { name: "status" });

new Status("draft").value; // "draft", typed "draft" | "published"
// @ts-expect-error: "archived" is not one of the values
new Status("archived"); // throws: Invalid value for property "status": ...

const Post = blueprintOf((ctx) => ({
	status: ctx.enumOf(["draft", "published"]),
	tags: ctx.listOf(ctx.enumOf(["news", "tech"]), { minItems: 1 }),
	level: ctx.optionalOf(ctx.enumOf([1, 2, 3])), // or ctx.enumOf([1, 2, 3], { optional: true })
}));
```

The `default` given to `enumOf` is also a value for the entity: the standard [`create` and `register`](std-use-cases.md#the-use-cases) take such a key as optional, and the entity gets the default when the input leaves it out. Only a key of the entity itself is filled, not an enum inside a nested blueprint or a list, and nothing else fills it: the constructor of an entity or a record, `update` and the input of a use case written by hand ask for the key as before. The `default` of any other property, and the one given to `.with()`, an enum's included, is only its demo value.

## Unions

A property can hold one of several shapes: give it a union as its schema. When the shapes are objects with properties of their own (to trim, to mask, to report by key), use a [variant field](blueprints.md#one-of-several-blueprints) instead, whose variants are blueprints.

```ts
import { blueprintOf, listOf, propertyOf } from "@afora/core";
import { Type } from "typebox";

const Event = propertyOf({
	name: "event",
	schema: Type.Union([
		Type.Object({
			type: Type.Literal("click"),
			x: Type.Integer({ minimum: 0 }),
		}),
		Type.Object({
			type: Type.Literal("view"),
			url: Type.String({ minLength: 1 }),
		}),
	]),
});

const Feed = blueprintOf(() => ({ events: listOf(Event) }));
Feed.safeParse({ events: [{ type: "click", x: -1 }, { type: "scroll" }] })
	.issues;
// [{ path: ["events", 0, "x"], message: "must be >= 0", ... },
//  { path: ["events", 1, "type"], message: "must be equal to one of the allowed values", ... }]
```

When every variant is an object that requires one same key with a literal, a different one in each (`type` above), the union is discriminated, and a rejected object is told by the variant its key names, and by that one alone: the issues of `{ type: "click", x: -1 }` are those of a click. An object whose key names no variant, or has none, gets one issue, at the key. Any other union (variants that are not objects, no such key, two variants with the same literal) and any value that is not an object are told as TypeBox tells them, with the errors of every variant.

## JSON

`ctx.json` (`JsonProperty`) holds any JSON value: `null`, a boolean, a finite number, a string, or a list or plain object of them, at any depth, typed `JsonValue`. It rejects what `JSON.stringify` would lose or change: `undefined` (in a list or an object too), functions, `NaN` and `Infinity`, class instances such as `Date`, and cycles, with `InvalidPropertyValue` and the path of the value (`/a/1: is not JSON (undefined)`). A value nested more than 1000 deep is rejected too (`is nested too deeply`), so that a small body such as `[[[[...]]]]` cannot keep the parse busy; `jsonOf` and `checkJsonSchema` apply the same limit before the schema walks the value. A record keeps a frozen copy of a JSON value, so changing the object passed in does not change the record.

`jsonOf({ schema, name?, optional?, default? })` holds JSON that a JSON Schema (draft 2020-12) known at declaration accepts, written as JSON or with TypeBox; its value is typed by the schema, as TypeBox's `Static` reads it. Its issues are at the path of the data that breaks the schema, and the schema is described with the property (`describe()`, OpenAPI). A schema that is not a JSON Schema throws `InvalidJsonSchema`. In a blueprint it is `ctx.jsonOf`:

```ts
import { blueprintOf } from "@afora/core";

const Page = blueprintOf((ctx) => ({
	data: ctx.json, // any JSON
	seo: ctx.jsonOf({
		schema: {
			type: "object",
			properties: { title: { type: "string", maxLength: 60 } },
			required: ["title"],
		},
	}), // typed { title: string }
}));
```

For a schema known only at runtime, such as the schema of a content type stored in a database, `checkJsonSchema(schema, value, { source })` gives `value`, typed by the schema, when the schema accepts it, and throws `InvalidJsonData` otherwise, whose `details.issues` are afora issues (`code`, `path`, `message`, `source`), so `statusOf` gives 400. `jsonSchemaIssues(schema, value, { source })` gives those issues without throwing (empty when there is none). Both reject what is not JSON before the schema sees it, throw `InvalidJsonSchema` for a schema that is not one, and throw it too, and nothing else, for a schema whose checking cost is not bounded, by the rules of a [schema held as a value](std-properties.md#json-and-schemas): nested more than 128 levels deep, a `$ref` that is not a pointer into the schema or that makes a cycle (so a recursive schema, `Type.Cyclic` included, is refused here: give it to `jsonOf`, declared in code), more than 20000 schemas once each `$ref` is expanded, or an unsafe `pattern`. They check with TypeBox's `Value`, which walks the schema and compiles nothing, so they run where `new Function` cannot (Workers). The [standard use cases](std-use-cases.md#before-and-after) call it from `before`.

```ts
import { checkJsonSchema } from "@afora/core";

const schema = {
	type: "object",
	properties: { body: { type: "string", minLength: 1 } },
	required: ["body"],
	additionalProperties: false,
};
checkJsonSchema(schema, { body: "Hi" }, { source: "post" }); // { body: "Hi" }
checkJsonSchema(schema, { extra: 1 }, { source: "post" });
// throws InvalidJsonData: Invalid JSON data for "post": /body: is required; /extra: is not declared
```

A required key that is missing is `required`, a key `additionalProperties: false` does not allow is `undeclared_key`, a value of the wrong type `invalid_type`, and any other keyword `invalid_value`.
