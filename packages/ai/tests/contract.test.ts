/** `modelContract` passes `fakeModel`, and fails a service that is wrong. */
import { describe, expect, test } from "bun:test";
import type { ModelService, ModelStream } from "@afora/ai";
import {
	fakeModel,
	MODEL_SCENARIOS,
	type ModelScenario,
	modelContract,
} from "@afora/ai/testing";

/** The fake model prepared for a scenario, as an adapter prepares its exchange. */
const prepared = (scenario: ModelScenario): ModelService => {
	const { reply, next = [], system } = MODEL_SCENARIOS[scenario];
	if (reply === undefined) return fakeModel([]);
	if (system === undefined) return fakeModel([reply, ...next]);
	return fakeModel((request) =>
		request.system !== system ? { text: "no system" } : reply,
	);
};

modelContract({ describe, it: test, expect }, { make: prepared });

/** Runs the kit on `make` with a runner of its own, and gives the tests that failed. */
async function failuresOf(
	make: (scenario: ModelScenario) => ModelService,
): Promise<string[]> {
	const tests: [string, () => unknown][] = [];
	modelContract(
		{
			describe: (_name: string, run: () => void) => run(),
			it: (name: string, run: () => unknown) => void tests.push([name, run]),
			expect,
		},
		{ make },
	);
	const failed: string[] = [];
	for (const [name, run] of tests) {
		try {
			await run();
		} catch {
			failed.push(name.split(":")[0] as string);
		}
	}
	return failed;
}

/** The prepared model of a scenario, with what `change` gives in place. */
const broken =
	(change: (model: ModelService) => Partial<ModelService>) =>
	(scenario: ModelScenario): ModelService => {
		const model = prepared(scenario);
		return {
			provider: model.provider,
			models: model.models,
			generate: model.generate.bind(model),
			stream: model.stream.bind(model),
			...change(model),
		};
	};

describe("what modelContract fails", () => {
	test("a right service fails nothing (#370)", async () => {
		expect(await failuresOf(broken(() => ({})))).toEqual([]);
	});

	test("one that takes any alias (#370)", async () => {
		const lenient = broken((model) => ({
			generate: (options) =>
				model.generate({ ...options, model: "fast" }) as never,
			stream: (options) => model.stream({ ...options, model: "fast" }),
		}));
		expect(await failuresOf(lenient)).toEqual(["unknownAlias"]);
	});

	test("one that does not hear the signal (#370)", async () => {
		const deaf = broken((model) => ({
			generate: ({ signal, ...options }) => model.generate(options) as never,
			stream: ({ signal, ...options }) => model.stream(options),
		}));
		expect(await failuresOf(deaf)).toEqual(["abort"]);
	});

	test("one that reads on after the loop was left (#370)", async () => {
		const wasteful = broken((model) => ({
			stream(options): ModelStream {
				const stream = model.stream(options);
				const parts = stream[Symbol.asyncIterator]();
				return {
					answer: stream.answer,
					[Symbol.asyncIterator]: () => ({ next: () => parts.next() }),
				};
			},
		}));
		expect(await failuresOf(wasteful)).toEqual(["breakOut"]);
	});

	test("one that loses the system, the usage and the refusal (#370)", async () => {
		const lossy = broken((model) => ({
			async generate({ system, ...options }) {
				try {
					const answer = await model.generate(options);
					return {
						...answer,
						usage: { inputTokens: 0, outputTokens: 0 },
					} as never;
				} catch (error) {
					if ((error as Error).name !== "ModelRefused") throw error;
					return { output: "", text: "" } as never;
				}
			},
		}));
		expect(await failuresOf(lossy)).toEqual([
			"system",
			"refusal",
			"usage",
			"outputRetried",
		]);
	});

	test("one that returns what the model said without checking it (#370)", async () => {
		const trusting = broken((model) => ({
			async generate({ output, ...options }) {
				const answer = await model.generate(options);
				return (
					output === undefined
						? answer
						: { ...answer, output: JSON.parse(answer.text) }
				) as never;
			},
		}));
		expect(await failuresOf(trusting)).toEqual([
			"outputRetried",
			"outputInvalid",
		]);
	});
});
