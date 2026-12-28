/**
 * The value `row` holds for `key`, or for one language of it (`"title.pt"`);
 * `undefined` when it has none. Apart from `localized-path.ts`, for a provider
 * that reads rows without their entity.
 */
export function valueAt(
	row: Readonly<Record<string, unknown>>,
	key: string,
): unknown {
	const own = row[key];
	if (own !== undefined) return own;
	const at = key.indexOf(".");
	if (at < 0) return own;
	const held = row[key.slice(0, at)];
	const language = key.slice(at + 1);
	return typeof held === "object" &&
		held !== null &&
		Object.hasOwn(held, language)
		? (held as Readonly<Record<string, unknown>>)[language]
		: undefined;
}
