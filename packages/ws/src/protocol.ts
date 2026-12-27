import type { PublishedEvent } from "@afora/core";
import type { Problem } from "@afora/core/adapters";
import { isLongTopic, MAX_TOPIC_BYTES } from "./topics";

/** The id a client gives a request, echoed in the reply. */
export type WsRequestId = string | number;

/** What a client sends: a call of an operation, or a (un)subscription to a topic. */
export type WsRequest =
	| {
			readonly id?: WsRequestId;
			/** The operation id: `"Posts.create"`. */
			readonly op: string;
			readonly input?: unknown;
			/** The key of the call, for an `idempotent` operation: a repeat with it gets the first answer. */
			readonly idempotencyKey?: string;
	  }
	| { readonly id?: WsRequestId; readonly subscribe: string }
	| { readonly id?: WsRequestId; readonly unsubscribe: string }
	/** Follows a live query: an operation id, or the name of its use case. */
	| {
			readonly id?: WsRequestId;
			readonly live: string;
			readonly input?: unknown;
	  }
	/** Stops following it, by the key of the reply to `live`. */
	| { readonly id?: WsRequestId; readonly unfollow: string };

/** What the server answers to one request; `id` is the request's, or `null` without one. */
export type WsReply =
	| { readonly id: WsRequestId | null; readonly value: unknown }
	| { readonly id: WsRequestId | null; readonly problem: Problem }
	| { readonly id: WsRequestId | null; readonly subscribed: string }
	| { readonly id: WsRequestId | null; readonly unsubscribed: string }
	/** The key of the query in this session, which its pushes carry. */
	| { readonly id: WsRequestId | null; readonly live: string }
	| { readonly id: WsRequestId | null; readonly unfollowed: string };

/** What the server sends when the answer of a followed query changed, or, with `end`, that it is no longer followed. */
export interface WsLivePush {
	readonly live: string;
	readonly end?: "forbidden" | "failed";
}

/** What the server sends to the subscribers of a topic when an event is published. */
export interface WsPush {
	readonly topic: string;
	readonly event: PublishedEvent;
	/**
	 * The id of the stored delivery the event comes from (`outboxEvents`), the
	 * same when it is sent again; absent for one published without an outbox.
	 */
	readonly eventId?: string;
}

const KEYS = [
	"id",
	"op",
	"input",
	"idempotencyKey",
	"subscribe",
	"unsubscribe",
	"live",
	"unfollow",
];
const VERBS = ["op", "subscribe", "unsubscribe", "live", "unfollow"] as const;
const CALLS: readonly string[] = ["op", "live"];
const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

/** A frame that cannot be read: why, and the id when the frame had a readable one. */
export interface WsMessageFailure {
	readonly reason: string;
	readonly id: WsRequestId | null;
}

function isId(value: unknown): value is WsRequestId {
	return (
		(typeof value === "string" && value !== "") ||
		(typeof value === "number" && Number.isFinite(value))
	);
}

/**
 * `data` read as a request: text (or UTF-8 bytes) of a JSON object with an
 * optional `id`, an optional `idempotencyKey` beside `op`, and exactly one of `op`, `live`, `unfollow`, `subscribe` and `unsubscribe` (a
 * topic of at most 512 UTF-8 bytes), or already such an object. Never throws.
 */
export function parseWsMessage(
	data: string | ArrayBuffer | Uint8Array | object,
	maxBytes: number,
): { readonly request: WsRequest } | { readonly failure: WsMessageFailure } {
	const fail = (reason: string, id: WsRequestId | null = null) => ({
		failure: { reason, id },
	});
	let frame: unknown = data;
	if (
		typeof data === "string" ||
		data instanceof ArrayBuffer ||
		data instanceof Uint8Array
	) {
		const size =
			typeof data === "string"
				? encoder.encode(data).byteLength
				: data.byteLength;
		if (size > maxBytes) {
			return fail(`The message is larger than ${maxBytes} bytes.`);
		}
		let text: string;
		try {
			text = typeof data === "string" ? data : decoder.decode(data);
		} catch {
			return fail("The message is not valid UTF-8.");
		}
		try {
			frame = JSON.parse(text);
		} catch {
			return fail("The message is not valid JSON.");
		}
	}
	if (typeof frame !== "object" || frame === null || Array.isArray(frame)) {
		return fail("The message must be a JSON object.");
	}
	const given = frame as Record<string, unknown>;
	const id = isId(given.id) ? given.id : null;
	if (given.id !== undefined && id === null) {
		return fail('"id" must be a non-empty string or a number.');
	}
	const unknown = Object.keys(given).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) {
		return fail(`The message has no key "${unknown}".`, id);
	}
	const verbs = VERBS.filter((verb) => Object.hasOwn(given, verb));
	if (verbs.length !== 1) {
		return fail(
			'The message must have exactly one of "op", "subscribe", "unsubscribe", "live" and "unfollow".',
			id,
		);
	}
	const [verb] = verbs as [(typeof VERBS)[number]];
	if (typeof given[verb] !== "string" || given[verb] === "") {
		return fail(`"${verb}" must be a non-empty string.`, id);
	}
	if (!CALLS.includes(verb) && isLongTopic(given[verb] as string)) {
		return fail(
			`"${verb}" must be a topic of at most ${MAX_TOPIC_BYTES} bytes.`,
			id,
		);
	}
	if (!CALLS.includes(verb) && given.input !== undefined) {
		return fail(`"input" only goes with "op" and "live".`, id);
	}
	if (given.idempotencyKey !== undefined) {
		if (verb !== "op") {
			return fail(`"idempotencyKey" only goes with "op".`, id);
		}
		if (typeof given.idempotencyKey !== "string") {
			return fail(`"idempotencyKey" must be a string.`, id);
		}
	}
	return { request: given as WsRequest };
}
