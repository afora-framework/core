import type { RepositoryData } from "./types/repository.interface";

/**
 * What `app.migrate` asks of the `update` of a provider of afora, beyond
 * `IRepositoryProvider`: under this key, `capabilities` says the provider
 * honors it, and the options of `update` hold the row that was read. The
 * write then happens only while that row is still the one stored, and is a
 * `RepositoryConcurrencyConflict` otherwise. `Symbol.for`, as
 * `@afora/dynamodb` names it too.
 */
export const ExpectedRow: unique symbol = Symbol.for(
	"afora.repository.expectedRow",
) as never;

/**
 * What `app.migrate` adds, under this key, to the options of a `transaction`
 * and to the query of the `findOne` with `lock` in it: that it writes the row it
 * reads. `@afora/drizzle` then takes the write lock of
 * a SQLite file before it reads, and on Postgres lets rows that refer to the
 * one it holds be inserted. `Symbol.for`, as `@afora/drizzle` names it too.
 */
export const HeldRow: unique symbol = Symbol.for(
	"afora.repository.heldRow",
) as never;

/** The row `options` of an `update` expect to be stored, if any. */
export const expectedRowOf = (options: object): RepositoryData | undefined =>
	(options as { readonly [ExpectedRow]?: RepositoryData })[ExpectedRow];

type Plain = Record<string, unknown>;

/** The bytes of a buffer or of a view of one. */
const bytesOf = (value: object): Uint8Array | undefined =>
	ArrayBuffer.isView(value)
		? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
		: value instanceof ArrayBuffer
			? new Uint8Array(value)
			: undefined;

const isPlain = (value: object): value is Plain => {
	const prototype = Object.getPrototypeOf(value);
	return prototype === Object.prototype || prototype === null;
};

const isObject = (value: unknown): value is object =>
	(typeof value === "object" && value !== null) || typeof value === "function";

/** What a list, a map, a set or a plain object holds; `undefined` for any other object. */
function partsOf(value: object): readonly unknown[] | undefined {
	if (Array.isArray(value)) return value;
	if (value instanceof Map) return [...value].flat(1);
	if (value instanceof Set) return [...value];
	return isPlain(value) ? Object.values(value) : undefined;
}

/**
 * Whether `sameStored` can tell `value` from another: not when it holds an
 * object of a class of its own, whose content may be private, as a custom
 * column can give. A `toJSON` does not settle it, as it may leave some out.
 */
export function canCompare(value: unknown): boolean {
	if (!isObject(value) || value instanceof Date || bytesOf(value)) return true;
	return partsOf(value)?.every(canCompare) ?? false;
}

/**
 * Whether two values read from one store are the same, whatever the order of
 * their keys. Two objects it cannot compare (`canCompare`) are `opaque`: the
 * same or not.
 */
export function sameStored(a: unknown, b: unknown, opaque: boolean): boolean {
	if (Object.is(a, b)) return true;
	if (
		!isObject(a) ||
		!isObject(b) ||
		Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)
	)
		return false;
	if (a instanceof Date) return Object.is(a.getTime(), (b as Date).getTime());
	const bytes = bytesOf(a);
	if (bytes) {
		const others = bytesOf(b) as Uint8Array;
		return (
			bytes.length === others.length &&
			bytes.every((byte, index) => byte === others[index])
		);
	}
	if (!Array.isArray(a) && isPlain(a)) {
		const keys = Object.keys(a);
		return (
			keys.length === Object.keys(b).length &&
			keys.every(
				(key) =>
					Object.hasOwn(b, key) &&
					sameStored(a[key], (b as Plain)[key], opaque),
			)
		);
	}
	const parts = partsOf(a);
	if (parts === undefined) return opaque;
	const others = partsOf(b) as readonly unknown[];
	return (
		parts.length === others.length &&
		parts.every((part, index) => sameStored(part, others[index], opaque))
	);
}

/** A copy of a stored value that shares nothing with it but the objects `canCompare` refuses. */
export function copyOfStored<Value>(value: Value): Value;
export function copyOfStored(value: unknown): unknown {
	if (!isObject(value)) return value;
	if (Array.isArray(value)) return value.map((item) => copyOfStored(item));
	if (value instanceof Map)
		return new Map([...value].map((entry) => copyOfStored(entry)));
	if (value instanceof Set) return new Set([...value].map(copyOfStored));
	if (value instanceof Date || bytesOf(value))
		// A `Buffer` comes back as a plain `Uint8Array`.
		return Object.setPrototypeOf(
			structuredClone(value),
			Object.getPrototypeOf(value),
		);
	if (!isPlain(value)) return value;
	const copy = Object.create(Object.getPrototypeOf(value)) as Plain;
	// `__proto__` may be a key of a JSON value.
	for (const [key, item] of Object.entries(value))
		Object.defineProperty(copy, key, {
			value: copyOfStored(item),
			configurable: true,
			enumerable: true,
			writable: true,
		});
	// What afora notes of a row goes with its copy.
	for (const symbol of Object.getOwnPropertySymbols(value)) {
		Reflect.set(copy, symbol, Reflect.get(value, symbol));
	}
	return copy;
}
