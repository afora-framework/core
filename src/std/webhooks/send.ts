import { currentTime } from "../../core/clock";
import { noteForLastError } from "../../core/delivery/note";
import type { PublishedEvent } from "../../core/event-policy/types/event-policy.interface";
import { WebhookSecretMissing } from "../../core/output/exceptions";
import { signWebhook, type WebhookSigning } from "../../core/output/webhook";
import { WebhookDeliveryFailed } from "./exceptions";
import { withoutSecrets } from "./redact";
import type { WebhookFetch } from "./types/webhooks.interface";

/** The most a failure keeps of an answer, in bytes. */
const KEPT = 1024;
/** The most of an answer that is searched for what a failure must not keep. */
const HELD = 8192;

/** The names of the encodings an answer may come in. */
const ENCODINGS = new Set(["br", "compress", "deflate", "gzip", "zstd"]);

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

/** The start of an answer, and whether it had more. */
interface Start {
	readonly text: string;
	readonly cut: boolean;
}

/** The start of `response`, of which at most `maxBytes` are read, until `timeUp` rejects. */
async function startOf(
	response: Response,
	maxBytes: number,
	timeUp: Promise<never>,
): Promise<Start> {
	const reader = response.body?.getReader();
	if (reader === undefined) return { text: "", cut: false };
	const kept = new Uint8Array(Math.min(maxBytes, HELD));
	let read = 0;
	let length = 0;
	let ended = false;
	try {
		while (read < maxBytes) {
			const { done, value } = await Promise.race([reader.read(), timeUp]);
			if (done) {
				ended = true;
				break;
			}
			const part = value.subarray(0, kept.length - length);
			kept.set(part, length);
			length += part.length;
			read += value.length;
		}
	} finally {
		// Closes the connection of an answer that has more; it may never settle.
		reader.cancel().catch(() => {});
	}
	return {
		// Before it is searched: a NUL inside a value would hide it.
		text: new TextDecoder()
			.decode(kept.subarray(0, length))
			.replaceAll("\0", "")
			.trim(),
		cut: !ended || read > length,
	};
}

/**
 * What a failure says of an answer that came encoded all the same, which is
 * not read: a few bytes of it may hold many times `maxBytes`. `undefined` for
 * one that is as it was written. What the receiver calls it is only repeated
 * when it is the name of an encoding.
 */
function encodedOf(response: Response): string | undefined {
	const encoding = response.headers
		.get("content-encoding")
		?.trim()
		.toLowerCase();
	if (!encoding || encoding === "identity") return undefined;
	return ENCODINGS.has(encoding)
		? `(an answer encoded with ${encoding}, not read)`
		: "(an encoded answer, not read)";
}

/** The first `KEPT` bytes of `text`. */
function clipped(text: string): string {
	const bytes = new TextEncoder().encode(text.trim());
	return new TextDecoder()
		.decode(bytes.subarray(0, KEPT))
		.replace(/\uFFFD$/, "");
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
 * `WebhookDeliveryFailed`, which names the host and never the rest of the URL,
 * nor what was answered. The start of the answer is kept for `lastError`,
 * without the path and the query of the URL, the secret and the signature.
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
	let timer: ReturnType<typeof setTimeout> | undefined;
	// Beside the signal, which the `fetch` of the options may not look at.
	const timeUp = new Promise<never>((_, reject) => {
		timer = setTimeout(() => {
			late = true;
			abort.abort();
			reject(new Error("late"));
		}, timeout);
	});
	timeUp.catch(() => {});
	const request = async (): Promise<Response> => {
		const init: RequestInit & { readonly decompress: false } = {
			method: "POST",
			headers: {
				"content-type": "application/json",
				// `maxBytes` counts what arrives: nothing is to be inflated.
				"accept-encoding": "identity",
				...signature,
			},
			body,
			redirect: "manual",
			signal: abort.signal,
			// Bun inflates an encoded answer before it can be counted, unless told
			// not to; the others do not know the option.
			decompress: false,
		};
		const response = await (send.fetch ?? globalThis.fetch)(url.href, init);
		// Nobody reads one that came too late.
		if (late) response.body?.cancel().catch(() => {});
		return response;
	};
	try {
		let response: Response;
		try {
			response = await Promise.race([request(), timeUp]);
		} catch (error) {
			if (late) throw fail(`did not answer in ${timeout} ms`);
			const code = codeOf(error);
			throw fail(`could not be reached${code ? ` (${code})` : ""}`);
		}
		const { status } = response;
		const encoded = encodedOf(response);
		if (encoded !== undefined) response.body?.cancel().catch(() => {});
		// Read for a success too, so that the connection can be used again.
		const answer =
			encoded === undefined
				? await startOf(response, send.maxBytes, timeUp).catch(() => undefined)
				: undefined;
		if (status >= 200 && status < 300) return;
		if (status === 0 || (status >= 300 && status < 400)) {
			throw fail("answered with a redirect, which is not followed", { status });
		}
		const failure = fail(`answered ${status}`, { status });
		if (encoded !== undefined) throw noteForLastError(failure, encoded);
		if (answer === undefined) throw failure;
		const secrets = [
			send.secret,
			send.secret.replace(/^whsec_/, ""),
			// The value alone too, without its version or prefix.
			...Object.entries(signature)
				.filter(
					([name]) => name !== "webhook-id" && name !== "webhook-timestamp",
				)
				.flatMap(([, value]) => [
					value,
					value.slice(
						value.startsWith("v1,") ? 3 : (send.signing.prefix ?? "").length,
					),
				]),
		];
		throw noteForLastError(
			failure,
			clipped(withoutSecrets(answer.text, url, secrets, answer.cut)),
		);
	} finally {
		clearTimeout(timer);
	}
}
