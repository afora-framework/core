import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	clearableOf,
	InvalidRecordDeclaration,
	recordOf,
} from "../../index";
import type { BlueprintField } from "./types/blueprint.interface";

/** `field.with(options)`, which the types do not offer for a clearable field. */
const narrowed = (field: unknown, options: object): BlueprintField =>
	(field as { with(options: object): BlueprintField }).with(options);

describe("SEC-98: the options given to a clearable property apply", () => {
	const Changes = blueprintOf((ctx) => ({
		bio: narrowed(clearableOf(ctx.text), { max: 5 }),
		age: narrowed(narrowed(clearableOf(ctx.integer), { min: 18 }), { max: 99 }),
		hook: narrowed(clearableOf(ctx.url), { hosts: "public" }),
	}));

	test("a value they reject is an issue, one they accept is given", () => {
		const { issues } = Changes.safeParse({
			bio: "far too long",
			age: 100,
			hook: "http://localhost/",
		} as never);
		expect(issues?.map(({ path }) => path)).toEqual([
			["bio"],
			["age"],
			["hook"],
		]);
		expect(Changes.safeParse({ age: 3 } as never).issues).toHaveLength(1);
		const valid = { bio: "short", age: 20, hook: "https://example.com/a" };
		expect(Changes.safeParse(valid as never)).toEqual({ value: valid });
	});

	test("the field stays clearable, and a record still refuses it", () => {
		const cleared = { bio: null, age: null, hook: null };
		expect(Changes.safeParse(cleared as never)).toEqual({ value: cleared });
		expect(Changes.safeParse({})).toEqual({ value: {} });
		expect(() => recordOf(Changes)).toThrow(InvalidRecordDeclaration);
	});
});
