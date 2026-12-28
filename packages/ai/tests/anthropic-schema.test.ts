/** What structured outputs and strict tools take, from the JSON Schema of afora. */
import { describe, expect, test } from "bun:test";
import { blueprintOf, Std, toOpenAPI } from "@afora/core";
import {
	complexityOf,
	generationOf,
	reduceSchema,
} from "../src/anthropic/schema";

const object = (properties: object, required = Object.keys(properties)) => ({
	type: "object",
	properties,
	required,
	additionalProperties: false,
});

/** The reduced schema of a field `f`. */
const fieldOf = (f: object) =>
	(reduceSchema(object({ f })).schema as { properties: { f: unknown } })
		.properties.f;

const removed: [string, object, object, string][] = [
	["minimum", { type: "number", minimum: 1 }, { type: "number" }, "at least 1"],
	["maximum", { type: "number", maximum: 9 }, { type: "number" }, "at most 9"],
	[
		"exclusiveMinimum",
		{ type: "number", exclusiveMinimum: 0 },
		{ type: "number" },
		"greater than 0",
	],
	[
		"exclusiveMaximum",
		{ type: "number", exclusiveMaximum: 5 },
		{ type: "number" },
		"less than 5",
	],
	[
		"multipleOf",
		{ type: "integer", multipleOf: 3 },
		{ type: "integer" },
		"multiple of 3",
	],
	[
		"minLength",
		{ type: "string", minLength: 2 },
		{ type: "string" },
		"at least 2 characters",
	],
	[
		"maxLength",
		{ type: "string", maxLength: 4 },
		{ type: "string" },
		"at most 4 characters",
	],
	[
		"minItems above 1",
		{ type: "array", items: { type: "string" }, minItems: 2 },
		{ type: "array", items: { type: "string" } },
		"at least 2 items",
	],
	[
		"maxItems",
		{ type: "array", items: { type: "string" }, maxItems: 3 },
		{ type: "array", items: { type: "string" } },
		"at most 3 items",
	],
	[
		"uniqueItems",
		{ type: "array", items: { type: "string" }, uniqueItems: true },
		{ type: "array", items: { type: "string" } },
		"no two items equal",
	],
	[
		"format outside the list",
		{ type: "string", format: "url" },
		{ type: "string" },
		"format url",
	],
	[
		"pattern with lookahead",
		{ type: "string", pattern: "^(?!a).*$" },
		{ type: "string" },
		"matching the pattern ^(?!a).*$",
	],
	[
		"pattern with lookbehind",
		{ type: "string", pattern: "(?<=a)b" },
		{ type: "string" },
		"matching the pattern",
	],
	[
		"pattern with a backreference",
		{ type: "string", pattern: "(a)\\1" },
		{ type: "string" },
		"matching the pattern",
	],
	[
		"pattern with a word boundary",
		{ type: "string", pattern: "\\bcat\\b" },
		{ type: "string" },
		"matching the pattern",
	],
	[
		"not",
		{ type: "string", not: { const: "a" } },
		{ type: "string" },
		'not {"const":"a"}',
	],
];

const kept: [string, object][] = [
	["enum", { enum: ["a", "b"] }],
	["const", { const: "a" }],
	["default", { type: "string", default: "a" }],
	["title", { type: "string", title: "Name" }],
	["minItems of 1", { type: "array", items: { type: "string" }, minItems: 1 }],
	["a documented format", { type: "string", format: "date-time" }],
	["a supported pattern", { type: "string", pattern: "^\\\\b[a-z]{8}\\$$" }],
	["a null type", { type: ["string", "null"] }],
	["anyOf", { anyOf: [{ type: "string" }, { type: "null" }] }],
];

