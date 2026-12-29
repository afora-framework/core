/**
 * The base of a model over the chat completions format, for a server that
 * speaks it: the request, the reply, the stream and the transport. What a
 * server adds of its own comes from its adapter.
 */
import { unreadable } from "./loop";
import {
	type Api,
	dataOf,
	type Exchange,
	type Fetch,
	failed,
	MOST_WAIT_MS,
	post,
	retryAfterOf,
	textOf,
} from "./transport";
import type {
	ModelBackend,
	ModelMessage,
	ModelReply,
	ModelRequest,
	ModelTool,
	ModelToolCall,
} from "./types";

/** What the base takes: where the requests go, and what the server adds. */
export interface ChatCompletions<Entry> {
	/** The `source` of the errors. */
	readonly source: string;
	/** The address of `chat/completions`. */
	readonly url: string;
	readonly key: string;
	readonly fetch: Fetch;
	readonly timeoutMs: number;
	/** The fields of the server's own: the model of `entry` and what else. */
	fieldsOf(request: ModelRequest<Entry>): object;
}

/** A chunk, a message or an error: only what is read is named. */
// biome-ignore lint/suspicious/noExplicitAny: JSON of the API, checked as it is read
type Json = any;

/**
 * The reasoning of each reply that asked for tools, by the input of its first
 * call: some models take it back with the results, and the messages of the
 * contract hold none.
 */
type Reasoning = WeakMap<
	object,
	{ readonly ids: string; readonly details: readonly Json[] }
>;

const RETRIED = [429, 502, 503];

/**
 * The type of an error of the server, else `fallback`, with the status it
 * names when the answer had status 200.
 */
function errorOf(source: string, error: Json, fallback: string) {
	const type = error?.metadata?.error_type;
	const status = error?.code;
	return failed(
		source,
		typeof type === "string" ? type : fallback,
		Number.isInteger(status) && status >= 400 && status <= 599
			? status
			: undefined,
	);
}

/** `schema` without what is of OpenAPI, or refused by a strict provider. */
function dialectOf(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(dialectOf);
	if (typeof schema !== "object" || schema === null) return schema;
	return Object.fromEntries(
		Object.entries(schema)
			.filter(
				([key, value]) =>
					key !== "discriminator" || typeof value?.propertyName !== "string",
			)
			.map(([key, value]) => [
				key === "oneOf" && Array.isArray(value) ? "anyOf" : key,
				dialectOf(value),
			]),
	);
}

const toolOf = ({ name, description, inputSchema }: ModelTool) => ({
	type: "function",
	function: { name, description, parameters: dialectOf(inputSchema) },
});

/** The `system` and the messages of a request. */
function messagesOf(
	system: string | undefined,
	messages: readonly ModelMessage[],
	reasoning: Reasoning,
): object[] {
	// Reasoning is sent back only in the turn in progress.
	const turn = messages.findLastIndex(({ role }) => role === "user");
	const out = messages.map((given, at): object => {
		if (given.role === "tool") {
			const { toolCallId, content } = given;
			return { role: "tool", tool_call_id: toolCallId, content };
		}
		const { role, content } = given;
		const calls = given.role === "assistant" ? (given.toolCalls ?? []) : [];
		// Providers refuse an empty message.
		if (calls.length === 0) return { role, content: content || "(empty)" };
		const held =
			at > turn ? reasoning.get(calls[0]?.input as object) : undefined;
		return {
			role,
			content: content || null,
			tool_calls: calls.map(({ id, name, input }) => ({
				id,
				type: "function",
				function: { name, arguments: JSON.stringify(input ?? {}) },
			})),
			// Only for the very calls it was kept with.
			...(held && held.ids === calls.map((call) => call.id).join()
				? { reasoning_details: held.details }
				: {}),
		};
	});
	return system === undefined
		? out
		: [{ role: "system", content: system }, ...out];
}

/** The body of `request`, the fields of the server aside. */
function bodyOf(
	{ system, messages, tools, schema, maxTokens, entry }: ModelRequest<Capped>,
	stream: boolean,
	reasoning: Reasoning,
) {
	return {
		messages: messagesOf(system, messages, reasoning),
		max_tokens: Math.min(maxTokens, entry.maxTokens ?? maxTokens),
		...(tools.length === 0 ? {} : { tools: tools.map(toolOf) }),
		...(schema === undefined
			? {}
			: {
					response_format: {
						type: "json_schema",
						json_schema: {
							name: "output",
							strict: true,
							schema: dialectOf(schema),
						},
					},
				}),
		...(stream ? { stream: true } : {}),
	};
}

