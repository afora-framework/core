import type { TSchema } from "typebox";

/** The longest text made up as a demo value. */
const LONGEST_TEXT = 100_000;

/** How many multiples of a `multipleOf` are tried on each side. */
const MULTIPLES = 64;

/** The keywords of a schema that a demo value is made to fit. */
interface Bounds {
	readonly minimum?: number;
	readonly maximum?: number;
	readonly exclusiveMinimum?: number;
	readonly exclusiveMaximum?: number;
	readonly multipleOf?: number;
	readonly allOf?: readonly { readonly multipleOf?: number }[];
	readonly minLength?: number;
	readonly maxLength?: number;
}

/** Numbers within the bounds of `schema`, the closest to `from` first. */
function numbersNear(schema: Bounds, from: number): number[] {
	const low = Math.max(
		schema.minimum ?? -Infinity,
		schema.exclusiveMinimum ?? -Infinity,
	);
	const high = Math.min(
		schema.maximum ?? Infinity,
		schema.exclusiveMaximum ?? Infinity,
	);
	const clamped = Math.min(Math.max(from, low), high);
	const points = [
		clamped,
		low,
		high,
		low + 1,
		high - 1,
		(low + high) / 2,
	].flatMap((n) => [n, Math.ceil(n), Math.floor(n)]);
	for (const { multipleOf: step } of [schema, ...(schema.allOf ?? [])]) {
		if (step === undefined) continue;
		const above = Math.ceil(clamped / step);
		const below = Math.floor(clamped / step);
		for (let i = 0; i < MULTIPLES; i++) {
			points.push((above + i) * step, (below - i) * step);
		}
	}
	return points
		.filter(Number.isFinite)
		.sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
}

/** `text` padded or cut to the length `schema` asks for. */
function textsNear(schema: Bounds, text: string): string[] {
	const min = schema.minLength ?? 0;
	const max = schema.maxLength ?? Number.POSITIVE_INFINITY;
	if (text.length > max) {
		return [text.slice(0, max), text.replace(/\s/g, "").slice(0, max)];
	}
	if (text.length >= min || min > LONGEST_TEXT) return [];
	return [
		text.padEnd(min, text || "a"),
		text.padStart(min, "a"),
		text.padEnd(min, "a"),
	];
}

/**
 * The demo value of a refined property whose own would be `inherited`: the
 * first that `accepts` takes of `examples`, `inherited` and the values closest
 * to it within the bounds of `schema`. When it takes none, the first example,
 * or `inherited`, as it is: `demo()` then says why it is rejected.
 */
export function demoValueOf(
	schema: TSchema,
	inherited: unknown,
	examples: readonly unknown[] | undefined,
	accepts: (value: unknown) => boolean,
): unknown {
	for (const example of examples ?? []) {
		if (accepts(example)) return example;
	}
	const fallback = examples?.[0] ?? inherited;
	// A property without a demo value gets none made up.
	if (inherited === undefined) return fallback;
	if (accepts(inherited)) return inherited;

	const bounds = schema as unknown as Bounds;
	const near =
		typeof inherited === "number"
			? numbersNear(bounds, inherited)
			: typeof inherited === "string"
				? textsNear(bounds, inherited)
				: [];
	const found = near.findIndex(accepts);
	return found === -1 ? fallback : near[found];
}
