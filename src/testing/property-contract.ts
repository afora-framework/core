import { Value } from "typebox/value";
import { blueprintBuilderOf } from "../core/blueprint/blueprint";
import { ExceptionLayers } from "../core/exception/enums/exception-layers";
import { Exception } from "../core/exception/exception";
import { jsonSchemaOf } from "../core/openapi/json-schema";
import {
	InvalidPropertyValue,
	PropertyRequired,
} from "../core/property/exceptions";
import { propertyInputOf } from "../core/property/input";
import { isProperty } from "../core/property/is-property";
import type { AnyPropertyConstructor } from "../core/property/types/property-collection.type";
import { MASK } from "../core/record/mask";
import { recordOf } from "../core/record/record";
import { sameValue } from "../core/repository/query";
import { Demo } from "../core/symbols/demo";
import type { ContractRunner } from "./provider-contract";

/** What {@link propertyContract} takes besides the runner and the property. */
export interface PropertyContractOptions {
	/** Inputs the property must accept, as a caller or a row gives them. At least one. */
	readonly valid: readonly unknown[];
	/** Inputs the property must reject (`undefined` for a required one, a value of the wrong type...). */
	readonly invalid: readonly unknown[];
	/**
	 * Pairs of an input and the value the property must store for it, after
	 * `preHandle` and `afterHandle`: `[" mug-0001 ", "MUG-0001"]`.
	 */
	readonly stored?: readonly (readonly [input: unknown, stored: unknown])[];
	/**
	 * For a property with a `PropertyInput`: inputs its `accepts` takes,
	 * given to `convert` (a plain password, say). The kit also gives it the
	 * `valid` inputs that `accepts` takes and the demo value of `accepts`,
	 * when it has a `default` or `examples`; it fails when none of these is
	 * there to check.
	 */
	readonly converts?: readonly unknown[];
}

/** What `safeParse` and `~standard.validate` give, as the kit reads it. */
type Parsed = {
	readonly value?: unknown;
	readonly issues?: readonly unknown[];
};

/** The static members `propertyOf` and `AbstractProperty` give every property class. */
const OWN_STATICS = new Set(["length", "name", "prototype", "type"]);
/** The types of a value `JSON.stringify` has no JSON for. */
const NO_JSON: ReadonlySet<string> = new Set(["bigint", "symbol", "function"]);
/** How many characters of a value a message shows. */
const SHOWN = 120;

