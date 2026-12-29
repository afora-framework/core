/** One request to the Messages API and its reply, over simulated exchanges. */
import { describe, expect, spyOn, test } from "bun:test";
import { blueprintOf } from "@afora/core";
import {
	type AnthropicModelOptions,
	anthropicModel,
} from "../src/anthropic/model";
import { apiError, KEY, message, modelOver, textBlock } from "./anthropic-fake";

const ASK = {
	model: "fast",
	messages: [{ role: "user", content: "Capital of France?" }],
} as const;

const failure = (details: object) =>
	expect.objectContaining({ name: "ModelTransportFailed", details });

describe("the request", () => {
	test("calls a `fetch` of its own without a `this` (#492)", async () => {
		const receivers: unknown[] = [];
		const { model } = modelOver([], {
			fetch: async function (this: unknown) {
				receivers.push(this);
				return message([textBlock("Paris.")]);
			},
		});
		await model.generate(ASK);
		expect(receivers).toEqual([undefined]);
	});

	test("waits 300 s by default, within the cap of the runtime (#492)", async () => {
		const timers = spyOn(globalThis, "setTimeout");
		try {
			const { model } = modelOver([message([textBlock("Paris.")])]);
			await model.generate(ASK);
			const waits = timers.mock.calls.map(([, ms]) => ms ?? 0);
			expect(Math.max(...waits)).toBe(300_000);
		} finally {
			timers.mockRestore();
		}
	});

	test("its address, headers and body (#492)", async () => {
		const { model, sent } = modelOver([message([textBlock("Paris.")])]);
		await model.generate({ ...ASK, system: "Be short." });
		expect(sent).toHaveLength(1);
		expect(sent[0]).toMatchObject({
			url: "https://api.anthropic.com/v1/messages",
			redirect: "manual",
			headers: {
				"x-api-key": KEY,
				"anthropic-version": "2023-06-01",
				"content-type": "application/json",
			},
		});
		expect(sent[0]?.body).toEqual({
			model: "claude-haiku-4-5-20251001",
			max_tokens: 1024,
			system: "Be short.",
			messages: [{ role: "user", content: "Capital of France?" }],
		});
	});

	test("consecutive tool results are one user message (#492)", async () => {
		const { model, sent } = modelOver([message([textBlock("Done.")])]);
		await model.generate({
			model: "fast",
			messages: [
				{ role: "user", content: "Both." },
				{
					role: "assistant",
					content: "Looking.",
					toolCalls: [
						{ id: "a", name: "one", input: { n: 1 } },
						{ id: "b", name: "two", input: {} },
					],
				},
				{ role: "tool", toolCallId: "a", content: "1" },
				{ role: "tool", toolCallId: "b", content: "no", isError: true },
				{ role: "assistant", content: "" },
				{ role: "user", content: "Thanks." },
			],
		});
		expect(sent[0]?.body.messages).toEqual([
			{ role: "user", content: "Both." },
			{
				role: "assistant",
				content: [
					textBlock("Looking."),
					{ type: "tool_use", id: "a", name: "one", input: { n: 1 } },
					{ type: "tool_use", id: "b", name: "two", input: {} },
				],
			},
			{
				role: "user",
				content: [
					{ type: "tool_result", tool_use_id: "a", content: "1" },
					{
						type: "tool_result",
						tool_use_id: "b",
						content: "no",
						is_error: true,
					},
				],
			},
			{ role: "assistant", content: "(empty)" },
			{ role: "user", content: "Thanks." },
		]);
	});

	test("an output goes as output_config.format, reduced (#492)", async () => {
		const { model, sent } = modelOver([
			message([textBlock('{"age":3}')]),
			message([textBlock('{"age":3}')]),
		]);
		const output = blueprintOf((ctx) => ({ age: ctx.integer }));
		const answer = await model.generate({ ...ASK, output });
		expect(answer.output).toEqual({ age: 3 });
		expect(sent[0]?.body.output_config).toEqual({
			format: {
				type: "json_schema",
				schema: {
					type: "object",
					properties: { age: { type: "integer" } },
					required: ["age"],
					additionalProperties: false,
				},
			},
		});
	});

	test("a limit leaves the request and fails the blueprint (#492)", async () => {
		const { model, sent } = modelOver([message([textBlock('{"name":""}')])]);
		const output = blueprintOf((ctx) => ({ name: ctx.text }));
		await expect(
			model.generate({ ...ASK, output, limits: { retries: 0 } }),
		).rejects.toMatchObject({ name: "ModelOutputInvalid" });
		const { name } =
			sent[0]?.body.output_config?.format.schema.properties ?? {};
		expect(name.minLength).toBeUndefined();
		expect(name.description).toContain("at least 1 characters");
	});

	test("an output past the limits of an earlier model makes no call (#492)", async () => {
		const properties = Object.fromEntries(
			Array.from({ length: 25 }, (_, at) => [`f${at}`, at]),
		);
		const output = blueprintOf((ctx) =>
			Object.fromEntries(
				Object.keys(properties).map((key) => [key, ctx.optionalOf(ctx.string)]),
			),
		);
		const { model, sent } = modelOver([]);
		await expect(model.generate({ ...ASK, output })).rejects.toMatchObject({
			name: "InvalidModelSchema",
			message: expect.stringContaining('"f24"'),
		});
		expect(sent).toHaveLength(0);
		const later = modelOver([message([textBlock("{}")])], {
			models: { fast: { id: "claude-opus-5-6" } },
		});
		await later.model.generate({ ...ASK, output });
		expect(later.sent).toHaveLength(1);
	});

	test("the max_tokens of an alias bounds the request (#492)", async () => {
		const { model, sent } = modelOver(
			[message([textBlock("a")]), message([textBlock("b")])],
			{ models: { fast: { id: "claude-opus-5-6", maxTokens: 500 } } },
		);
		await model.generate(ASK);
		await model.generate({ ...ASK, limits: { maxTokens: 200 } });
		expect(sent.map(({ body }) => body.max_tokens)).toEqual([500, 200]);
	});
});

