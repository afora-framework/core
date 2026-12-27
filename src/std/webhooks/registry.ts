import type { BoundRepositoryOf } from "../../core/event-policy/publishers";
import type { PublishedEvent } from "../../core/event-policy/types/event-policy.interface";
import type {
	WebhookEndpoints,
	WebhookTarget,
} from "./types/webhooks.interface";

/** What a store of endpoints gives beside their list. */
export interface WebhookRegistry {
	/** The same endpoints, read from the repository an application bound. */
	bind(boundOf: BoundRepositoryOf): WebhookEndpoints;
	/** The endpoint `id`, if it still takes `event`. */
	find(
		id: string,
		topic: string,
		event: PublishedEvent,
	): Promise<WebhookTarget | undefined>;
	/** Counts how a delivery to the endpoint `id` ended. */
	ended(id: string, outcome: "done" | "dead"): Promise<void>;
}

const registries = new WeakMap<WebhookEndpoints, WebhookRegistry>();

/** Gives `endpoints` its registry. */
export function withRegistry(
	endpoints: WebhookEndpoints,
	registry: WebhookRegistry,
): WebhookEndpoints {
	registries.set(endpoints, registry);
	return endpoints;
}

/** The registry of `endpoints`, when they come from `webhookEndpointsOf`. */
export const registryOf = (
	endpoints: WebhookEndpoints,
): WebhookRegistry | undefined => registries.get(endpoints);
