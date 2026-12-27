/**
 * A transaction for a standard use case that writes one row after another,
 * over the dependencies of its call. Internal.
 */

export interface Atomic {
	/**
	 * Whether what `run` writes is undone when it throws: the provider of the
	 * repository has transactions.
	 */
	readonly transactional: boolean;
	/**
	 * Runs `run` in a transaction of its own, inside that of the call when it
	 * has one; without one, as it is.
	 */
	readonly run: <Result>(run: () => Promise<Result>) => Promise<Result>;
}

/** The transaction over the repository the dependency `key` holds in this call. */
export type AtomicOf = (key: string) => Atomic;

const atomics = new WeakMap<object, AtomicOf>();

/** Gives the steps that read `dependencies` their transactions. */
export function setAtomic(dependencies: object, atomic: AtomicOf): void {
	atomics.set(dependencies, atomic);
}

/** What `setAtomic` gave the dependencies of a call. */
export function atomicOf(dependencies: object, key: string): Atomic {
	const atomic = atomics.get(dependencies);
	if (atomic === undefined)
		throw new TypeError("No transaction: not in a call.");
	return atomic(key);
}
