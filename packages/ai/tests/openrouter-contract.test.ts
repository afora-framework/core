/**
 * The adapter against the contract of a model. Each scenario is an exchange
 * with the chat completions API of OpenRouter written from its documented
 * shapes: simulated, not recorded from the service. The request of each is
 * checked too.
 */
import { describe, expect, test } from "bun:test";
import { type ModelScenario, modelContract } from "@afora/ai/testing";
import {
	call,
	chunk,
	completion,
	end,
	MODEL,
	sseOf,
	streamed,
} from "./chat-fake";
import { modelOver } from "./openrouter-fake";

/** One answer of the API: what it says, and why it stopped. */
interface Said {
	readonly text?: string;
	readonly call?: string;
	readonly refusal?: true;
	readonly stop?: "stop" | "tool_calls" | "length";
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
	models: [MODEL],
	provider: { data_collection: "deny" },
	max_tokens: 1024,
	messages: [QUESTION],
};
const ANSWER = "Paris is the capital of France.";
const COUNTRY = '{"country":"France"}';
const CALL = call("call-1", "capital_of", COUNTRY);
const STRICT = { require_parameters: true, data_collection: "deny" };
const WITH_TOOL = {
	...BODY,
	provider: STRICT,
	tools: [
		{
			type: "function",
			function: {
				name: "capital_of",
				description: "The capital of a country.",
				parameters: {
					type: "object",
					properties: { country: { type: "string" } },
					required: ["country"],
				},
			},
		},
	],
};
const WITH_OUTPUT = {
	...BODY,
	provider: STRICT,
	response_format: {
		type: "json_schema",
		json_schema: {
			name: "output",
			strict: true,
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
const after = (content: string, said = "") => ({
	...WITH_TOOL,
	messages: [
		QUESTION,
		{ role: "assistant", content: said || null, tool_calls: [CALL] },
		{ role: "tool", tool_call_id: "call-1", content },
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
		asks: [
			{
				...BODY,
				messages: [{ role: "system", content: "Answer in French." }, QUESTION],
			},
		],
		says: [{ text: "Bonjour." }],
	},
	refusal: { asks: [BODY], says: [{ refusal: true }] },
	cut: { asks: [BODY], says: [{ text: "Paris is", stop: "length" }] },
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
		asks: [WITH_TOOL, after('"Paris"')],
		says: [{ call: "call-1", stop: "tool_calls" }, { text: ANSWER }],
	},
	toolProblem: {
		asks: [WITH_TOOL, after('{"title":"Forbidden","status":403}')],
		says: [
			{ call: "call-1", stop: "tool_calls" },
			{ text: "I may not look that up." },
		],
	},
	streamedToolRoundTrip: {
		asks: [WITH_TOOL, after('"Paris"', "Let me look. ")],
		says: [
			{ text: "Let me look. ", call: "call-1", stop: "tool_calls" },
			{ text: ANSWER },
		],
	},
	turnsReached: {
		asks: [WITH_TOOL, { ...WITH_TOOL, messages: expect.any(Array) }],
		says: [
			{ call: "call-1", stop: "tool_calls" },
			{ call: "call-2", stop: "tool_calls" },
		],
	},
};

/** `said` as a completion, or as its chunks when the request asked for them. */
function answerOf(
	{ text, call: id, refusal, stop = "stop", usage = [10, 5], hang }: Said,
	stream: boolean,
	signal: AbortSignal | undefined,
): Response | Promise<Response> {
	const used = { prompt_tokens: usage[0], completion_tokens: usage[1] };
	const refused = refusal ? { refusal: "I will not." } : {};
	if (!stream) {
		if (hang) {
			return new Promise((_, reject) =>
				signal?.addEventListener("abort", () => reject(signal.reason)),
			);
		}
		return completion(
			{
				content: text ?? null,
				...refused,
				...(id ? { tool_calls: [call(id, "capital_of", COUNTRY)] } : {}),
			},
			stop,
			used,
		);
	}
	const chunks = [
		chunk({ role: "assistant", content: "" }),
		...(text
			? [
					chunk({ content: text.slice(0, 4) }),
					chunk({ content: text.slice(4) }),
				]
			: []),
		...(refusal ? [chunk(refused)] : []),
		...(id
			? [
					chunk({
						tool_calls: [{ index: 0, ...call(id, "capital_of", "") }],
					}),
					chunk({
						tool_calls: [{ index: 0, function: { arguments: COUNTRY } }],
					}),
				]
			: []),
	];
	if (!hang) {
		return streamed(sseOf([...chunks, ...end(stop, used)]));
	}
	return new Response(
		new ReadableStream({
			start(controller) {
				controller.enqueue(new TextEncoder().encode(sseOf(chunks, false)));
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

modelContract({ describe, it: test, expect }, { name: "openrouter", make });
