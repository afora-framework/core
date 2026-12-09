// The runtime of the validators copies from TypeBox the messages of its
// `en_US` locale, the checks of each keyword and the formats the Std
// properties use, and from @afora/core `toSlug` and the errors of a
// discriminated union. Each copy is checked here against the original, so
// that an update of either that the other lacks fails.
import { describe, expect, test } from "bun:test";
import * as core from "@afora/core";
import { type TSchema, Type } from "typebox";
import Compile from "typebox/compile";
import { Format } from "typebox/format";
import { Locale } from "typebox/system";
import { errorsOfSchema, schemaOf } from "../../../../src/core/schema/schema";
import { toSlug as coreToSlug } from "../../../../src/std/properties/to-slug";
import { cleanSchema, unionOf } from "../../src/validators/plan";
import {
	check,
	errorsOf,
	explain,
	FORMATS,
	messageOf,
	type Schema,
	type SchemaError,
	toSlug,
} from "../../src/validators/runtime";
import { LEAVES, random } from "./corpus";

/** The schema of every property class `@afora/core` exports. */
function coreSchemas(): [string, TSchema][] {
	const found: [string, TSchema][] = [];
	for (const [name, value] of Object.entries(core)) {
		const type = (
			value as { type?: { schema?: { type?: { Type?: unknown } } } }
		)?.type;
		if (
			typeof value !== "function" ||
			typeof type?.schema?.type?.Type !== "function"
		) {
			continue;
		}
		found.push([name, (type.schema.type as { Type(): TSchema }).Type()]);
	}
	return found;
}

const money = (options: Record<string, unknown>) =>
	(
		core.moneyOf(options as never) as unknown as {
			type: { schema: { type: { Type(): TSchema } } };
		}
	).type.schema.type.Type();

/** Schemas made by hand, with every keyword the runtime checks, nested and combined. */
const HANDMADE: [string, TSchema][] = [
	["string bounds", Type.String({ minLength: 2, maxLength: 4 })],
	["pattern", Type.String({ pattern: "^\\p{Lu}" })],
	["unknown format", Type.String({ format: "binary" })],
	["binary unsafe", Type.Unsafe({ format: "binary" })],
	[
		"number bounds",
		Type.Number({ exclusiveMinimum: 0, exclusiveMaximum: 10, multipleOf: 0.1 }),
	],
	["integer bounds", Type.Integer({ minimum: -5, maximum: 5, multipleOf: 2 })],
	["type list", Type.Unsafe({ type: ["string", "null"], minLength: 1 })],
	["const object", Type.Unsafe({ const: { a: [1, 2] } })],
	["const string", Type.Literal("x")],
	["enum mixed", Type.Unsafe({ enum: ["a", 1, null, true, { b: 2 }, [1]] })],
	[
		"object",
		Type.Object(
			{
				name: Type.String({ minLength: 1 }),
				age: Type.Optional(Type.Integer({ minimum: 0 })),
				tags: Type.Array(Type.String({ maxLength: 3 }), {
					minItems: 1,
					maxItems: 2,
				}),
				"a/b~c": Type.Optional(Type.Boolean()),
			},
			{ additionalProperties: false },
		),
	],
	[
		"open object",
		Type.Object({ x: Type.Number() }, { additionalProperties: true }),
	],
	[
		"constructor key",
		Type.Object({
			constructor: Type.String(),
			toString: Type.Optional(Type.Number()),
		}),
	],
	[
		"union",
		Type.Union([
			Type.String({ format: "email" }),
			Type.Integer({ minimum: 1 }),
		]),
	],
	[
		"discriminated union",
		Type.Union([
			Type.Object({ kind: Type.Literal("a"), x: Type.Number() }),
			Type.Object({
				kind: Type.Literal("b"),
				y: Type.String({ minLength: 2 }),
			}),
		]),
	],
	[
		"all of",
		Type.Unsafe({
			type: "string",
			pattern: "^a",
			allOf: [{ pattern: "b$" }, { minLength: 3 }],
		}),
	],
	[
		"nested arrays",
		Type.Array(Type.Array(Type.Integer(), { maxItems: 2 }), { minItems: 1 }),
	],
	["any", Type.Unknown()],
	["money fixed", money({ currency: "BRL", nonNegative: true })],
	["money list", money({ currency: ["BRL", "USD"], min: -100, max: 100 })],
	["money any", money({})],
];

