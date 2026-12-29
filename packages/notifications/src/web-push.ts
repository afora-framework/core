/**
 * The web push channel of `@afora/notifications`: RFC 8291 and VAPID (RFC
 * 8292) with Web Crypto and `fetch`, no dependency.
 */
import { DeliveryRejected } from "@afora/core/experimental";
import type { NotificationChannel } from "./channels";
import { InvalidNotification, PushDeliveryFailed } from "./exceptions";
import { pushHostsOf, pushUrlOf } from "./push-endpoint";
import {
	fromBase64url,
	MAX_PUSH_PAYLOAD,
	sealPush,
	toBase64url,
} from "./push-seal";
import { MAX_SUBSCRIPTIONS } from "./push-subscription";

export { MAX_PUSH_PAYLOAD } from "./push-seal";

/** How long a push service is waited for. */
export const PUSH_TIMEOUT_MS = 10_000;

/**
 * How long one attempt takes at most, over every device. It is well under the
 * lease of a delivery (5 minutes by default): past the lease, another worker
 * would run it again.
 */
export const PUSH_TOTAL_MS = 30_000;

/** How many devices are reached at once. */
const AT_ONCE = 5;

/** For how long a signature holds: the most RFC 8292 takes is 24 hours. */
const SIGNED_SECONDS = 12 * 60 * 60;

/** A device that takes push messages. */
export interface PushTarget {
	readonly endpoint: string;
	readonly p256dh: string;
	readonly auth: string;
}

/** Where the channel finds the devices of a receiver. */
export interface PushSubscriptions {
	/** At most `limit` devices of `owner`, the newest first. */
	of(owner: string, limit: number): Promise<readonly PushTarget[]>;
	/** Forgets a device of `owner` that is gone. */
	remove(owner: string, endpoint: string): Promise<void>;
}

/** The repository of the entity of `pushSubscriptions`, as the channel uses it. */
export interface PushSubscriptionRepository {
	findMany(query: {
		where: { owner: string };
		orderBy: { key: "createdAt"; direction: "desc" }[];
		limit: number;
	}): Promise<readonly (PushTarget & { readonly owner: string })[]>;
	findByEndpoint(
		endpoint: string,
	): Promise<{ readonly owner: string } | undefined>;
	delete(row: never): Promise<unknown>;
}

/**
 * The devices stored by the formula `pushSubscriptions`. `repository` is read
 * when a message is sent, so it may be one of the application being made.
 */
export function pushSubscriptionsOf(
	repository: () => unknown,
): PushSubscriptions {
	const rows = () => repository() as PushSubscriptionRepository;
	return Object.freeze({
		async of(owner: string, limit: number) {
			// Two subscriptions at once may leave more than the limit stored:
			// the newest are the ones kept.
			const found = await rows().findMany({
				where: { owner },
				orderBy: [{ key: "createdAt", direction: "desc" }],
				limit,
			});
			return found.map(({ endpoint, p256dh, auth }) => ({
				endpoint,
				p256dh,
				auth,
			}));
		},
		async remove(owner: string, endpoint: string) {
			const row = await rows().findByEndpoint(endpoint);
			if (row?.owner === owner) await rows().delete(row as never);
		},
	});
}

