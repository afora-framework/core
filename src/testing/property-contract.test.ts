import { describe, expect, it, test } from "bun:test";
import { Type } from "typebox";
import {
	BooleanProperty,
	CreatedAt,
	DateProperty,
	DateTime,
	DeletedAt,
	Email,
	ExpiresAt,
	enumOf,
	FileProperty,
	fileOf,
	Id,
	Integer,
	Ip,
	JsonProperty,
	jsonOf,
	moneyOf,
	NumberProperty,
	OwnerId,
	Password,
	Phone,
	PlainPassword,
	PropertyInput,
	propertyOf,
	SchemaProperty,
	SerialKey,
	Slug,
	StringProperty,
	Text,
	TextKey,
	UpdatedAt,
	Url,
	UuidKey,
} from "../index";
import { propertyContract } from "./property-contract";
import type { ContractRunner } from "./provider-contract";

const runner = { describe, it, expect };

const ID = "01a173d2-051c-77bb-8166-a371e999573e";
const HASH =
	"$argon2id$v=19$m=65536,t=2,p=1$YO5NNmxyK9+adO95GxWsAaUX4TULmT3IGhTYfpshXl0$/C89OCh7bhDY2cR2UkgvOV3dPlkghNLhv/DJsdopwMo";
const DATE_TIME = "2026-01-01T00:00:00.000Z";

describe("propertyContract: every Std property passes (#323)", () => {
	propertyContract(runner, Id, {
		valid: [ID, ID.toUpperCase()],
		invalid: [undefined, "not-an-id", 42],
		stored: [[ID.toUpperCase(), ID]],
	});
	propertyContract(runner, UuidKey, {
		valid: ["6f1c2b9e-3d4a-4e8b-9f2a-1c3b5d7e9f0a"],
		invalid: [undefined, "nope"],
	});
	propertyContract(runner, TextKey, {
		valid: ["profile"],
		invalid: [undefined, ""],
	});
	propertyContract(runner, SerialKey, {
		valid: [1, 42],
		invalid: [undefined, 0, 1.5, "1"],
	});
	propertyContract(runner, OwnerId, {
		valid: [ID, 7, "key"],
		invalid: [undefined, 0, ""],
	});
	propertyContract(runner, Slug, {
		valid: ["hello-world", "Hello World!"],
		invalid: [undefined, 1],
		stored: [["Hello World!", "hello-world"]],
	});
	propertyContract(runner, Email, {
		valid: ["ana@example.com", "  Ana@Example.com "],
		invalid: [undefined, "not an email", 1],
		stored: [["  Ana@Example.com ", "ana@example.com"]],
	});
	propertyContract(runner, Phone, {
		valid: ["+5511999999999", "+55 (11) 99999-9999"],
		invalid: [undefined, "999"],
		stored: [["+55 (11) 99999-9999", "+5511999999999"]],
	});
	propertyContract(runner, Url, {
		valid: ["https://example.com/a", " https://example.com "],
		invalid: [undefined, "javascript:alert(1)", "not a url"],
	});
	propertyContract(runner, Ip, {
		valid: ["127.0.0.1", "::1"],
		invalid: [undefined, "999.1.1.1"],
	});
	propertyContract(runner, Password, {
		valid: [HASH],
		invalid: [undefined, "Demo@123"],
	});
	propertyContract(runner, PlainPassword, {
		valid: ["Demo@123"],
		invalid: [undefined, "weak"],
	});
	propertyContract(runner, StringProperty, {
		valid: ["", "a"],
		invalid: [undefined, 1],
	});
	propertyContract(runner, Text, {
		valid: ["a text"],
		invalid: [undefined, 1],
	});
	propertyContract(runner, NumberProperty, {
		valid: [0, 1.5, -2],
		invalid: [undefined, "1", Number.NaN],
	});
	propertyContract(runner, Integer, {
		valid: [0, 42],
		invalid: [undefined, 1.5, "1"],
	});
	propertyContract(runner, BooleanProperty, {
		valid: [true, false],
		invalid: [undefined, "true", 1],
	});
	propertyContract(runner, DateProperty, {
		valid: ["2026-01-01"],
		invalid: [undefined, "yesterday"],
	});
	for (const Dated of [DateTime, CreatedAt, ExpiresAt]) {
		propertyContract(runner, Dated, {
			valid: [DATE_TIME],
			invalid: [undefined, "yesterday", 1],
		});
	}
	for (const Optional of [UpdatedAt, DeletedAt]) {
		propertyContract(runner, Optional, {
			valid: [DATE_TIME, undefined],
			invalid: ["yesterday", 1],
		});
	}
	propertyContract(runner, SchemaProperty, {
		valid: [Type.String(), { type: "object", properties: {} }],
		invalid: [undefined, { type: 42 }],
	});
	propertyContract(runner, JsonProperty, {
		valid: [{}, { a: [1, "b", null] }, "text"],
		invalid: [undefined, { a: undefined }, Number.NaN],
	});
	propertyContract(
		runner,
		jsonOf({ schema: Type.Object({ n: Type.Integer() }) }),
		{ valid: [{ n: 1 }], invalid: [undefined, { n: "1" }] },
	);
	propertyContract(runner, FileProperty, {
		valid: [new File(["hi"], "a.txt", { type: "text/plain" })],
		invalid: [undefined, "a file"],
	});
	propertyContract(runner, fileOf({ types: ["text/plain"], maxBytes: 10 }), {
		valid: [new File(["hi"], "a.txt", { type: "text/plain" })],
		invalid: [
			undefined,
			new File(["hi"], "a.png", { type: "image/png" }),
			new File(["far too long"], "a.txt", { type: "text/plain" }),
		],
	});
	propertyContract(runner, moneyOf({ currency: ["BRL", "USD"] }), {
		valid: [
			{ amount: 1050, currency: "BRL" },
			{ amount: 0, currency: "USD" },
		],
		invalid: [undefined, { amount: 1.5, currency: "BRL" }, { amount: 1 }],
	});
	propertyContract(runner, enumOf(["draft", "published"]), {
		valid: ["draft", "published"],
		invalid: [undefined, "archived", 1],
	});
	propertyContract(runner, enumOf(["a", "b"], { optional: true }), {
		valid: ["a", undefined],
		invalid: ["c"],
	});
	propertyContract(runner, Integer.with({ max: 10 }), {
		valid: [0, 10],
		invalid: [undefined, 11],
	});
});

