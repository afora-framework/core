import { currentTime } from "../clock";
import { millisecondsOf } from "../delivery/duration";
import { activeRuntime, CountingApplicationKey } from "../runtime-scope";
import { UseCaseLimitReached } from "../use-case/exceptions";
import type { LimitCounter } from "./types/counter.interface";

const SECOND = 1000;
/** A year with a day to spare: longer is more likely a mistake of unit. */
const LONGEST = 366 * 86_400_000;

/** The milliseconds of the `window` of a limit; `undefined` when it cannot be one. @internal */
export function windowMsOf(window: unknown): number | undefined {
	const ms = millisecondsOf(window);
	return ms !== undefined && ms >= SECOND && ms <= LONGEST ? ms : undefined;
}

/** Whether `max` can be the `max` of a limit. @internal */
export const isLimitMax = (max: unknown): max is number =>
	Number.isSafeInteger(max) && (max as number) > 0;

/**
 * The key `values` are counted under: what it is for in clear, so that a
 * store can be read by a person, and the values only in a SHA-256. It has the
 * name of the application running the call, when there is one: two that share
 * a counter do not share a count. @internal
 */
export async function limitKeyOf(
	use: "attempts" | "limits",
	source: string,
	path: string,
	values: readonly unknown[],
): Promise<string> {
	const application =
		activeRuntime()?.application?.[CountingApplicationKey] ?? null;
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(
			JSON.stringify([use, application, source, path, ...values]),
		),
	);
	const hex = [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
	const owner = application === null ? "" : `${application}:`;
	return `${use}:${owner}${source}:${path}:${hex}`;
}

/**
 * Counts one more under `key`, and throws `UseCaseLimitReached` when that is
 * past `max`. A count that is not a number is past it; a counter that fails
 * passes its error up, so the call is refused either way. Gives when the
 * window ends, for `undo`. @internal
 */
export async function countWithin(
	counter: LimitCounter,
	key: string,
	{ max, windowMs }: { readonly max: number; readonly windowMs: number },
	refused: { readonly source: string; readonly code: LimitCode },
): Promise<number> {
	const { count, resetsAt } = await counter.add(key, windowMs);
	// Compared as it is, null, "" and false would be 0.
	if (typeof count === "number" && count <= max) return resetsAt;
	const left = resetsAt - currentTime();
	throw new UseCaseLimitReached({
		source: refused.source,
		details: {
			code: refused.code,
			retryAfter: Math.max(
				1,
				Math.ceil((Number.isFinite(left) ? left : windowMs) / SECOND),
			),
		},
	});
}

/** What was limited: the attempts of a sign-in, or the calls of a use case. */
type LimitCode = "too_many_attempts" | "limit_reached";
