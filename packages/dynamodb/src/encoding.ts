/**
 * The keys of the single-table layout and the encoding of unique values.
 *
 * - entity: `pk = E#<context.name>`,       `sk = <id>`
 * - marker: `pk = U#<context.name>#<key>`, `sk = markerOf(value)`
 * - marker of a scoped repository: `pk = T#<JSON of [context.name, key, scope.key, tenant]>`,
 *   `sk = markerOf(value)`
 * - counter of a sequence: `pk = S#<JSON of [context.name, counter]>`, `sk = "n"`
 */

import {
	foldText,
	prefixRangeOf,
	type RangeCondition,
} from "@afora/core/adapters";
import type { AttributeValue } from "@aws-sdk/client-dynamodb";
import { NumberValue } from "@aws-sdk/lib-dynamodb";

/** The partition of the entities of a repository. */
export const entityPk = (name: string): string => `E#${name}`;

/** The partition of the markers of one unique key of a repository. */
export const uniquePk = (name: string, key: string): string =>
	`U#${name}#${key}`;

/** The tenant of a row: the key of the scope, and the value the row holds there. */
export interface MarkerTenant {
	readonly key: string;
	readonly tenant: unknown;
}

/**
 * The partition of the markers of one unique key inside one tenant of a
 * scoped repository. The JSON keeps the parts and their types apart whatever
 * they hold (`1` is not `"1"`), and no partition of another kind starts with
 * `T#`. A row without a tenant has `null`.
 */
export const scopedUniquePk = (
	name: string,
	key: string,
	scope: MarkerTenant,
): string => `T#${markerOf([name, key, scope.key, scope.tenant ?? null])}`;

/** What the partitions of the counters of a repository start with. */
export const counterPrefix = (name: string): string =>
	`S#[${JSON.stringify(name)},`;

/**
 * The key of the item with the last number of `counter`, one of a sequence
 * of a repository (or of what says that its counters were started, a list).
 * Each has a partition of its own, so the creates of two parents never wait
 * for each other, and no partition of another kind starts with `S#`.
 */
export const counterKey = (
	name: string,
	counter: string | readonly unknown[],
): { readonly pk: string; readonly sk: string } => ({
	pk: `${counterPrefix(name)}${JSON.stringify(counter)}]`,
	sk: "n",
});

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

/** What `m` starts with in a scoped repository; that of any other starts with `{`. */
export const SCOPED_MARKERS = "[";

/**
 * `markersOf` for a scoped repository: `[scope key, tenant, markers]`, so a
 * write also conditions on the tenant its markers were written for.
 */
export const scopedMarkersOf = (
	data: Readonly<Record<string, unknown>>,
	keys: readonly string[],
	scope: MarkerTenant,
): string =>
	`${SCOPED_MARKERS}${JSON.stringify(scope.key)},${markerOf(scope.tenant ?? null)},${markersOf(data, keys)}]`;

/**
 * The tenant the markers `m` of an item were written for, or `undefined`
 * when they are those of a repository without a scope.
 */
export function tenantOfMarkers(
	m: string | undefined,
): MarkerTenant | undefined {
	if (m === undefined || !m.startsWith(SCOPED_MARKERS)) return undefined;
	const [key, tenant] = JSON.parse(m) as readonly [string, unknown];
	return { key, tenant };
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

/** The value of `attribute`, each of its numbers given by `number`. */
export function valueOfAttribute(
	attribute: AttributeValue,
	number: (text: string) => unknown,
): unknown {
	const { S, N, BOOL, B, L, M, SS, NS, BS } = attribute;
	const each = (item: AttributeValue) => valueOfAttribute(item, number);
	if (S !== undefined) return S;
	if (N !== undefined) return number(N);
	if (BOOL !== undefined) return BOOL;
	if (L !== undefined) return L.map(each);
	if (M !== undefined)
		return Object.fromEntries(
			Object.entries(M).map(([key, item]) => [key, each(item)]),
		);
	if (B !== undefined) return B;
	if (SS !== undefined) return new Set(SS);
	if (NS !== undefined) return new Set(NS.map(number));
	return BS === undefined ? null : new Set(BS);
}

/** A number with every digit it is stored with, to be sent back as it is. */
export const exactNumber = (text: string): unknown => NumberValue.from(text);

/** A number as the document client reads it: a `bigint` beyond the safe integers. */
export function readNumber(text: string): unknown {
	const value = Number(text);
	return Math.abs(value) > Number.MAX_SAFE_INTEGER && /^-?[0-9]+$/.test(text)
		? BigInt(text)
		: value;
}

/** Whether two values read from the table are the same, a set in any order. */
export function sameRead(a: unknown, b: unknown): boolean {
	if (!(a instanceof Object) || !(b instanceof Object)) return Object.is(a, b);
	if (a instanceof Set || b instanceof Set) {
		if (!(a instanceof Set) || !(b instanceof Set) || a.size !== b.size)
			return false;
		const others = [...b];
		return [...a].every(
			(item) => b.has(item) || others.some((other) => sameRead(item, other)),
		);
	}
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	if (ArrayBuffer.isView(a) !== ArrayBuffer.isView(b)) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.hasOwn(b, key) &&
				sameRead(
					(a as Record<string, unknown>)[key],
					(b as Record<string, unknown>)[key],
				),
		)
	);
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

