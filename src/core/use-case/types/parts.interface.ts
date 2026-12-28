/**
 * Takes one part of an answer given in parts, already checked by the `parts`
 * of the use case. The next part is asked for once it resolves; what it throws
 * ends the call, which rejects with it.
 *
 * @experimental
 */
export type OnPart = (part: unknown) => void | Promise<void>;

/** What `command.run` hands the use case it runs, when the caller gave either. @internal */
export interface PartsCall {
	readonly onPart?: OnPart | undefined;
	/** Ends the iteration of the parts when aborted. */
	readonly signal?: AbortSignal | undefined;
	/** Told of a generator an abort left running; `closing` resolves once it closed. */
	readonly onAbandoned?: ((closing: Promise<void>) => void) | undefined;
}
