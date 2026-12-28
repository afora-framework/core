import { describe, expect, test } from "bun:test";
import {
	InvalidModelDeclaration,
	ModelAnswerCut,
	ModelLimitReached,
	type ModelLimits,
	ModelOutputInvalid,
	type ModelTool,
	ModelTurnsReached,
} from "@afora/ai";
import { type FakeReply, fakeModel } from "@afora/ai/testing";
import { blueprintOf } from "@afora/core";
import { statusOf } from "@afora/core/adapters";

const ask = {
	model: "fast",
	messages: [{ role: "user", content: "Go." }],
} as const;

/** A tool and how many times it ran. */
function counted() {
	const ran = { times: 0 };
	const tool: ModelTool = {
		name: "count",
		description: "Counts.",
		inputSchema: { type: "object" },
		run: async () => ({ content: `${++ran.times}` }),
	};
	return { tools: [tool], ran };
}

const asks = (id: number): FakeReply => ({
	toolCalls: [{ id: `c${id}`, name: "count", input: {} }],
});
const forever = () => {
	let id = 0;
	return () => asks(++id);
};
const City = blueprintOf((ctx) => ({ city: ctx.string }));

const failureOf = async (work: Promise<unknown>) => {
	try {
		await work;
	} catch (error) {
		return error as Error & { details: Record<string, unknown> };
	}
	throw new Error("Expected a failure.");
};

describe("limits of a call", () => {
	test.each([
		[undefined, 5],
		[1, 1],
		[3, 3],
		[50, 50],
	])(
		"turns %p bounds the requests of a loop to %p (#370)",
		async (turns, requests) => {
			const { tools, ran } = counted();
			const model = fakeModel(forever());
			const error = await failureOf(
				model.generate({
					...ask,
					tools,
					...(turns === undefined ? {} : { limits: { turns } }),
				}),
			);
			expect(error).toBeInstanceOf(ModelTurnsReached);
			expect(error.details).toEqual({
				turns: requests,
				usage: { inputTokens: 10 * requests, outputTokens: 5 * requests },
			});
			expect(model.requests).toHaveLength(requests);
			// The tools of the last request are not run: nobody would read them.
			expect(ran.times).toBe(requests - 1);
		},
	);

	test("in a loop, a retry is one of its requests (#370)", async () => {
		const { tools } = counted();
		const invalid: FakeReply = { output: {} };
		const model = fakeModel([asks(1), invalid, invalid]);
		const error = await failureOf(
			model.generate({
				...ask,
				tools,
				output: City,
				limits: { turns: 2, retries: 5 },
			}),
		);
		expect(error).toBeInstanceOf(ModelOutputInvalid);
		expect(error.details.usage).toEqual({
			inputTokens: 20,
			outputTokens: 10,
		});
		expect(model.requests).toHaveLength(2);
	});

	test("without tools, only retries bounds the requests (#370)", async () => {
		const invalid: FakeReply = { output: {} };
		const model = fakeModel([invalid, invalid, invalid]);
		const error = await failureOf(
			model.generate({
				...ask,
				output: City,
				limits: { turns: 1, retries: 2 },
			}),
		);
		expect(error).toBeInstanceOf(ModelOutputInvalid);
		expect(model.requests).toHaveLength(3);
	});

	test("maxTokens goes on every request, and a cut answer says what was spent (#370)", async () => {
		const { tools } = counted();
		const model = fakeModel([asks(1), { cut: true }]);
		const error = await failureOf(
			model.generate({ ...ask, tools, limits: { maxTokens: 7 } }),
		);
		expect(error).toBeInstanceOf(ModelAnswerCut);
		expect(error.details).toEqual({
			usage: { inputTokens: 20, outputTokens: 10 },
		});
		expect(model.requests.map(({ maxTokens }) => maxTokens)).toEqual([7, 7]);
	});

	test.each([
		{ turns: 0 },
		{ turns: 51 },
		{ turns: 1.5 },
		{ maxTokens: 0 },
		{ retries: 6 },
		{ maxTurns: 3 },
		5,
		null,
	])("%p is refused before any request (#370)", async (limits) => {
		const model = fakeModel([]);
		const error = await failureOf(
			model.generate({ ...ask, limits: limits as ModelLimits }),
		);
		expect(error).toBeInstanceOf(InvalidModelDeclaration);
		expect(model.requests).toHaveLength(0);
	});

	test("ModelLimitReached is a 429 (#370)", () => {
		const error = new ModelLimitReached({
			source: "model",
			details: { limit: "calls", resetsAt: 1, retryAfter: 1 },
		});
		expect(statusOf(error)).toBe(429);
	});
});
