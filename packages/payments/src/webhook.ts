import { InvalidWebhookSignature } from "@afora/core";
import { verifyWebhook, type WebhookOptions } from "@afora/core/adapters";
import type { PaymentWebhookRequest } from "./types";

/**
 * Verifies `request` with `verifyWebhook` of `@afora/core/adapters`, and
 * throws `InvalidWebhookSignature` (with the scheme and the reason in its
 * details) when no secret verifies it. @internal
 */
export async function verifiedOrThrow(
	source: string,
	options: Pick<
		WebhookOptions,
		"scheme" | "header" | "encoding" | "prefix" | "tolerance"
	>,
	secrets: readonly string[],
	request: PaymentWebhookRequest,
): Promise<void> {
	if (
		typeof request?.header !== "function" ||
		!(request.body instanceof Uint8Array)
	) {
		throw new InvalidWebhookSignature({
			source,
			details: { scheme: options.scheme, reason: "missing_signature" },
		});
	}
	const failure = await verifyWebhook(
		{ ...options, secret: { env: [] } },
		secrets,
		request,
	);
	if (failure !== undefined) {
		throw new InvalidWebhookSignature({
			source,
			details: { scheme: options.scheme, reason: failure },
		});
	}
}

/** The body of a verified request as JSON; a body that is not JSON is an untrusted request. @internal */
export function jsonBodyOf(
	source: string,
	request: PaymentWebhookRequest,
): unknown {
	try {
		return JSON.parse(new TextDecoder().decode(request.body));
	} catch {
		throw new InvalidWebhookSignature({
			source,
			details: { scheme: "json", reason: "malformed_body" },
		});
	}
}

const encoder = new TextEncoder();

/** The HMAC-SHA256 of `data` with `key`. @internal */
export async function hmacSha256(
	key: Uint8Array,
	data: string | Uint8Array,
): Promise<Uint8Array> {
	const cryptoKey = await crypto.subtle.importKey(
		"raw",
		new Uint8Array(key),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const bytes =
		typeof data === "string" ? encoder.encode(data) : new Uint8Array(data);
	return new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, bytes));
}

/** `bytes` as lower-case hex. @internal */
export const hexOf = (bytes: Uint8Array): string =>
	[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** `bytes` as base64. @internal */
export const base64Of = (bytes: Uint8Array): string =>
	btoa(String.fromCharCode(...bytes));

/** A request over `body` with these headers (names compared without case). @internal */
export function requestOf(
	body: string | Uint8Array,
	headers: Readonly<Record<string, string>>,
): PaymentWebhookRequest {
	const lower = new Map(
		Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]),
	);
	return {
		header: (name) => lower.get(name.toLowerCase()),
		body: typeof body === "string" ? encoder.encode(body) : body,
	};
}
