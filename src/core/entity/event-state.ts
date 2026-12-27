import type { JsonValue } from "../json";
import { type EntityEvent, emittedStateOf } from "./event";

/** The entity of a collected event as JSON, or why it has none. */
type EventState = { readonly json: JsonValue } | { readonly error: unknown };

const kept = new WeakMap<EntityEvent, EventState>();

/**
 * The entity of an event as JSON, as it is now: its `toJSON` masks sensitive
 * values. `null` for an event with a payload, which goes in its place. @internal
 */
export function entityJsonOf(event: EntityEvent): JsonValue {
	if (event.payload !== undefined) return null;
	const text = JSON.stringify(event.entity);
	return text === undefined ? null : (JSON.parse(text) as JsonValue);
}

/**
 * Keeps the entity of each of `events` as it is now, the moment they are
 * collected, for what stores them later: the entity may change until then.
 * Only those `stores` says something will store. An entity JSON cannot hold,
 * or one `check` throws for, fails what reads it and not the call that
 * collected it, whose error a use case may catch. An event with a payload has
 * no entity to keep, as its payload was taken when it was emitted: `check` is
 * also given what the entity was then. @internal
 */
export function keepEventStates(
	events: readonly EntityEvent[],
	stores: (event: EntityEvent) => boolean,
	check: (
		entity: object,
		emitted: Readonly<Record<string, unknown>> | undefined,
	) => void,
): void {
	const byEntity = new Map<object, EventState>();
	for (const event of events) {
		if (!stores(event)) continue;
		const emitted = emittedStateOf(event);
		let state = emitted === undefined ? byEntity.get(event.entity) : undefined;
		if (state === undefined) {
			try {
				check(event.entity, emitted);
				state = { json: entityJsonOf(event) };
			} catch (error) {
				state = { error };
			}
			if (emitted === undefined) byEntity.set(event.entity, state);
		}
		kept.set(event, state);
	}
}

/** The entity of an event as JSON, as it was when the event was collected. @internal */
export function collectedEntityOf(event: EntityEvent): JsonValue {
	const state = kept.get(event);
	if (state === undefined) return entityJsonOf(event);
	if ("error" in state) throw state.error;
	return state.json;
}
