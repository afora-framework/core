import { currentTime } from "../../core/clock";
import { DeliveryRejected } from "../../core/delivery/exceptions";
import { type FanOut, FanOutKey } from "../../core/delivery/fan-out";
import {
	BindPublisherKey,
	type BoundRepositoryOf,
} from "../../core/event-policy/publishers";
import type {
	IEventPublisher,
	PublishedEvent,
} from "../../core/event-policy/types/event-policy.interface";
import { Exception } from "../../core/exception/exception";
import { WebhookSecretMissing } from "../../core/output/exceptions";
import {
	secretsOf,
	type WebhookSigning,
	webhookOptionsIssue,
} from "../../core/output/webhook";
import { generateId } from "../runtime";
import { endpointUrlOf } from "./address";
import { InvalidWebhookEndpoint, InvalidWebhookPublisher } from "./exceptions";
import { registryOf } from "./registry";
import { sendWebhook } from "./send";
import { matchesTopic } from "./topic";
import type {
	WebhookEndpoints,
	WebhookPublisherOptions,
	WebhookTarget,
} from "./types/webhooks.interface";

const SOURCE = "webhookPublisher";
const KEYS = [
	"endpoints",
	"secret",
	"scheme",
	"header",
	"encoding",
	"prefix",
	"timeout",
	"maxBytes",
	"allowPrivate",
	"fetch",
];
/** The headers of a request that are not for a signature. */
const TAKEN = ["content-type", "content-length", "host", "transfer-encoding"];
/** Under the lease of a delivery, so that no other process sends it meanwhile. */
const MAX_TIMEOUT = 240_000;

const isAmount = (value: unknown, most: number): boolean =>
	Number.isInteger(value) && (value as number) > 0 && (value as number) <= most;

/** Why `options` cannot be used, or `undefined`. */
function problemOf(options: WebhookPublisherOptions): string | undefined {
	for (const key of Object.keys(options)) {
		if (!KEYS.includes(key)) return `${SOURCE} has no option "${key}".`;
	}
	const { endpoints, scheme = "standard-webhooks", secret } = options;
	if (
		typeof endpoints !== "function" &&
		(typeof endpoints !== "object" ||
			endpoints === null ||
			Object.values(endpoints)
				.flat()
				.some((url) => typeof url !== "string"))
	) {
		return `Expected ${SOURCE}.endpoints to be URLs by topic, or a function that gives them.`;
	}
	if (scheme !== "standard-webhooks" && scheme !== "hmac-sha256") {
		return `Expected ${SOURCE}.scheme to be "standard-webhooks" or "hmac-sha256".`;
	}
	if (secret === undefined && typeof endpoints !== "function") {
		return `${SOURCE} needs a secret to sign with: secret: { env: "WEBHOOK_SECRET" }.`;
	}
	const { header, encoding, prefix } = options;
	const issue = webhookOptionsIssue(
		{ scheme, secret: secret ?? { env: "unset" }, header, encoding, prefix },
		SOURCE,
	);
	if (issue !== undefined) return issue;
	if (header !== undefined && TAKEN.includes(header.toLowerCase())) {
		return `${SOURCE}.header cannot be "${header}".`;
	}
	if (
		options.timeout !== undefined &&
		!isAmount(options.timeout, MAX_TIMEOUT)
	) {
		return `Expected ${SOURCE}.timeout to be milliseconds, from 1 to ${MAX_TIMEOUT}.`;
	}
	if (
		options.maxBytes !== undefined &&
		!isAmount(options.maxBytes, Number.MAX_SAFE_INTEGER)
	) {
		return `Expected ${SOURCE}.maxBytes to be a number of bytes, 1 or more.`;
	}
	if (
		options.allowPrivate !== undefined &&
		typeof options.allowPrivate !== "boolean"
	) {
		return `Expected ${SOURCE}.allowPrivate to be a boolean.`;
	}
	if (options.fetch !== undefined && typeof options.fetch !== "function") {
		return `Expected ${SOURCE}.fetch to be a function.`;
	}
	return undefined;
}

/**
 * A publisher that sends each event to the endpoints of its topic, as a signed
 * `POST` of `{ id, type, occurredAt, data }`:
 *
 * ```ts
 * webhookPublisher({
 * 	endpoints: { "orders/*": "https://example.com/hooks" },
 * 	secret: { env: "WEBHOOK_SECRET" },
 * });
 * ```
 *
 * With `outboxEvents`, each endpoint has a delivery of its own, tried again
 * until it answers with a 2xx, always with the same id. With `publishEvents`,
 * each gets one attempt. An address that is not public or not `https:` is
 * refused with `InvalidWebhookEndpoint`, and a redirect is not followed. Names
 * are not resolved: a public name may still lead to a private address.
 */
