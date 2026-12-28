/**
 * Exchanges with the Messages API written from its documented shapes: they
 * are simulated, not recorded from the service.
 */
import {
	type AnthropicModelOptions,
	anthropicModel,
} from "../src/anthropic/model";

export const KEY = "sk-ant-marked-key-0000";

/** A request as it left the adapter. */
interface Sent {
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly redirect: string | undefined;
	// biome-ignore lint/suspicious/noExplicitAny: the body of a request, read by the tests
	readonly body: any;
	readonly signal: AbortSignal | undefined;
}

type Answer = (sent: Sent, at: number) => Response | Promise<Response>;

/** A `fetch` that answers from `answers`, one per request, and keeps each request. */
function fakeFetch(...answers: (Answer | Response)[]) {
	const sent: Sent[] = [];
	const fetch = async (url: string, init: RequestInit) => {
		const request: Sent = {
			url,
			headers: init.headers as Record<string, string>,
			redirect: init.redirect,
			body: JSON.parse(init.body as string),
			signal: init.signal ?? undefined,
		};
		sent.push(request);
		const answer = answers[sent.length - 1];
		if (answer === undefined) throw new Error("The script ran out.");
		return typeof answer === "function"
			? answer(request, sent.length - 1)
			: answer;
	};
	return { fetch, sent };
}

/** A model with the alias `fast` over `answers`. */
export function modelOver(
	answers: (Answer | Response)[],
	options: Partial<AnthropicModelOptions<"fast">> = {},
) {
	const fake = fakeFetch(...answers);
	const model = anthropicModel({
		models: { fast: { id: "claude-haiku-4-5-20251001" } },
		apiKey: KEY,
		fetch: fake.fetch,
		...options,
	});
	return { model, sent: fake.sent };
}

/** The body of a message, as the API answers without a stream. */
export function message(
	content: unknown[],
	stopReason = "end_turn",
	usage: object = { input_tokens: 10, output_tokens: 5 },
): Response {
	return Response.json({
		id: "msg_01",
		type: "message",
		role: "assistant",
		model: "claude-haiku-4-5-20251001",
		content,
		stop_reason: stopReason,
		stop_sequence: null,
		usage,
	});
}

export const textBlock = (text: string) => ({ type: "text", text });
export const toolUse = (id: string, name: string, input: unknown) => ({
	type: "tool_use",
	id,
	name,
	input,
});

/** An error of the API, with the status of HTTP. */
export function apiError(
	status: number,
	type: string,
	headers: Record<string, string> = {},
): Response {
	return Response.json(
		{
			type: "error",
			error: { type, message: "A message that quotes the request." },
			request_id: "req_01",
		},
		{ status, headers },
	);
}

/** The text of server-sent events, one per data. */
export const sseOf = (events: readonly { readonly type: string }[]) =>
	events
		.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`)
		.join("");

/** A stream of `body`, in pieces of `size` bytes. */
export function streamed(body: string, size = 64): Response {
	const bytes = new TextEncoder().encode(body);
	let at = 0;
	return new Response(
		new ReadableStream<Uint8Array>({
			pull(controller) {
				if (at >= bytes.length) return controller.close();
				controller.enqueue(bytes.slice(at, at + size));
				at += size;
			},
		}),
		{ headers: { "content-type": "text/event-stream" } },
	);
}

export const start = (
	usage: object = { input_tokens: 10, output_tokens: 1 },
) => ({
	type: "message_start",
	message: {
		id: "msg_01",
		type: "message",
		role: "assistant",
		model: "claude-haiku-4-5-20251001",
		content: [],
		stop_reason: null,
		usage,
	},
});

/** The events of one block: its start, its deltas and its stop. */
export const block = (
	index: number,
	content_block: object,
	...deltas: object[]
) => [
	{ type: "content_block_start", index, content_block },
	...deltas.map((delta) => ({ type: "content_block_delta", index, delta })),
	{ type: "content_block_stop", index },
];

export const textEvents = (index: number, ...pieces: string[]) =>
	block(
		index,
		{ type: "text", text: "" },
		...pieces.map((text) => ({ type: "text_delta", text })),
	);

export const toolEvents = (
	index: number,
	id: string,
	name: string,
	...pieces: string[]
) =>
	block(
		index,
		{ type: "tool_use", id, name, input: {} },
		...pieces.map((partial_json) => ({
			type: "input_json_delta",
			partial_json,
		})),
	);

export const end = (stopReason = "end_turn", output = 5) => [
	{
		type: "message_delta",
		delta: { stop_reason: stopReason, stop_sequence: null },
		usage: { output_tokens: output },
	},
	{ type: "message_stop" },
];
