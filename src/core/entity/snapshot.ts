import { putRecordState, recordStateOf } from "../record/abstract-record";
import { endChanges, inChanges, startChanges } from "../record/changes";
import { awaitsCreate, putAwaitsCreate } from "./abstract-entity";
import { putQueuedEvents, queuedEventsOf } from "./event";

/**
 * The state of `record` now: its values (so its version and its `deletedAt`),
 * the events queued for it, and whether it waits for what `create` gives it.
 * The function it gives puts all of it back. What a class keeps outside its
 * blueprint is its own, and stays.
 */
function stateOf(record: object): () => void {
	const state = recordStateOf(record) as Readonly<Record<string, unknown>>;
	const events = queuedEventsOf(record);
	const awaits = awaitsCreate(record);
	return () => {
		putRecordState(record, state);
		putQueuedEvents(record, events);
		putAwaitsCreate(record, awaits);
	};
}

/** The records and entities of an attempt, for what a transaction undoes in the database. @internal */
export interface RecordsAttempt {
	/** Runs the attempt, or the part of it that may change them. */
	run<Value>(run: () => Value): Value;
	/** Puts back each one it changed, as it was before. */
	undo(): void;
	/** Forgets them. */
	end(): void;
}

/**
 * Starts an attempt. The state of a record is taken as it first changes in
 * it, wherever it is held, so an attempt costs what it changes. Without
 * `AsyncLocalStorage` nothing tells which attempt a change is made in: the
 * state of each one reached from what `held` gives is taken here instead.
 * @internal
 */
export function attemptRecords(held: () => readonly unknown[]): RecordsAttempt {
	const changes = startChanges(stateOf);
	if (changes === undefined) {
		const undo = recordsSnapshot(held());
		return { run: (run) => run(), undo, end() {} };
	}
	return {
		run: (run) => inChanges(changes, run),
		undo() {
			for (const undo of changes.undo.values()) undo();
		},
		end: () => endChanges(changes),
	};
}

/** The values inside `held` when it is a list, a map, a set or a plain object. */
function valuesIn(held: object): Iterable<unknown> {
	if (Array.isArray(held) || held instanceof Set) return held;
	if (held instanceof Map) return held.values();
	const prototype = Object.getPrototypeOf(held);
	if (prototype !== Object.prototype && prototype !== null) return [];
	// A getter is code: reading it here would run it.
	return Object.values(Object.getOwnPropertyDescriptors(held)).map(
		(descriptor) => descriptor.value as unknown,
	);
}

/**
 * Takes the state of every record and entity reached from `roots`, at any
 * depth, and gives what puts all of it back.
 */
function recordsSnapshot(roots: readonly unknown[]): () => void {
	const puts: (() => void)[] = [];
	const seen = new Set<object>();
	const left: unknown[] = [...roots];
	while (left.length > 0) {
		const held = left.pop();
		if (typeof held !== "object" || held === null || seen.has(held)) continue;
		seen.add(held);
		const state = recordStateOf(held);
		if (state !== undefined) puts.push(stateOf(held));
		for (const value of state ? Object.values(state) : valuesIn(held)) {
			if (typeof value === "object" && value !== null) left.push(value);
		}
	}
	return () => {
		for (const put of puts) put();
	};
}
