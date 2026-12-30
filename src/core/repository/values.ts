/** Whether `value` is a plain object, with no class of its own. */
export function plain(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		(Object.getPrototypeOf(value) === Object.prototype ||
			Object.getPrototypeOf(value) === null)
	);
}

/** Whether `value` is `{ in: [...] }`. */
export function isMembership(
	value: unknown,
): value is { readonly in: readonly unknown[] } {
	return (
		plain(value) && Object.keys(value).length === 1 && Array.isArray(value.in)
	);
}

/** Whether `value` is missing (`undefined` or `null`), which no row of a `where` matches. */
export function isMissingValue(value: unknown): value is undefined | null {
	return value === undefined || value === null;
}

/** Whether a text in `value`, at any depth, has a NUL, which not every database takes. */
export function holdsNul(value: unknown): boolean {
	if (typeof value === "string") return value.includes("\0");
	if (Array.isArray(value)) return value.some(holdsNul);
	return (
		plain(value) &&
		Object.entries(value).some(([key, held]) => holdsNul(key) || holdsNul(held))
	);
}

/**
 * Whether a text in `value`, at any depth, has half of a surrogate pair by
 * itself, which SQL stores as another character.
 */
export function holdsHalfPair(value: unknown): boolean {
	if (typeof value === "string") return !value.isWellFormed();
	if (Array.isArray(value)) return value.some(holdsHalfPair);
	return (
		plain(value) &&
		Object.entries(value).some(
			([key, held]) => holdsHalfPair(key) || holdsHalfPair(held),
		)
	);
}

/** Structural JSON/data equality without depending on object key insertion order. */
export function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a instanceof Date || b instanceof Date)
		return (
			a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
		);
	if (Array.isArray(a) || Array.isArray(b))
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((value, index) => sameValue(value, b[index]))
		);
	if (!plain(a) || !plain(b)) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]))
	);
}

function codePoints(text: string): number[] {
	return Array.from(text, (char) => char.codePointAt(0) as number);
}

function rank(value: unknown): number {
	return value instanceof Date
		? 1
		: ({ number: 0, bigint: 0, string: 2, boolean: 3 }[
				typeof value as string
			] ?? 4);
}

/** Orders two present scalars: numbers numerically, strings by code point. */
export function compareScalars(a: unknown, b: unknown): number {
	const [left, right] = [rank(a), rank(b)];
	if (left !== right) return left - right;
	if (typeof a === "string" && typeof b === "string") {
		const [x, y] = [codePoints(a), codePoints(b)];
		for (let index = 0; index < Math.min(x.length, y.length); index++) {
			const difference = (x[index] as number) - (y[index] as number);
			if (difference !== 0) return difference;
		}
		return x.length - y.length;
	}
	const [x, y] = [
		a instanceof Date ? a.getTime() : Number(a),
		b instanceof Date ? b.getTime() : Number(b),
	];
	return x < y ? -1 : x > y ? 1 : 0;
}
