import { blueprintOf } from "@afora/core";
import type { ContractRunner } from "@afora/core/testing";
import type { FakeReply } from "./fake";
import type {
	ModelAnswer,
	ModelService,
	ModelStream,
	ModelTool,
	ModelToolResult,
} from "./types";

/** One case of the contract: what a model is prepared to do, and what to ask it. */
export interface ModelScenarioSpec {
	/**
	 * What the provider answers to the request, in the words of `fakeModel`;
	 * an adapter gives the exchange that means the same. None when no request
	 * may be made.
	 */
	readonly reply?: FakeReply;
	/** The answers to the requests that follow the first, in order. */
	readonly next?: readonly FakeReply[];
	/**
	 * The `system` of the call. The model is prepared to give `reply` only to
	 * a request that reaches the provider with it, and anything else
	 * otherwise.
	 */
	readonly system?: string;
}

const ANSWER = "Paris is the capital of France.";

const CITY = { city: "Paris", population: 2 };
const INVALID = { city: "Paris", population: "two million" };
const City = blueprintOf((ctx) => ({
	city: ctx.string,
	population: ctx.number,
}));

const CAPITAL_CALL = {
	id: "call-1",
	name: "capital_of",
	input: { country: "France" },
};
const ASKS_CAPITAL = { toolCalls: [CAPITAL_CALL] };

const SCENARIOS = {
	text: { reply: { text: ANSWER } },
	system: { reply: { text: "Bonjour." }, system: "Answer in French." },
	refusal: { reply: { refusal: true } },
	cut: { reply: { cut: true, text: "Paris is" } },
	stream: { reply: { text: ANSWER } },
	abort: { reply: { hang: true } },
	breakOut: { reply: { hang: true, text: "Paris is the capital" } },
	unknownAlias: {},
	usage: {
		reply: { text: ANSWER, usage: { inputTokens: 12, outputTokens: 7 } },
	},
	outputValid: { reply: { output: CITY } },
	outputRetried: {
		reply: {
			output: INVALID,
			usage: { inputTokens: 12, outputTokens: 7 },
		},
		next: [{ output: CITY, usage: { inputTokens: 30, outputTokens: 8 } }],
	},
	outputInvalid: { reply: { output: INVALID }, next: [{ output: INVALID }] },
	toolRoundTrip: { reply: ASKS_CAPITAL, next: [{ text: ANSWER }] },
	toolProblem: {
		reply: ASKS_CAPITAL,
		next: [{ text: "I may not look that up." }],
	},
	streamedToolRoundTrip: {
		reply: { ...ASKS_CAPITAL, text: "Let me look. " },
		next: [{ text: ANSWER }],
	},
	turnsReached: {
		reply: ASKS_CAPITAL,
		next: [{ toolCalls: [{ ...CAPITAL_CALL, id: "call-2" }] }],
	},
} as const satisfies Record<string, ModelScenarioSpec>;

/** The name of a scenario of {@link MODEL_SCENARIOS}. */
export type ModelScenario = keyof typeof SCENARIOS;

/**
 * The scenarios of {@link modelContract}, by name. `make(name)` gives a model
 * with the alias `fast`, prepared to answer its requests as `reply`, then
 * `next`, say: one request unless there is a `next`.
 *
 * - `text`: that text.
 * - `system`: that text, only when the request has the `system`.
 * - `refusal`: a refusal of the provider.
 * - `cut`: an answer cut at its limit of tokens.
 * - `stream`: that text, streamed.
 * - `abort`: no answer until the request is aborted.
 * - `breakOut`: the start of a streamed text, then nothing until the request
 *   is aborted.
 * - `unknownAlias`: nothing, since no request may be made.
 * - `usage`: that text, with that usage.
 * - `outputValid`: the JSON of a value that passes the output.
 * - `outputRetried`: the JSON of a value that does not, then of one that does.
 * - `outputInvalid`: the JSON of a value that does not, twice.
 * - `toolRoundTrip`: a call of the tool `capital_of` with
 *   `{ country: "France" }` and the id `call-1`, then that text.
 * - `toolProblem`: the same call, then that text.
 * - `streamedToolRoundTrip`: the streamed text `Let me look. ` with the same
 *   call, then the streamed text.
 * - `turnsReached`: the same call, then the same with the id `call-2`.
 *
 * @experimental
 */
export const MODEL_SCENARIOS: Readonly<
	Record<ModelScenario, ModelScenarioSpec>
> = SCENARIOS;

/** What {@link modelContract} takes besides the runner. */
export interface ModelContractSettings {
	/** Names the suite: `model contract (<name>)`. */
	readonly name?: string;
	/** A model with the alias `fast`, prepared for the scenario. */
	readonly make: (
		scenario: ModelScenario,
	) => ModelService | Promise<ModelService>;
}

const WAIT_MS = 1000;

