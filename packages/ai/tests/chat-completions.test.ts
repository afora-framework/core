/** The base of the chat completions format, over simulated exchanges. */
import { describe, expect, test } from "bun:test";
import { type ModelStream, type ModelTool, modelOf } from "@afora/ai";
import { blueprintOf } from "@afora/core";
import { chatCompletions } from "../src/chat-completions";
import {
	type Answer,
	call,
	chunk,
	completion,
	end,
	fakeFetch,
	KEY,
	MODEL,
	sseOf,
	streamed,
	USAGE,
} from "./chat-fake";

function modelOver(...answers: (Answer | Response)[]) {
	const fake = fakeFetch(...answers);
	const model = modelOf<"fast", { id: string; maxTokens?: number }>({
		name: "base",
		models: { fast: { id: MODEL } },
		backend: chatCompletions({
			source: "base",
			url: "https://host.example/v1/chat/completions",
			key: KEY,
			fetch: fake.fetch,
			timeoutMs: 1000,
			fieldsOf: ({ entry }) => ({ model: entry.id }),
		}),
	});
	return { model, sent: fake.sent };
}

const ASK = {
	model: "fast",
	messages: [{ role: "user", content: "Capital of France?" }],
} as const;

function toolOf() {
	const inputs: unknown[] = [];
	const tool: ModelTool = {
		name: "capital_of",
		description: "The capital of a country.",
		inputSchema: {
			type: "object",
			properties: { country: { type: "string" } },
		},
		async run(input) {
			inputs.push(input);
			return { content: "Paris" };
		},
	};
	return { tool, inputs };
}

const failure = (code: string, status?: number) =>
	expect.objectContaining({
		name: "ModelTransportFailed",
		details: status === undefined ? { code } : { status, code },
	});

async function partsOf(stream: ModelStream): Promise<string[]> {
	const parts: string[] = [];
	for await (const part of stream) {
		parts.push(part.type === "text" ? part.text : `<${part.name}>`);
	}
	return parts;
}

