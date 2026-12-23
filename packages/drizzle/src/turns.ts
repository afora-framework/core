/** The use of one connection by the operations of one scope. */
export interface Turns {
	/** Runs `work` beside the others that share. */
	share<Result>(work: () => Promise<Result> | Result): Promise<Result>;
	/**
	 * Runs `work` with nothing beside it: after what is running, and before
	 * what is asked for meanwhile.
	 */
	alone<Result>(work: () => Promise<Result> | Result): Promise<Result>;
}

/** Runs `work` in a turn of the connection, or of the transaction its caller is in. */
export type Turn = <Result>(
	kind: keyof Turns,
	work: () => Promise<Result>,
) => Promise<Result>;

/**
 * The turns of a scope. A transaction, or a savepoint, undoes every statement
 * its connection got since it began, whoever sent it, so nothing else of the
 * scope may run from its first statement to its last.
 */
export function turnsOf(): Turns {
	let running = 0;
	let held: Promise<void> | undefined;
	let idle: (() => void) | undefined;
	return {
		async share(work) {
			while (held) await held;
			running += 1;
			try {
				return await work();
			} finally {
				running -= 1;
				if (running === 0) idle?.();
			}
		},
		async alone(work) {
			while (held) await held;
			const turn = Promise.withResolvers<void>();
			held = turn.promise;
			try {
				if (running > 0) {
					await new Promise<void>((resolve) => {
						idle = resolve;
					});
					idle = undefined;
				}
				return await work();
			} finally {
				held = undefined;
				turn.resolve();
			}
		},
	};
}

const shared = new WeakMap<object, Turns>();

/** The turns of the connection `client`, the same for whoever asks. */
export function turnsOfClient(client: object): Turns {
	let turns = shared.get(client);
	if (turns === undefined) {
		turns = turnsOf();
		shared.set(client, turns);
	}
	return turns;
}
