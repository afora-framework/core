/** Between the words of the contract and those of the Messages API. */
import type {
	ModelMessage,
	ModelReply,
	ModelRequest,
	ModelTool,
	ModelToolCall,
} from "../types";
import { failed } from "./http";
import { complexityOf, generationOf, reduceSchema } from "./schema";

/** What an alias of the application stands for. */
export interface AnthropicModelEntry {
	/** The id of the model, such as `claude-opus-5-6`. */
	readonly id: string;
	/**
	 * The most output tokens of a request of this alias: a request that asks
	 * for more asks for this. `limits.maxTokens` of a call is 1024 by default.
	 */
	readonly maxTokens?: number;
}

type Block = Readonly<Record<string, unknown>>;

/**
 * The content of each reply that asked for tools after thinking, by the input
 * of its first call: the API takes such a turn back whole, and the messages of
 * the contract hold no thinking.
 */
export type Thought = WeakMap<object, readonly Block[]>;

/** Up to this generation, the API limits what the schemas of a request hold. */
const EARLIER = 5.5;
export const MOST_OPTIONAL = 24;
export const MOST_UNIONS = 16;
const STRICT_EARLIER = 20;
const STRICT = 256;

export const isEarlier = (id: string) => {
	const generation = generationOf(id);
	return generation !== undefined && generation <= EARLIER;
};

/**
 * The tools, each `strict` while its schema can be reduced and the request has
 * room for one more; `output`, the schema of the answer, takes of it first.
 */
function toolsOf(
	tools: readonly ModelTool[],
	{ id }: AnthropicModelEntry,
	output: object | undefined,
): object[] {
	const earlier = isEarlier(id);
	const used = output ? complexityOf(output) : undefined;
	let optional = used?.optional.length ?? 0;
	let unions = used?.unions.length ?? 0;
	let strict = 0;
	return tools.map(({ name, description, inputSchema }) => {
		const tool = { name, description, input_schema: inputSchema };
		if (strict >= (earlier ? STRICT_EARLIER : STRICT)) return tool;
		let reduced: { type?: unknown };
		try {
			reduced = reduceSchema(inputSchema).schema;
		} catch {
			return tool;
		}
		if (reduced.type !== "object") return tool;
		const more = complexityOf(reduced);
		if (
			earlier &&
			(optional + more.optional.length > MOST_OPTIONAL ||
				unions + more.unions.length > MOST_UNIONS)
		) {
			return tool;
		}
		optional += more.optional.length;
		unions += more.unions.length;
		strict++;
		return { ...tool, strict: true, input_schema: reduced };
	});
}

/** The messages of a request, tool results of one turn in one user message. */
function messagesOf(
	messages: readonly ModelMessage[],
	thought: Thought,
): object[] {
	// Thinking is sent back only in the turn in progress.
	const turn = messages.findLastIndex(({ role }) => role === "user");
	const out: object[] = [];
	let results: object[] | undefined;
	for (const [at, given] of messages.entries()) {
		if (given.role === "tool") {
			if (!results) {
				results = [];
				out.push({ role: "user", content: results });
			}
			results.push({
				type: "tool_result",
				tool_use_id: given.toolCallId,
				content: given.content,
				...(given.isError ? { is_error: true } : {}),
			});
			continue;
		}
		results = undefined;
		const { role, content } = given;
		const calls = given.role === "assistant" ? (given.toolCalls ?? []) : [];
		const held =
			at > turn && calls.length > 0
				? thought.get(calls[0]?.input as object)
				: undefined;
		// Only for the very calls it was kept with.
		const whole =
			held &&
			held
				.filter((block) => block.type === "tool_use")
				.map((block) => block.id)
				.join() === calls.map((call) => call.id).join();
		out.push({
			role,
			content: whole
				? held
				: calls.length > 0
					? [
							...(content ? [{ type: "text", text: content }] : []),
							...calls.map(({ id, name, input }) => ({
								type: "tool_use",
								id,
								name,
								input,
							})),
						]
					: // The API refuses an empty message.
						content || "(empty)",
		});
	}
	return out;
}

/** The body of `request`. */
export function bodyOf(
	request: ModelRequest<AnthropicModelEntry>,
	stream: boolean,
	thought: Thought,
): object {
	const { entry, system, messages, tools, schema, maxTokens } = request;
	const output = schema === undefined ? undefined : reduceSchema(schema).schema;
	return {
		model: entry.id,
		max_tokens: Math.min(maxTokens, entry.maxTokens ?? maxTokens),
		...(system === undefined ? {} : { system }),
		messages: messagesOf(messages, thought),
		...(tools.length === 0 ? {} : { tools: toolsOf(tools, entry, output) }),
		...(output === undefined
			? {}
			: { output_config: { format: { type: "json_schema", schema: output } } }),
		...(stream ? { stream: true } : {}),
	};
}

/** Why a reply ended, by its `stop_reason`. */
const ENDS: Readonly<Record<string, ModelReply["end"]>> = {
	end_turn: "stop",
	stop_sequence: "stop",
	tool_use: "tools",
	max_tokens: "length",
	model_context_window_exceeded: "length",
	refusal: "refusal",
	schema_enforcement_failed: "schema",
};

const isBlock = (value: unknown): value is Block =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Input, the tokens written to and read from the cache included, and output. */
function usageOf(usage: unknown) {
	const {
		input_tokens: input,
		cache_creation_input_tokens: created,
		cache_read_input_tokens: read,
		output_tokens: output,
	} = (usage ?? {}) as Block;
	const counts = [input, created ?? 0, read ?? 0];
	return {
		inputTokens: counts.every((count) => typeof count === "number")
			? (counts as number[]).reduce((sum, count) => sum + count)
			: Number.NaN,
		outputTokens: output as number,
	};
}

/**
 * The reply a message of the API says.
 *
 * @throws {@link ModelTransportFailed} for what is not a message, and for a
 * stop reason the adapter does not know, with the reason as its code.
 */
export function replyOf(message: unknown, thought: Thought): ModelReply {
	const {
		content,
		model,
		stop_reason: reason,
		usage,
	} = (message ?? {}) as Block;
	if (
		!Array.isArray(content) ||
		!content.every(isBlock) ||
		typeof model !== "string" ||
		typeof reason !== "string"
	) {
		throw failed("invalid_reply");
	}
	const end = Object.hasOwn(ENDS, reason) ? ENDS[reason] : undefined;
	if (!end) throw failed(reason);
	// A refused answer, and one that broke its schema, are discarded.
	const kept = end === "refusal" || end === "schema" ? [] : content;
	const text = kept
		.filter((block) => block.type === "text")
		.map((block) => String(block.text ?? ""))
		.join("");
	// Only a reply that stopped for its tools has calls to run.
	const toolCalls: ModelToolCall[] =
		end !== "tools"
			? []
			: content
					.filter((block) => block.type === "tool_use")
					.map(({ id, name, input }) => {
						if (!isBlock(input)) throw failed("invalid_reply");
						return { id: id as string, name: name as string, input };
					});
	const first = toolCalls[0];
	if (first && content.some(({ type }) => String(type).endsWith("thinking"))) {
		// A copy: a tool may write on the input it is given.
		thought.set(
			first.input as object,
			structuredClone(
				content.filter((block) => block.type !== "text" || block.text),
			),
		);
	}
	return { text, toolCalls, model, usage: usageOf(usage), end };
}
