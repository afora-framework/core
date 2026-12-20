const UNITS: Readonly<Record<string, number>> = {
	days: 86_400_000,
	hours: 3_600_000,
	minutes: 60_000,
	seconds: 1000,
};

/** ISO 8601 with an offset: without one, the date depends on the machine. */
const DATE_TIME =
	/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * The time of an ISO 8601 text with its offset, or `undefined` when it is not
 * one, or names a day that does not exist (February 30). @internal
 */
export function timeOfText(text: string): number | undefined {
	const day = DATE_TIME.exec(text)?.[1];
	if (day === undefined) return undefined;
	// A day past the end of its month would be read as one of the next.
	const midnight = new Date(`${day}T00:00:00Z`);
	const time = Date.parse(text);
	return Number.isNaN(midnight.getTime()) ||
		Number.isNaN(time) ||
		midnight.toISOString().slice(0, 10) !== day
		? undefined
		: time;
}

/**
 * The milliseconds of a duration (`{ days: 1, hours: 2 }`), or `undefined`
 * when `value` is not one: another unit, or an amount that is not a finite
 * number above 0. `{}` is 0. @internal
 */
export function millisecondsOf(value: unknown): number | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return undefined;
	}
	let total = 0;
	for (const [unit, amount] of Object.entries(value)) {
		const size = Object.hasOwn(UNITS, unit) ? UNITS[unit] : undefined;
		if (size === undefined) return undefined;
		if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
			return undefined;
		}
		total += amount * size;
	}
	return total;
}