export interface WebPushSettings {
	readonly vapid: {
		/** The point of the P-256 key, 65 bytes, as base64url: what browsers subscribe with. */
		readonly publicKey: string;
		/** Its 32 secret bytes, as base64url. */
		readonly privateKey: string;
		/** A `mailto:` or `https:` URL the push service may reach the sender at. */
		readonly subject: string;
	};
	readonly subscriptions: PushSubscriptions;
	/** Hosts of push services besides the known ones. */
	readonly hosts?: readonly string[];
	/** For one request. Default {@link PUSH_TIMEOUT_MS}. */
	readonly timeoutMs?: number;
	/**
	 * For all the devices of one message. Default {@link PUSH_TOTAL_MS}; keep it
	 * under the lease of the delivery.
	 */
	readonly totalTimeoutMs?: number;
	/** How long the service keeps a message for a device that is off. Default a day. */
	readonly ttlSeconds?: number;
	readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;

/** What a device answered: it took it, never will, or may yet. */
type Outcome = "taken" | "gone" | "refused" | "later";

function invalid(reason: string): never {
	throw new InvalidNotification({
		source: "webPushChannel",
		details: { reason },
	});
}

/** The key of `vapid`, as it signs; refused when it cannot. */
function signerOf({
	publicKey,
	privateKey,
	subject,
}: WebPushSettings["vapid"]) {
	if (!/^(mailto:|https:\/\/)./.test(subject)) {
		invalid("vapid.subject is a mailto: or an https: URL.");
	}
	const shaped = (value: string, size: number) => {
		try {
			return fromBase64url(value).length === size;
		} catch {
			return false;
		}
	};
	if (!shaped(publicKey, 65) || !shaped(privateKey, 32)) {
		invalid("vapid takes a P-256 pair as base64url: 65 bytes and 32 bytes.");
	}
	const point = fromBase64url(publicKey);
	let key: Promise<CryptoKey> | undefined;
	const imported = () =>
		crypto.subtle.importKey(
			"jwk",
			{
				kty: "EC",
				crv: "P-256",
				x: toBase64url(point.slice(1, 33)),
				y: toBase64url(point.slice(33)),
				d: privateKey,
			},
			ECDSA,
			false,
			["sign"],
		);
	const part = (value: object) =>
		toBase64url(new TextEncoder().encode(JSON.stringify(value)));
	/** The `Authorization` of a request to `origin`. */
	return async (origin: string) => {
		key ??= imported();
		const said = `${part({ typ: "JWT", alg: "ES256" })}.${part({
			aud: origin,
			exp: Math.floor(Date.now() / 1000) + SIGNED_SECONDS,
			sub: subject,
		})}`;
		const signature = await crypto.subtle.sign(
			{ name: "ECDSA", hash: "SHA-256" },
			await key,
			new TextEncoder().encode(said),
		);
		return `vapid t=${said}.${toBase64url(signature)}, k=${publicKey}`;
	};
}

function outcomeOf(status: number): Outcome {
	if (status >= 200 && status < 300) return "taken";
	if (status === 404 || status === 410) return "gone";
	// A push service redirects nothing, and no other answer is followed.
	if (status === 0 || (status >= 300 && status < 400)) return "refused";
	if (status === 413) return "refused";
	return "later";
}

/**
 * Sends notifications to the devices of their receiver. A device that is gone
 * is forgotten. When a device may yet take it, the delivery is tried again,
 * and the others get it once more: the message carries the `id` of the
 * delivery, for the service worker to use as the `tag`.
 */
export function webPushChannel({
	vapid,
	subscriptions,
	hosts,
	timeoutMs = PUSH_TIMEOUT_MS,
	totalTimeoutMs = PUSH_TOTAL_MS,
	ttlSeconds = 24 * 60 * 60,
	fetch: request = (url, init) => fetch(url, init),
}: WebPushSettings): NotificationChannel<"push"> {
	const allowed = pushHostsOf(hosts);
	const authorization = signerOf(vapid);

	async function reach(
		target: PushTarget,
		payload: Uint8Array,
		until: number,
	): Promise<{ outcome: Outcome; status?: number }> {
		const url = pushUrlOf(target.endpoint, allowed);
		if (url === undefined) return { outcome: "refused" };
		let body: Uint8Array<ArrayBuffer>;
		try {
			body = await sealPush(payload, target);
		} catch {
			// Keys that are not of a device never will be.
			return { outcome: "refused" };
		}
		const headers = {
			authorization: await authorization(url.origin),
			"content-encoding": "aes128gcm",
			"content-type": "application/octet-stream",
			ttl: String(ttlSeconds),
		};
		const left = until - Date.now();
		// What the time of the attempt does not reach is left for another one.
		if (left <= 0) return { outcome: "later" };
		try {
			const response = await request(url.href, {
				method: "POST",
				headers,
				body,
				redirect: "manual",
				signal: AbortSignal.timeout(Math.min(timeoutMs, left)),
			});
			// The body is the service's to say and nobody's to read.
			await response.body?.cancel().catch(() => {});
			return {
				outcome: outcomeOf(response.status),
				status: response.status,
			};
		} catch {
			// What a fetch throws may name the URL, which is a secret.
			return { outcome: "later" };
		}
	}

	return Object.freeze({
		name: "push" as const,
		async send({ id, notification, receiver, content }) {
			const payload = new TextEncoder().encode(
				JSON.stringify({ id, notification, ...content }),
			);
			if (payload.length > MAX_PUSH_PAYLOAD) {
				throw new DeliveryRejected({
					source: "webPushChannel",
					details: {
						reason: `The message is larger than ${MAX_PUSH_PAYLOAD} bytes.`,
					},
				});
			}
			const until = Date.now() + totalTimeoutMs;
			// Two subscriptions at once may leave more than the limit stored: the
			// store answers the newest first, and only those are reached.
			const targets = (
				await subscriptions.of(receiver, MAX_SUBSCRIPTIONS)
			).slice(0, MAX_SUBSCRIPTIONS);
			const outcomes: Outcome[] = [];
			let failed: number | undefined;
			let next = 0;
			const worker = async () => {
				for (let at = next++; at < targets.length; at = next++) {
					const target = targets[at] as PushTarget;
					const { outcome, status } = await reach(target, payload, until);
					outcomes.push(outcome);
					if (outcome === "later") failed = status ?? failed;
					if (outcome === "gone") {
						await subscriptions.remove(receiver, target.endpoint);
					}
				}
			};
			await Promise.all(Array.from({ length: AT_ONCE }, worker));
			if (outcomes.includes("later")) {
				throw new PushDeliveryFailed({
					source: "webPushChannel",
					details: failed === undefined ? {} : { status: failed },
				});
			}
			if (outcomes.length > 0 && !outcomes.includes("taken")) {
				throw new DeliveryRejected({
					source: "webPushChannel",
					details: { reason: "No device of the receiver takes the message." },
				});
			}
		},
	} satisfies NotificationChannel<"push">);
}
