import type {
	PublishedEvent,
	PublishPayload,
} from "../event-policy/types/event-policy.interface";
import type { JsonValue } from "../json";
import { MAX_VALUE_DEPTH } from "../parse/depth";

/** In JSON, an escaped backslash or half of a surrogate pair, which `JSON.stringify` escapes. */
const LONE_SURROGATE = /\\(?:\\|ud[89a-f][0-9a-f]{2})/g;

/** Whether `value` has objects and lists nested deeper than `levels`. */
function isDeeper(value: JsonValue, levels: number): boolean {
	if (typeof value !== "object" || value === null) return false;
	if (levels === 0) return true;
	return Object.values(value).some((item) => isDeeper(item, levels - 1));
}

/**
 * `value` as the JSON a store keeps. Half of a surrogate pair, which is not
 * text and the JSON of Postgres refuses, becomes U+FFFD, as a text column
 * keeps it. @internal
 */
export function storedJsonOf(value: unknown): JsonValue {
	return JSON.parse(
		JSON.stringify(value).replace(LONE_SURROGATE, (found) =>
			found === "\\\\" ? found : "\ufffd",
		),
	);
}

/**
 * The payload of the delivery of an event, `{ topic, event }`, which a store
 * takes whenever it took the entity. An entity nested so deep that the payload around it would pass
 * the limit of a value is kept as text, in `entity`; so is the payload of an
 * event that has one, in `payload`. @internal
 */
export function storedEventOf({ topic, event }: PublishPayload): JsonValue {
	const payload = storedJsonOf({ topic, event }) as unknown as {
		topic: string;
		event: { entity: JsonValue; payload?: JsonValue };
	};
	if (!isDeeper(payload as unknown as JsonValue, MAX_VALUE_DEPTH)) {
		return payload as unknown as JsonValue;
	}
	const key = payload.event.payload === undefined ? "entity" : "payload";
	const { [key]: deep, ...rest } = payload.event;
	return {
		topic: payload.topic,
		event: rest,
		[key]: JSON.stringify(deep),
	} as unknown as JsonValue;
}

/** The event `storedEventOf` stored, or `undefined` when `payload` is something else. @internal */
export function eventFromStored(
	payload: JsonValue,
): { readonly topic: string; readonly event: PublishedEvent } | undefined {
	const stored = (payload ?? {}) as Readonly<Record<string, unknown>>;
	const { topic, event } = stored;
	if (
		typeof topic !== "string" ||
		typeof event !== "object" ||
		event === null
	) {
		return undefined;
	}
	const key = typeof stored.payload === "string" ? "payload" : "entity";
	const text = stored[key];
	if (typeof text !== "string") {
		return { topic, event: event as PublishedEvent };
	}
	try {
		const whole = { ...event, [key]: JSON.parse(text) as JsonValue };
		return { topic, event: whole as unknown as PublishedEvent };
	} catch {
		return undefined;
	}
}
