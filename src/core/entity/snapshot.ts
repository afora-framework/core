import { putRecordState, recordStateOf } from "../record/abstract-record";
import { awaitsCreate, putAwaitsCreate } from "./abstract-entity";
import { putQueuedEvents, queuedEventsOf } from "./event";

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
 * depth: its values (so its version and its `deletedAt`), the events queued
 * for it, and whether it waits for what `create` gives it. The function it
 * gives puts all of it back, for what a transaction undid in the database.
 * What a class keeps outside its blueprint is its own, and stays.
 * @internal
 */
export function recordsSnapshot(roots: readonly unknown[]): () => void {
	const puts: (() => void)[] = [];
	const seen = new Set<object>();
	const left: unknown[] = [...roots];
	while (left.length > 0) {
		const held = left.pop();
		if (typeof held !== "object" || held === null || seen.has(held)) continue;
		seen.add(held);
		const state = recordStateOf(held);
		if (state !== undefined) {
			const events = queuedEventsOf(held);
			const awaits = awaitsCreate(held);
			puts.push(() => {
				putRecordState(held, state);
				putQueuedEvents(held, events);
				putAwaitsCreate(held, awaits);
			});
		}
		for (const value of state ? Object.values(state) : valuesIn(held)) {
			if (typeof value === "object" && value !== null) left.push(value);
		}
	}
	return () => {
		for (const put of puts) put();
	};
}