describe("the request and the reply", () => {
	test("a request has the system, the key and the limit of tokens (#491)", async () => {
		const { model, sent } = modelOver(completion({ content: "Paris." }));
		const answer = await model.generate({ ...ASK, system: "Be short." });
		expect(sent[0]?.url).toBe("https://host.example/v1/chat/completions");
		expect(sent[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
		expect(sent[0]?.redirect).toBe("manual");
		expect(sent[0]?.body).toEqual({
			model: MODEL,
			max_tokens: 1024,
			messages: [{ role: "system", content: "Be short." }, ...ASK.messages],
		});
		expect(answer).toMatchObject({
			text: "Paris.",
			model: MODEL,
			usage: { inputTokens: 10, outputTokens: 5, cost: 0.0012 },
		});
	});

	test("an output goes as a strict json_schema, in the dialect of JSON Schema (#491)", async () => {
		const { model, sent } = modelOver(
			completion({ content: '{"v":{"k":"a","n":1}}' }),
		);
		const Output = blueprintOf((ctx) => ({
			v: ctx.variantOf("k", { a: blueprintOf((c) => ({ n: c.number })) }),
		}));
		await model.generate({ ...ASK, output: Output });
		const format = sent[0]?.body.response_format;
		expect(format.type).toBe("json_schema");
		expect(format.json_schema).toMatchObject({ name: "output", strict: true });
		expect(format.json_schema.schema.additionalProperties).toBe(false);
		expect(format.json_schema.schema.properties.v.anyOf).toHaveLength(1);
		expect(JSON.stringify(format)).not.toMatch(/oneOf|discriminator/);
	});

	for (const [name, message, reason, thrown] of [
		["a refusal", { refusal: "No." }, "stop", "ModelRefused"],
		["a filtered answer", { content: "" }, "content_filter", "ModelRefused"],
		["a cut answer", { content: "Par" }, "length", "ModelAnswerCut"],
	] as const) {
		test(`${name} is its own end, without and with a stream (#491)`, async () => {
			const { model } = modelOver(
				completion(message, reason),
				streamed(sseOf([chunk(message), ...end(reason)])),
			);
			await expect(model.generate(ASK)).rejects.toMatchObject({
				name: thrown,
			});
			await expect(model.stream(ASK).answer).rejects.toMatchObject({
				name: thrown,
			});
		});
	}

	test("a finish reason it does not know, and what is not a completion, fail (#491)", async () => {
		const { model } = modelOver(
			completion({ content: "a" }, "new_reason"),
			Response.json({ object: "other" }),
			new Response("not JSON"),
		);
		await expect(model.generate(ASK)).rejects.toEqual(failure("new_reason"));
		await expect(model.generate(ASK)).rejects.toEqual(failure("invalid_reply"));
		await expect(model.generate(ASK)).rejects.toEqual(failure("invalid_reply"));
	});
});

describe("tools", () => {
	test("a call and its result go back with the reasoning of the turn (#491)", async () => {
		const details = [{ type: "reasoning.encrypted", data: "xx", index: 0 }];
		const { model, sent } = modelOver(
			completion(
				{
					tool_calls: [call("c1", "capital_of", '{"country":"France"}')],
					reasoning_details: details,
				},
				"tool_calls",
			),
			completion({ content: "Paris." }),
		);
		const { tool, inputs } = toolOf();
		const answer = await model.generate({ ...ASK, tools: [tool] });
		expect(answer.text).toBe("Paris.");
		expect(inputs).toEqual([{ country: "France" }]);
		expect(sent[0]?.body.tools).toEqual([
			{
				type: "function",
				function: {
					name: "capital_of",
					description: "The capital of a country.",
					parameters: tool.inputSchema,
				},
			},
		]);
		expect(sent[1]?.body.messages.slice(1)).toEqual([
			{
				role: "assistant",
				content: null,
				tool_calls: [call("c1", "capital_of", '{"country":"France"}')],
				reasoning_details: details,
			},
			{ role: "tool", tool_call_id: "c1", content: "Paris" },
		]);
	});

	for (const args of ['{"country":', "[1]", "null"]) {
		test(`the arguments ${args} are an error result, and the tool does not run (#491)`, async () => {
			const { model, sent } = modelOver(
				completion(
					{ tool_calls: [call("c1", "capital_of", args)] },
					"tool_calls",
				),
				completion({ content: "Sorry." }),
			);
			const { tool, inputs } = toolOf();
			const answer = await model.generate({ ...ASK, tools: [tool] });
			expect(answer.text).toBe("Sorry.");
			expect(inputs).toEqual([]);
			expect(answer.messages[1]).toMatchObject({
				role: "tool",
				isError: true,
			});
			expect(sent[1]?.body.messages[2].content).toContain('"status":400');
		});
	}

	test("a streamed call is joined by its index, with its reasoning (#491)", async () => {
		const detail = (more: object) => ({
			reasoning_details: [{ type: "reasoning.text", index: 0, ...more }],
		});
		const piece = (index: number, more: object) => ({
			tool_calls: [{ index, ...more }],
		});
		const { model, sent } = modelOver(
			streamed(
				sseOf([
					chunk({ role: "assistant", content: "Let me look. " }),
					chunk(detail({ text: "Think", signature: null })),
					chunk(detail({ text: "ing.", signature: "sig" })),
					chunk(piece(0, call("c1", "capital_of", ""))),
					chunk(piece(0, { function: { arguments: '{"country":' } })),
					chunk(piece(0, { function: { arguments: '"France"}' } })),
					...end("tool_calls"),
				]),
				7,
			),
			streamed(sseOf([chunk({ content: "Paris." }), ...end()])),
		);
		const { tool, inputs } = toolOf();
		const stream = model.stream({ ...ASK, tools: [tool] });
		expect(await partsOf(stream)).toEqual([
			"Let me look. ",
			"<capital_of>",
			"Paris.",
		]);
		expect(inputs).toEqual([{ country: "France" }]);
		expect((await stream.answer).usage).toEqual({
			inputTokens: 20,
			outputTokens: 10,
			cost: 0.0024,
		});
		expect(sent[0]?.body.stream).toBe(true);
		expect(sent[1]?.body.messages[1].reasoning_details).toEqual([
			{
				type: "reasoning.text",
				index: 0,
				text: "Thinking.",
				signature: "sig",
			},
		]);
	});
});

describe("streams", () => {
	const text = chunk({ content: "Par" });

	for (const [name, body, code] of [
		["without [DONE]", sseOf([text, ...end()], false), "stream_cut"],
		["without a finish reason", sseOf([text]), "stream_cut"],
		["with what is not JSON", "data: {\n\n", "invalid_reply"],
	] as const) {
		test(`a stream ${name} fails (#491)`, async () => {
			const { model } = modelOver(streamed(body));
			await expect(model.stream(ASK).answer).rejects.toEqual(failure(code));
		});
	}

	test("usage may come with the last chunk of the choice (#491)", async () => {
		const { model } = modelOver(
			streamed(sseOf([text, chunk({}, "stop", { usage: USAGE })])),
		);
		const answer = await model.stream(ASK).answer;
		expect(answer.usage.cost).toBe(0.0012);
	});
});
