import type { IRepositoryProvider } from "../repository/types/repository.interface";

/** The outermost transaction of the store of each inner one (a savepoint in SQL). */
const roots = new WeakMap<object, object>();
/** The last audited write of each transaction, by its store. */
const last = new WeakMap<object, Promise<void>>();
/** The audited writes that run in a transaction and in those inside it, by the store of the outermost. */
const running = new WeakMap<object, Set<Turn>>();
/** Why a transaction cannot commit: a change made in it whose entry was not stored. */
const untold = new WeakMap<object, { readonly error: unknown }>();

/** An audited write of a transaction, while it runs. */
export interface Turn {
	readonly store: object;
	/** Whether one of a transaction inside this one, or around it, ran at the same time. */
	isCrossed: boolean;
}

const nothing = (): void => {};

async function noted<Result>(
	store: object,
	work: (turn: Turn) => Promise<Result>,
): Promise<Result> {
	const root = roots.get(store) ?? store;
	const turns = running.get(root) ?? new Set();
	running.set(root, turns);
	const turn: Turn = { store, isCrossed: false };
	for (const other of turns) {
		if (other.store === store) continue;
		other.isCrossed = true;
		turn.isCrossed = true;
	}
	turns.add(turn);
	try {
		return await work(turn);
	} finally {
		turns.delete(turn);
	}
}

/**
 * Runs `work`, an audited write, after those already asked for in the
 * transaction of `store`: a row lock does not hold between two writes of one
 * transaction, and each has to read what the one before it left. `work` only
 * calls the store, never a repository, so that it never waits for itself. A
 * write of a transaction inside this one is not waited for, as the store may
 * make this one wait for it: both know that they were not alone.
 */
export function inTurn<Result>(
	store: IRepositoryProvider,
	work: (turn: Turn) => Promise<Result>,
): Promise<Result> {
	const run = () => noted(store, work);
	const before = last.get(store);
	const result = before === undefined ? run() : before.then(run);
	last.set(store, result.then(nothing, nothing));
	return result;
}

/** Notes that a change made in the transaction of `store` has no entry, because of `error`. */
export function leaveUntold(store: IRepositoryProvider, error: unknown): void {
	if (!untold.has(store)) untold.set(store, { error });
}

/**
 * `run`, what a transaction of `store` does, for the store of that
 * transaction: when a change made in it was left without its entry, it fails
 * with the reason even if `run` caught that, and is undone.
 */
export function keepingEntries<Child extends object, Result>(
	store: object,
	run: (child: Child) => Promise<Result>,
): (child: Child) => Promise<Result> {
	return async (child) => {
		if (child !== store) roots.set(child, roots.get(store) ?? store);
		const result = await run(child);
		const failure = untold.get(child);
		if (failure !== undefined) throw failure.error;
		return result;
	};
}
