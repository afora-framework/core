/** The server-sent events of a streamed message. */
import { dataOf } from "../transport";
import type { ModelReply } from "../types";
import { type Exchange, failed } from "./http";

/** An event, or a block of the content: only what is read is named. */
// biome-ignore lint/suspicious/noExplicitAny: JSON of the API, checked as it is read
type Json = any;

/** Each event, as its chunks arrive. */
async function* eventsOf(exchange: Exchange): AsyncGenerator<Json> {
	for await (const data of dataOf(exchange)) {
		let event: Json;
		try {
			event = JSON.parse(data);
		} catch {
			throw failed("invalid_reply");
		}
		yield event;
	}
}

/** The input of a tool from its pieces; `undefined` when it does not parse. */
function inputOf(json: string): unknown {
	try {
		return JSON.parse(json || "{}");
	} catch {
		return undefined;
	}
}

/**
 * The parts of text of a streamed message, then its reply, which `replyOf`
 * reads from the message the events build.
 *
 * @throws {@link ModelTransportFailed} for an `error` event, with its type, and
 * for a stream that ends without its last event.
 */
export async function* partsOf(
	exchange: Exchange,
	replyOf: (message: unknown) => ModelReply,
): AsyncGenerator<{ text: string } | { reply: ModelReply }> {
	let message: Json;
	const blocks: Json[] = [];
	const inputs: string[] = [];
	const blockAt = (index: unknown): Json => {
		const block = blocks[index as number];
		if (!block) throw failed("invalid_reply");
		return block;
	};
	try {
		for await (const event of eventsOf(exchange)) {
			const type = event?.type;
			if (type === "error") {
				const code = event.error?.type;
				throw failed(typeof code === "string" ? code : "stream_error");
			}
			if (type === "message_start") {
				message = { ...event.message };
				continue;
			}
			// A ping, or an event added later.
			if (
				typeof type !== "string" ||
				!/^(content_block_|message_(delta|stop)$)/.test(type)
			) {
				continue;
			}
			if (!message) throw failed("invalid_reply");
			if (type === "content_block_start") {
				const block = { ...event.content_block };
				// Its input is known only when the block stops.
				if (block.type === "tool_use") block.input = undefined;
				blocks[event.index] = block;
				inputs[event.index] = "";
				if (block.type === "text" && block.text) yield { text: block.text };
			} else if (type === "content_block_delta") {
				const block = blockAt(event.index);
				const delta = event.delta ?? {};
				if (delta.type === "text_delta" && delta.text) {
					block.text += delta.text;
					yield { text: delta.text };
				} else if (delta.type === "input_json_delta") {
					inputs[event.index] += delta.partial_json ?? "";
				} else if (delta.type === "thinking_delta") {
					block.thinking += delta.thinking ?? "";
				} else if (delta.type === "signature_delta") {
					block.signature = delta.signature;
				}
			} else if (type === "content_block_stop") {
				const block = blockAt(event.index);
				if (block.type === "tool_use") {
					block.input = inputOf(inputs[event.index] as string);
				}
			} else if (type === "message_delta") {
				message.stop_reason = event.delta?.stop_reason ?? message.stop_reason;
				// Cumulative: a count given here takes the place of the first one.
				message.usage = {
					...message.usage,
					...Object.fromEntries(
						Object.entries(event.usage ?? {}).filter(([, n]) => n !== null),
					),
				};
			} else {
				yield {
					reply: replyOf({ ...message, content: blocks.filter(Boolean) }),
				};
				return;
			}
		}
		throw failed("stream_cut");
	} finally {
		exchange.close();
	}
}