describe("the reply", () => {
	test("its text, id and usage with the cache tokens (#492)", async () => {
		const { model } = modelOver([
			message([textBlock("Pa"), textBlock("ris.")], "stop_sequence", {
				input_tokens: 10,
				cache_creation_input_tokens: 3,
				cache_read_input_tokens: 4,
				output_tokens: 5,
			}),
		]);
		const answer = await model.generate(ASK);
		expect(answer.text).toBe("Paris.");
		expect(answer.model).toBe("claude-haiku-4-5-20251001");
		expect(answer.usage).toEqual({ inputTokens: 17, outputTokens: 5 });
	});

	test("thinking is no part of the text (#492)", async () => {
		const { model } = modelOver([
			message([
				{ type: "thinking", thinking: "hm", signature: "s" },
				textBlock("Paris."),
			]),
		]);
		expect((await model.generate(ASK)).text).toBe("Paris.");
	});

	for (const [reason, name] of [
		["max_tokens", "ModelAnswerCut"],
		["model_context_window_exceeded", "ModelAnswerCut"],
		["refusal", "ModelRefused"],
		["schema_enforcement_failed", "ModelOutputInvalid"],
	] as const) {
		test(`${reason} is ${name}, and is not asked again (#492)`, async () => {
			const { model, sent } = modelOver([
				message([textBlock('{"age":')], reason),
			]);
			const output = blueprintOf((ctx) => ({ age: ctx.integer }));
			await expect(model.generate({ ...ASK, output })).rejects.toMatchObject({
				name,
			});
			expect(sent).toHaveLength(1);
		});
	}

	for (const reason of ["pause_turn", "server_timeout", "something_new"]) {
		test(`the stop reason ${reason} is a transport error (#492)`, async () => {
			const { model } = modelOver([message([textBlock("Half")], reason)]);
			await expect(model.generate(ASK)).rejects.toEqual(
				failure({ code: reason }),
			);
		});
	}

	test("what is not a message is a transport error (#492)", async () => {
		for (const body of ["nope", "[]", "{}"]) {
			const { model } = modelOver([new Response(body)]);
			await expect(model.generate(ASK)).rejects.toEqual(
				failure({ code: "invalid_reply" }),
			);
		}
	});
});

