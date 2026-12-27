import type { EntityDuration } from "../../entity/types/entity.interface";

/**
 * One thing a limit counts by: the `subject` of the caller, one of their
 * claims, a key of the context or a key of the input.
 *
 * @experimental
 */
export type UseCaseLimitKey =
	| "subject"
	| `claims.${string}`
	| `context.${string}`
	| `input.${string}`;

/**
 * How many times a use case may be called through an output in a window of
 * time, before a 429 (`UseCaseLimitReached`).
 *
 * @experimental
 */
export interface UseCaseLimit {
	/** How many calls are answered in a window. */
	readonly max: number;
	/** How long the window lasts, from its first call: `{ days: 1 }`. */
	readonly window: EntityDuration;
	/**
	 * What each count is for. A list is one count for the values together:
	 * `["subject", "input.eventId"]` is per caller and event.
	 */
	readonly per: UseCaseLimitKey | readonly UseCaseLimitKey[];
}
