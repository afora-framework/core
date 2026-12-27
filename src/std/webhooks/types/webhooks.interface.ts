import type { PublishedEvent } from "../../../core/event-policy/types/event-policy.interface";

/** An endpoint with a name and a secret of its own. */
export interface WebhookTarget {
	/** Names it from one attempt to the next, whatever its URL. */
	readonly id: string;
	readonly url: string;
	/** What its requests are signed with; the `secret` of the publisher when omitted. */
	readonly secret?: string;
}

/**
 * Gives the endpoints of an event: their URLs, or a `WebhookTarget` for each.
 * With the outbox it is called again on each attempt, and an endpoint it no
 * longer gives is not sent to. When the endpoints belong to tenants, give only
 * those of the tenant of `event`.
 */
export type WebhookEndpoints = (
	topic: string,
	event: PublishedEvent,
) =>
	| readonly (string | WebhookTarget)[]
	| Promise<readonly (string | WebhookTarget)[]>;

/** The part of `fetch` a webhook is sent with. */
export type WebhookFetch = (
	url: string,
	init: RequestInit,
) => Promise<Response>;

/** What `webhookPublisher` takes. */
export interface WebhookPublisherOptions {
	/**
	 * The URLs of each topic, `{ "orders/*": "https://example.com/hooks" }`,
	 * or a function that gives those of an event (`webhookEndpointsOf`). In a
	 * topic, `*` and a placeholder such as `{id}` stand for one segment.
	 */
	readonly endpoints:
		| Readonly<Record<string, string | readonly string[]>>
		| WebhookEndpoints;
	/**
	 * The name of the variable with the secret, or a list of names for
	 * rotation: requests are signed with the first that is set. Read on each
	 * request. Needed unless every endpoint has a secret of its own.
	 */
	readonly secret?: { readonly env: string | readonly string[] };
	/**
	 * `"standard-webhooks"` (default) signs in `webhook-id`,
	 * `webhook-timestamp` and `webhook-signature`; `"hmac-sha256"` signs the
	 * body in `header`.
	 */
	readonly scheme?: "standard-webhooks" | "hmac-sha256";
	/** `"hmac-sha256"` only, and required there: the header with the signature. */
	readonly header?: string;
	/** `"hmac-sha256"` only: `"hex"` (default) or `"base64"`. */
	readonly encoding?: "hex" | "base64";
	/** `"hmac-sha256"` only: text before the signature, e.g. `"sha256="`. */
	readonly prefix?: string;
	/**
	 * Milliseconds a request may take, up to 240000.
	 *
	 * @default 10000
	 */
	readonly timeout?: number;
	/**
	 * The most that is read of an answer, in bytes.
	 *
	 * @default 16384
	 */
	readonly maxBytes?: number;
	/** Allows `http:` and hosts that are not public. For development only. */
	readonly allowPrivate?: boolean;
	/** Sends the requests, e.g. through an egress proxy. The global `fetch` by default. */
	readonly fetch?: WebhookFetch;
}

/** What `webhookEndpointOf` takes. */
export interface WebhookEndpointSettings {
	/** Adds the required key `tenant`, for a repository with a `scope`. */
	readonly tenant?: boolean;
	/** Allows `http:` and hosts that are not public. For development only. */
	readonly allowPrivate?: boolean;
}

/** What `webhookEndpointsOf` takes beside the repository. */
export interface WebhookEndpointsOptions {
	/**
	 * Which tenant an event belongs to: a key of its payload, or of its entity
	 * when it has none, or a function. Required for endpoints with a `tenant`.
	 */
	readonly tenant?: string | ((event: PublishedEvent) => string | undefined);
	/**
	 * After how many deliveries given up on, one after the other, an endpoint
	 * is set inactive.
	 *
	 * @default 5
	 */
	readonly disableAfter?: number;
}
