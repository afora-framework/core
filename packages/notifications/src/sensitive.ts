import type { AnyBlueprint } from "@afora/core";
import { sensitivePathOf } from "@afora/core/experimental";

/**
 * What a field of a blueprint holds, read by its public shape: a blueprint
 * (of a record too), a list, a variant, or a value.
 */
type Shape =
	| { readonly kind: "object"; readonly blueprint: AnyBlueprint }
	| { readonly kind: "list"; readonly item: unknown }
	| {
			readonly kind: "variant";
			readonly key: string;
			readonly variants: Readonly<Record<string, unknown>>;
	  }
	| { readonly kind: "value" };

function shapeOf(field: unknown): Shape {
	const held = field as {
		readonly record?: unknown;
		readonly blueprint?: unknown;
		readonly properties?: unknown;
		readonly item?: unknown;
		readonly variants?: Readonly<Record<string, unknown>>;
		readonly key?: unknown;
	};
	// `optionalOf(Record)`, and the class of a record.
	if (held.record !== undefined) return shapeOf(held.record);
	if (typeof field === "function" && held.blueprint !== undefined) {
		return shapeOf(held.blueprint);
	}
	if (held.item !== undefined) return { kind: "list", item: held.item };
	if (held.variants !== undefined) {
		return {
			kind: "variant",
			key: String(held.key),
			variants: held.variants,
		};
	}
	if (held.properties !== undefined) {
		return { kind: "object", blueprint: field as AnyBlueprint };
	}
	return { kind: "value" };
}

const propertiesOf = (blueprint: AnyBlueprint) =>
	blueprint.properties as Readonly<Record<string, unknown>>;

/**
 * Whether `key` of `blueprint` is itself sensitive, and not only something
 * below it: what a record or a response of it would mask.
 */
const isSensitive = (blueprint: AnyBlueprint, key: string): boolean =>
	sensitivePathOf(blueprint, [key]) === key;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `value`, the JSON of `field`, without its sensitive keys at any depth. A
 * key the blueprint does not have, and a variant it does not have, are left
 * out too: nothing says what they hold.
 */
export function withoutSensitive(field: unknown, value: unknown): unknown {
	if (value === null || value === undefined) return value;
	const shape = shapeOf(field);
	if (shape.kind === "value") return value;
	if (shape.kind === "list") {
		return Array.isArray(value)
			? value.map((item) => withoutSensitive(shape.item, item))
			: undefined;
	}
	if (!isObject(value)) return undefined;
	if (shape.kind === "variant") {
		const tag = value[shape.key];
		if (typeof tag !== "string" || !Object.hasOwn(shape.variants, tag)) {
			return undefined;
		}
		const rest = withoutSensitive(shape.variants[tag], value);
		return { [shape.key]: tag, ...(rest as object) };
	}
	const properties = propertiesOf(shape.blueprint);
	return Object.fromEntries(
		Object.entries(value)
			.filter(
				([key]) =>
					Object.hasOwn(properties, key) && !isSensitive(shape.blueprint, key),
			)
			.map(([key, item]) => [key, withoutSensitive(properties[key], item)]),
	);
}

/**
 * Why `path` of a string template cannot be read from `field`: it names a
 * sensitive key, or no one value. `undefined` when it can.
 */
export function pathProblemOf(
	field: unknown,
	path: readonly string[],
): string | undefined {
	const shape = shapeOf(field);
	const [key, ...rest] = path;
	if (key === undefined) {
		return shape.kind === "value" ? undefined : "names no one value";
	}
	if (shape.kind === "variant") {
		if (key === shape.key) {
			return rest.length === 0 ? undefined : "names no key";
		}
		// The key is read from whichever variants have it.
		const problems = Object.values(shape.variants).map((variant) =>
			pathProblemOf(variant, path),
		);
		return (
			problems.find((problem) => problem === "names a sensitive key") ??
			(problems.includes(undefined) ? undefined : problems[0])
		);
	}
	if (shape.kind === "list") return "goes into a list";
	if (shape.kind === "value") return "names no key";
	const properties = propertiesOf(shape.blueprint);
	if (!Object.hasOwn(properties, key)) return "names no key";
	if (isSensitive(shape.blueprint, key)) return "names a sensitive key";
	return pathProblemOf(properties[key], rest);
}
