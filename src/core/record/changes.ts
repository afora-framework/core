import { type AsyncContextStorage, newAsyncStorage } from "../runtime-scope";

/**
 * What an attempt changed: the state each record had before its first change
 * in it, as the function that puts it back. @internal
 */
export interface Changes {
	/** The changes of the attempt this one runs in. */
	readonly around: Changes | undefined;
	/** Takes the state of a record about to change, and gives what puts it back. */
	readonly take: (record: object) => () => void;
	readonly undo: Map<object, () => void>;
	/** An attempt that ended notes nothing: a promise nobody waited for may outlive it. */
	ended: boolean;
}

/** How many attempts are running: with none, a change looks for nothing. */
let running = 0;
/** The storage carrying the changes of an attempt across awaits; `null` without `AsyncLocalStorage`, `undefined` until looked up. */
let storage: AsyncContextStorage<Changes> | null | undefined;

/**
 * Starts to note what an attempt changes, inside the one of the code calling
 * this, if any; `undefined` where the runtime has no `AsyncLocalStorage`, and
 * so nothing tells the changes of one call from those of another.
 * @internal
 */
export function startChanges(take: Changes["take"]): Changes | undefined {
	if (storage === undefined) storage = newAsyncStorage<Changes>();
	if (storage === null) return undefined;
	const around = storage.getStore();
	running++;
	return { around, take, undo: new Map(), ended: false };
}

/** Runs `run`, whose changes `changes` notes. @internal */
export function inChanges<Value>(changes: Changes, run: () => Value): Value {
	return storage ? storage.run(changes, run) : run();
}

/** Ends `changes`, which holds no record after. @internal */
export function endChanges(changes: Changes): void {
	if (changes.ended) return;
	changes.ended = true;
	changes.undo.clear();
	running--;
}

/**
 * To be called before `record` changes in any way: the attempts it changes in
 * note the state it has now, unless they did. An outer one notes it too, as
 * it may fail after the inner one did not.
 * @internal
 */
export function noteChange(record: object): void {
	if (running === 0) return;
	let undo: (() => void) | undefined;
	let changes = storage?.getStore();
	for (; changes !== undefined; changes = changes.around) {
		if (changes.ended) continue;
		// Those around it were running when it noted this, and did so too.
		if (changes.undo.has(record)) return;
		undo ??= changes.take(record);
		changes.undo.set(record, undo);
	}
}

/**
 * With `asyncContext: false`, acts as a runtime without `AsyncLocalStorage`.
 * For the tests of afora.
 * @internal
 */
export function resetChanges(
	options: { readonly asyncContext?: boolean } = {},
): void {
	storage = options.asyncContext === false ? null : undefined;
}
