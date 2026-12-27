import type { EventDefinition } from "../core/entity/event";
import { UnexpectedEvents } from "./exceptions";
import type { MemoryPublisher } from "./memory-publisher";

/** Where events are read from: an entity (or a use case) with `pullEvents()`, or a `memoryPublisher()`. */
export type EventSource =
	| {
			pullEvents(): readonly {
				readonly name: string;
				readonly entity: unknown;
				readonly payload?: unknown;
			}[];
	  }
	| Pick<MemoryPublisher, "published" | "clear">;

/**
 * An event as {@link eventsOf} gives it: its `name`, the `topic` it was
 * published to (only for a publisher), and as its `payload` the one it
 * declares, else the entity it carries (the instance for an entity, its JSON
 * for a publisher).
 */
export interface RaisedEvent {
	readonly name: string;
	readonly topic?: string;
	readonly payload: unknown;
}

const isPublisher = (
	source: EventSource,
): source is Pick<MemoryPublisher, "published" | "clear"> =>
	Array.isArray((source as Partial<MemoryPublisher>).published) &&
	typeof (source as Partial<MemoryPublisher>).clear === "function";

/**
 * Takes the events of `source`, in order, as `{ name, topic?, payload }`,
 * and leaves it empty: the queue of an entity or a use case (through
 * `pullEvents()`), or what a `memoryPublisher()` was given (which it clears).
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, eventOf, type EventDefinition } from "@afora/core";
 * import { eventsOf } from "@afora/core/testing";
 *
 * class Order extends entityOf(blueprintOf((ctx) => ({ item: ctx.text })), {
 * 	onCreate: () => OrderPlaced,
 * }) {}
 * const OrderPlaced: EventDefinition = eventOf("order.placed", Order);
 *
 * eventsOf(new Order({ item: "mug" })); // [{ name: "order.placed", payload: order }]
 * ```
 */
export function eventsOf(source: EventSource): RaisedEvent[] {
	if (isPublisher(source)) {
		const events = source.published.map(({ topic, event }) => ({
			name: event.name,
			topic,
			payload: event.payload ?? event.entity,
		}));
		source.clear();
		return events;
	}
	if (
		typeof source !== "object" ||
		source === null ||
		typeof source.pullEvents !== "function"
	) {
		throw new TypeError(
			"eventsOf expects an entity or a use case with pullEvents(), or a memoryPublisher().",
		);
	}
	return source
		.pullEvents()
		.map(({ name, entity, payload }) => ({ name, payload: payload ?? entity }));
}

/**
 * Asserts that `source` raised the events `names` (or their definitions),
 * in that order and no other, and gives them: it reads them with
 * {@link eventsOf}, so the queue is empty afterwards, passing or not.
 *
 * @throws {@link UnexpectedEvents} when the names differ; the message lists the expected and the raised ones.
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, eventOf, type EventDefinition } from "@afora/core";
 * import { expectEvents } from "@afora/core/testing";
 *
 * class Order extends entityOf(blueprintOf((ctx) => ({ item: ctx.text })), {
 * 	onCreate: () => OrderPlaced,
 * }) {}
 * const OrderPlaced: EventDefinition = eventOf("order.placed", Order);
 *
 * expectEvents(new Order({ item: "mug" }), ["order.placed"]);
 * ```
 */
export function expectEvents(
	source: EventSource,
	names: readonly (string | EventDefinition)[],
): RaisedEvent[] {
	const events = eventsOf(source);
	const expected = names.map((name) =>
		typeof name === "string" ? name : name.name,
	);
	const raised = events.map((event) => event.name);
	if (
		expected.length !== raised.length ||
		expected.some((name, index) => name !== raised[index])
	) {
		throw new UnexpectedEvents({
			source: "expectEvents",
			details: { expected, raised },
		});
	}
	return events;
}
