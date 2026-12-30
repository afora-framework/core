/** The arithmetic of the load run: percentiles, medians and the growth of a series. */

/** The value at `percent` of `values`, by nearest rank; `undefined` of none. */
export function percentile(
	values: readonly number[],
	percent: number,
): number | undefined {
	if (values.length === 0) return undefined;
	const sorted = [...values].sort((a, b) => a - b);
	const rank = Math.ceil((percent / 100) * sorted.length);
	return sorted[Math.max(0, rank - 1)];
}

export const median = (values: readonly number[]) => percentile(values, 50);

/** What was measured of a sample of milliseconds. */
export function summary(values: readonly number[], seconds?: number) {
	const round = (value: number | undefined) =>
		value === undefined ? undefined : Math.round(value * 100) / 100;
	return {
		count: values.length,
		...(seconds !== undefined && {
			perSecond: round(values.length / seconds),
		}),
		p50: round(percentile(values, 50)),
		p95: round(percentile(values, 95)),
		p99: round(percentile(values, 99)),
	};
}

/**
 * How much a series grew: the median of its last third less that of its first
 * third, after the first 20 % is dropped. `undefined` of fewer than 6 values
 * left, which say nothing.
 */
export function growth(series: readonly number[]) {
	const kept = series.slice(Math.ceil(series.length * 0.2));
	if (kept.length < 6) return undefined;
	const third = Math.floor(kept.length / 3);
	const first = median(kept.slice(0, third)) as number;
	const last = median(kept.slice(-third)) as number;
	return { by: last - first, ratio: (last - first) / first };
}