/** A failure of the kit, with a message that says what to do. */
class ModelContractFailure extends Error {
	override readonly name = "ModelContractFailure";
}

/** The name of what `work` rejects with; fails when it resolves or does not settle. */
async function rejectionOf(work: PromiseLike<unknown>): Promise<string> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<string>((resolve) => {
		timer = setTimeout(resolve, WAIT_MS, "pending");
	});
	const settled = Promise.resolve(work).then(
		() => "resolved",
		(error: unknown) => `rejected ${(error as Error)?.name}`,
	);
	const outcome = await Promise.race([settled, late]);
	clearTimeout(timer);
	if (!outcome.startsWith("rejected ")) {
		throw new ModelContractFailure(
			outcome === "pending"
				? `The call did not end in ${WAIT_MS} ms.`
				: "The call did not fail.",
		);
	}
	return outcome.slice("rejected ".length);
}

/** The tool of the tool scenarios, which gives `result` and records what it got. */
function capitalOf(result: ModelToolResult) {
	const inputs: unknown[] = [];
	const tool: ModelTool = {
		name: CAPITAL_CALL.name,
		description: "The capital of a country.",
		inputSchema: {
			type: "object",
			properties: { country: { type: "string" } },
			required: ["country"],
		},
		async run(input) {
			inputs.push(input);
			return result;
		},
	};
	return { tool, inputs };
}

async function textOf(stream: ModelStream): Promise<string> {
	let text = "";
	for await (const part of stream) {
		text += part.type === "text" ? part.text : `<${part.name}>`;
	}
	return text;
}

const ASK = {
	model: "fast",
	messages: [{ role: "user", content: "What is the capital of France?" }],
} as const;

/**
 * The contract test kit of a model: what `fakeModel` and every adapter do the
 * same, for each scenario of {@link MODEL_SCENARIOS}.
 *
 * @example
 * ```ts
 * import { describe, expect, test } from "bun:test";
 * import { fakeModel, MODEL_SCENARIOS, modelContract } from "@afora/ai/testing";
 *
 * modelContract(
 * 	{ describe, it: test, expect },
 * 	{
 * 		make: (scenario) => {
 * 			const { reply, next = [], system } = MODEL_SCENARIOS[scenario];
 * 			if (reply === undefined) return fakeModel([]);
 * 			if (system === undefined) return fakeModel([reply, ...next]);
 * 			return fakeModel((request) =>
 * 				request.system !== system ? { text: "no system" } : reply,
 * 			);
 * 		},
 * 	},
 * );
 * ```
 *
 * @experimental
 */