/** Why a reply ended, by its `finish_reason`. */
const ENDS: Readonly<Record<string, ModelReply["end"]>> = {
	stop: "stop",
	tool_calls: "tools",
	length: "length",
	content_filter: "refusal",
};

/**
 * The input of a call from its arguments. What is not a JSON object is marked,
 * for the loop to answer the model with an error.
 */
function inputOf(json: unknown): object {
	try {
		const input = JSON.parse((json as string) || "{}");
		if (typeof input === "object" && input !== null && !Array.isArray(input)) {
			return input;
		}
	} catch {}
	const none = {};
	unreadable.add(none);
	return none;
}

/** What a reply is built from, whether it came whole or in chunks. */
interface Said {
	readonly model: unknown;
	readonly reason: unknown;
	readonly usage: Json;
	readonly content: unknown;
	readonly refusal: unknown;
	readonly calls: readonly Json[];
	readonly reasoning: readonly Json[];
}

/**
 * The reply `said` says.
 *
 * @throws {@link ModelTransportFailed} for what is not a reply, and for a
 * finish reason the base does not know, with the reason as its code.
 */
function replyOf(source: string, said: Said, held: Reasoning): ModelReply {
	const { model, reason, usage, content, refusal, calls } = said;
	if (
		typeof model !== "string" ||
		typeof reason !== "string" ||
		(content != null && typeof content !== "string")
	) {
		throw failed(source, "invalid_reply");
	}
	let end = Object.hasOwn(ENDS, reason) ? ENDS[reason] : undefined;
	if (!end) throw failed(source, reason === "error" ? "stream_error" : reason);
	if (refusal) end = "refusal";
	// Some servers say "stop" for a reply that asks for tools.
	else if (end === "stop" && calls.length > 0) end = "tools";
	// Only a reply that stopped for its tools has calls to run.
	const toolCalls: ModelToolCall[] =
		end !== "tools"
			? []
			: calls.map((call) => ({
					id: call?.id,
					name: call?.function?.name,
					input: inputOf(call?.function?.arguments),
				}));
	const first = toolCalls[0];
	if (first && said.reasoning.length > 0) {
		held.set(first.input as object, {
			ids: toolCalls.map((call) => call.id).join(),
			details: said.reasoning,
		});
	}
	const cost = usage?.cost;
	return {
		text: end === "refusal" ? "" : ((content as string) ?? ""),
		toolCalls,
		model,
		usage: {
			inputTokens: usage?.prompt_tokens,
			outputTokens: usage?.completion_tokens,
			...(typeof cost === "number" ? { cost } : {}),
		},
		end,
	};
}

/** The reply of an answer without a stream. */
function wholeOf(source: string, body: Json, held: Reasoning): ModelReply {
	const choice = body?.choices?.[0];
	// An error of the generation comes under status 200.
	const error = body?.error ?? choice?.error;
	if (error) throw errorOf(source, error, "provider_error");
	const message = choice?.message;
	if (!message) throw failed(source, "invalid_reply");
	return replyOf(
		source,
		{
			model: body.model,
			reason: choice.finish_reason,
			usage: body.usage,
			content: message.content,
			refusal: message.refusal,
			calls: Array.isArray(message.tool_calls) ? message.tool_calls : [],
			reasoning: Array.isArray(message.reasoning_details)
				? message.reasoning_details
				: [],
		},
		held,
	);
}

/** The text of a piece of reasoning, by the type of its detail. */
const PIECE: Readonly<Record<string, string>> = {
	"reasoning.text": "text",
	"reasoning.summary": "summary",
	"reasoning.encrypted": "data",
};

/** Adds a piece of reasoning to `details`, one detail for one type and index. */
function addReasoning(details: Json[], piece: Json): void {
	const last = details.at(-1);
	const field = PIECE[piece?.type];
	if (
		!field ||
		last?.type !== piece.type ||
		last.index !== piece.index ||
		(piece.id && last.id && piece.id !== last.id)
	) {
		details.push({ ...piece });
		return;
	}
	const text = `${last[field] ?? ""}${piece[field] ?? ""}`;
	for (const [key, value] of Object.entries(piece)) {
		if (value !== null) last[key] = value;
	}
	last[field] = text;
}

