type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * What an entity derives, by key, each with the key or path it is copied from
 * (`null` for a function, which only the code holds); nothing when it derives
 * none.
 */
export function deriveViewOf(derive: unknown): {
	readonly derive?: Readonly<Record<string, string | null>>;
} {
	const found = Object.entries(isObject(derive) ? derive : {}).map(
		([key, source]) => [key, typeof source === "string" ? source : null],
	);
	return found.length === 0 ? {} : { derive: Object.fromEntries(found) };
}
