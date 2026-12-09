/**
 * The keys of the single-table layout and the encoding of unique values.
 *
 * - entity: `pk = E#<context.name>`,       `sk = <id>`
 * - marker: `pk = U#<context.name>#<key>`, `sk = markerOf(value)`
 */

/** The partition of the entities of a repository. */
export const entityPk = (name: string): string => `E#${name}`;

/** The partition of the markers of one unique key of a repository. */
export const uniquePk = (name: string, key: string): string =>
	`U#${name}#${key}`;

/**
 * The partition of the markers of `key` in a legacy layout whose entities
 * are in `entityPartition`: `U#<name>#<key>` for `E#<name>` (as afora-cms
 * wrote them), `U#<partition>#<key>` for any other partition.
 */
export const legacyUniquePk = (entityPartition: string, key: string): string =>
	`U#${entityPartition.startsWith("E#") ? entityPartition.slice(2) : entityPartition}#${key}`;

/** The largest sort key DynamoDB takes, in bytes of UTF-8. */
export const MAX_SORT_KEY_BYTES = 1024;

export const isPresent = (value: unknown): boolean =>
	value !== undefined && value !== null;

/**
 * `value` with object keys sorted and `undefined` left out (as JSON does),
 * so equal values (by structure, as `sameValue` compares them) encode alike.
 */
function canonical(value: unknown): unknown {
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value))
		return value.map((item) => (item === undefined ? null : canonical(item)));
	if (typeof value === "object" && value !== null) {
		const sorted: Record<string, unknown> = {};
		for (const key of Object.keys(value).sort()) {
			const item = (value as Record<string, unknown>)[key];
			if (item !== undefined) sorted[key] = canonical(item);
		}
		return sorted;
	}
	return value;
}

/**
 * The sort key of the marker of a unique value: its JSON with object keys
 * sorted, so `1` (`1`) and `"1"` (`"1"`) are apart, and `{ a, b }` and
 * `{ b, a }` are the same value.
 */
export function markerOf(value: unknown): string {
	return JSON.stringify(canonical(value)) ?? "null";
}

/**
 * The markers an entity holds, as one string stored on its item (`m`): the
 * encoded value of each present unique key but `id`. A write conditions on
 * it, so markers are moved from the values the item still holds.
 */
export function markersOf(
	data: Readonly<Record<string, unknown>>,
	keys: readonly string[],
): string {
	const markers: Record<string, string> = {};
	for (const key of keys) {
		if (isPresent(data[key])) markers[key] = markerOf(data[key]);
	}
	return JSON.stringify(markers);
}

/**
 * A copy of `value` DynamoDB can store: `undefined` left out of objects (and
 * `null` in arrays, as JSON), dates as ISO 8601 strings.
 */
export function storable(value: unknown): unknown {
	if (value instanceof Date) return value.toISOString();
	if (Array.isArray(value))
		return value.map((item) => (item === undefined ? null : storable(item)));
	if (typeof value === "object" && value !== null) {
		const copy: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value)) {
			if (item !== undefined) copy[key] = storable(item);
		}
		return copy;
	}
	return value;
}

/** The size in bytes of `text` as UTF-8. */
export const byteLength = (text: string): number =>
	new TextEncoder().encode(text).length;

// ── declared indexes (GSIs) ─────────────────────────────────────────────────

/** The largest partition key DynamoDB takes, in bytes of UTF-8. */
export const MAX_PARTITION_KEY_BYTES = 2048;

/** Ends an encoded string, and splits the order value from the id in a sort key. */
const END = "\u0001";

/**
 * A string kept in order and free of `END`: the code points below 3 become
 * two (`\u0002` then a digit), which sort between `END` and `\u0003`.
 */
function escaped(text: string): string {
	let result = "";
	for (const char of text) {
		const code = char.charCodeAt(0);
		result += code < 3 ? `\u0002${code}` : char;
	}
	return result;
}

/** The 64 bits of `value`, as 16 hex digits that sort as the numbers do. */
function sortableNumber(value: number): string {
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, value === 0 ? 0 : value);
	const high = view.getUint32(0);
	const low = view.getUint32(4);
	// Positive: set the sign bit. Negative: flip every bit.
	const [h, l] =
		high & 0x80000000
			? [~high >>> 0, ~low >>> 0]
			: [(high | 0x80000000) >>> 0, low];
	return h.toString(16).padStart(8, "0") + l.toString(16).padStart(8, "0");
}

/**
 * The value of an `orderBy` as a string that sorts, byte by byte, as
 * `selectRows` orders the values: a missing value first, then numbers (by
 * value: negative, fractional, large), then strings (by code point; a
 * `Date` as its ISO 8601 string, as it is stored), then `false` and `true`.
 *
 * @public Exported for the tests of the encoding.
 */
export function sortValueOf(value: unknown): string {
	if (!isPresent(value)) return "0";
	if (typeof value === "number") return `1${sortableNumber(value)}`;
	if (typeof value === "bigint") return `1${sortableNumber(Number(value))}`;
	if (value instanceof Date) return `3${escaped(value.toISOString())}${END}`;
	if (typeof value === "string") return `3${escaped(value)}${END}`;
	if (typeof value === "boolean") return value ? "41" : "40";
	return `5${escaped(markerOf(value))}${END}`;
}

/**
 * The partition key of an item in the declared index `index` of the
 * repository `name`: `I#<name>#<index>#` and the `where` values of the
 * index in its order, as one JSON array with object keys sorted.
 */
export const indexPartitionOf = (
	name: string,
	index: string,
	values: readonly unknown[],
): string => `I#${name}#${index}#${markerOf(values)}`;

/**
 * The sort key of an item in a declared index: the encoded `orderBy` value
 * (`sortValueOf`), then the id, so ties break by id; the id alone for an
 * index without an `orderBy` (`order` left `undefined`). A missing value of
 * an `orderBy` is given as `null`.
 */
export const indexSortKeyOf = (order: unknown, id: string): string =>
	order === undefined ? id : `${sortValueOf(order)}${END}${id}`;
