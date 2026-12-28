/** Tools, thinking and the events of a stream, over simulated exchanges. */
import { describe, expect, test } from "bun:test";
import type { ModelStream, ModelTool } from "@afora/ai";
import { blueprintOf } from "@afora/core";
import {
	block,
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

const ASK = {
	model: "fast",
	messages: [{ role: "user", content: "Capital of France?" }],
} as const;

const failure = (code: string) =>
	expect.objectContaining({ name: "ModelTransportFailed", details: { code } });

function toolOf(name: string, inputSchema: object) {
	const inputs: unknown[] = [];
	const tool: ModelTool = {
		name,
		description: `The tool ${name}.`,
		inputSchema,
		async run(input) {
			inputs.push(structuredClone(input));
			// A tool that writes on its input must not change what is sent back.
			(input as Record<string, unknown>).seen = true;
			return { content: "Paris" };
		},
	};
	return { tool, inputs };
}

const COUNTRY = {
	type: "object",
	properties: { country: { type: "string", maxLength: 60 } },
	required: ["country"],
	additionalProperties: false,
};

async function partsOf(stream: ModelStream): Promise<string[]> {
	const parts: string[] = [];
	for await (const part of stream) {
		parts.push(part.type === "text" ? part.text : `<${part.name}>`);
	}
	return parts;
}

/** The text and the failure of a stream over `body`. */
async function broken(body: string) {
	const { model } = modelOver([streamed(body)]);
	const stream = model.stream(ASK);
	const parts: string[] = [];
	const error = await (async () => {
		for await (const part of stream) {
			if (part.type === "text") parts.push(part.text);
		}
	})().then(
		() => undefined,
		(thrown) => thrown,
	);
	await stream.answer.catch(() => {});
	return { parts, error };
}

describe("tools", () => {
	test("one that can be reduced is strict, another goes as it is (#492)", async () => {
		const open = { type: "object", additionalProperties: { type: "string" } };
		const { model, sent } = modelOver([message([textBlock("a")])]);
		await model.generate({
			...ASK,
			tools: [toolOf("capital", COUNTRY).tool, toolOf("tags", open).tool],
		});
		expect(sent[0]?.body.tools).toEqual([
			{
				name: "capital",
				description: "The tool capital.",
				strict: true,
				input_schema: {
					type: "object",
					properties: {
						country: {
							type: "string",
							description: "Must be at most 60 characters.",
						},
					},
					required: ["country"],
					additionalProperties: false,
				},
			},
			{ name: "tags", description: "The tool tags.", input_schema: open },
		]);
	});

	for (const [id, most] of [
		["claude-haiku-4-5-20251001", 20],
		["claude-opus-5-6", 256],
		["my-model", 256],
	] as const) {
		test(`${id} takes ${most} strict tools, and the rest go without (#492)`, async () => {
			const { model, sent } = modelOver([message([textBlock("a")])], {
				models: { fast: { id } },
			});
			await model.generate({
				...ASK,
				tools: Array.from(
					{ length: most + 2 },
					(_, at) => toolOf(`t${at}`, COUNTRY).tool,
				),
			});
			const tools = sent[0]?.body.tools as { strict?: true }[];
			expect(tools).toHaveLength(most + 2);
			expect(tools.filter((tool) => tool.strict)).toHaveLength(most);
		});
	}

	test("optional parameters are counted over the output and the tools (#492)", async () => {
		const optional = (count: number) => ({
			type: "object",
			properties: Object.fromEntries(
				Array.from({ length: count }, (_, at) => [
					`p${at}`,
					{ type: "string" },
				]),
			),
			additionalProperties: false,
		});
		const output = blueprintOf((ctx) => ({ a: ctx.optionalOf(ctx.string) }));
		const answers = () => [message([textBlock("{}")])];
		const ask = {
			...ASK,
			output,
			tools: [
				toolOf("first", optional(20)).tool,
				toolOf("second", optional(4)).tool,
				toolOf("third", optional(3)).tool,
			],
		};
		const earlier = modelOver(answers());
		await earlier.model.generate(ask);
		expect(
			earlier.sent[0]?.body.tools.map((tool: { strict?: true }) => tool.strict),
		).toEqual([true, undefined, true]);
		const later = modelOver(answers(), {
			models: { fast: { id: "claude-opus-5-6" } },
		});
		await later.model.generate(ask);
		expect(
			later.sent[0]?.body.tools.map((tool: { strict?: true }) => tool.strict),
		).toEqual([true, true, true]);
	});

	const thinking = { type: "thinking", thinking: "", signature: "sig" };
	const redacted = { type: "redacted_thinking", data: "opaque" };
	const asked = [
		thinking,
		redacted,
		textBlock("Looking."),
		toolUse("toolu_1", "capital", { country: "France" }),
	];

	test("a turn with thinking goes back whole with the result (#492)", async () => {
		const { model, sent } = modelOver([
			message(asked, "tool_use"),
			message([textBlock("Paris.")]),
			message([textBlock("Lyon.")]),
		]);
		const { tool, inputs } = toolOf("capital", COUNTRY);
		const answer = await model.generate({ ...ASK, tools: [tool] });
		expect(inputs).toEqual([{ country: "France" }]);
		expect(sent[1]?.body.messages.slice(1)).toEqual([
			{ role: "assistant", content: asked },
			{
				role: "user",
				content: [
					{ type: "tool_result", tool_use_id: "toolu_1", content: "Paris" },
				],
			},
		]);
		// A later turn of the user leaves the thinking of the earlier one out.
		await model.generate({
			model: "fast",
			messages: [
				...ASK.messages,
				...answer.messages,
				{ role: "user", content: "And Lyon?" },
			],
		});
		expect(
			sent[2]?.body.messages[1].content.map(({ type }: never) => type),
		).toEqual(["text", "tool_use"]);
	});

	test("a stream gives the same turn back (#492)", async () => {
		const first = sseOf([
			start(),
			...block(
				0,
				{ type: "thinking", thinking: "", signature: "" },
				{ type: "thinking_delta", thinking: "Let me see." },
				{ type: "signature_delta", signature: "sig" },
			),
			...block(1, { type: "redacted_thinking", data: "opaque" }),
			...textEvents(2, "Look", "ing."),
			...toolEvents(
				3,
				"toolu_1",
				"capital",
				"",
				'{"coun',
				'try": "Fran',
				'ce"}',
			),
			...end("tool_use"),
		]);
		const second = sseOf([start(), ...textEvents(0, "Paris."), ...end()]);
		const { model, sent } = modelOver([streamed(first), streamed(second)]);
		const { tool, inputs } = toolOf("capital", COUNTRY);
		const stream = model.stream({ ...ASK, tools: [tool] });
		expect(await partsOf(stream)).toEqual([
			"Look",
			"ing.",
			"<capital>",
			"Paris.",
		]);
		expect(inputs).toEqual([{ country: "France" }]);
		expect(sent[0]?.body.stream).toBe(true);
		expect(sent[1]?.body.messages[1]).toEqual({
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "Let me see.", signature: "sig" },
				redacted,
				textBlock("Looking."),
				toolUse("toolu_1", "capital", { country: "France" }),
			],
		});
		expect((await stream.answer).usage).toEqual({
			inputTokens: 20,
			outputTokens: 10,
		});
	});
});