export function webhookPublisher(
	options: WebhookPublisherOptions,
): IEventPublisher {
	const problem = problemOf(options);
	if (problem !== undefined) {
		throw new InvalidWebhookPublisher({
			source: SOURCE,
			details: { reason: problem },
		});
	}
	const {
		secret,
		scheme = "standard-webhooks",
		header,
		encoding,
		prefix,
		timeout = 10_000,
		maxBytes = 16_384,
		allowPrivate = false,
		fetch,
	} = options;
	const signing = {
		scheme,
		...(header === undefined ? {} : { header }),
		...(encoding === undefined ? {} : { encoding }),
		...(prefix === undefined ? {} : { prefix }),
	} satisfies WebhookSigning;
	const given = options.endpoints;
	const endpoints: WebhookEndpoints =
		typeof given === "function" ? given : byTopic(given, allowPrivate);
	const registry = registryOf(endpoints);

	/** The endpoints of an event, each once. */
	const targetsOf = async (
		topic: string,
		event: PublishedEvent,
	): Promise<readonly WebhookTarget[]> => {
		const targets = new Map<string, WebhookTarget>();
		for (const each of await endpoints(topic, event)) {
			const target = typeof each === "string" ? { id: each, url: each } : each;
			targets.set(target.id, target);
		}
		return [...targets.values()];
	};

	const secretOf = (target: WebhookTarget): string => {
		const found =
			target.secret ??
			(secret === undefined ? undefined : secretsOf({ scheme, secret })[0]);
		if (found) return found;
		throw new WebhookSecretMissing({
			source: SOURCE,
			details: {
				variables: secret === undefined ? ["none named"] : [secret.env].flat(),
			},
		});
	};

	const send = async (
		target: WebhookTarget,
		message: {
			readonly id: string;
			readonly event: PublishedEvent;
			readonly occurredAt: string;
		},
	): Promise<void> =>
		sendWebhook({
			source: SOURCE,
			url: endpointUrlOf(target.url, allowPrivate, SOURCE),
			secret: secretOf(target),
			signing,
			timeout,
			maxBytes,
			fetch,
			...message,
		});

	const fanOut: FanOut = {
		async endpointsOf(topic, event) {
			const targets = await targetsOf(topic, event);
			// Before any is stored: without a secret nothing can be sent.
			for (const target of targets) secretOf(target);
			return targets.map(({ id }) => id);
		},
		async send({ endpoint, topic, attempt, maxAttempts, ...message }) {
			const { event } = message;
			const target = registry
				? await registry.find(endpoint, topic, event)
				: (await targetsOf(topic, event)).find(({ id }) => id === endpoint);
			if (target === undefined) {
				throw new DeliveryRejected({
					source: SOURCE,
					details: { reason: "The endpoint no longer takes this event." },
				});
			}
			// A count that cannot be stored does not change how the delivery ended.
			const ended = async (outcome: "done" | "dead") =>
				registry?.ended(endpoint, outcome).catch(() => {});
			try {
				await send(target, message);
			} catch (cause) {
				const refused =
					cause instanceof Exception && cause.is(InvalidWebhookEndpoint);
				if (refused || attempt >= maxAttempts) await ended("dead");
				if (!refused) throw cause;
				// The same address is refused on every attempt.
				throw new DeliveryRejected({
					source: SOURCE,
					cause,
					details: { reason: cause.message },
				});
			}
			await ended("done");
		},
	};

	return Object.freeze({
		[FanOutKey]: fanOut,
		...(registry === undefined
			? {}
			: {
					[BindPublisherKey]: (boundOf: BoundRepositoryOf) =>
						webhookPublisher({ ...options, endpoints: registry.bind(boundOf) }),
				}),
		/** Sends to every endpoint, then rejects with the first failure. */
		async publish(
			topic: string,
			event: PublishedEvent,
			delivery?: { readonly id: string },
		) {
			const message = {
				id: delivery?.id ?? generateId(),
				event,
				occurredAt: new Date(currentTime()).toISOString(),
			};
			const targets = await targetsOf(topic, event);
			const results = await Promise.allSettled(
				targets.map((target) => send(target, message)),
			);
			for (const result of results) {
				if (result.status === "rejected") throw result.reason;
			}
		},
	});
}

/** The endpoints of a topic, of URLs that are checked once here and again when called. */
function byTopic(
	given: Readonly<Record<string, string | readonly string[]>>,
	allowPrivate: boolean,
): WebhookEndpoints {
	const topics = Object.entries(given).map(
		([pattern, urls]) =>
			[
				pattern,
				[urls]
					.flat()
					.map((url) => endpointUrlOf(url, allowPrivate, SOURCE).href),
			] as const,
	);
	return (topic) =>
		topics.flatMap(([pattern, urls]) =>
			matchesTopic(pattern, topic) ? urls : [],
		);
}
