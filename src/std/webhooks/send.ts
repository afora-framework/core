import { currentTime } from "../../core/clock";
import type { PublishedEvent } from "../../core/event-policy/types/event-policy.interface";
import { WebhookSecretMissing } from "../../core/output/exceptions";
import { signWebhook, type WebhookSigning } from "../../core/output/webhook";
import { WebhookDeliveryFailed } from "./exceptions";
import type { WebhookFetch } from "./types/webhooks.interface";

/** The most a failure keeps of an answer, in bytes. */
const KEPT = 1024;

/** One request to one endpoint. */
export interface WebhookSend {
	readonly source: string;
	readonly url: URL;
	readonly secret: string;
	readonly signing: WebhookSigning;
	readonly id: string;
	readonly event: PublishedEvent;
	readonly occurredAt: string;
	readonly timeout: number;
	readonly maxBytes: number;
	readonly fetch: WebhookFetch | undefined;
}

/** The first `KEPT` bytes of `response`, of which at most `maxBytes` are read. */
async function startOf(response: Response, maxBytes: number): Promise<string> {
	const reader = response.body?.getReader();
	if (reader === undefined) return "";
	const kept = new Uint8Array(KEPT);
	let read = 0;
	let length = 0;
	try {
		while (read < maxBytes) {
			const { done, value } = await reader.read();
			if (done) break;
			const part = value.subarray(0, Math.min(maxBytes, KEPT) - length);
			kept.set(part, length);
			length += part.length;
			read += value.length;
		}
	} finally {
		// Closes the connection of an answer that has more; it may never settle.
		reader.cancel().catch(() => {});
	}
	return new TextDecoder()
		.decode(kept.subarray(0, length))
		.replaceAll("\0", "")
		.trim();
}

/** The code of a network error, such as `ECONNREFUSED`: its message may hold the URL. */
function codeOf(error: unknown): string | undefined {
	for (const each of [error, (error as { cause?: unknown } | null)?.cause]) {
		const code = (each as { code?: unknown } | null | undefined)?.code;
		if (typeof code === "string" && /^\w{1,64}$/.test(code)) return code;
	}
	return undefined;
}

/**
 * Sends one signed request. Resolves with a 2xx; anything else rejects with
 * `WebhookDeliveryFailed`, which names the host and never the rest of the URL.
 */
export async function sendWebhook(send: WebhookSend): Promise<void> {
	const { source, url, id, event, timeout } = send;
	const body = new TextEncoder().encode(
		JSON.stringify({
			id,
			type: event.name,
			occurredAt: send.occurredAt,
			data: event.payload ?? event.entity,
		}),
	);
	const signature = await signWebhook(send.signing, send.secret, {
		id,
		timestamp: Math.floor(currentTime() / 1000),
		body,
	});
	if (signature === undefined) {
		throw new WebhookSecretMissing({
			source,
			details: { variables: ["a base64 key, after whsec_"] },
		});
	}
	const fail = (reason: string, more: object = {}) =>
		new WebhookDeliveryFailed({
			source,
			details: { host: url.host, reason, ...more },
		});

	const abort = new AbortController();
	let late = false;
	const timer = setTimeout(() => {
		late = true;
		abort.abort();
	}, timeout);
	try {
		let response: Response;
		try {
			response = await (send.fetch ?? globalThis.fetch)(url.href, {
				method: "POST",
				headers: { "content-type": "application/json", ...signature },
				body,
				redirect: "manual",
				signal: abort.signal,
			});
		} catch (error) {
			if (late) throw fail(`did not answer in ${timeout} ms`);
			const code = codeOf(error);
			throw fail(`could not be reached${code ? ` (${code})` : ""}`);
		}
		const { status } = response;
		// Read for a success too, so that the connection can be used again.
		const answer = await startOf(response, send.maxBytes).catch(() => "");
		if (status >= 200 && status < 300) return;
		if (status === 0 || (status >= 300 && status < 400)) {
			throw fail("answered with a redirect, which is not followed", { status });
		}
		throw fail(`answered ${status}`, {
			status,
			...(answer === "" ? {} : { answer }),
		});
	} finally {
		clearTimeout(timer);
	}
}
