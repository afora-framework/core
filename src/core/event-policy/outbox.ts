import { storedEventOf } from "../delivery/payload";
import { collectedEntityOf } from "../entity/event-state";
import { eventPolicyOf } from "./event-policy";
import { eventFailedOf, publishedOf, publishingProblem } from "./published";
import type { OutboxEventsOptions } from "./types/event-policy.interface";

const KEYS = ["publisher", "topic", "events", "handle", "queue"];

/** The queue of the deliveries of a policy that names none. @internal */
export const EVENTS_QUEUE = "events";

function validate(options: OutboxEventsOptions): string | undefined {
	const given = options as unknown as Record<string, unknown>;
	const problem = publishingProblem("outboxEvents", KEYS, given);
	if (problem !== undefined) return problem;
	if (
		given.queue !== undefined &&
		(typeof given.queue !== "string" || given.queue === "")
	) {
		return "Expected outboxEvents.queue to be the name of a queue.";
	}
	return undefined;
}

/**
 * An event policy that stores the events of a call in its transaction, for
 * the deliveries of the application to publish later:
 * `events: outboxEvents({ publisher: "broker", topic: "orders/{id}" })`.
 *
 * Each event is one delivery, written before the commit: a call that rolls
 * back leaves none, and one that commits cannot lose them. The publisher gets
 * what `publishEvents` gives it, and the id of the delivery, at least once;
 * the entity is as the repository call that collected the event left it.
 * The events of one call keep their order. The command needs
 * `transaction: true`, and the application a `delivery` whose repository has
 * the provider of the others. After the commit each event runs its own
 * handler, unless `handle: false`; one that fails stops the call with
 * `CommandEventFailed`, and the deliveries stay. `execute` applies no policy,
 * so it stores nothing.
 */
export const outboxEvents = eventPolicyOf<OutboxEventsOptions>({
	name: "outboxEvents",
	validate,
	publishers: (options) => [options.publisher],
	inTransaction: async (events, info, options) => {
		const only = options.events ? new Set(options.events) : undefined;
		const stored = only
			? events.filter((event) => only.has(event.name))
			: events;
		if (stored.length === 0) return;
		await info.deliveries.write(
			stored.map((event) => ({
				kind: "publish" as const,
				queue: options.queue ?? EVENTS_QUEUE,
				target: options.publisher,
				payload: storedEventOf(
					publishedOf(event, options.topic, info, collectedEntityOf(event)),
				),
				chain: `publish:${options.publisher}`,
			})),
		);
	},
	handle: async (events, info, options) => {
		if (options.handle === false) return;
		for (const [index, event] of events.entries()) {
			try {
				await event.handle({ logger: info.logger });
			} catch (cause) {
				throw eventFailedOf(cause, events, index, info);
			}
		}
	},
});
