import type { Principal } from "@afora/core";
import type { WsValues } from "./sink";

/**
 * A check after the topics of the options, such as ownership: a topic it
 * refuses is a 403 problem. `principal` is who the session or the stream
 * belongs to, `null` for nobody known, and absent for a session opened
 * without one.
 */
export type TopicAuthorizer = (
	topic: string,
	values: WsValues,
	principal?: Principal | null,
) => boolean | Promise<boolean>;

/**
 * The longest topic, in UTF-8 bytes as the size of a message. A topic names
 * a resource (`users/<uuid>/posts/<uuid>` is under 100 bytes), so 512 leaves
 * room for deep names while a session's 1000 topics stay under 512 KiB.
 */
export const MAX_TOPIC_BYTES = 512;

/**
 * What starts the topics the rooms of `roomsOf` use between processes: no
 * session or stream may follow one, whatever its patterns.
 */
export const ROOM_TOPIC = "\0rooms/";

const encoder = new TextEncoder();

/** Whether `topic` is longer than a topic may be. */
export const isLongTopic = (topic: string): boolean =>
	encoder.encode(topic).byteLength > MAX_TOPIC_BYTES;

/** Whether `patterns` is a list of topics or patterns, with no empty segment. */
export const areTopicPatterns = (
	patterns: unknown,
): patterns is readonly string[] =>
	Array.isArray(patterns) &&
	patterns.every(
		(topic) =>
			typeof topic === "string" &&
			topic !== "" &&
			topic.split("/").every((segment) => segment !== ""),
	);

/** Whether `topic` matches `pattern`, where `*` is one segment. */
function matches(pattern: string, topic: string): boolean {
	const wanted = pattern.split("/");
	const given = topic.split("/");
	return (
		wanted.length === given.length &&
		wanted.every(
			(segment, index) =>
				segment === given[index] || (segment === "*" && given[index] !== ""),
		)
	);
}

/**
 * Whether someone may follow a topic: one of the `patterns`, then
 * `authorize`. The one answer for a WebSocket session and for a stream. It is
 * a promise only when `authorize` gives one: a session that needs none
 * subscribes at once.
 */
export const topicGateOf =
	(patterns: readonly string[], authorize?: TopicAuthorizer) =>
	(
		topic: string,
		values: WsValues,
		principal?: Principal | null,
	): boolean | Promise<boolean> =>
		!topic.startsWith(ROOM_TOPIC) &&
		patterns.some((pattern) => matches(pattern, topic)) &&
		(authorize ? authorize(topic, values, principal) : true);
