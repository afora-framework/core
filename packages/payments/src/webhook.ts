import { InvalidWebhookSignature } from "@afora/core";
import {
	verifyWebhook,
	type WebhookOptions,
	webhookOptionsIssue,
} from "@afora/core/adapters";
import { InvalidPaymentDeclaration } from "./exceptions";
import type { PaymentWebhookRequest } from "./types";

/** The webhook options an adapter takes, besides the secrets. */
export type WebhookScheme = Pick<
	WebhookOptions,
	"scheme" | "header" | "encoding" | "prefix" | "tolerance"
>;

/**
 * Checks the webhook options of an adapter when it is made, as `http({
 * webhooks })` checks its own (`webhookOptionsIssue` of
 * `@afora/core/adapters`), and that the secrets are strings, one at least:
 * a bad `tolerance` would turn off the check of the timestamp, a scheme
 * misspelled would fail at the first request.
 *
 * @throws {@link InvalidPaymentDeclaration} with the reason.
 */
export function checkedWebhook(
	source: string,
	where: string,
	options: WebhookScheme,
	secrets: unknown,
): readonly string[] {
	const list = [secrets ?? []].flat() as unknown[];
	const issue =
		webhookOptionsIssue(
			{
				...Object.fromEntries(
					Object.entries(options).filter(([, value]) => value !== undefined),
				),
				secret: { env: "WEBHOOK_SECRET" },
			},
			where,
		) ??
		(list.length === 0 ||
		list.some((secret) => typeof secret !== "string" || secret === "")
			? `Expected the secrets of ${where} to be strings, one at least.`
			: undefined);
	if (issue !== undefined) {
		throw new InvalidPaymentDeclaration({
			source,
			details: { reason: issue },
		});
	}
	return list as string[];
}

/**
 * Verifies `request` with `verifyWebhook` of `@afora/core/adapters`, and
 * throws `InvalidWebhookSignature` (with the scheme and the reason in its
 * details) when no secret verifies it.
 */
export async function verifiedOrThrow(
	source: string,
	options: WebhookScheme,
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

/** The body of a verified request as JSON; a body that is not JSON is an untrusted request. */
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

/** The HMAC-SHA256 of `data` with `key`. */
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

/** `bytes` as base64. */
export const base64Of = (bytes: Uint8Array): string =>
	btoa(String.fromCharCode(...bytes));

/** A request over `body` with these headers (names compared without case). */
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
