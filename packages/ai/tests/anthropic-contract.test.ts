/**
 * The adapter against the contract of a model. Each scenario is an exchange
 * with the Messages API written from its documented shapes: simulated, not
 * recorded from the service. The request of each is checked too.
 */
import { describe, expect, test } from "bun:test";
import { type ModelScenario, modelContract } from "@afora/ai/testing";
import {
	end,
	message,
	modelOver,
	sseOf,
	start,
	streamed,
	textBlock,
	textEvents,
	toolEvents,
	toolUse,
} from "./anthropic-fake";

/** One answer of the API: what it says, and why it stopped. */
interface Said {
	readonly text?: string;
	readonly call?: string;
	readonly stop?: "end_turn" | "tool_use" | "max_tokens" | "refusal";
	readonly usage?: readonly [input: number, output: number];
	/** No end: it stays open until the request is aborted. */
	readonly hang?: true;
}

interface Exchange {
	/** The body of each request, `stream` aside. */
	readonly asks: readonly object[];
	readonly says: readonly Said[];
}

const QUESTION = { role: "user", content: "What is the capital of France?" };
const BODY = {
	model: "claude-haiku-4-5-20251001",
	max_tokens: 1024,
	messages: [QUESTION],
};
const ANSWER = "Paris is the capital of France.";
const COUNTRY = { country: "France" };
const CALL = toolUse("call-1", "capital_of", COUNTRY);
const WITH_TOOL = {
	...BODY,
	tools: [
		{
			name: "capital_of",
			description: "The capital of a country.",
			strict: true,
			input_schema: {
				type: "object",
				properties: { country: { type: "string" } },
				required: ["country"],
				additionalProperties: false,
			},
		},
	],
};
const WITH_OUTPUT = {
	...BODY,
	output_config: {
		format: {
			type: "json_schema",
			schema: {
				type: "object",
				properties: {
					city: { type: "string" },
					population: { type: "number" },
				},
				required: ["city", "population"],
				additionalProperties: false,
			},
		},
	},
};

/** The request that sends the result of the call back. */
const after = (result: object, said = "") => ({
	...WITH_TOOL,
	messages: [
		QUESTION,
		{
			role: "assistant",
			content: said ? [textBlock(said), CALL] : [CALL],
		},
		{
			role: "user",
			content: [{ type: "tool_result", tool_use_id: "call-1", ...result }],
		},
	],
});

const VALID = '{"city":"Paris","population":2}';
const INVALID = '{"city":"Paris","population":"two million"}';
const corrected = {
	...WITH_OUTPUT,
	messages: [
		QUESTION,
		{ role: "assistant", content: INVALID },
		{ role: "user", content: expect.stringContaining('["population"]') },
	],
};

const EXCHANGES: Readonly<Record<ModelScenario, Exchange>> = {
	text: { asks: [BODY], says: [{ text: ANSWER }] },
	system: {
		asks: [{ ...BODY, system: "Answer in French." }],
		says: [{ text: "Bonjour." }],
	},
	refusal: { asks: [BODY], says: [{ stop: "refusal" }] },
	cut: { asks: [BODY], says: [{ text: "Paris is", stop: "max_tokens" }] },
	stream: { asks: [BODY], says: [{ text: ANSWER }] },
	abort: { asks: [BODY], says: [{ hang: true }] },
	breakOut: {
		asks: [BODY],
		says: [{ text: "Paris is the capital", hang: true }],
	},
	unknownAlias: { asks: [], says: [] },
	usage: { asks: [BODY], says: [{ text: ANSWER, usage: [12, 7] }] },
	outputValid: { asks: [WITH_OUTPUT], says: [{ text: VALID }] },
	outputRetried: {
		asks: [WITH_OUTPUT, corrected],
		says: [
			{ text: INVALID, usage: [12, 7] },
			{ text: VALID, usage: [30, 8] },
		],
	},
	outputInvalid: {
		asks: [WITH_OUTPUT, corrected],
		says: [{ text: INVALID }, { text: INVALID }],
	},
	toolRoundTrip: {
		asks: [WITH_TOOL, after({ content: '"Paris"' })],
		says: [{ call: "call-1", stop: "tool_use" }, { text: ANSWER }],
	},
	toolProblem: {
		asks: [
			WITH_TOOL,
			after({
				content: '{"title":"Forbidden","status":403}',
				is_error: true,
			}),
		],
		says: [
			{ call: "call-1", stop: "tool_use" },
			{ text: "I may not look that up." },
		],
	},
	streamedToolRoundTrip: {
		asks: [WITH_TOOL, after({ content: '"Paris"' }, "Let me look. ")],
		says: [
			{ text: "Let me look. ", call: "call-1", stop: "tool_use" },
			{ text: ANSWER },
		],
	},
	turnsReached: {
		asks: [
			WITH_TOOL,
			{
				...WITH_TOOL,
				messages: expect.arrayContaining([
					{ role: "assistant", content: [CALL] },
				]),
			},
		],
		says: [
			{ call: "call-1", stop: "tool_use" },
			{ call: "call-2", stop: "tool_use" },
		],
	},
};

/** `said` as a message, or as its events when the request asked for them. */
function answerOf(
	{ text, call, stop = "end_turn", usage = [10, 5], hang }: Said,
	stream: boolean,
	signal: AbortSignal | undefined,
): Response | Promise<Response> {
	const [input_tokens, output_tokens] = usage;
	if (!stream) {
		if (hang) {
			return new Promise((_, reject) =>
				signal?.addEventListener("abort", () => reject(signal.reason)),
			);
		}
		return message(
			[
				...(text ? [textBlock(text)] : []),
				...(call ? [toolUse(call, "capital_of", COUNTRY)] : []),
			],
			stop,
			{ input_tokens, output_tokens },
		);
	}
	const events = [
		start({ input_tokens, output_tokens: 1 }),
		...(text ? textEvents(0, text.slice(0, 4), text.slice(4)) : []),
		...(call
			? toolEvents(1, call, "capital_of", '{"country":', '"France"}')
			: []),
	];
	if (!hang) {
		return streamed(sseOf([...events, ...end(stop, output_tokens)]));
	}
	return new Response(
		new ReadableStream({
			start(controller) {
				// The text, and no end of its block.
				const open = text ? events.slice(0, -1) : events;
				controller.enqueue(new TextEncoder().encode(sseOf(open)));
				signal?.addEventListener("abort", () =>
					controller.error(signal.reason),
				);
			},
		}),
	);
}

/** The model of a scenario, which answers only the requests of its exchange. */
function make(scenario: ModelScenario) {
	const { asks, says } = EXCHANGES[scenario];
	return modelOver(
		says.map((said) => (sent, at) => {
			const { stream = false, ...body } = sent.body;
			expect(body).toEqual(asks[at]);
			return answerOf(said, stream, sent.signal);
		}),
	).model;
}

modelContract({ describe, it: test, expect }, { name: "anthropic", make });