/** Joins the pieces of the calls of a chunk into `calls`, by their index. */
function addCalls(source: string, calls: Map<number, Json>, pieces: Json) {
	for (const piece of pieces) {
		const index = piece?.index;
		if (!Number.isInteger(index)) throw failed(source, "invalid_reply");
		const call = calls.get(index) ?? { function: { arguments: "" } };
		calls.set(index, call);
		if (piece.id) call.id = piece.id;
		if (piece.function?.name) call.function.name = piece.function.name;
		call.function.arguments += piece.function?.arguments ?? "";
	}
}

/**
 * The parts of text of a streamed answer, then its reply.
 *
 * @throws {@link ModelTransportFailed} for a chunk with an error, with its
 * type, and for a stream that ends without a finish reason and `[DONE]`.
 */
async function* partsOf(
	source: string,
	exchange: Exchange,
	held: Reasoning,
): AsyncGenerator<{ text: string } | { reply: ModelReply }> {
	let model: unknown;
	let reason: unknown;
	let usage: unknown;
	let content = "";
	let refusal = "";
	const calls = new Map<number, Json>();
	const reasoning: Json[] = [];
	try {
		for await (const data of dataOf(exchange)) {
			if (data === "[DONE]") {
				if (reason === undefined) break;
				yield {
					reply: replyOf(
						source,
						{
							model,
							reason,
							usage,
							content,
							refusal,
							calls: [...calls].sort(([a], [b]) => a - b).map(([, c]) => c),
							reasoning,
						},
						held,
					),
				};
				return;
			}
			let chunk: Json;
			try {
				chunk = JSON.parse(data);
			} catch {
				throw failed(source, "invalid_reply");
			}
			const choice = chunk?.choices?.[0];
			const error = chunk?.error ?? choice?.error;
			if (error || choice?.finish_reason === "error") {
				throw errorOf(source, error, "stream_error");
			}
			model = chunk?.model ?? model;
			usage = chunk?.usage ?? usage;
			reason = choice?.finish_reason ?? reason;
			const delta = choice?.delta;
			if (!delta) continue;
			if (typeof delta.refusal === "string") refusal += delta.refusal;
			if (Array.isArray(delta.tool_calls)) {
				addCalls(source, calls, delta.tool_calls);
			}
			if (Array.isArray(delta.reasoning_details)) {
				for (const piece of delta.reasoning_details) {
					addReasoning(reasoning, piece);
				}
			}
			if (typeof delta.content === "string" && delta.content) {
				content += delta.content;
				yield { text: delta.content };
			}
		}
		throw failed(source, "stream_cut");
	} finally {
		exchange.close();
	}
}

/** An entry of an alias, as far as the base reads it. */
interface Capped {
	/** The most output tokens of a request of this alias. */
	readonly maxTokens?: number;
}

/**
 * A `ModelBackend` over `chat/completions`. A 429, 502 or 503 is asked again,
 * twice at most, unless the server asks for a wait over 30 seconds.
 */
export function chatCompletions<Entry extends Capped>({
	source,
	url,
	key,
	fetch,
	timeoutMs,
	fieldsOf,
}: ChatCompletions<Entry>): ModelBackend<Entry> {
	const api: Api = {
		source,
		url,
		headers: { authorization: `Bearer ${key}` },
		fetch,
		timeoutMs,
		again: (response) =>
			RETRIED.includes(response.status) &&
			response.headers.get("x-should-retry") !== "false" &&
			(retryAfterOf(response) ?? 0) <= MOST_WAIT_MS,
		codeOf: (body) =>
			(body as { error?: { metadata?: { error_type?: unknown } } })?.error
				?.metadata?.error_type,
	};
	const held: Reasoning = new WeakMap();
	const send = (request: ModelRequest<Entry>, stream: boolean) =>
		post(
			api,
			{ ...fieldsOf(request), ...bodyOf(request, stream, held) },
			request.signal,
			stream,
		);
	return {
		async request(request) {
			const exchange = await send(request, false);
			let body: unknown;
			try {
				body = JSON.parse(await textOf(exchange));
			} catch (error) {
				exchange.close();
				if (error instanceof SyntaxError) {
					throw failed(source, "invalid_reply");
				}
				throw error;
			}
			return wholeOf(source, body, held);
		},
		async *stream(request) {
			yield* partsOf(source, await send(request, true), held);
		},
	};
}
