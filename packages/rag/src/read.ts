/** Reading a description, which may hold anything where a part is expected. */

export type Json = Readonly<Record<string, unknown>>;

export const record = (value: unknown): Json =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Json)
		: {};

export const list = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

export const text = (value: unknown): string | undefined =>
	typeof value === "string" && value !== "" ? value : undefined;

export const texts = (value: unknown): string[] =>
	list(value).flatMap((item) => text(item) ?? []);

/** By code unit, so that the order does not depend on a locale. */
export const byCode = (a: string, b: string): number =>
	a < b ? -1 : a > b ? 1 : 0;

export const entriesOf = (value: unknown): [string, unknown][] =>
	Object.entries(record(value)).sort(([a], [b]) => byCode(a, b));

/** The keys of an object, by code unit: their order as written says nothing. */
export const keys = (value: unknown): string[] =>
	Object.keys(record(value)).sort(byCode);

/**
 * The id of a declaration. A `#` of a name is escaped, so that no name gives
 * the id of a part of another chunk.
 */
export const idOf = (kind: string, name: string): string =>
	`${kind}:${name.replaceAll("%", "%25").replaceAll("#", "%23")}`;

export const nameOfId = (id: string): string =>
	id
		.slice(id.indexOf(":") + 1)
		.replaceAll("%23", "#")
		.replaceAll("%25", "%");
