const UNITS: Readonly<Record<string, number>> = {
	days: 86_400_000,
	hours: 3_600_000,
	minutes: 60_000,
	seconds: 1000,
};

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