/** `value` as a message shows it: JSON when it has one, cut to `SHOWN` characters. */
function show(value: unknown): string {
	let text: string;
	if (value === undefined) text = "undefined";
	else if (typeof value === "string") text = JSON.stringify(value);
	else if (typeof value === "bigint") text = `${value}n`;
	else if (value instanceof Date) text = `Date(${value.toISOString()})`;
	else if (value instanceof Blob) {
		text = `${value instanceof File ? `File(${JSON.stringify(value.name)}, ` : "Blob("}${JSON.stringify(value.type)}, ${value.size} bytes)`;
	} else {
		try {
			text = JSON.stringify(value) ?? String(value);
		} catch {
			text = String(value);
		}
	}
	return text.length > SHOWN ? `${text.slice(0, SHOWN)}...` : text;
}

/** How a thrown value reads in a message. */
function describeError(error: unknown): string {
	return error instanceof Error
		? `${error.name}: ${error.message}`
		: String(error);
}

/**
 * The static members a subclass made by `with` must keep: the own ones of
 * the class and of its parents, down to the base every property extends
 * (the first class without a `type`), which every property shares.
 */
function staticKeysOf(Property: AnyPropertyConstructor): (string | symbol)[] {
	const keys: (string | symbol)[] = [];
	for (
		let current: unknown = Property;
		typeof current === "function" && "type" in current;
		current = Object.getPrototypeOf(current)
	) {
		for (const key of Reflect.ownKeys(current)) {
			if (typeof key === "string" && OWN_STATICS.has(key)) continue;
			if (!keys.includes(key)) keys.push(key);
		}
	}
	return keys;
}

/** The descriptor of the static `key` of `Property`, own or inherited. */
function staticDescriptorOf(
	Property: object,
	key: string | symbol,
): PropertyDescriptor | undefined {
	for (
		let current: object | null = Property;
		current !== null;
		current = Object.getPrototypeOf(current)
	) {
		const descriptor = Reflect.getOwnPropertyDescriptor(current, key);
		if (descriptor !== undefined) return descriptor;
	}
	return undefined;
}

/**
 * `schema` with each reference outside the document (`$ref` to a URI, such
 * as the meta-schema a `SchemaProperty` points to) read as any value: the
 * check runs without the network.
 */
function withoutRemoteRefs(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(withoutRemoteRefs);
	if (typeof schema !== "object" || schema === null) return schema;
	const { $ref } = schema as { readonly $ref?: unknown };
	if (typeof $ref === "string" && !$ref.startsWith("#")) return {};
	return Object.fromEntries(
		Object.entries(schema).map(([key, value]) => [
			key,
			withoutRemoteRefs(value),
		]),
	);
}

/**
 * The contract test of a property (made by `propertyOf`, refined by `with`
 * or extending one): the promises a record, a store and the schema tools
 * rely on, each as a case of `runner`.
 *
 * - each `valid` input constructs, and `safeParse` and `~standard.validate`
 *   give the same value, with no issue;
 * - the value it stores is accepted again and stays equal
 *   (`new P(new P(x).value).value`), as reading a row back does; for a
 *   property with a `PropertyInput`, what `convert` gives is accepted by the
 *   property, for each of `converts`, the `valid` inputs its `accepts` takes
 *   and the demo value of `accepts` (at least one of them);
 * - each `invalid` input makes the constructor throw `InvalidPropertyValue`
 *   (`PropertyRequired` for `undefined` on a required property), and
 *   `safeParse` and `~standard.validate` give issues without throwing;
 * - `demo()` and `new P(Demo)` give an accepted value, when the property has
 *   a `default` or `examples`;
 * - `P.with({ description })` keeps `optional`, `sensitive`, `unique` and
 *   the static members of `P`;
 * - a sensitive property is masked by `toJSON()` of a record that holds it
 *   (an input it stores as `undefined` is left out, but at least one must
 *   be checked);
 * - the JSON Schema of a blueprint with the property (`jsonSchemaOf`)
 *   accepts the JSON of every value it stores. A `Blob`, a bigint, a
 *   symbol or a function is skipped, but a value whose JSON throws fails,
 *   and so does a list of valid inputs none of which has JSON (`Blob`s
 *   aside, which travel as multipart parts).
 *
 * `stored` adds pairs of an input and the value it must be stored as. A
 * failure names the property and says what to change. It imports nothing
 * of the Std catalog and uses only Web APIs.
 *
 * @example
 * ```ts
 * import { describe, expect, it } from "bun:test";
 * import { propertyOf } from "@afora/core";
 * import { propertyContract } from "@afora/core/testing";
 * import { Type } from "typebox";
 *
 * const Sku = propertyOf({
 * 	name: "sku",
 * 	schema: Type.String({ pattern: "^[A-Z]{3}-[0-9]{4}$" }),
 * 	preHandle: (value) => value.trim().toUpperCase(),
 * 	default: "MUG-0001",
 * });
 *
 * propertyContract({ describe, it, expect }, Sku, {
 * 	valid: ["MUG-0001", " cup-1234 "],
 * 	invalid: [undefined, "MUG-1", 42],
 * 	stored: [[" cup-1234 ", "CUP-1234"]],
 * });
 * ```
 */
export function propertyContract(
	runner: ContractRunner,
	Property: AnyPropertyConstructor,
	options: PropertyContractOptions,
): void {
	const { describe, it } = runner;
	if (!isProperty(Property)) {
		throw new TypeError(
			"propertyContract: expected a property class, made by propertyOf.",
		);
	}
	const {
		valid,
		invalid,
		stored = [],
		converts = [],
	} = options ?? ({} as never);
	if (!Array.isArray(valid) || valid.length === 0) {
		throw new TypeError(
			"propertyContract: expected options.valid to list at least one input the property accepts.",
		);
	}
	if (!Array.isArray(converts)) {
		throw new TypeError(
			"propertyContract: expected options.converts to be a list of inputs of the accepts of its PropertyInput.",
		);
	}
	if (!Array.isArray(invalid)) {
		throw new TypeError(
			"propertyContract: expected options.invalid to be a list of inputs the property rejects.",
		);
	}
	const P = Property as unknown as AnyPropertyConstructor & {
		new (value: unknown): { readonly value: unknown };
		safeParse(value: unknown): {
			readonly value?: unknown;
			readonly issues?: readonly unknown[];
		};
		demo(): { readonly value: unknown };
		with(options: object): AnyPropertyConstructor;
		readonly "~standard": {
			validate(value: unknown):
				| { readonly value?: unknown; readonly issues?: readonly unknown[] }
				| Promise<{
						readonly value?: unknown;
						readonly issues?: readonly unknown[];
				  }>;
		};
	};
	const name = P.type.name;
	const fail = (message: string): never => {
		throw new Error(`Property "${name}": ${message}`);
	};
	/** The value `P` stores for `input`, or a failure that names it. */
	const storedOf = (input: unknown, what: string): unknown => {
		try {
			return new P(input).value;
		} catch (error) {
			return fail(
				`${what} ${show(input)} is refused (${describeError(error)}).`,
			);
		}
	};

	describe(`property contract (${name})`, () => {
		it("each valid input constructs, and safeParse and ~standard.validate give the same value", async () => {
			for (const input of valid) {
				const value = storedOf(input, "the valid input");
				const parsed: Parsed = P.safeParse(input);
				if (parsed.issues !== undefined) {
					fail(
						`safeParse(${show(input)}) gives issues where the constructor accepts it: ${show(parsed.issues)}.`,
					);
				}
				if (!sameValue(parsed.value, value)) {
					fail(
						`safeParse(${show(input)}) gives ${show(parsed.value)}, the constructor ${show(value)}: both run the same pipeline.`,
					);
				}
				const validated: Parsed = await P["~standard"].validate(input);
				if (validated.issues !== undefined) {
					fail(
						`~standard.validate(${show(input)}) gives issues where the constructor accepts it: ${show(validated.issues)}.`,
					);
				}
				if (!sameValue(validated.value, value)) {
					fail(
						`~standard.validate(${show(input)}) gives ${show(validated.value)}, the constructor ${show(value)}.`,
					);
				}
			}
		});

		it("the stored value is accepted again and stays equal", async () => {
			for (const input of valid) {
				const value = storedOf(input, "the valid input");
				let again: unknown;
				try {
					again = new P(value).value;
				} catch (error) {
					fail(
						`it does not accept its own stored value ${show(value)} (stored for ${show(input)}): ${describeError(error)}. A record reads a row back through the constructor, so preHandle and afterHandle must accept what they give.`,
					);
				}
				if (!sameValue(again, value)) {
					fail(
						`its stored value changes when read back: ${show(input)} is stored as ${show(value)}, which is stored again as ${show(again)}. A record reads a row back through the constructor, so preHandle and afterHandle must leave a stored value as it is (a value hashed twice, a prefix added twice).`,
					);
				}
			}
			for (const [input, expected] of stored) {
				const value = storedOf(input, "the input of stored");
				if (!sameValue(value, expected)) {
					fail(
						`${show(input)} is stored as ${show(value)}, where stored expects ${show(expected)}.`,
					);
				}
			}
			const given = propertyInputOf(P);
			if (given !== undefined) {
				const Accepts = given.accepts as unknown as {
					new (value: unknown): unknown;
					demo(): { readonly value: unknown };
					readonly type: { readonly name: string; readonly [Demo]?: unknown };
				};
				const takes = (input: unknown): boolean => {
					try {
						new Accepts(input);
						return true;
					} catch {
						return false;
					}
				};
				for (const input of converts) {
					if (!takes(input)) {
						fail(
							`converts lists ${show(input)}, which the accepts of its PropertyInput (${Accepts.type.name}) refuses: list inputs ${Accepts.type.name} takes.`,
						);
					}
				}
				const plains = [
					...converts,
					...valid.filter(takes),
					...(Accepts.type[Demo] !== undefined ? [Accepts.demo().value] : []),
				];
				if (plains.length === 0) {
					fail(
						`it has a PropertyInput whose accepts (${Accepts.type.name}) takes none of the valid inputs and has no default or examples: list inputs of ${Accepts.type.name} in converts, so the kit can check what convert gives.`,
					);
				}
				for (const plain of plains) {
					let converted: unknown;
					try {
						converted = await given.convert(plain);
					} catch (error) {
						fail(
							`the convert of its PropertyInput fails for ${show(plain)}: ${describeError(error)}.`,
						);
					}
					storedOf(
						converted,
						`what the convert of its PropertyInput gives for ${show(plain)},`,
					);
				}
			}
		});

		it("each invalid input is rejected, and safeParse and ~standard.validate give issues without throwing", async () => {
			for (const input of invalid) {
				const Expected =
					input === undefined && !P.type.optional
						? PropertyRequired
						: InvalidPropertyValue;
				let thrown: unknown;
				try {
					new P(input);
				} catch (error) {
					thrown = error;
				}
				if (thrown === undefined) {
					fail(`the invalid input ${show(input)} is accepted.`);
				}
				// `PropertyRequired` for `undefined` on a required property; for
				// another input `InvalidPropertyValue`, or an exception of its own
				// of layer `property` (as `InvalidFile`), which a record also
				// reads as a value of the property it refuses.
				const expected =
					thrown instanceof Exception &&
					(Expected === PropertyRequired
						? thrown.is(PropertyRequired)
						: thrown.is(InvalidPropertyValue) ||
							(thrown.layer === ExceptionLayers.Property &&
								!thrown.is(PropertyRequired)));
				if (!expected) {
					fail(
						`the invalid input ${show(input)} throws ${describeError(thrown)}, where a record expects ${Expected.name}${Expected === InvalidPropertyValue ? " (or another exception of layer property)" : ""}.`,
					);
				}
				let parsed: { readonly issues?: readonly unknown[] };
				try {
					parsed = P.safeParse(input);
				} catch (error) {
					return fail(
						`safeParse(${show(input)}) throws (${describeError(error)}); it must give the issues instead.`,
					);
				}
				if (!Array.isArray(parsed.issues) || parsed.issues.length === 0) {
					fail(`safeParse(${show(input)}) gives no issue.`);
				}
				let validated: { readonly issues?: readonly unknown[] };
				try {
					validated = await P["~standard"].validate(input);
				} catch (error) {
					return fail(
						`~standard.validate(${show(input)}) throws (${describeError(error)}); it must give the issues instead.`,
					);
				}
				if (!Array.isArray(validated.issues) || validated.issues.length === 0) {
					fail(`~standard.validate(${show(input)}) gives no issue.`);
				}
			}
		});

		it("demo() and new P(Demo) give an accepted value", () => {
			if (P.type[Demo] === undefined) return;
			for (const [what, make] of [
				["demo()", () => P.demo()],
				["new P(Demo)", () => new P(Demo)],
			] as const) {
				let value: unknown;
				try {
					value = make().value;
				} catch (error) {
					fail(
						`${what} throws (${describeError(error)}): its default or first example is not a value it accepts.`,
					);
				}
				if (P.safeParse(value).issues !== undefined) {
					fail(`${what} gives ${show(value)}, which it does not accept.`);
				}
			}
		});

		it("with(options) keeps its flags and its static members", () => {
			const Refined = P.with({ description: "x" }) as AnyPropertyConstructor &
				Record<string | symbol, unknown>;
			for (const flag of ["optional", "sensitive", "unique"] as const) {
				if (Refined.type[flag] !== P.type[flag]) {
					fail(
						`with({ description }) gives ${flag} ${String(Refined.type[flag])}, where the property has ${String(P.type[flag])}.`,
					);
				}
			}
			if (Refined.type.name !== name) {
				fail(`with({ description }) renames it "${Refined.type.name}".`);
			}
			const lost = staticKeysOf(P).filter((key) => {
				const descriptor = staticDescriptorOf(P, key);
				return descriptor?.get !== undefined
					? !Reflect.has(Refined, key)
					: Reflect.get(Refined, key) !== Reflect.get(P, key);
			});
			if (lost.length > 0) {
				fail(
					`with({ description }) loses its static ${lost.length === 1 ? "member" : "members"} ${lost.map(String).join(", ")}: the class it gives must extend the property.`,
				);
			}
			for (const input of valid) {
				const value = storedOf(input, "the valid input");
				let refined: unknown;
				try {
					refined = new (
						Refined as unknown as new (
							value: unknown,
						) => { readonly value: unknown }
					)(input).value;
				} catch (error) {
					fail(
						`with({ description }) refuses ${show(input)} (${describeError(error)}), which the property accepts.`,
					);
				}
				if (!sameValue(refined, value)) {
					fail(
						`with({ description }) stores ${show(input)} as ${show(refined)}, the property as ${show(value)}.`,
					);
				}
			}
		});

		it("a sensitive property is masked by toJSON() of a record that holds it", () => {
			if (!P.type.sensitive) return;
			const Holder = recordOf(
				blueprintBuilderOf()(() => ({ secret: Property })),
			) as unknown as new (
				value: object,
			) => { toJSON(): { readonly secret?: unknown } };
			let seen = 0;
			for (const input of valid) {
				// An optional property left out has nothing to mask.
				if (
					input === undefined ||
					storedOf(input, "the valid input") === undefined
				)
					continue;
				seen++;
				const json = new Holder({ secret: input }).toJSON();
				const masked = (value: unknown): boolean =>
					value === MASK ||
					(Array.isArray(value)
						? value.every(masked)
						: typeof value === "object" && value !== null
							? Object.values(value).every(masked)
							: false);
				if (!masked(json.secret)) {
					fail(
						`it is sensitive, but toJSON() of a record that holds ${show(input)} gives ${show(json.secret)}.`,
					);
				}
			}
			if (seen === 0) {
				fail(
					"it is sensitive, but every valid input is stored as undefined, so the mask was not checked: list in valid an input it stores as a value.",
				);
			}
		});

		it("the JSON Schema of a blueprint with it accepts every value it stores", () => {
			const field = blueprintBuilderOf()(() => ({ value: Property }));
			let schema: unknown;
			try {
				schema = jsonSchemaOf(field);
			} catch (error) {
				fail(`jsonSchemaOf cannot describe it: ${describeError(error)}.`);
			}
			const checked = withoutRemoteRefs(schema);
			let seen = 0;
			const unrepresentable: unknown[] = [];
			for (const input of valid) {
				const value = storedOf(input, "the valid input");
				// A file has no JSON: it travels as a part of a multipart body.
				if (value instanceof Blob) continue;
				// Nor has a bigint, a symbol or a function: no schema describes it.
				if (NO_JSON.has(typeof value)) {
					unrepresentable.push(input);
					continue;
				}
				let text: string;
				try {
					text = JSON.stringify({ value });
				} catch (error) {
					return fail(
						`what it stores for ${show(input)} has no JSON (${describeError(error)}): a record, a sink and afora.json tools cannot send it.`,
					);
				}
				seen++;
				const json = JSON.parse(text) as object;
				if (!Value.Check(checked as never, json)) {
					fail(
						`its JSON Schema refuses ${show(json)}, the JSON of what it stores for ${show(input)}: OpenAPI and afora.json tools would reject a value it keeps. Schema: ${show(schema)}.`,
					);
				}
			}
			if (seen === 0 && unrepresentable.length > 0) {
				fail(
					`none of its valid inputs is stored as a value with JSON (${unrepresentable.map(show).join(", ")}), so its JSON Schema was not checked: list in valid an input whose stored value has JSON.`,
				);
			}
		});
	});
}
