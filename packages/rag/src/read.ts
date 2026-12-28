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