describe("errors of the transport", () => {
	test("status and type of the error only (#492)", async () => {
		const { model, sent } = modelOver([apiError(401, "authentication_error")]);
		const error = await model.generate(ASK).catch((thrown) => thrown);
		expect(error).toEqual(
			failure({ status: 401, code: "authentication_error" }),
		);
		expect(sent).toHaveLength(1);
		expect(Bun.inspect(error)).not.toContain("quotes the request");
	});

	for (const status of [429, 500, 529]) {
		test(`${status} is asked again, at most twice (#492)`, async () => {
			const again = () => apiError(status, "api_error", { "retry-after": "0" });
			const { model, sent } = modelOver([again, again, again]);
			await expect(model.generate(ASK)).rejects.toEqual(
				failure({ status, code: "api_error" }),
			);
			expect(sent).toHaveLength(3);
		});
	}

	test("an answer after a retry is the answer (#492)", async () => {
		const { model, sent } = modelOver([
			apiError(529, "overloaded_error", { "retry-after": "0" }),
			message([textBlock("Paris.")]),
		]);
		expect((await model.generate(ASK)).text).toBe("Paris.");
		expect(sent).toHaveLength(2);
	});

	for (const status of [400, 403, 413, 502, 504]) {
		test(`${status} is not asked again (#492)`, async () => {
			const { model, sent } = modelOver([apiError(status, "some_error")]);
			await expect(model.generate(ASK)).rejects.toEqual(
				failure({ status, code: "some_error" }),
			);
			expect(sent).toHaveLength(1);
		});
	}

	test("x-should-retry false is heeded (#492)", async () => {
		const { model, sent } = modelOver([
			apiError(500, "api_error", { "x-should-retry": "false" }),
		]);
		await expect(model.generate(ASK)).rejects.toMatchObject({
			name: "ModelTransportFailed",
		});
		expect(sent).toHaveLength(1);
	});

	test("the wait of a retry ends with the signal (#492)", async () => {
		const { model, sent } = modelOver([
			apiError(429, "rate_limit_error", { "retry-after": "20" }),
		]);
		const controller = new AbortController();
		setTimeout(() => controller.abort(), 20);
		await expect(
			model.generate({ ...ASK, signal: controller.signal }),
		).rejects.toMatchObject({ name: "ModelAborted" });
		expect(sent).toHaveLength(1);
	});

	test("no answer in timeoutMs is a failure, and aborts the fetch (#492)", async () => {
		const { model, sent } = modelOver([() => new Promise<never>(() => {})], {
			timeoutMs: 20,
		});
		await expect(model.generate(ASK)).rejects.toEqual(
			failure({ code: "timeout" }),
		);
		expect(sent[0]?.signal?.aborted).toBe(true);
	});

	test("a body past the bound is a failure (#492)", async () => {
		const { model } = modelOver([
			new Response(new Uint8Array(11 * 1024 * 1024)),
		]);
		await expect(model.generate(ASK)).rejects.toEqual(
			failure({ code: "response_too_large" }),
		);
	});

	test("a redirect is refused (#492)", async () => {
		const { model, sent } = modelOver([
			new Response(null, {
				status: 307,
				headers: { location: "https://example.com" },
			}),
		]);
		await expect(model.generate(ASK)).rejects.toEqual(
			failure({ status: 307, code: "redirect" }),
		);
		expect(sent).toHaveLength(1);
	});

	test("a connection that fails says nothing of why (#492)", async () => {
		const { model } = modelOver([
			() => {
				throw new TypeError(`could not send ${KEY}`);
			},
		]);
		await expect(model.generate(ASK)).rejects.toEqual(
			failure({ code: "network" }),
		);
	});
});

describe("the declaration", () => {
	const base = { models: { fast: { id: "claude-opus-5-6" } }, apiKey: KEY };
	const refused: [string, Partial<AnthropicModelOptions<"fast">>][] = [
		["an http address", { url: "http://api.anthropic.com" }],
		["an address with a user", { url: "https://a:b@api.anthropic.com" }],
		["an address with a query", { url: "https://api.anthropic.com/?a=1" }],
		["no address", { url: "nowhere" }],
		["an empty key", { apiKey: "" }],
		["a key with a new line", { apiKey: `${KEY}\nx` }],
		["no models", { models: {} as never }],
		["an entry without id", { models: { fast: {} as never } }],
		[
			"a misspelled entry",
			{ models: { fast: { id: "a", maxToken: 1 } as never } },
		],
		["a maxTokens of 0", { models: { fast: { id: "a", maxTokens: 0 } } }],
		["a timeout of 0", { timeoutMs: 0 }],
	];
	for (const [name, options] of refused) {
		test(`${name} is refused, without the key (#492)`, () => {
			let error: unknown;
			try {
				anthropicModel({ ...base, ...options });
			} catch (thrown) {
				error = thrown;
			}
			expect(error).toMatchObject({ name: "InvalidModelDeclaration" });
			expect(Bun.inspect(error)).not.toContain(KEY);
		});
	}

	test("http is taken for loopback, under the path given (#492)", async () => {
		for (const url of [
			"http://localhost:1234/proxy/",
			"http://127.0.0.1:1234/proxy",
			"http://[::1]:1234/proxy",
		]) {
			const { model, sent } = modelOver([message([textBlock("a")])], { url });
			await model.generate(ASK);
			expect(sent[0]?.url).toBe(`${url.replace(/\/$/, "")}/v1/messages`);
		}
	});
});
