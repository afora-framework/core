import type { DeliveryTarget } from "./types/engine.interface";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/**
 * A backoff that waits `first` milliseconds after the first attempt, then
 * `factor` times the wait before it, up to `max`. @internal
 */
export function backoffOf({
	first,
	factor,
	max,
}: {
	readonly first: number;
	readonly factor: number;
	readonly max: number;
}): (attempt: number) => number {
	return (attempt) => Math.min(max, first * factor ** Math.max(0, attempt - 1));
}

/**
 * How a delivery is tried when its target does not say: 10 attempts, 10
 * seconds apart then twice as long each time, up to an hour, each under a
 * lease of 5 minutes.
 */
export const DEFAULT_ATTEMPTS: Omit<DeliveryTarget, "handle"> = Object.freeze({
	maxAttempts: 10,
	lease: 5 * MINUTE,
	backoff: backoffOf({ first: 10 * SECOND, factor: 2, max: HOUR }),
});
