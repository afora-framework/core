import { expect, expectTypeOf, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { Std } from "../../std/blueprint-plugin";
import type { ParseResult } from "../parse/types/parse.interface";
import { recordOf } from "../record/record";
import { blueprintPluginOf } from "./blueprint-plugin";
import { UndeclaredBlueprintProperty } from "./exceptions";
import { isBlueprint } from "./is-blueprint";
import { isBlueprintList, listOf } from "./list";
import { optionalOf } from "./optional";
import type { AnyParsable, BlueprintValue } from "./types/blueprint.interface";
import { variantOf } from "./variant";

const Address = blueprintOf((ctx) => ({
	street: ctx.string,
	number: ctx.integer,
}));
const address = { street: "Main St", number: 10 };

test("a list of blueprints is an array of nested objects", () => {
	const User = blueprintOf((ctx) => ({
		name: ctx.string,
		addresses: listOf(Address),
	}));

	expect(User.schema.match({ name: "Jane", addresses: [] })).toBe(true);
	expect(User.schema.match({ name: "Jane", addresses: [address] })).toBe(true);
	expect(
		User.schema.match({ name: "Jane", addresses: [{ street: "Main St" }] }),
	).toBe(false);
	expect(User.schema.match({ name: "Jane", addresses: address })).toBe(false);
	expect(User.schema.match({ name: "Jane" })).toBe(false);
	expect(
		User.schema.errors({ name: "Jane", addresses: [address, {}] }).join(),
	).toContain("/addresses/1");

	expectTypeOf<BlueprintValue<typeof User.properties>>().toEqualTypeOf<{
		name: string;
		addresses: { street: string; number: number }[];
	}>();
});

test("a list of properties validates each item", () => {
	const Post = blueprintOf((ctx) => ({
		tags: listOf(ctx.string),
		ids: listOf(ctx.id),
	}));

	expect(Post.schema.match({ tags: ["a", "b"], ids: [] })).toBe(true);
	expect(Post.schema.match({ tags: [1], ids: [] })).toBe(false);
	expect(Post.schema.match({ tags: [], ids: ["not-an-id"] })).toBe(false);

	expectTypeOf<BlueprintValue<typeof Post.properties>>().toEqualTypeOf<{
		tags: string[];
		ids: string[];
	}>();
});

test("minItems and maxItems limit the list", () => {
	const Post = blueprintOf((ctx) => ({
		tags: listOf(ctx.string, { minItems: 1, maxItems: 2 }),
	}));

	expect(Post.schema.match({ tags: [] })).toBe(false);
	expect(Post.schema.match({ tags: ["a"] })).toBe(true);
	expect(Post.schema.match({ tags: ["a", "b", "c"] })).toBe(false);
});

test("optionalOf makes a list an optional key, also through ctx.optional", () => {
	const Base = blueprintOf((ctx) => ({ tags: listOf(ctx.string) }));
	const Post = blueprintOf([Base], (ctx) => ({
		tags: ctx.optional.tags,
		addresses: optionalOf(listOf(Address)),
	}));

	expect(Post.properties.tags).toBe(optionalOf(Base.properties.tags));
	expect(Post.properties.tags.optional).toBe(true);
	expect(Post.schema.match({})).toBe(true);
	expect(Post.schema.match({ tags: ["a"], addresses: [address] })).toBe(true);
	expect(Post.schema.match({ tags: [1] })).toBe(false);

	expectTypeOf<BlueprintValue<typeof Post.properties>>().toEqualTypeOf<{
		tags?: string[];
		addresses?: { street: string; number: number }[];
	}>();
});

test("lists nest, and hold joined blueprints", () => {
	const Located = Address.join(blueprintOf((ctx) => ({ zip: ctx.string })));
	const Grid = blueprintOf(() => ({
		grid: listOf(listOf(Located)),
	}));
	const located = { ...address, zip: "01310-100" };

	expect(Grid.schema.match({ grid: [[located], []] })).toBe(true);
	expect(Grid.schema.match({ grid: [[address]] })).toBe(false);
	expectTypeOf<BlueprintValue<typeof Grid.properties>>().toEqualTypeOf<{
		grid: { street: string; number: number; zip: string }[][];
	}>();
});

test("a list of something that is not a field is rejected", () => {
	expect(() =>
		blueprintOf(() => ({ items: listOf(undefined as never) })),
	).toThrow(UndeclaredBlueprintProperty);
});

test("ctx.list mirrors every field as a list, and ctx.list.optional as an optional one", () => {
	const Base = blueprintOf(() => ({ address: Address }));
	const Post = blueprintOf([Base], (ctx) => ({
		tags: ctx.list.string,
		addresses: ctx.list.address,
		ids: ctx.list.optional.id,
	}));

	expect(Post.properties.tags.item).toBe(Std.properties.string);
	expect(Post.properties.addresses.item).toBe(Address);
	expect(Post.properties.ids.optional).toBe(true);
	expect(Post.schema.match({ tags: ["a"], addresses: [address] })).toBe(true);
	expect(Post.schema.match({ tags: [1], addresses: [] })).toBe(false);

	blueprintOf((ctx) => {
		expect(Object.keys(ctx.list)).toEqual([
			...Object.keys(Std.properties),
			"optional",
		]);
		expect(Object.keys(ctx.list.optional)).toEqual(Object.keys(Std.properties));
		expect(ctx.list.optional.string).toBe(optionalOf(ctx.list.string));
		expect(ctx.list).not.toHaveProperty("list");
		expect(ctx.list.optional).not.toHaveProperty("optional");
		expect(ctx.list.optional).not.toHaveProperty("list");
		return {};
	});

	expectTypeOf<BlueprintValue<typeof Post.properties>>().toEqualTypeOf<{
		tags: string[];
		addresses: { street: string; number: number }[];
		ids?: string[];
	}>();
	() => {
		blueprintOf((ctx) => ({
			// @ts-expect-error there is no list of lists in ctx.list
			grid: ctx.list.list,
			// @ts-expect-error nor optional or list in ctx.list.optional
			a: ctx.list.optional.optional,
			// @ts-expect-error see above
			b: ctx.list.optional.list,
		}));
	};
});

test("ctx.optional, ctx.list and ctx.list.optional make a field when it is read, once, and stay frozen", () => {
	blueprintOf((ctx) => {
		for (const mirror of [ctx.optional, ctx.list, ctx.list.optional]) {
			expect(Object.isFrozen(mirror)).toBe(true);
			const descriptor = Object.getOwnPropertyDescriptor(mirror, "string");
			expect(descriptor?.enumerable).toBe(true);
			expect(typeof descriptor?.get).toBe("function");
		}
		expect(Object.keys(ctx.optional)).toEqual(Object.keys(Std.properties));
		expect(ctx.optional.string).toBe(ctx.optional.string);
		expect(ctx.list.string).toBe(ctx.list.string);
		expect(ctx.list.optional.email).toBe(ctx.list.optional.email);
		expect(ctx.list.optional.email).toBe(optionalOf(ctx.list.email));
		expect(() => {
			(ctx.list as Record<string, unknown>).string = 1;
		}).toThrow(TypeError);
		const spread: Record<string, unknown> = { ...ctx.list.optional };
		expect(Object.keys(spread)).toEqual(Object.keys(Std.properties));
		expect(spread.email).toBe(ctx.list.optional.email);
		return {};
	});
});

test('"list" cannot be a plugin property', () => {
	const Broken = blueprintPluginOf("broken", { list: Std.properties.string });

	expect(() => blueprintOf([Broken], () => ({}))).toThrow('"list" is reserved');
});

test("lists and blueprints are told apart by their brand, not their shape", () => {
	const lookalike = { item: Std.properties.string, optional: false };
	const fake = { schema: Address.schema, properties: Address.properties };

	expect(isBlueprintList(listOf(Std.properties.string))).toBe(true);
	expect(isBlueprintList(optionalOf(listOf(Std.properties.string)))).toBe(true);
	expect(isBlueprintList(lookalike)).toBe(false);
	expect(isBlueprint(Address)).toBe(true);
	expect(isBlueprint(optionalOf(Address))).toBe(true);
	expect(isBlueprint(fake)).toBe(false);
	expect(isBlueprint(listOf(Address))).toBe(false);
	expect(() => blueprintOf(() => ({ tags: lookalike as never }))).toThrow(
		UndeclaredBlueprintProperty,
	);
});

const Item = blueprintOf((ctx) => ({ id: ctx.string }));

test("a list parses with safeParse as with ~standard.validate, paths from the index", async () => {
	const Items = listOf(Item);

	expect(Items.safeParse([{ id: "a" }])).toEqual({ value: [{ id: "a" }] });
	const result = Items.safeParse([{ id: "a" }, { id: 1 }]);
	expect(result.issues?.[0]?.path).toEqual([1, "id"]);
	expect(result as unknown).toEqual(
		await Items["~standard"].validate([{ id: "a" }, { id: 1 }]),
	);
	expect(Items.safeParse("x").issues).toBeDefined();
	expectTypeOf(Items.safeParse([])).toEqualTypeOf<
		ParseResult<{ id: string }[]>
	>();
});

test("an optional list gets its own safeParse, which accepts undefined", () => {
	const Items = listOf(Item);
	const Optional = optionalOf(Items);

	expect(Optional.safeParse(undefined)).toEqual({ value: undefined });
	expect(Items.safeParse(undefined).issues).toBeDefined();
	expect(Optional.safeParse([{ id: "a" }])).toEqual({ value: [{ id: "a" }] });
	expect(Object.keys(Items)).not.toContain("safeParse");
});

test("a variant and its optional form parse with safeParse", () => {
	const Shape = variantOf("kind", {
		a: blueprintOf((ctx) => ({ n: ctx.integer })),
	});
	const Optional = optionalOf(Shape);

	expect(Shape.safeParse({ kind: "a", n: 1 })).toEqual({
		value: { kind: "a", n: 1 },
	});
	expect(Shape.safeParse({ kind: "a", n: "x" }).issues).toBeDefined();
	expect(Shape.safeParse(undefined).issues).toBeDefined();
	expect(Optional.safeParse(undefined)).toEqual({ value: undefined });
});

test("a list, a variant and a blueprint are all AnyParsable", () => {
	const all: AnyParsable[] = [
		Item,
		listOf(Item),
		optionalOf(listOf(Item)),
		variantOf("kind", { a: Item }),
	];
	expect(all).toHaveLength(4);
});

test("an AnyParsable holds a record class too, and parses through it (#188)", () => {
	class Point extends recordOf(
		blueprintOf((ctx) => ({ x: ctx.integer, y: ctx.integer })),
	) {}
	const all: AnyParsable[] = [Item, listOf(Item), Point];
	expect(all).toHaveLength(3);
	const parsable: AnyParsable = Point;
	const valid = parsable.safeParse({ x: 1, y: 2 });
	expect("issues" in valid).toBe(false);
	expect("value" in valid && valid.value).toBeInstanceOf(Point);
	const invalid = parsable.safeParse({ x: 1, y: "b" });
	expect("issues" in invalid && invalid.issues?.[0]?.path).toEqual(["y"]);
});
