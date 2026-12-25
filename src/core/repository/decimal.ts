/** A decimal held whole: `digits` divided by ten to the `scale`. No sum of them rounds. */
export interface Decimal {
	readonly digits: bigint;
	readonly scale: number;
}

export const ZERO: Decimal = Object.freeze({ digits: 0n, scale: 0 });

const DECIMAL = /^([+-]?\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i;

/** The decimal `text` writes, the shortest that reads as the number for a number; `undefined` for any other. */
export function decimalOf(text: unknown): Decimal | undefined {
	const match = DECIMAL.exec(String(text));
	if (match === null) return undefined;
	const [, whole, fraction = "", exponent = "0"] = match;
	const digits = BigInt(`${whole}${fraction}`);
	const scale = fraction.length - Number(exponent);
	return scale < 0
		? { digits: digits * 10n ** BigInt(-scale), scale: 0 }
		: { digits, scale };
}

export function plus(a: Decimal, b: Decimal): Decimal {
	const scale = Math.max(a.scale, b.scale);
	const to = (one: Decimal) => one.digits * 10n ** BigInt(scale - one.scale);
	return { digits: to(a) + to(b), scale };
}

/** `decimal` as text, for a sum a provider gives. */
export const textOf = ({ digits, scale }: Decimal): string =>
	`${digits}${scale === 0 ? "" : `e-${scale}`}`;

/** The exact sum of `numbers`, as text: `"NaN"` when one of them is no decimal. */
export function exactSumOf(numbers: readonly (number | string)[]): string {
	let sum = ZERO;
	for (const number of numbers) {
		const decimal = decimalOf(number);
		if (decimal === undefined) return "NaN";
		sum = plus(sum, decimal);
	}
	return textOf(sum);
}

/** The number nearest to `decimal`. */
export const numberOf = (decimal: Decimal): number => Number(textOf(decimal));

const absolute = (value: bigint): bigint => (value < 0n ? -value : value);

/** The number nearest to `sum` divided by `count`. */
export function quotientOf(sum: Decimal, count: number): number {
	const by = BigInt(count);
	// More digits than a number holds, and one more that says whether any is left.
	const more = 40;
	const digits = sum.digits * 10n ** BigInt(more);
	const rest = digits % by === 0n ? 0n : 1n;
	const whole = (absolute(digits) / by) * 10n + rest;
	return numberOf({
		digits: digits < 0n ? -whole : whole,
		scale: sum.scale + more + 1,
	});
}

/** `sum`, of integers, divided by `count`, to the nearest integer: a half goes away from zero. */
export function roundedQuotientOf(sum: Decimal, count: number): bigint {
	const by = BigInt(count);
	const whole = (absolute(sum.digits) * 2n + by) / (by * 2n);
	return sum.digits < 0n ? -whole : whole;
}
