import { currentTime } from "../clock";
import { HEADER_NAME } from "../use-case/route";
import type { OperationRoute } from "./openapi-sink";
import { PROBLEM_MEDIA_TYPE } from "./problem";

/**
 * The signature schemes the `webhooks` option of the HTTP sinks verifies.
 * Each one signs the body: a shared token in a header is not offered, since
 * it does not bind what was sent.
 */
export const WEBHOOK_SCHEMES = [
	"stripe",
	"github",
	"standard-webhooks",
	"hmac-sha256",
] as const;

/** One of {@link WEBHOOK_SCHEMES}: how a webhook request is signed. */
export type WebhookScheme = (typeof WEBHOOK_SCHEMES)[number];

/** Schemes whose signature covers a timestamp, so `tolerance` applies. */
const TIMESTAMPED_SCHEMES: readonly WebhookScheme[] = [
	"stripe",
	"standard-webhooks",
];

/**
 * The verification of one webhook route, the value of each entry of the
 * `webhooks` option of the HTTP sinks. JSON, so it can live in an
 * `afora.json`.
 */
export interface WebhookOptions {
	/**
	 * How the request is signed:
	 * - `"stripe"`: `Stripe-Signature: t=<seconds>,v1=<hex>`, HMAC-SHA256 of `"<t>.<body>"`.
	 * - `"github"`: `X-Hub-Signature-256: sha256=<hex>`, HMAC-SHA256 of the body.
	 * - `"standard-webhooks"`: `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64>`,
	 *   HMAC-SHA256 of `"<id>.<timestamp>.<body>"` with the base64 key after `whsec_`.
	 * - `"hmac-sha256"`: HMAC-SHA256 of the body in `header`, `encoding` after `prefix`.
	 */
	readonly scheme: WebhookScheme;
	/**
	 * The name of the variable holding the secret: a Workers binding or a
	 * process variable. A list allows rotation: the request passes when any
	 * secret that is set verifies it.
	 */
	readonly secret: { readonly env: string | readonly string[] };
	/** `"hmac-sha256"` only, and required there: the header with the signature. */
	readonly header?: string;
	/** `"hmac-sha256"` only: how the signature is written, `"hex"` (default) or `"base64"`. */
	readonly encoding?: "hex" | "base64";
	/** `"hmac-sha256"` only: text before the signature, e.g. `"sha256="`. */
	readonly prefix?: string;
	/**
	 * `"stripe"` and `"standard-webhooks"` only: how many seconds the
	 * timestamp may be away from now, against replays. 300 by default; 0
	 * turns the check off.
	 */
	readonly tolerance?: number;
	/**
	 * `"reject"` (default): a key the input does not declare is a 400, as on
	 * any route. `"strip"`: such keys are dropped first (`stripUndeclared`),
	 * for payloads that carry more than the operation reads.
	 */
	readonly unknownKeys?: "reject" | "strip";
}

/** The headers a scheme reads, as written in the OpenAPI document. */
export function signatureHeadersOf(options: WebhookOptions): readonly string[] {
	switch (options.scheme) {
		case "stripe":
			return ["Stripe-Signature"];
		case "github":
			return ["X-Hub-Signature-256"];
		case "standard-webhooks":
			return ["webhook-id", "webhook-timestamp", "webhook-signature"];
		case "hmac-sha256":
			return [options.header as string];
	}
}

/** Why a request failed verification; never sent to the caller without `debug`. */
export type WebhookFailure =
	| "missing_signature"
	| "malformed_signature"
	| "expired"
	| "mismatch";

const encoder = new TextEncoder();

/** Bytes on an `ArrayBuffer`, as Web Crypto takes them. */
type Bytes = Uint8Array<ArrayBuffer>;

function hexBytes(text: string): Bytes | undefined {
	if (
		text.length === 0 ||
		text.length % 2 !== 0 ||
		!/^[0-9a-fA-F]+$/.test(text)
	) {
		return undefined;
	}
	const bytes = new Uint8Array(text.length / 2);
	for (let index = 0; index < bytes.length; index++) {
		bytes[index] = Number.parseInt(text.slice(index * 2, index * 2 + 2), 16);
	}
	return bytes;
}

function base64Bytes(text: string): Bytes | undefined {
	if (text.length === 0) return undefined;
	try {
		const binary = atob(text);
		const bytes = new Uint8Array(binary.length);
		for (let index = 0; index < binary.length; index++) {
			bytes[index] = binary.charCodeAt(index);
		}
		return bytes;
	} catch {
		return undefined;
	}
}

/** The bytes that were signed: `prefix` as UTF-8, then the raw body. */
function signedBytes(prefix: string, body: Uint8Array): Bytes {
	const head = encoder.encode(prefix);
	const bytes = new Uint8Array(head.length + body.length);
	bytes.set(head);
	bytes.set(body, head.length);
	return bytes;
}

