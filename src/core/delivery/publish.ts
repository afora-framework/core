import { sha256Of } from "../auth/secret";
import type {
	IEventPublisher,
	PublishedEvent,
} from "../event-policy/types/event-policy.interface";
import { DEFAULT_ATTEMPTS } from "./backoff";
import { DeliveryRejected } from "./exceptions";
import { fanOutOf } from "./fan-out";
import { eventFromStored } from "./payload";
import type {
	DeliveryRepository,
	DeliveryTarget,
} from "./types/engine.interface";
import { deliveryWriterOf } from "./write";

/** A publisher as a stored event reaches it: with the delivery it comes from. */
interface DeliveryPublisher {
	publish(
		topic: string,
		event: PublishedEvent,
		delivery: { readonly id: string; readonly attempt: number },
	): void | Promise<void>;
}

/** What the delivery of one endpoint holds beside the stored event. */
interface OfEndpoint {
	readonly endpoint?: unknown;
	readonly occurredAt?: unknown;
}

/**
 * The target of the deliveries of kind `publish`: gives `publisher` the
 * stored event, `{ topic, event }`, with the id of the delivery, the same on
 * every attempt, for a consumer to tell a repeated one.
 *
 * With a publisher of several endpoints, the delivery of the event stores one
 * for each endpoint in `repository`, with the key `<id>:<SHA-256 of the
 * endpoint>`, and those are sent and retried each on its own. @internal
 */
export function publishTargetOf(
	publisher: IEventPublisher,
	repository?: DeliveryRepository,
): DeliveryTarget {
	const each = fanOutOf(publisher);
	return {
		...DEFAULT_ATTEMPTS,
		async handle(message, span) {
			const { id, attempt, payload, target } = message;
			const stored = eventFromStored(payload);
			if (stored === undefined) {
				throw new DeliveryRejected({
					source: target,
					details: { reason: "Expected a stored event: { topic, event }." },
				});
			}
			const { topic, event } = stored;
			if (each === undefined || repository === undefined) {
				await (publisher as DeliveryPublisher).publish(topic, event, {
					id,
					attempt,
				});
				return;
			}
			const { endpoint, occurredAt } = payload as OfEndpoint;
			if (typeof endpoint === "string") {
				await each.send({
					id,
					endpoint,
					topic,
					event,
					occurredAt:
						typeof occurredAt === "string" ? occurredAt : message.createdAt,
					attempt,
					maxAttempts: message.maxAttempts,
				});
				return;
			}
			const endpoints = new Set(await each.endpointsOf(topic, event));
			if (endpoints.size === 0) return;
			await deliveryWriterOf(repository, undefined, span).write(
				await Promise.all(
					[...endpoints].map(async (name) => ({
						kind: "publish" as const,
						queue: message.queue,
						target,
						payload: {
							...(payload as object),
							endpoint: name,
							occurredAt: message.createdAt,
						},
						// Due since the event was stored: this same pass sends it.
						dueAt: message.createdAt,
						// Of one length, and with no token the URL may hold.
						key: `${id}:${await sha256Of(name)}`,
					})),
				),
			);
			return "stored";
		},
	};
}
