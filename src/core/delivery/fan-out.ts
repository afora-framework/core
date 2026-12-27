import type {
	IEventPublisher,
	PublishedEvent,
} from "../event-policy/types/event-policy.interface";

/** One attempt to deliver an event to one endpoint. */
interface EndpointMessage {
	/** The id of the delivery of this endpoint, the same on every attempt. */
	readonly id: string;
	/** One of what `endpointsOf` gave. */
	readonly endpoint: string;
	readonly topic: string;
	readonly event: PublishedEvent;
	/** When the event was stored, as ISO 8601. */
	readonly occurredAt: string;
	readonly attempt: number;
	readonly maxAttempts: number;
}

/**
 * What a publisher that sends an event to several endpoints gives the
 * deliveries: each endpoint then has a delivery of its own, retried alone.
 */
export interface FanOut {
	/** The endpoints of an event, each as a text that names it from one attempt to the next. */
	endpointsOf(topic: string, event: PublishedEvent): Promise<readonly string[]>;
	send(message: EndpointMessage): Promise<void>;
}

/** Carries the {@link FanOut} of a publisher. @internal */
export const FanOutKey: unique symbol = Symbol("afora.delivery.fan-out");

/** The {@link FanOut} of `publisher`, when it has one. @internal */
export function fanOutOf(publisher: IEventPublisher): FanOut | undefined {
	return (publisher as { readonly [FanOutKey]?: FanOut })[FanOutKey];
}