export function modelContract(
	runner: ContractRunner,
	{ name, make }: ModelContractSettings,
): void {
	const { expect } = runner;
	const answered = (answer: ModelAnswer<string>, text: string) => {
		expect([answer.output, answer.text]).toEqual([text, text]);
		expect(answer.turns).toBe(1);
		expect(answer.messages).toEqual([{ role: "assistant", content: text }]);
		expect(typeof answer.model).toBe("string");
	};
	/** A call and a stream of the scenario both fail with `failure`. */
	const bothFail = async (scenario: ModelScenario, failure: string) => {
		const model = await make(scenario);
		expect(await rejectionOf(model.generate(ASK))).toBe(failure);
		const stream = (await make(scenario)).stream(ASK);
		expect(await rejectionOf(textOf(stream))).toBe(failure);
		expect(await rejectionOf(stream.answer)).toBe(failure);
	};

	/** A tool scenario: the call runs once, and `result` goes back as its result. */
	const toolTurn = async (
		scenario: "toolRoundTrip" | "toolProblem",
		result: ModelToolResult,
	) => {
		const { tool, inputs } = capitalOf(result);
		const model = await make(scenario);
		const answer = await model.generate({ ...ASK, tools: [tool] });
		const { text } = SCENARIOS[scenario].next[0];
		expect(inputs).toEqual([CAPITAL_CALL.input]);
		expect([answer.output, answer.turns]).toEqual([text, 2]);
		expect(answer.messages).toEqual([
			{ role: "assistant", content: "", toolCalls: [CAPITAL_CALL] },
			{ role: "tool", toolCallId: CAPITAL_CALL.id, ...result },
			{ role: "assistant", content: text },
		]);
	};

	const cases: Record<ModelScenario, [string, () => Promise<void>]> = {
		text: [
			"a text answer is one turn with one message",
			async () => {
				const model = await make("text");
				answered(await model.generate(ASK), SCENARIOS.text.reply.text);
			},
		],
		system: [
			"the system reaches the model",
			async () => {
				const { system, reply } = SCENARIOS.system;
				const model = await make("system");
				const answer = await model.generate({ ...ASK, system });
				expect(answer.text).toBe(reply.text);
			},
		],
		refusal: [
			"a refusal is ModelRefused",
			() => bothFail("refusal", "ModelRefused"),
		],
		cut: [
			"a cut answer is ModelAnswerCut",
			() => bothFail("cut", "ModelAnswerCut"),
		],
		stream: [
			"the parts of a stream are the text of its answer",
			async () => {
				const stream = (await make("stream")).stream(ASK);
				const text = await textOf(stream);
				expect(text).toBe(SCENARIOS.stream.reply.text);
				answered(await stream.answer, text);
			},
		],
		abort: [
			"an abort ends a call and a stream with ModelAborted",
			async () => {
				const started = [
					async (signal: AbortSignal) =>
						(await make("abort")).generate({ ...ASK, signal }),
					async (signal: AbortSignal) =>
						(await make("abort")).stream({ ...ASK, signal }).answer,
				];
				for (const start of started) {
					expect(await rejectionOf(start(AbortSignal.abort()))).toBe(
						"ModelAborted",
					);
					const controller = new AbortController();
					const call = rejectionOf(start(controller.signal));
					setTimeout(() => controller.abort(), 10);
					expect(await call).toBe("ModelAborted");
				}
			},
		],
		breakOut: [
			"leaving a stream early aborts the request",
			async () => {
				const stream = (await make("breakOut")).stream(ASK);
				for await (const _ of stream) break;
				expect(await rejectionOf(stream.answer)).toBe("ModelAborted");
			},
		],
		unknownAlias: [
			"an alias that is not declared is UnknownModel",
			async () => {
				const model = await make("unknownAlias");
				const options = { ...ASK, model: "no-such-model" };
				expect(await rejectionOf(model.generate(options))).toBe("UnknownModel");
				expect(await rejectionOf(model.stream(options).answer)).toBe(
					"UnknownModel",
				);
			},
		],
		usage: [
			"the usage is that of the provider",
			async () => {
				const { usage } = SCENARIOS.usage.reply;
				const answer = await (await make("usage")).generate(ASK);
				expect(answer.usage.inputTokens).toBe(usage.inputTokens);
				expect(answer.usage.outputTokens).toBe(usage.outputTokens);
			},
		],
		outputValid: [
			"a value that passes the output is returned",
			async () => {
				const model = await make("outputValid");
				const answer = await model.generate({ ...ASK, output: City });
				expect(answer.output).toEqual(CITY);
				expect(answer.turns).toBe(1);
			},
		],
		outputRetried: [
			"an invalid output is asked again, and the usage is the sum",
			async () => {
				const model = await make("outputRetried");
				const answer = await model.generate({ ...ASK, output: City });
				expect(answer.output).toEqual(CITY);
				expect(answer.turns).toBe(2);
				expect(answer.messages).toEqual([
					{ role: "assistant", content: answer.text },
				]);
				expect(answer.usage.inputTokens).toBe(42);
				expect(answer.usage.outputTokens).toBe(15);
			},
		],
		outputInvalid: [
			"an output invalid to the end is ModelOutputInvalid",
			async () => {
				const model = await make("outputInvalid");
				const call = model.generate({ ...ASK, output: City });
				expect(await rejectionOf(call)).toBe("ModelOutputInvalid");
			},
		],
		toolRoundTrip: [
			"a tool is run and its result goes back",
			() => toolTurn("toolRoundTrip", { content: '"Paris"' }),
		],
		toolProblem: [
			"a problem of a tool is an error result, and the model answers",
			() =>
				toolTurn("toolProblem", {
					content: '{"title":"Forbidden","status":403}',
					isError: true,
				}),
		],
		streamedToolRoundTrip: [
			"a stream gives the text of every turn and the tool that starts",
			async () => {
				const { tool, inputs } = capitalOf({ content: '"Paris"' });
				const model = await make("streamedToolRoundTrip");
				const stream = model.stream({ ...ASK, tools: [tool] });
				const { reply, next } = SCENARIOS.streamedToolRoundTrip;
				expect(await textOf(stream)).toBe(
					`${reply.text}<${tool.name}>${next[0].text}`,
				);
				const answer = await stream.answer;
				expect([answer.text, answer.turns]).toEqual([next[0].text, 2]);
				expect(inputs).toEqual([CAPITAL_CALL.input]);
			},
		],
		turnsReached: [
			"past its turns a loop is ModelTurnsReached, and the last tools do not run",
			async () => {
				const { tool, inputs } = capitalOf({ content: '"Paris"' });
				const model = await make("turnsReached");
				const options = { ...ASK, tools: [tool], limits: { turns: 2 } };
				expect(await rejectionOf(model.generate(options))).toBe(
					"ModelTurnsReached",
				);
				expect(inputs.length).toBe(1);
			},
		],
	};

	runner.describe(`model contract${name ? ` (${name})` : ""}`, () => {
		for (const [scenario, [title, run]] of Object.entries(cases)) {
			runner.it(`${scenario}: ${title} (#370)`, run);
		}
	});
}
