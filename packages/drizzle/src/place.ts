/** A transaction, or one nested in another, as the place some work runs in. */
export interface Place {
	/** Whether its work still runs. */
	alive(): boolean;
	/** The transaction it is nested in. */
	readonly outer?: Place | undefined;
	/** The place its caller ran in, which may be of another database. */
	readonly around: Place | undefined;
}

/** The slice of `AsyncLocalStorage` used here. */
interface Storage {
	run<Value>(place: Place, work: () => Value): Value;
	getStore(): Place | undefined;
}

let storage: Storage | null | undefined;

/** Looked up at the first use, not at import: `null` where the runtime has none. */
function storageOf(): Storage | null {
	if (storage !== undefined) return storage;
	const { process } = globalThis as {
		process?: { getBuiltinModule?: (id: string) => unknown };
	};
	const hooks = process?.getBuiltinModule?.("node:async_hooks") as
		| { AsyncLocalStorage?: new () => Storage }
		| undefined;
	storage = hooks?.AsyncLocalStorage ? new hooks.AsyncLocalStorage() : null;
	return storage;
}

/** Whether the runtime tells the place of the code running now. */
export const tellsPlaces = (): boolean => storageOf() !== null;

/** The place of the code running now. */
export const placeNow = (): Place | undefined => storageOf()?.getStore();

/** Runs `work` in `place`. */
export function runIn<Value>(place: Place, work: () => Value): Value {
	const store = storageOf();
	return store === null ? work() : store.run(place, work);
}

function isWithin(place: Place, outer: Place): boolean {
	for (let at: Place | undefined = place; at; at = at.outer)
		if (at === outer) return true;
	return false;
}

/**
 * Where an operation asked of `place` runs: in the transaction nested in it
 * whose work asks, if any, as that one keeps `place` waiting until it ends.
 */
export function innermost<P extends Place>(place: P): P {
	for (let at = placeNow(); at; at = at.around)
		if (at.alive() && isWithin(at, place)) return at as P;
	return place;
}

/** The innermost open transaction the code running now is in, of those `among` accepts. */
export function openPlace<P extends Place>(
	among: (place: Place) => place is P,
): P | undefined {
	for (let at = placeNow(); at; at = at.around)
		if (at.alive() && among(at)) return at;
	return undefined;
}