/** Runs the cases of `contract` with a runner of its own, and gives the error of each case by name. */
async function casesOf(
	contract: (runner: ContractRunner) => void,
): Promise<Map<string, unknown>> {
	const bodies: [string, () => unknown][] = [];
	contract({
		describe: (_name, body) => body(),
		it: (name, body) => {
			bodies.push([name, body]);
		},
		expect: (value) => ({
			toBe: (expected) => expect(value).toBe(expected),
			toEqual: (expected) => expect(value).toEqual(expected),
		}),
	});
	const results = new Map<string, unknown>();
	for (const [name, body] of bodies) {
		try {
			await body();
			results.set(name, undefined);
		} catch (error) {
			results.set(name, error);
		}
	}
	return results;
}

const ROUND_TRIP = "the stored value is accepted again and stays equal";

describe("propertyContract: a property with a defect fails its case (#323)", () => {
	test("a preHandle that hashes again fails the round trip, with a message that names it (#323)", async () => {
		// A stand-in for a hash: what it stores is hashed again when read back.
		const Token = propertyOf({
			name: "token",
			schema: Type.String({ pattern: "^h:" }),
			preHandle: (value) => `h:${value.length}:${value}`,
		});
		const results = await casesOf((given) =>
			propertyContract(given, Token, { valid: ["abc"], invalid: [undefined] }),
		);

		const error = results.get(ROUND_TRIP) as Error;
		expect(error).toBeInstanceOf(Error);
		expect(error.message).toContain('Property "token"');
		expect(error.message).toContain("stored again as");
		expect(error.message).toContain('"h:7:h:3:abc"');
		// The other cases pass: only the round trip is broken.
		expect(
			[...results]
				.filter(([, failed]) => failed !== undefined)
				.map(([name]) => name),
		).toEqual([ROUND_TRIP]);
	});

	test("an input it should refuse, a demo it refuses and a schema that refuses what it stores fail their cases (#323)", async () => {
		const Loose = propertyOf({
			name: "loose",
			schema: Type.String({ minLength: 2 }),
			default: "x",
			preHandle: (value) => value.trim(),
		});
		const results = await casesOf((given) =>
			propertyContract(given, Loose, {
				valid: [" ab "],
				invalid: ["fine"],
				stored: [[" ab ", "AB"]],
			}),
		);

		expect(
			(
				results.get(
					"each invalid input is rejected, and safeParse and ~standard.validate give issues without throwing",
				) as Error
			).message,
		).toBe('Property "loose": the invalid input "fine" is accepted.');
		expect(
			(results.get("demo() and new P(Demo) give an accepted value") as Error)
				.message,
		).toContain('Property "loose": demo() throws');
		expect((results.get(ROUND_TRIP) as Error).message).toContain(
			'where stored expects "AB"',
		);
	});

	test("a value stored outside its schema fails the JSON Schema case (#323)", async () => {
		// afterHandle runs after the check: what it gives is never checked.
		const Code = propertyOf({
			name: "code",
			schema: Type.String({ pattern: "^[0-9]+$" }),
			afterHandle: (value) => `#${value}`,
		});
		const results = await casesOf((given) =>
			propertyContract(given, Code, { valid: ["12"], invalid: [] }),
		);
		expect(
			(
				results.get(
					"the JSON Schema of a blueprint with it accepts every value it stores",
				) as Error
			).message,
		).toContain('Property "code": its JSON Schema refuses {"value":"#12"}');
	});

	test("a sensitive property its record does not mask, and a with() that drops a static, fail their cases (#323)", async () => {
		const Secret = class extends propertyOf({
			name: "secret",
			schema: Type.String(),
			sensitive: true,
		}) {
			static readonly rotate = () => "rotated";
			// A with() that does not extend the class loses `rotate`.
			static override with() {
				return propertyOf({
					name: "secret",
					schema: Type.String(),
					sensitive: true,
				}) as never;
			}
		};
		const results = await casesOf((given) =>
			propertyContract(given, Secret, { valid: ["s"], invalid: [undefined] }),
		);

		expect(
			(
				results.get(
					"with(options) keeps its flags and its static members",
				) as Error
			).message,
		).toBe(
			'Property "secret": with({ description }) loses its static members with, rotate: the class it gives must extend the property.',
		);
		expect(
			results.get(
				"a sensitive property is masked by toJSON() of a record that holds it",
			),
		).toBeUndefined();
	});

	test("an optional sensitive property passes the mask case with undefined among its valid inputs (#323)", async () => {
		const Hint = propertyOf({
			name: "hint",
			schema: Type.String(),
			sensitive: true,
			optional: true,
		});
		const results = await casesOf((given) =>
			propertyContract(given, Hint, { valid: [undefined, "s"], invalid: [1] }),
		);

		expect(
			[...results]
				.filter(([, failed]) => failed !== undefined)
				.map(([name, failed]) => `${name}: ${(failed as Error).message}`),
		).toEqual([]);
	});

	test("the convert of a PropertyInput is checked on the valid inputs its accepts takes, and on converts, even without a demo (#323)", async () => {
		// The plain form, with no default and no examples: no demo to convert.
		const Plain = propertyOf({
			name: "plain",
			schema: Type.String({ pattern: "^[a-z]+$" }),
		});
		const keyOf = (convert: (plain: string) => string) =>
			class extends propertyOf({
				name: "key",
				schema: Type.String({ pattern: "^k:[a-z]+$" }),
			}) {
				static readonly [PropertyInput] = {
					accepts: Plain,
					convert: async (plain: unknown) => convert(plain as string),
				};
			};
		const Good = keyOf((plain) => `k:${plain}`);
		const Broken = keyOf((plain) => plain.toUpperCase());
		const failuresOf = async (
			Property: ReturnType<typeof keyOf>,
			options: Parameters<typeof propertyContract>[2],
		) =>
			[
				...(await casesOf((given) =>
					propertyContract(given, Property, options),
				)),
			]
				.filter(([, failed]) => failed !== undefined)
				.map(([name, failed]) => [name, (failed as Error).message]);

		expect(
			await failuresOf(Good, {
				valid: ["k:abc"],
				invalid: ["abc"],
				converts: ["abc"],
			}),
		).toEqual([]);
		expect(
			await failuresOf(Broken, {
				valid: ["k:abc"],
				invalid: ["abc"],
				converts: ["abc"],
			}),
		).toEqual([
			[
				ROUND_TRIP,
				expect.stringContaining(
					'Property "key": what the convert of its PropertyInput gives for "abc", "ABC" is refused',
				),
			],
		]);
		// Nothing to give convert: the case says what to list.
		expect(
			await failuresOf(Good, { valid: ["k:abc"], invalid: ["abc"] }),
		).toEqual([
			[ROUND_TRIP, expect.stringContaining("list inputs of plain in converts")],
		]);
	});

	test("a top-level bigint is skipped by the JSON Schema case, but valid inputs none of which has JSON fail it (#323)", async () => {
		const JSON_CASE =
			"the JSON Schema of a blueprint with it accepts every value it stores";
		const Mixed = propertyOf({
			name: "mixed",
			schema: Type.Union([Type.BigInt(), Type.Number()]),
		});
		const mixed = await casesOf((given) =>
			propertyContract(given, Mixed, { valid: [1n, 2], invalid: ["1"] }),
		);
		expect(mixed.get(JSON_CASE)).toBeUndefined();

		const Big = propertyOf({ name: "big", schema: Type.BigInt() });
		const big = await casesOf((given) =>
			propertyContract(given, Big, { valid: [1n, 2n], invalid: ["1"] }),
		);
		expect((big.get(JSON_CASE) as Error).message).toBe(
			'Property "big": none of its valid inputs is stored as a value with JSON (1n, 2n), so its JSON Schema was not checked: list in valid an input whose stored value has JSON.',
		);
	});

	test("a stored value whose JSON throws fails the JSON Schema case, naming the property (#323)", async () => {
		const JSON_CASE =
			"the JSON Schema of a blueprint with it accepts every value it stores";
		// afterHandle runs after the check: a nested bigint is never checked.
		const Nested = propertyOf({
			name: "nested",
			schema: Type.Object({ n: Type.Number() }),
			afterHandle: (value) => ({ ...value, extra: 1n }) as never,
		});
		const nested = await casesOf((given) =>
			propertyContract(given, Nested, { valid: [{ n: 1 }], invalid: [1] }),
		);
		expect((nested.get(JSON_CASE) as Error).message).toStartWith(
			'Property "nested": what it stores for {"n":1} has no JSON (',
		);

		const Throwing = propertyOf({
			name: "throwing",
			schema: Type.Object({ n: Type.Number() }),
			afterHandle: (value) =>
				({
					...value,
					toJSON() {
						throw new Error("no JSON here");
					},
				}) as never,
		});
		const throwing = await casesOf((given) =>
			propertyContract(given, Throwing, { valid: [{ n: 1 }], invalid: [1] }),
		);
		expect((throwing.get(JSON_CASE) as Error).message).toContain(
			'Property "throwing": what it stores for',
		);
		expect((throwing.get(JSON_CASE) as Error).message).toContain(
			"no JSON here",
		);
	});

	test("a sensitive property whose valid inputs are all stored as undefined fails the mask case (#323)", async () => {
		const Hint = propertyOf({
			name: "hint",
			schema: Type.String(),
			sensitive: true,
			optional: true,
		});
		const results = await casesOf((given) =>
			propertyContract(given, Hint, { valid: [undefined], invalid: [1] }),
		);
		expect(
			(
				results.get(
					"a sensitive property is masked by toJSON() of a record that holds it",
				) as Error
			).message,
		).toContain(
			'Property "hint": it is sensitive, but every valid input is stored as undefined',
		);
	});

	test("converts must be a list of inputs its accepts takes (#323)", async () => {
		const Plain = propertyOf({
			name: "plain",
			schema: Type.String({ pattern: "^[a-z]+$" }),
		});
		const Key = class extends propertyOf({
			name: "key",
			schema: Type.String({ pattern: "^k:[a-z]+$" }),
		}) {
			static readonly [PropertyInput] = {
				accepts: Plain,
				convert: async (plain: unknown) => `k:${plain as string}`,
			};
		};
		expect(() =>
			propertyContract(runner, Key, {
				valid: ["k:a"],
				invalid: [],
				converts: "abc" as never,
			}),
		).toThrow("options.converts");
		const results = await casesOf((given) =>
			propertyContract(given, Key, {
				valid: ["k:a"],
				invalid: [],
				converts: ["ABC"],
			}),
		);
		expect((results.get(ROUND_TRIP) as Error).message).toBe(
			'Property "key": converts lists "ABC", which the accepts of its PropertyInput (plain) refuses: list inputs plain takes.',
		);
	});

	test("refuses what it cannot run (#323)", () => {
		expect(() =>
			propertyContract(runner, {} as never, { valid: [1], invalid: [] }),
		).toThrow(TypeError);
		expect(() =>
			propertyContract(runner, Integer, { valid: [], invalid: [] }),
		).toThrow(TypeError);
	});
});

test("the kits import nothing of the Std catalog, nor the main entry (#323)", async () => {
	for (const file of ["property-contract.ts", "use-case-plugin-contract.ts"]) {
		const source = await Bun.file(`${import.meta.dir}/${file}`).text();
		// The imports of the module, not those of its examples.
		const imports = [
			...source.matchAll(/^(?:import [^\n]*?|\}) from "([^"]+)";$/gm),
		].map((match) => match[1] as string);
		expect(
			imports.filter((path) =>
				/\/std\/|^\.\.\/index$|^\.\.\/adapters$/.test(path),
			),
		).toEqual([]);
		// Web APIs only: no Node or Bun module.
		expect(imports.filter((path) => /^(node:|bun)/.test(path))).toEqual([]);
	}
});
