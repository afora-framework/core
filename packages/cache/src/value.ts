import { InvalidCacheValue } from "./exceptions";

/** The deepest a value may nest. */
const MAX_DEPTH = 100;

/** Why `value` would not come back from JSON as it is, or `undefined`. */
function issueOf(value: unknown, path: Set<object>): string | undefined {
	switch (typeof value) {
		case "string":
		case "boolean":
			return undefined;
		case "number":
			if (!Number.isFinite(value)) return "a number that is not finite.";
			return Object.is(value, -0) ? "the number -0." : undefined;
		case "object":
			break;
		default:
			return value === undefined ? "undefined." : `a ${typeof value}.`;
	}
	if (value === null) return undefined;
	if (path.has(value)) return "a cycle.";
	if (path.size >= MAX_DEPTH)
		return `nested more than ${MAX_DEPTH} levels deep.`;
	const list = Array.isArray(value);
	const prototype = Object.getPrototypeOf(value);
	if (
		list
			? prototype !== Array.prototype
			: prototype !== Object.prototype && prototype !== null
	) {
		return "an object that is not a plain one (a Date, a Map, an instance of a class).";
	}
	const keys = Reflect.ownKeys(value);
	// An array has its `length` besides its items: more or fewer keys is a hole or a property.
	if (
		list &&
		(keys.length !== value.length + 1 ||
			// A property would make up for a hole in the count.
			!Array.from({ length: value.length }, (_, index) => index).every(
				(index) => Object.hasOwn(value, index),
			))
	) {
		return "an array with a hole or a property of its own.";
	}
	path.add(value);
	for (const key of keys) {
		if (list && key === "length") continue;
		if (typeof key !== "string") return "a key that is a symbol.";
		const property = Object.getOwnPropertyDescriptor(value, key);
		if (!property?.enumerable || !("value" in property)) {
			return "a property that is a getter or is not enumerable.";
		}
		const issue = issueOf(property.value, path);
		if (issue !== undefined) return issue;
	}
	path.delete(value);
	return undefined;
}

/**
 * The JSON text of `value`.
 *
 * @throws {@link InvalidCacheValue} when it would not come back as it is.
 */
export function textOf(value: unknown, source: string): string {
	const reason = issueOf(value, new Set());
	if (reason !== undefined) {
		throw new InvalidCacheValue({
			source,
			details: { reason: `it holds ${reason}` },
		});
	}
	return JSON.stringify(value);
}