/** Whether `signature` is the HMAC-SHA256 of `data` with `key`, compared in constant time. */
async function hmacMatches(
	key: Bytes,
	signature: Bytes,
	data: Bytes,
): Promise<boolean> {
	const cryptoKey = await crypto.subtle.importKey(
		"raw",
		key,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"],
	);
	return crypto.subtle.verify("HMAC", cryptoKey, signature, data);
}

/** What `verifyWebhook` reads of a request. */
export interface WebhookRequest {
	/** A header by name, case-insensitive. */
	header(name: string): string | undefined;
	/** The body, byte for byte as it was received. */
	readonly body: Uint8Array;
	/** Seconds since the epoch; the clock of the core (`configure({ clock })`) by default. */
	readonly now?: number;
}

/** The candidate signatures of a request and the bytes they sign, by scheme. */
function candidatesOf(
	options: WebhookOptions,
	request: WebhookRequest,
	now: number,
):
	| { readonly failure: WebhookFailure }
	| {
			readonly data: Bytes;
			readonly signatures: readonly Bytes[];
	  } {
	const tolerance = options.tolerance ?? 300;
	const stale = (timestamp: number) =>
		tolerance > 0 && Math.abs(now - timestamp) > tolerance;

	switch (options.scheme) {
		case "stripe": {
			const header = request.header("stripe-signature");
			if (!header) return { failure: "missing_signature" };
			let timestamp: string | undefined;
			const signatures: Bytes[] = [];
			for (const part of header.split(",")) {
				const at = part.indexOf("=");
				if (at < 0) continue;
				const key = part.slice(0, at).trim();
				const value = part.slice(at + 1).trim();
				if (key === "t") timestamp = value;
				else if (key === "v1") {
					const bytes = hexBytes(value);
					if (bytes) signatures.push(bytes);
				}
			}
			if (!timestamp || !/^\d+$/.test(timestamp) || signatures.length === 0) {
				return { failure: "malformed_signature" };
			}
			if (stale(Number(timestamp))) return { failure: "expired" };
			return { data: signedBytes(`${timestamp}.`, request.body), signatures };
		}
		case "github": {
			const header = request.header("x-hub-signature-256");
			if (!header) return { failure: "missing_signature" };
			const bytes = header.startsWith("sha256=")
				? hexBytes(header.slice("sha256=".length))
				: undefined;
			if (!bytes) return { failure: "malformed_signature" };
			return { data: new Uint8Array(request.body), signatures: [bytes] };
		}
		case "standard-webhooks": {
			const id = request.header("webhook-id");
			const timestamp = request.header("webhook-timestamp");
			const header = request.header("webhook-signature");
			if (!id || !timestamp || !header) return { failure: "missing_signature" };
			if (!/^\d+$/.test(timestamp)) return { failure: "malformed_signature" };
			const signatures: Bytes[] = [];
			for (const part of header.split(" ")) {
				if (!part.startsWith("v1,")) continue;
				const bytes = base64Bytes(part.slice(3));
				if (bytes) signatures.push(bytes);
			}
			if (signatures.length === 0) return { failure: "malformed_signature" };
			if (stale(Number(timestamp))) return { failure: "expired" };
			return {
				data: signedBytes(`${id}.${timestamp}.`, request.body),
				signatures,
			};
		}
		case "hmac-sha256": {
			const header = request.header(options.header as string);
			if (!header) return { failure: "missing_signature" };
			const prefix = options.prefix ?? "";
			if (!header.startsWith(prefix)) return { failure: "malformed_signature" };
			const text = header.slice(prefix.length).trim();
			const bytes =
				options.encoding === "base64" ? base64Bytes(text) : hexBytes(text);
			if (!bytes) return { failure: "malformed_signature" };
			return { data: new Uint8Array(request.body), signatures: [bytes] };
		}
	}
}

/** The key bytes of a secret: standard-webhooks keys are base64 after `whsec_`. */
function keyOf(scheme: WebhookScheme, secret: string): Bytes | undefined {
	if (scheme !== "standard-webhooks") return encoder.encode(secret);
	return base64Bytes(secret.startsWith("whsec_") ? secret.slice(6) : secret);
}

/**
 * Whether `request` is signed by one of `secrets` under `options.scheme`:
 * `undefined` when it is, else why not. Uses Web Crypto only, so it runs on
 * Bun, Node and Workers; signatures are compared by `crypto.subtle.verify`.
 */