const K = new Uint32Array([
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
	0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
	0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
	0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
	0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
	0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
	0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
	0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * The SHA-256 of `text` (as UTF-8), in lowercase hex. Synchronous, as keys
 * are made synchronously, and free of `node:crypto`.
 *
 * @public Exported for the tests of the encoding.
 */
export function sha256Hex(text: string): string {
	const bytes = new TextEncoder().encode(text);
	const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) << 6);
	padded.set(bytes);
	padded[bytes.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(padded.length - 8, Math.floor(bytes.length / 0x20000000));
	view.setUint32(padded.length - 4, (bytes.length << 3) >>> 0);
	const hash = new Uint32Array([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
		0x1f83d9ab, 0x5be0cd19,
	]);
	const w = new Uint32Array(64);
	const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
	for (let offset = 0; offset < padded.length; offset += 64) {
		for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
		for (let i = 16; i < 64; i++) {
			const a = w[i - 15] as number;
			const b = w[i - 2] as number;
			const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
			const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
			w[i] = (w[i - 16] as number) + s0 + (w[i - 7] as number) + s1;
		}
		let [a, b, c, d, e, f, g, h] = hash as unknown as number[];
		for (let i = 0; i < 64; i++) {
			const s1 =
				rotr(e as number, 6) ^ rotr(e as number, 11) ^ rotr(e as number, 25);
			const ch =
				((e as number) & (f as number)) ^ (~(e as number) & (g as number));
			const t1 =
				((h as number) + s1 + ch + (K[i] as number) + (w[i] as number)) >>> 0;
			const s0 =
				rotr(a as number, 2) ^ rotr(a as number, 13) ^ rotr(a as number, 22);
			const maj =
				((a as number) & (b as number)) ^
				((a as number) & (c as number)) ^
				((b as number) & (c as number));
			const t2 = (s0 + maj) >>> 0;
			h = g;
			g = f;
			f = e;
			e = ((d as number) + t1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (t1 + t2) >>> 0;
		}
		[a, b, c, d, e, f, g, h].forEach((value, i) => {
			hash[i] = (hash[i] as number) + (value as number);
		});
	}
	return [...hash].map((word) => word.toString(16).padStart(8, "0")).join("");
}

/**
 * The partition key of an item in the declared index `index` of the
 * repository `name`: `I#<name>#<index>#` and the `where` values of the
 * index in its order, as one JSON array with object keys sorted. With
 * `hashed` (a `where` key is sensitive), that JSON is replaced by
 * `#<its SHA-256 in hex>`: equal values still meet in one partition, and
 * the value is kept out of the key, which DynamoDB shows in more places
 * than the item (CloudWatch Contributor Insights, the console, streams).
 */
export const indexPartitionOf = (
	name: string,
	index: string,
	values: readonly unknown[],
	hashed = false,
): string =>
	`I#${name}#${index}#${hashed ? `#${sha256Hex(markerOf(values))}` : markerOf(values)}`;

/**
 * The sort key of an item in a declared index: the encoded `orderBy` value
 * (`sortValueOf`), then the id, so ties break by id; the id alone for an
 * index without an `orderBy` (`order` left `undefined`). A missing value of
 * an `orderBy` is given as `null`.
 */
export const indexSortKeyOf = (order: unknown, id: string): string =>
	order === undefined ? id : `${sortValueOf(order)}${END}${id}`;

/**
 * The most characters of a folded text a sort key holds: the longest search
 * has as many before it is folded, and with 4 bytes each they leave room for
 * the id. A longer text is found by these, then compared whole.
 */
const FOLDED_LENGTH = 200;

/**
 * What the sort key of an index with `startsWith` holds of `value`: the start
 * of its folded text, or `null` for a missing value.
 */
export const foldedOrderOf = (value: unknown): string | null =>
	typeof value === "string"
		? Array.from(foldText(value)).slice(0, FOLDED_LENGTH).join("")
		: null;

/** The first and the last sort key of a range, both in it. */
export interface SortKeyRange {
	readonly first: string;
	readonly last: string;
}

/** The order of two keys, as DynamoDB compares them: by their UTF-8 bytes. */
export function compareKeys(a: string, b: string): number {
	const [x, y] = [new TextEncoder().encode(a), new TextEncoder().encode(b)];
	const shared = Math.min(x.length, y.length);
	for (let i = 0; i < shared; i++) {
		const difference = (x[i] as number) - (y[i] as number);
		if (difference !== 0) return difference;
	}
	return x.length - y.length;
}

/**
 * The sort keys (`indexSortKeyOf`) of an index whose `orderBy` may be in
 * `range`. An open end stops where the values of its kind do, so an item
 * without a value stays out. Both ends are inclusive, and one too long to be a
 * key is left open: the rows read are then checked against the range.
 */
export function sortKeyRangeOf({ lower, upper }: RangeCondition): SortKeyRange {
	const [low, high] = [lower, upper].map((end) =>
		end === undefined ? undefined : sortValueOf(end.value),
	);
	const kind = Number((low ?? high ?? "0").charAt(0));
	// Past the ids of every item that holds the value: they come after an END.
	const past = high === undefined ? undefined : `${high}\u0002`;
	const fits = (key: string | undefined): key is string =>
		key !== undefined && byteLength(key) <= MAX_SORT_KEY_BYTES;
	return {
		first: fits(low) ? low : `${kind}`,
		last: fits(past) ? past : `${kind + 1}`,
	};
}

/** The sort keys of an index with `startsWith` whose text may start with `folded`. */
export const foldedRangeOf = (folded: string): SortKeyRange =>
	sortKeyRangeOf(prefixRangeOf(foldedOrderOf(folded) as string));
