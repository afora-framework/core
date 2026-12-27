import { logFailure } from "../logger/logger";
import { eventPolicyOf } from "./event-policy";
import { eventFailedOf, publishedOf, publishingProblem } from "./published";
import type { PublishEventsOptions } from "./types/event-policy.interface";

const KEYS = ["publisher", "topic", "events", "handle", "onPublishError"];

function validate(options: PublishEventsOptions): string | undefined {
	const given = options as unknown as Record<string, unknown>;
	const problem = publishingProblem("publishEvents", KEYS, given);
	if (problem !== undefined) return problem;
	const { onPublishError } = given;
	if (
		onPublishError !== undefined &&
		onPublishError !== "log" &&
		onPublishError !== "throw"
	) {
		return 'Expected publishEvents.onPublishError to be "log" or "throw".';
	}
	return undefined;
}

/**
 * An event policy that publishes the events of a call to a publisher of the
 * application, once the call succeeded (and committed):
 * `events: publishEvents({ publisher: "realtime", topic: "posts/{id}" })`.
 *
 * For each event, in order, it runs the event's own handler first (unless
 * `handle: false`), then publishes `{ name, command, operation, entity }`
 * to the topic, the entity as JSON with sensitive values masked; the context
 * and the variables are never published. `events` limits it to some names.
 * A handler that fails stops the call with `CommandEventFailed`, as with
 * `"after-commit"`. A publish that fails is logged and skipped
 * (`onPublishError: "log"`, the default) or fails the call (`"throw"`). A
 * publisher the application does not declare fails the call, caused by
 * `PublisherNotBound`.
 */
export const publishEvents = eventPolicyOf<PublishEventsOptions>({
	name: "publishEvents",
	validate,
	publishers: (options) => [options.publisher],
	handle: async (events, info, options) => {
		const { command, operation, logger } = info;
		const only = options.events ? new Set(options.events) : undefined;

		for (const [index, event] of events.entries()) {
			if (options.handle !== false) {
				try {
					await event.handle({ logger });
				} catch (cause) {
					throw eventFailedOf(cause, events, index, info);
				}
			}
			if (only && !only.has(event.name)) continue;

			let publisher: ReturnType<typeof info.publisher>;
			try {
				publisher = info.publisher(options.publisher);
			} catch (cause) {
				throw eventFailedOf(cause, events, index, info);
			}
			const { topic, event: published } = publishedOf(
				event,
				options.topic,
				info,
			);
			try {
				await publisher.publish(topic, published);
			} catch (cause) {
				if (options.onPublishError === "throw")
					throw eventFailedOf(cause, events, index, info);
				logFailure(
					logger,
					"event-publish-failed",
					{
						command: command.commandName,
						operation,
						event: event.name,
						publisher: options.publisher,
						topic,
					},
					cause,
				);
			}
		}
	},
});
