const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The localized fields among the `fields` of an entity, of a spec or of a
 * description, by key; nothing when it has none.
 */
export function localizedViewOf(fields: unknown): {
	readonly localized?: readonly string[];
} {
	const found = Object.entries(isObject(fields) ? fields : {}).flatMap(
		([key, field]) =>
			isObject(field) && field.localized !== undefined ? [key] : [],
	);
	return found.length === 0 ? {} : { localized: found };
}
