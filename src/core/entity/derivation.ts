/** The keys of the record that each function of afora's own reads to derive another. */
const read = new WeakMap<object, readonly string[]>();

/**
 * `make`, the function of a `derive` of afora's own, which copies the values
 * of `keys` into what it gives: an entity that derives a key so cannot encrypt
 * one of them. What the function of an application copies is not known.
 */
export function copying<Make extends (value: never) => unknown>(
	keys: readonly string[],
	make: Make,
): Make {
	read.set(make, keys);
	return make;
}

/** The keys `source`, of a `derive`, copies by a function of afora's own. */
export const copiedBy = (source: unknown): readonly string[] =>
	typeof source === "function" ? (read.get(source) ?? []) : [];
