/**
 * What `ctx.slug`, `ctx.url`, `ctx.email` and `ctx.schema` give, pinned as it
 * was before `Slug` stopped using slugify and `ctx.schema` stopped importing
 * TypeBox's `Meta` (#235): their JSON Schema, what they accept and the issues
 * they report. Every Std member stays in `ctx`; none of this may change.
 */
import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { blueprintOf } from "../index";

const Parts = blueprintOf((ctx) => ({
	slug: ctx.slug,
	url: ctx.url,
	email: ctx.email,
	schema: ctx.schema,
}));
const jsonOf = (value: unknown) => JSON.parse(JSON.stringify(value));
const properties = jsonOf(Parts.schema)._type.properties;

describe("the heavy members of Std keep their behavior", () => {
	test("ctx.slug keeps its JSON Schema (#235)", () => {
		expect(properties.slug).toEqual({
			type: "string",
			pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
			maxLength: 255,
		});
	});

	test("ctx.email keeps its JSON Schema (#235)", () => {
		expect(properties.email).toEqual({
			type: "string",
			format: "email",
			maxLength: 254,
		});
	});

	test("ctx.url keeps its JSON Schema (#235)", () => {
		expect(properties.url.type).toBe("string");
		expect(properties.url.format).toBe("url");
		expect(properties.url.maxLength).toBe(2048);
		expect(
			new Bun.CryptoHasher("sha256")
				.update(properties.url.pattern)
				.digest("hex"),
		).toBe(
			new Bun.CryptoHasher("sha256")
				.update(
					"^(?![\\x00-\\x20]*(?:[jJ][\\t\\n\\r]*[aA][\\t\\n\\r]*[vV][\\t\\n\\r]*[aA][\\t\\n\\r]*[sS][\\t\\n\\r]*[cC][\\t\\n\\r]*[rR][\\t\\n\\r]*[iI][\\t\\n\\r]*[pP][\\t\\n\\r]*[tT]|[dD][\\t\\n\\r]*[aA][\\t\\n\\r]*[tT][\\t\\n\\r]*[aA]|[vV][\\t\\n\\r]*[bB][\\t\\n\\r]*[sS][\\t\\n\\r]*[cC][\\t\\n\\r]*[rR][\\t\\n\\r]*[iI][\\t\\n\\r]*[pP][\\t\\n\\r]*[tT]|[fF][\\t\\n\\r]*[iI][\\t\\n\\r]*[lL][\\t\\n\\r]*[eE])[\\t\\n\\r]*:)",
				)
				.digest("hex"),
		);
	});

	test("ctx.schema keeps its JSON Schema, the meta-schema included (#235)", () => {
		const digest = new Bun.CryptoHasher("sha256")
			.update(JSON.stringify(properties.schema))
			.digest("hex");
		expect(digest).toBe(
			"4bf2faf27ac13bec38e335fbf5a409023d9a6a0234152493a0b10a2d69bb9a3f",
		);
		expect(properties.schema.allOf[0].$id).toBe(
			"https://json-schema.org/draft/2020-12/schema",
		);
	});

	test("valid values parse as before: slug normalized, email lower-cased, schema kept (#235)", () => {
		const result = Parts.safeParse({
			slug: "Hello World!",
			url: "https://a.dev/x",
			email: "A@B.co",
			schema: Type.Object({ a: Type.String() }),
		});
		expect(jsonOf(result)).toEqual({
			value: {
				slug: "hello-world",
				url: "https://a.dev/x",
				email: "a@b.co",
				schema: {
					type: "object",
					required: ["a"],
					properties: { a: { type: "string" } },
				},
			},
		});
	});

	test("invalid values report the same issues as before (#235)", () => {
		const result = jsonOf(
			Parts.safeParse({ slug: "!!!", url: "nope", email: "x", schema: 3 }),
		);
		expect(result.issues.slice(0, 4)).toEqual([
			{
				message: 'must match pattern "^[a-z0-9]+(?:-[a-z0-9]+)*$"',
				path: ["slug"],
				code: "invalid_value",
				source: "slug",
			},
			{
				message: 'must match format "url"',
				path: ["url"],
				code: "invalid_value",
				source: "url",
			},
			{
				message: 'must match format "email"',
				path: ["email"],
				code: "invalid_value",
				source: "email",
			},
			{
				message: "must be object",
				path: ["schema"],
				code: "invalid_value",
				source: "schema",
			},
		]);
		expect(result.issues).toHaveLength(11);
		expect(
			result.issues
				.slice(4)
				.every(
					(issue: { message: string }) =>
						issue.message === "must be either object or boolean",
				),
		).toBe(true);
	});

	test("a url that is not one still fails on its own (#235)", () => {
		expect(
			jsonOf(
				Parts.safeParse({
					slug: "ok",
					url: "ftp://[::1",
					email: "a@b.co",
					schema: Type.String(),
				}),
			),
		).toEqual({
			issues: [
				{
					message: 'must match format "url"',
					path: ["url"],
					code: "invalid_value",
					source: "url",
				},
			],
		});
	});
});