describe("the events of a stream", () => {
	const whole = sseOf([
		start({
			input_tokens: 10,
			cache_creation_input_tokens: 2,
			cache_read_input_tokens: 1,
			output_tokens: 1,
		}),
		{ type: "ping" },
		{ type: "something_new" },
		...textEvents(0, "Paris é ", "a capital 🇫🇷."),
		...end(),
	]);

	for (const size of [1, 3, 7, 4096]) {
		test(`in chunks of ${size} bytes, pings and unknown events aside (#492)`, async () => {
			const { model } = modelOver([streamed(whole, size)]);
			const stream = model.stream(ASK);
			expect(await partsOf(stream)).toEqual(["Paris é ", "a capital 🇫🇷."]);
			expect(await stream.answer).toMatchObject({
				text: "Paris é a capital 🇫🇷.",
				usage: { inputTokens: 13, outputTokens: 5 },
			});
		});
	}

	test("with lines ended by \\r\\n (#492)", async () => {
		const { model } = modelOver([streamed(whole.replaceAll("\n", "\r\n"), 5)]);
		expect((await model.stream(ASK).answer).text).toContain("Paris");
	});

	test("an error event in the middle is a failure (#492)", async () => {
		const { parts, error } = await broken(
			sseOf([
				start(),
				...textEvents(0, "Par"),
				{ type: "error", error: { type: "overloaded_error" } } as never,
			]),
		);
		expect(parts).toEqual(["Par"]);
		expect(error).toEqual(failure("overloaded_error"));
	});

	test("a stream without message_stop is a failure, not an answer (#492)", async () => {
		const events = [start(), ...textEvents(0, "Paris."), ...end()];
		for (const body of [
			sseOf(events.slice(0, -1)),
			sseOf(events).slice(0, -3),
			"",
		]) {
			expect((await broken(body)).error).toEqual(failure("stream_cut"));
		}
	});

	test("a message_stop without a stop reason is a failure (#492)", async () => {
		const { error } = await broken(sseOf([start(), { type: "message_stop" }]));
		expect(error).toEqual(failure("invalid_reply"));
	});

	for (const [name, body] of [
		["data that is not JSON", "data: {nope\n\n"],
		[
			"a delta of no block",
			sseOf([
				start(),
				{
					type: "content_block_delta",
					index: 3,
					delta: { type: "text_delta", text: "a" },
				} as never,
			]),
		],
		["a block before the message", sseOf(textEvents(0, "a"))],
	] as const) {
		test(`${name} is a failure (#492)`, async () => {
			expect((await broken(body)).error).toEqual(failure("invalid_reply"));
		});
	}

	test("the input of a tool that does not parse, or is left open, runs nothing (#492)", async () => {
		const open = toolEvents(0, "toolu_1", "capital", '{"coun').slice(0, -1);
		for (const events of [
			toolEvents(0, "toolu_1", "capital", '{"coun'),
			open,
		]) {
			const { model } = modelOver([
				streamed(sseOf([start(), ...events, ...end("tool_use")])),
			]);
			const { tool, inputs } = toolOf("capital", COUNTRY);
			await expect(
				model.stream({ ...ASK, tools: [tool] }).answer,
			).rejects.toEqual(failure("invalid_reply"));
			expect(inputs).toEqual([]);
		}
	});

	test("an input cut by max_tokens is a cut answer (#492)", async () => {
		const { model } = modelOver([
			streamed(
				sseOf([
					start(),
					...toolEvents(0, "toolu_1", "capital", '{"coun'),
					...end("max_tokens"),
				]),
			),
		]);
		await expect(model.stream(ASK).answer).rejects.toMatchObject({
			name: "ModelAnswerCut",
		});
	});

	test("a silence longer than timeoutMs is a failure (#492)", async () => {
		const stalled = new Response(
			new ReadableStream({
				start(controller) {
					controller.enqueue(new TextEncoder().encode(sseOf([start()])));
				},
			}),
		);
		const { model } = modelOver([stalled], { timeoutMs: 20 });
		await expect(model.stream(ASK).answer).rejects.toEqual(failure("timeout"));
	});

	test("an error of HTTP fails the stream as it fails a call (#492)", async () => {
		const { model } = modelOver([
			Response.json(
				{ type: "error", error: { type: "permission_error" } },
				{ status: 403 },
			),
		]);
		await expect(model.stream(ASK).answer).rejects.toMatchObject({
			details: { status: 403, code: "permission_error" },
		});
	});
});