const SCHEMAS: [string, TSchema][] = [...coreSchemas(), ...HANDMADE];

/**
 * Objects with keys on their prototype: a compiled TypeBox check counts own
 * keys for an object closed to others whose keys are all required (money).
 */
const INHERITED: unknown[] = [
	Object.create({ amount: 1, currency: "BRL" }),
	Object.assign(Object.create({ amount: 1 }), { currency: "BRL" }),
	Object.assign(Object.create({ z: 1 }), { amount: 1, currency: "BRL" }),
	Object.assign(Object.create({ amount: 1 }), { currency: "BRL", z: 1 }),
	Object.assign(Object.create({ name: "x" }), { tags: [] }),
	Object.assign(Object.create({ kind: "a" }), { x: 1 }),
];

/** Values for the schemas: the leaves, and objects and lists made of them. */
function values(): unknown[] {
	const next = random(301);
	const pick = () => LEAVES[Math.floor(next() * LEAVES.length)];
	const made: unknown[] = [...LEAVES, ...INHERITED];
	for (let index = 0; index < 400; index++) {
		made.push(
			{
				name: pick(),
				age: pick(),
				tags: [pick(), pick(), pick()].slice(0, Math.floor(next() * 4)),
			},
			{
				kind: next() < 0.5 ? "a" : next() < 0.5 ? "b" : pick(),
				x: pick(),
				y: pick(),
			},
			{
				amount: pick(),
				currency: pick(),
				...(next() < 0.2 ? { more: pick() } : {}),
			},
			{ constructor: pick(), x: pick(), "a/b~c": pick() },
			[[pick(), pick()], [pick()]],
			[pick(), pick(), pick()],
		);
	}
	return made;
}

const VALUES = values();

const summary = (
	errors:
		| readonly SchemaError[]
		| readonly { keyword: string; instancePath: string; message: string }[],
) =>
	errors.map(({ keyword, instancePath, message }) => ({
		keyword,
		instancePath,
		message,
	}));

describe("the runtime checks as TypeBox does (#301)", () => {
	for (const [name, schema] of SCHEMAS) {
		const clean = (() => {
			try {
				return cleanSchema(schema, [], name);
			} catch {
				return undefined;
			}
		})();
		if (!clean) continue;
		test(`${name}: check and errors, keyword by keyword (#301)`, () => {
			const compiled = Compile(schema);
			for (const value of VALUES) {
				// A value TypeBox throws on (a bigint against a fraction) throws here too.
				const thrown = (run: () => unknown) => {
					try {
						run();
						return undefined;
					} catch (error) {
						return String(error);
					}
				};
				// Its compiled check may stop before the keyword that throws; its errors do not.
				const typeboxThrows =
					thrown(() => compiled.Check(value)) ??
					thrown(() => compiled.Errors(value));
				if (typeboxThrows !== undefined) {
					expect(thrown(() => explain(clean, value, "", []))).toBe(
						typeboxThrows,
					);
					continue;
				}
				const errors: SchemaError[] = [];
				// `check` answers as the compiled check, `explain` as `Errors`.
				const accepted = check(clean, value);
				expect({ value, accepted }).toEqual({
					value,
					accepted: compiled.Check(value),
				});
				// Errors are read only of a value the check rejects, as @afora/core reads them.
				if (accepted) continue;
				explain(clean, value, "", errors);
				expect({ value, errors: summary(errors) }).toEqual({
					value,
					errors: summary(compiled.Errors(value) as never),
				});
			}
		});
		test(`${name}: errors as @afora/core tells them (#301)`, () => {
			const Schema = schemaOf(name, schema);
			const instance = new Schema();
			const union = unionOf(clean as Schema);
			for (const value of VALUES) {
				if (typeof value === "bigint" || instance.match(value)) continue;
				expect({
					value,
					errors: summary(errorsOf(clean, union, value)),
				}).toEqual({
					value,
					errors: summary(errorsOfSchema(instance, value)),
				});
			}
		});
	}

	test("every Std property schema is one the runtime checks (#301)", () => {
		const unchecked = coreSchemas()
			.filter(([name]) => name !== "SchemaProperty")
			.flatMap(([name, schema]) => {
				try {
					cleanSchema(schema, [], name);
					return [];
				} catch (error) {
					return [`${name}: ${(error as Error).message}`];
				}
			});
		expect(unchecked).toEqual([]);
	});
});

