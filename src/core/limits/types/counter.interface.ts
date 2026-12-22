/** What a {@link LimitCounter} answers after it counted one more. */
export interface LimitCount {
	/** How many were counted in the window, this one included. */
	readonly count: number;
	/** When the window ends and the count starts again, in epoch milliseconds. */
	readonly resetsAt: number;
}

/**
 * Where the counts of a limit live. A key is counted in a fixed window: the
 * first count opens it, and the next ones do not extend it. The keys hold a
 * digest of what is counted, never an email or a token.
 *
 * It must not write in the transaction of the call it limits: a refused call
 * is rolled back, and its count has to stay.
 */
export interface LimitCounter {
	/**
	 * Adds 1 to `key`, in a window of `windowMs` milliseconds, and gives the
	 * count. In one atomic operation: of calls at the same time, no two get the
	 * same count. When it fails, the call it limits is refused.
	 */
	add(key: string, windowMs: number): LimitCount | Promise<LimitCount>;
	/** Takes 1 back from the open window of `key`, never below 0. Nothing without one. */
	undo(key: string): unknown;
	/** Forgets `key`: its next count is 1. */
	reset(key: string): unknown;
}