describe("reduceSchema", () => {
	for (const [name, given, expected, told] of removed) {
		test(`removes ${name} and tells it in the description (#492)`, () => {
			const { description, ...rest } = fieldOf(given) as {
				description: string;
			};
			expect(rest).toEqual(expected);
			expect(description).toContain(told);
		});
	}

	for (const [name, given] of kept) {
		test(`keeps ${name} (#492)`, () => {
			expect(fieldOf(given)).toEqual(given);
		});
	}

	test("drops what is not JSON Schema, without telling it (#492)", () => {
		const given = {
			type: "string",
			writeOnly: true,
			"x-order": 1,
			example: "a",
		};
		expect(fieldOf(given)).toEqual({ type: "string" });
		expect(
			fieldOf({
				oneOf: [object({ k: { const: "a" } }), object({ k: { const: "b" } })],
				discriminator: { propertyName: "k" },
			}),
		).toEqual({
			anyOf: [object({ k: { const: "a" } }), object({ k: { const: "b" } })],
		});
	});

	test("turns nullable into a type with null (#492)", () => {
		expect(fieldOf({ type: "string", nullable: true })).toEqual({
			type: ["string", "null"],
		});
		expect(fieldOf({ enum: ["a"], nullable: true })).toEqual({
			anyOf: [{ enum: ["a"] }, { type: "null" }],
		});
	});

	test("keeps the description there was (#492)", () => {
		expect(fieldOf({ type: "number", description: "Age", minimum: 1 })).toEqual(
			{
				type: "number",
				description: "Age. Must be at least 1.",
			},
		);
	});

	test("says where each keyword was removed (#492)", () => {
		expect(
			reduceSchema(
				object({ a: { type: "array", items: { type: "number", minimum: 0 } } }),
			).removed,
		).toEqual([{ field: "a[]", keyword: "minimum" }]);
	});

	test("closes every object (#492)", () => {
		expect(
			fieldOf({ type: "object", properties: { a: { type: "string" } } }),
		).toEqual({
			type: "object",
			properties: { a: { type: "string" } },
			additionalProperties: false,
		});
	});

	test("inlines the references of the schema (#492)", () => {
		const { schema } = reduceSchema({
			...object({ a: { $ref: "#/$defs/Name" }, b: { $ref: "#/$defs/Name" } }),
			$defs: { Name: { type: "string" } },
		});
		expect(schema).toEqual(
			object({ a: { type: "string" }, b: { type: "string" } }),
		);
	});

	const refused: [string, object, string][] = [
		[
			"a recursive schema",
			{
				...object({ tree: { $ref: "#/$defs/Node" } }),
				$defs: { Node: object({ child: { $ref: "#/$defs/Node" } }) },
			},
			"tree.child",
		],
		["a reference to the root", object({ self: { $ref: "#" } }), "self"],
		[
			"an external reference",
			object({ far: { $ref: "https://example.com/s" } }),
			"far",
		],
		[
			"a map",
			object({
				tags: { type: "object", additionalProperties: { type: "string" } },
			}),
			"tags",
		],
		[
			"a map of patterns",
			object({ tags: { type: "object", patternProperties: { "^a": {} } } }),
			"tags",
		],
		["any value", object({ data: {} }), "data"],
		["an open object", object({ data: { type: "object" } }), "data"],
		["a list of anything", object({ rows: { type: "array" } }), "rows[]"],
		[
			"a tuple",
			object({ pair: { type: "array", prefixItems: [{ type: "string" }] } }),
			"pair",
		],
		[
			"allOf of two",
			object({ both: { allOf: [{ type: "string" }, { type: "number" }] } }),
			"both",
		],
	];
	for (const [name, schema, field] of refused) {
		test(`refuses ${name}, naming the field (#492)`, () => {
			expect(() => reduceSchema(schema)).toThrow(
				expect.objectContaining({
					name: "InvalidModelSchema",
					message: expect.stringContaining(`"${field}"`),
				}),
			);
		});
	}

	const unreducible = ["json", "schema"];
	for (const name of Object.keys(Std.properties)) {
		test(`the std property ${name} ${unreducible.includes(name) ? "is refused with its name" : "reduces"} (#492)`, () => {
			const blueprint = blueprintOf((ctx) => ({
				[`my_${name}`]: (ctx as unknown as Record<string, never>)[
					name
				] as never,
			}));
			const reduce = () =>
				reduceSchema(toOpenAPI(blueprint, { input: true }) as object);
			if (unreducible.includes(name)) {
				expect(reduce).toThrow(
					expect.objectContaining({
						message: expect.stringContaining(`"my_${name}"`),
					}),
				);
				return;
			}
			const text = JSON.stringify(reduce().schema);
			for (const keyword of [
				"oneOf",
				"maxLength",
				"minLength",
				"writeOnly",
				"(?!",
			]) {
				expect(text.replace(/"description":"(\\.|[^"])*"/g, "")).not.toContain(
					`"${keyword}`,
				);
			}
		});
	}
});

describe("what counts against the limits", () => {
	test("optional parameters and unions, by field (#492)", () => {
		const { schema } = reduceSchema(
			object(
				{
					a: { type: "string" },
					b: { type: ["string", "null"] },
					c: object({ d: { anyOf: [{ type: "string" }] } }, []),
				},
				["b", "c"],
			),
		);
		expect(complexityOf(schema)).toEqual({
			optional: ["a", "c.d"],
			unions: ["b", "c.d"],
		});
	});
});

describe("generationOf", () => {
	const rows: [string, number | undefined][] = [
		["claude-opus-5-6", 5.6],
		["claude-opus-5-5", 5.5],
		["claude-haiku-5-5", 5.5],
		["claude-sonnet-5", 5],
		["claude-fable-5-2", 5.2],
		["claude-haiku-4-5-20251001", 4.5],
		["claude-opus-4-20250514", 4],
		["claude-3-5-sonnet-20241022", 3.5],
		["claude-mythos-preview", 5],
		["anthropic.claude-opus-5-6", undefined],
		["my-model", undefined],
	];
	for (const [id, generation] of rows) {
		test(`${id} is ${generation ?? "unknown"} (#492)`, () => {
			expect(generationOf(id)).toBe(generation as number);
		});
	}
});
