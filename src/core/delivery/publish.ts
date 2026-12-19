import type {
	IEventPublisher,
	PublishedEvent,
} from "../event-policy/types/event-policy.interface";
import { DEFAULT_ATTEMPTS } from "./backoff";
import { DeliveryRejected } from "./exceptions";
import type { DeliveryTarget } from "./types/engine.interface";

/** A publisher as a stored event reaches it: with the delivery it comes from. */
interface DeliveryPublisher {
	publish(
		topic: string,
		event: PublishedEvent,
		delivery: { readonly id: string; readonly attempt: number },
	): void | Promise<void>;
}

/**
 * The target of the deliveries of kind `publish`: gives `publisher` the
 * stored event, `{ topic, event }`, with the id of the delivery, the same on
 * every attempt, for a consumer to tell a repeated one. @internal
 */
export function publishTargetOf(publisher: IEventPublisher): DeliveryTarget {
	return {
		...DEFAULT_ATTEMPTS,
		async handle({ id, attempt, payload, target }) {
			const { topic, event } = (payload ?? {}) as {
				readonly topic?: unknown;
				readonly event?: unknown;
			};
			if (
				typeof topic !== "string" ||
				typeof event !== "object" ||
				event === null
			) {
				throw new DeliveryRejected({
					source: target,
					details: { reason: "Expected a stored event: { topic, event }." },
				});
			}
			await (publisher as DeliveryPublisher).publish(
				topic,
				event as unknown as PublishedEvent,
				{ id, attempt },
			);
		},
	};
}