export async function verifyWebhook(
	options: WebhookOptions,
	secrets: readonly string[],
	request: WebhookRequest,
): Promise<WebhookFailure | undefined> {
	const now = request.now ?? Math.floor(currentTime() / 1000);
	const candidates = candidatesOf(options, request, now);
	if ("failure" in candidates) return candidates.failure;

	for (const secret of secrets) {
		const key = keyOf(options.scheme, secret);
		if (!key || key.length === 0) continue;
		for (const signature of candidates.signatures) {
			if (await hmacMatches(key, signature, candidates.data)) return undefined;
		}
	}
	return "mismatch";
}

/** `bytes` in hex, or in base64. */
function textOf(bytes: Uint8Array, encoding: "hex" | "base64"): string {
	return encoding === "base64"
		? btoa(String.fromCharCode(...bytes))
		: [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What a webhook sent by this side is signed with: what `verifyWebhook` reads back. */
export type WebhookSigning = Pick<
	WebhookOptions,
	"header" | "encoding" | "prefix"
> & { readonly scheme: "standard-webhooks" | "hmac-sha256" };

/**
 * The headers that sign `body` with `secret`, which `verifyWebhook` accepts;
 * `undefined` for a secret the scheme cannot use. @internal
 */
export async function signWebhook(
	options: WebhookSigning,
	secret: string,
	message: {
		readonly id: string;
		/** Seconds since the epoch. */
		readonly timestamp: number;
		readonly body: Uint8Array;
	},
): Promise<Record<string, string> | undefined> {
	const key = keyOf(options.scheme, secret);
	if (!key || key.length === 0) return undefined;
	const standard = options.scheme === "standard-webhooks";
	const { id, timestamp, body } = message;
	const cryptoKey = await crypto.subtle.importKey(
		"raw",
		key,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = new Uint8Array(
		await crypto.subtle.sign(
			"HMAC",
			cryptoKey,
			signedBytes(standard ? `${id}.${timestamp}.` : "", body),
		),
	);
	if (standard) {
		return {
			"webhook-id": id,
			"webhook-timestamp": String(timestamp),
			"webhook-signature": `v1,${textOf(signature, "base64")}`,
		};
	}
	return {
		[options.header as string]: `${options.prefix ?? ""}${textOf(signature, options.encoding ?? "hex")}`,
	};
}

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Obj, allowed: readonly string[], where: string) {
	for (const key of Object.keys(value)) {
		if (!allowed.includes(key)) return `${where} has no option "${key}".`;
	}
	return undefined;
}

const WEBHOOK_KEYS = [
	"scheme",
	"secret",
	"header",
	"encoding",
	"prefix",
	"tolerance",
	"unknownKeys",
];

/** Why the `webhooks` option is not valid, naming it `where`; `undefined` when it is. */
export function webhooksIssue(
	webhooks: unknown,
	where: string,
): string | undefined {
	if (!isObject(webhooks)) return `Expected ${where} to be an object.`;
	for (const [id, entry] of Object.entries(webhooks)) {
		const bad = webhookIssue(entry, `${where}["${id}"]`);
		if (bad) return bad;
	}
	return undefined;
}

/**
 * Why the options of one webhook are not valid, naming them `where`;
 * `undefined` when they are. The check `http({ webhooks })` makes of each
 * entry, for an adapter that takes webhook options of its own: an unknown
 * scheme, a `tolerance` that is not a whole number of seconds, 0 or more,
 * or a `header` missing for `"hmac-sha256"`.
 *
 * @example
 * ```ts
 * import { webhookOptionsIssue } from "@afora/core/adapters";
 *
 * webhookOptionsIssue({ scheme: "stripe", secret: { env: "WHSEC" }, tolerance: -1 }, "webhook");
 * // "Expected webhook.tolerance to be a whole number of seconds, 0 or more."
 * ```
 */
export function webhookOptionsIssue(
	options: unknown,
	where: string,
): string | undefined {
	return webhookIssue(options, where);
}

function webhookIssue(entry: unknown, where: string): string | undefined {
	if (!isObject(entry)) return `Expected ${where} to be an object.`;
	const bad = onlyKeys(entry, WEBHOOK_KEYS, where);
	if (bad) return bad;
	const { scheme, secret, header, encoding, prefix, tolerance, unknownKeys } =
		entry;
	if (!(WEBHOOK_SCHEMES as readonly unknown[]).includes(scheme)) {
		return `Expected ${where}.scheme to be one of ${WEBHOOK_SCHEMES.map((name) => `"${name}"`).join(", ")}.`;
	}
	const names = isObject(secret) ? [secret.env].flat() : [];
	if (
		!isObject(secret) ||
		onlyKeys(secret, ["env"], `${where}.secret`) ||
		names.length === 0 ||
		names.some((name) => typeof name !== "string" || name === "")
	) {
		return `Expected ${where}.secret to be { "env": "NAME" } or { "env": ["NAME", ...] }.`;
	}
	const generic = scheme === "hmac-sha256";
	for (const [key, value] of [
		["header", header],
		["encoding", encoding],
		["prefix", prefix],
	] as const) {
		if (value !== undefined && !generic) {
			return `${where}.${key} is only for the "hmac-sha256" scheme.`;
		}
	}
	if (generic && (typeof header !== "string" || !HEADER_NAME.test(header))) {
		return `Expected ${where}.header to be a header name.`;
	}
	if (encoding !== undefined && encoding !== "hex" && encoding !== "base64") {
		return `Expected ${where}.encoding to be "hex" or "base64".`;
	}
	if (prefix !== undefined && typeof prefix !== "string") {
		return `Expected ${where}.prefix to be a string.`;
	}
	if (tolerance !== undefined) {
		if (!(TIMESTAMPED_SCHEMES as readonly unknown[]).includes(scheme)) {
			return `${where}.tolerance is only for the "stripe" and "standard-webhooks" schemes.`;
		}
		if (!Number.isInteger(tolerance) || (tolerance as number) < 0) {
			return `Expected ${where}.tolerance to be a whole number of seconds, 0 or more.`;
		}
	}
	if (
		unknownKeys !== undefined &&
		unknownKeys !== "reject" &&
		unknownKeys !== "strip"
	) {
		return `Expected ${where}.unknownKeys to be "reject" or "strip".`;
	}
	return undefined;
}

/**
 * The secrets of a webhook that are set: from `bindings` (what the sink
 * passes, such as the bindings of a Workers request), else from a process
 * variable. `process` is looked up on `globalThis` on each call, never
 * imported, so this module loads on any runtime.
 */
export function secretsOf(
	webhook: WebhookOptions,
	bindings?: Readonly<Record<string, unknown>>,
): string[] {
	const variables = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process?.env;
	const secrets: string[] = [];
	for (const name of [webhook.secret.env].flat()) {
		const value =
			bindings !== undefined && Object.hasOwn(bindings, name)
				? bindings[name]
				: variables?.[name];
		if (typeof value === "string" && value !== "") secrets.push(value);
	}
	return secrets;
}

/**
 * Why a webhook route cannot be served, or `undefined`: it names no
 * operation, its route has no body, or it reads an input key from outside
 * the signed body (the path, the query, a header or a cookie).
 */
export function webhookRouteIssue(
	id: string,
	route: OperationRoute | undefined,
	where: string,
): string | undefined {
	if (!route) return `${where}["${id}"] names no operation of the output.`;
	if (!route.body) {
		return `${where}["${id}"] is routed with "${route.method}", which has no body to sign; route it with "post" (or a "delete" with body: true).`;
	}
	// The signature covers only the body: an input key the route places
	// from the path, the query, a header or a cookie would be unsigned.
	const placed = [
		...route.parameters,
		...route.query,
		...Object.keys(route.requestHeaders),
		...Object.keys(route.cookies),
	];
	if (placed.length > 0) {
		return `${where}["${id}"] reads the input keys ${placed.map((key) => `"${key}"`).join(", ")} from the path, the query, headers or cookies, which the signature does not cover; a webhook takes its whole input from the signed body.`;
	}
	return undefined;
}

/** The OpenAPI document with the signature headers and the 401 of each webhook route. */
export function withWebhooks(
	document: unknown,
	webhooks: Readonly<Record<string, WebhookOptions>>,
	routes: ReadonlyMap<string, OperationRoute>,
): unknown {
	const copy = structuredClone(document) as {
		paths: Record<string, Record<string, Record<string, unknown>>>;
	};
	for (const [id, webhook] of Object.entries(webhooks)) {
		const { method, path } = routes.get(id) as OperationRoute;
		const operation = copy.paths[path]?.[method];
		if (!operation) continue;
		operation.parameters = [
			...((operation.parameters as unknown[] | undefined) ?? []),
			...signatureHeadersOf(webhook).map((name) => ({
				name,
				in: "header",
				required: true,
				schema: { type: "string" },
			})),
		];
		const responses = operation.responses as Record<
			string,
			{ headers?: unknown } | undefined
		>;
		// A problem like the others: the same headers (the request id) as the 400.
		const headers = responses["400"]?.headers;
		const merged: Record<string, unknown> = {
			...responses,
			"401": {
				description: "Missing, invalid or expired webhook signature.",
				...(headers ? { headers } : {}),
				content: {
					[PROBLEM_MEDIA_TYPE]: {
						schema: { $ref: "#/components/schemas/Problem" },
					},
				},
			},
		};
		operation.responses = Object.fromEntries(
			Object.entries(merged).sort(([a], [b]) => Number(a) - Number(b)),
		);
		operation["x-afora-webhook"] = { scheme: webhook.scheme };
	}
	return copy;
}