describe("the runtime copies TypeBox's formats and messages (#301)", () => {
	const strings = [
		...VALUES.filter((value): value is string => typeof value === "string"),
		"a@b.co",
		'"quoted"@example.com',
		"user@[127.0.0.1]",
		"user@[IPv6:2001:db8::1]",
		"::ffff:192.168.0.1",
		"1:2:3:4:5:6:7:8",
		"1::2::3",
		"00:00:00Z",
		"23:59:60Z",
		"23:59:60+00:00",
		"12:00:00.123-03:00",
		"2020-12-12T20:20:40+00:00[!Europe/Paris][u-ca=iso8601]",
		"http://",
		"https://例え.jp",
	];
	for (const format of Object.keys(FORMATS)) {
		test(`the format "${format}" accepts what TypeBox's accepts (#301)`, () => {
			const typebox = Format.Get(format) as (value: string) => boolean;
			expect(typeof typebox).toBe("function");
			for (const value of strings) {
				expect({ value, ok: FORMATS[format]?.(value) }).toEqual({
					value,
					ok: typebox(value),
				});
			}
		});
	}

	test("each message is the one of TypeBox's en_US locale (#301)", () => {
		const locale = Locale.Get() as (error: unknown) => string;
		const cases: [string, Record<string, unknown>][] = [
			["additionalProperties", { additionalProperties: ["a"] }],
			["anyOf", {}],
			["boolean", {}],
			["const", { allowedValue: 1 }],
			["enum", { allowedValues: [1, 2] }],
			["exclusiveMaximum", { comparison: "<", limit: 3 }],
			["exclusiveMinimum", { comparison: ">", limit: 3 }],
			["format", { format: "email" }],
			["maxItems", { limit: 3 }],
			["maxLength", { limit: 3 }],
			["maximum", { comparison: "<=", limit: 3 }],
			["minItems", { limit: 3 }],
			["minLength", { limit: 3 }],
			["minimum", { comparison: ">=", limit: 3 }],
			["multipleOf", { multipleOf: 0.5 }],
			["pattern", { pattern: "^a$" }],
			["required", { requiredProperties: ["a", "b"] }],
			["type", { type: "string" }],
			["type", { type: ["string", "null"] }],
		];
		for (const [keyword, params] of cases) {
			expect(messageOf(keyword, params)).toBe(
				locale({ keyword, params, schemaPath: "#", instancePath: "" }),
			);
		}
	});

	test("toSlug makes the slug @afora/core makes (#301)", () => {
		const text = readSlugCharacters();
		const inputs = [
			...VALUES.filter((value): value is string => typeof value === "string"),
			text,
			...[...text].map((char) => `a ${char} b`),
		];
		for (const input of inputs) {
			expect({ input, slug: toSlug(input) }).toEqual({
				input,
				slug: coreToSlug(input),
			});
		}
	});
});

/** Every character the character map of `toSlug` in @afora/core replaces. */
function readSlugCharacters(): string {
	const source = require("node:fs").readFileSync(
		require.resolve("../../../../src/std/properties/to-slug.ts"),
		"utf8",
	) as string;
	const map = source.slice(
		source.indexOf("const REPLACEMENTS"),
		source.indexOf("};", source.indexOf("const REPLACEMENTS")),
	);
	return [...map.matchAll(/"((?:[^"\\]|\\.)*)",?$/gm)]
		.map(([, chars]) => chars as string)
		.join("");
}
