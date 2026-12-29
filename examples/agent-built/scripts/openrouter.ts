/**
 * The second provider of the evaluation: OpenRouter, behind the one shape the
 * scripts use (`beta.messages.stream(params).finalMessage()`), so that the
 * loop, its tools, turns, checks and transcript are those of every run. Each
 * turn is one request of the chat completions backend of @afora/ai; the
 * harness runs the tools and counts the turns.
 *
 * A budget is kept by what the provider says each reply cost. A request with
 * no cost to read (refused, failed, timed out, or asked again) is charged the
 * reservation of one run (`--run-cost`), so that the budget is never passed
 * unseen; a reply without a cost also ends the evaluation (NoProviderCost).
 */
import type Anthropic from "@anthropic-ai/sdk";
import { chatCompletions } from "../../../packages/ai/src/chat-completions.ts";
import type {
	ModelMessage,
	ModelReply,
	ModelTool,
} from "../../../packages/ai/src/types.ts";
import { OPENROUTER_PREFIX } from "./claude.ts";

/** Whether `model` is `openrouter:<vendor>/<model>`. */
export const isOpenRouterId = (model: string): boolean =>
	/^openrouter:[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(model);

const URL_OF_THE_API = "https://openrouter.ai/api/v1/chat/completions";
const TIMEOUT_MS = 300_000;

/** A reply said nothing of its cost, so no budget can be kept. */
export class NoProviderCost extends Error {
	override readonly name = "NoProviderCost";
	constructor() {
		super(
			"A reply of openrouter: gave no cost, so the budget cannot be kept: the evaluation ends.",
		);
	}
}

export interface OpenRouterSettings {
	/** What a request with no cost to read is charged: `--run-cost`. */
	readonly failedCostUsd: number;
	readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
	readonly timeoutMs?: number;
}

type Blocks = Anthropic.Beta.BetaContentBlockParam[];

/** A message of the loop as those of the backend: a tool result is a message of its own. */
function messagesOf({
	role,
	content,
}: Anthropic.Beta.BetaMessageParam): ModelMessage[] {
	if (typeof content === "string") {
		return [{ role: role as "user", content }];
	}
	const text = (content as Blocks)
		.map((block) => (block.type === "text" ? block.text : ""))
		.join("");
	if (role === "assistant") {
		const toolCalls = (content as Blocks).flatMap((block) =>
			// the very object of the reply: its reasoning is held by it
			block.type === "tool_use"
				? [{ id: block.id, name: block.name, input: block.input }]
				: [],
		);
		return [
			{ role, content: text, ...(toolCalls.length > 0 ? { toolCalls } : {}) },
		];
	}
	return (content as Blocks).flatMap((block) =>
		block.type === "tool_result"
			? [
					{
						role: "tool" as const,
						toolCallId: block.tool_use_id,
						content:
							typeof block.content === "string"
								? block.content
								: JSON.stringify(block.content ?? ""),
						...(block.is_error ? { isError: true as const } : {}),
					},
				]
			: [],
	);
}

const toolOf = (tool: Anthropic.Beta.BetaTool): ModelTool => ({
	name: tool.name,
	description: tool.description ?? "",
	inputSchema: tool.input_schema,
	// the loop of the harness runs the tools, not the backend
	run: () => Promise.reject(new Error("The harness runs the tools.")),
});

const STOPS = {
	tools: "tool_use",
	stop: "end_turn",
	length: "max_tokens",
	refusal: "refusal",
} as const;

/** A client of OpenRouter in the shape of the Anthropic one the scripts call. */
export function openRouterClient(
	key: string,
	{
		failedCostUsd,
		fetch: send = (url, init) => fetch(url, init),
		timeoutMs = TIMEOUT_MS,
	}: OpenRouterSettings,
): Anthropic {
	// One backend for one conversation (the loop keeps one array of messages):
	// it holds the reasoning of its replies, and counts its own requests.
	const conversations = new WeakMap<object, ReturnType<typeof conversation>>();
	const conversation = () => {
		const sent = { count: 0 };
		const backend = chatCompletions<{
			readonly maxTokens?: number;
			id: string;
		}>({
			source: "openrouter",
			url: URL_OF_THE_API,
			key,
			fetch: (url, init) => {
				sent.count++;
				return send(url, init);
			},
			timeoutMs,
			fieldsOf: ({ entry }) => ({
				models: [entry.id],
				provider: { require_parameters: true, data_collection: "deny" },
			}),
		});
		return { backend, sent };
	};

	const stream = (params: Anthropic.Beta.MessageCreateParams) => {
		const id = params.model.slice(OPENROUTER_PREFIX.length);
		let held = conversations.get(params.messages);
		if (!held) {
			held = conversation();
			conversations.set(params.messages, held);
		}
		const { backend, sent } = held;
		let listener: (event: unknown, snapshot: unknown) => void = () => {};
		// what the loop charges and logs for a request that ends in an error
		const lost = (usd: number) =>
			listener(undefined, {
				content: [],
				model: id,
				usage: { input_tokens: 0, output_tokens: 0, cost: usd },
			});
		return {
			on(_: string, added: typeof listener) {
				listener = added;
			},
			async finalMessage() {
				sent.count = 0;
				let reply: ModelReply;
				try {
					reply = await backend.request({
						entry: { id },
						...(typeof params.system === "string"
							? { system: params.system }
							: {}),
						messages: params.messages.flatMap(messagesOf),
						tools: ((params.tools ?? []) as Anthropic.Beta.BetaTool[]).map(
							toolOf,
						),
						maxTokens: params.max_tokens,
					});
				} catch (error) {
					lost(failedCostUsd * Math.max(1, sent.count));
					throw error;
				}
				const { inputTokens, outputTokens, cost } = reply.usage;
				if (cost === undefined || !(cost >= 0 && Number.isFinite(cost))) {
					lost(failedCostUsd * Math.max(1, sent.count));
					throw new NoProviderCost();
				}
				// the requests asked again before this one gave no cost
				const charged = cost + failedCostUsd * (sent.count - 1);
				const usage = {
					input_tokens: inputTokens ?? 0,
					output_tokens: outputTokens ?? 0,
					cost: charged,
				};
				if (reply.end === "schema") {
					// never asked for: no request sends a schema
					lost(charged);
					throw new Error("openrouter: a reply that names a schema.");
				}
				return {
					content: [
						...(reply.text ? [{ type: "text", text: reply.text }] : []),
						...reply.toolCalls.map((call) => ({
							type: "tool_use",
							id: call.id,
							name: call.name,
							input: call.input,
						})),
					],
					stop_reason: STOPS[reply.end],
					model: reply.model,
					usage,
				} as unknown as Anthropic.Beta.BetaMessage;
			},
		};
	};
	// only what the scripts call
	return { beta: { messages: { stream } } } as unknown as Anthropic;
}
