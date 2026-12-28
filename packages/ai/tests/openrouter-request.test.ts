/** What `openRouterModel` sends and reads, over simulated exchanges. */
import { describe, expect, test } from "bun:test";
import type { ModelTool } from "@afora/ai";
import { blueprintOf } from "@afora/core";
import { openRouterModel } from "../src/openrouter/model";
import {
	chunk,
	completion,
	end,
	KEY,
	MODEL,
	sseOf,
	streamed,
} from "./chat-fake";
import { modelOver } from "./openrouter-fake";

const ASK = {
	model: "fast",
	messages: [{ role: "user", content: "Capital of France?" }],
} as const;

const tool: ModelTool = {
	name: "capital_of",
	description: "The capital of a country.",
	inputSchema: { type: "object", properties: {} },
	run: async () => ({ content: "Paris" }),
};

const said = () => completion({ content: "Paris." });

describe("where the data goes", () => {
	test("providers that keep data are denied unless it is said (#491)", async () => {
		const { model, sent } = modelOver([said()]);
		await model.generate(ASK);
		expect(sent[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions");
		expect(sent[0]?.body).toEqual({
			models: [MODEL],
			provider: { data_collection: "deny" },
			max_tokens: 1024,
			messages: ASK.messages,
		});
	});

	test("dataCollection, zdr, only and ignore reach the request, without and with a stream (#491)", async () => {
		const { model, sent } = modelOver(
			[said(), streamed(sseOf([chunk({ content: "a" }), ...end()]))],
			{
				dataCollection: "allow",
				zdr: true,
				only: ["one"],
				ignore: ["two"],
			},
		);
		await model.generate(ASK);
		await model.stream(ASK).answer;
		for (const { body } of sent) {
			expect(body.provider).toEqual({
				data_collection: "allow",
				zdr: true,
				only: ["one"],
				ignore: ["two"],
			});
		}
	});

	test("an output or a tool requires the parameters of the providers (#491)", async () => {
		const { model, sent } = modelOver([
			completion({ content: '{"a":1}' }),
			said(),
			said(),
		]);
		await model.generate({
			...ASK,
			output: blueprintOf((ctx) => ({ a: ctx.number })),
		});
		await model.generate({ ...ASK, tools: [tool] });
		await model.generate(ASK);
		expect(sent.map(({ body }) => body.provider.require_parameters)).toEqual([
			true,
			true,
			undefined,
		]);
		expect(JSON.stringify(sent[0]?.body)).not.toContain('"usage"');
	});
});

describe("fallbacks", () => {
	const models = {
		fast: { id: MODEL, fallback: ["vendor/other", "third/model"] },
	};

	test("go in `models`, and the one that answered is reported with its cost, also in the span (#491)", async () => {
		const ended: unknown[] = [];
		const { model, sent } = modelOver(
			[
				completion(
					{ content: "Paris." },
					"stop",
					{ prompt_tokens: 3, completion_tokens: 2, cost: 0.5 },
					"vendor/other",
				),
			],
			{
				models,
				scope: {
					principal: null,
					context: {},
					startSpan: () => ({
						end: (attributes) => void ended.push(attributes),
						fail: () => {},
					}),
				},
			},
		);
		const answer = await model.generate(ASK);
		expect(sent[0]?.body.models).toEqual([
			MODEL,
			"vendor/other",
			"third/model",
		]);
		expect(sent[0]?.body.model).toBeUndefined();
		expect(answer.model).toBe("vendor/other");
		expect(answer.usage.cost).toBe(0.5);
		expect(ended[0]).toMatchObject({
			"afora.model.id": "vendor/other",
			"afora.model.cost": 0.5,
		});
	});

	test("maxTokens of an alias only lowers what a call asks for (#491)", async () => {
		const { model, sent } = modelOver([said(), said()], {
			models: { fast: { id: MODEL, maxTokens: 100 } },
		});
		await model.generate(ASK);
		await model.generate({ ...ASK, limits: { maxTokens: 50 } });
		expect(sent.map(({ body }) => body.max_tokens)).toEqual([100, 50]);
	});
});

describe("the declaration", () => {
	const models = { fast: { id: MODEL } };

	for (const [name, options] of [
		["zrd", { models, zrd: true }],
		["provider", { models, provider: { data_collection: "deny" } }],
		["provider", { models: { fast: { id: "a", provider: {} } } }],
		["fallbacks", { models: { fast: { id: "a", fallbacks: ["b"] } } }],
	] as const) {
		test(`the unknown option \`${name}\` is refused by its name (#491)`, () => {
			expect(() =>
				openRouterModel({ apiKey: KEY, ...options } as never),
			).toThrow(
				expect.objectContaining({
					name: "InvalidModelDeclaration",
					message: expect.stringContaining(`\`${name}\``),
				}),
			);
		});
	}

	for (const [name, options] of [
		["a model without an id", { models: { fast: {} } }],
		["an unknown key of a model", { models: { fast: { id: "a", x: 1 } } }],
		[
			"a fallback that is no list",
			{ models: { fast: { id: "a", fallback: "b" } } },
		],
		["an empty fallback id", { models: { fast: { id: "a", fallback: [""] } } }],
		["a maxTokens of 0", { models: { fast: { id: "a", maxTokens: 0 } } }],
		["an unknown dataCollection", { models, dataCollection: "Deny" }],
		["a zdr that is no boolean", { models, zdr: "true" }],
		["an only that is no list", { models, only: "one" }],
		["an ignore with what is no name", { models, ignore: [1] }],
		["a timeout of 0", { models, timeoutMs: 0 }],
		["an http address elsewhere", { models, url: "http://host.example/api" }],
		["a key with a space", { models, apiKey: "sk or" }],
	] as const) {
		test(`${name} is refused (#491)`, () => {
			expect(() =>
				openRouterModel({ apiKey: KEY, ...options } as never),
			).toThrow(expect.objectContaining({ name: "InvalidModelDeclaration" }));
		});
	}

	test("without apiKey the key is OPENROUTER_API_KEY (#491)", async () => {
		const given = process.env.OPENROUTER_API_KEY;
		process.env.OPENROUTER_API_KEY = "sk-or-from-env";
		try {
			const { model, sent } = modelOver([said()], { apiKey: undefined });
			await model.generate(ASK);
			expect(sent[0]?.headers.authorization).toBe("Bearer sk-or-from-env");
		} finally {
			if (given === undefined) delete process.env.OPENROUTER_API_KEY;
			else process.env.OPENROUTER_API_KEY = given;
		}
	});
});
