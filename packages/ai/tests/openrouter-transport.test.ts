/** Retries, errors and keep-alives of `openRouterModel`, over simulated exchanges. */
import { describe, expect, test } from "bun:test";
import {
	apiError,
	chunk,
	completion,
	end,
	errorChunk,
	sseOf,
	streamed,
} from "./chat-fake";
import { modelOver } from "./openrouter-fake";

const ASK = {
	model: "fast",
	messages: [{ role: "user", content: "Capital of France?" }],
} as const;

const failure = (code: string, status?: number) =>
	expect.objectContaining({
		name: "ModelTransportFailed",
		details: status === undefined ? { code } : { status, code },
	});

const said = () => completion({ content: "Paris." });
const NOW = { "retry-after": "0" };

/** The text parts and the failure of a stream over `response`. */
async function broken(response: Response) {
	const { model, sent } = modelOver([response, said()]);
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
	return { parts, error, requests: sent.length };
}

describe("retries", () => {
	for (const status of [429, 502, 503]) {
		test(`a ${status} is asked again, twice at most (#491)`, async () => {
			const again = () => apiError(status, "provider_unavailable", NOW);
			const two = modelOver([again(), again(), said()]);
			expect((await two.model.generate(ASK)).text).toBe("Paris.");
			expect(two.sent).toHaveLength(3);
			const three = modelOver([again(), again(), again(), said()]);
			await expect(three.model.generate(ASK)).rejects.toEqual(
				failure("provider_unavailable", status),
			);
			expect(three.sent).toHaveLength(3);
		});
	}

	for (const [name, status, headers] of [
		["a 401", 401, NOW],
		["a 402, even with retry-after", 402, NOW],
		["a 403", 403, NOW],
		["a 500", 500, NOW],
		["a 429 that says not to", 429, { ...NOW, "x-should-retry": "false" }],
		["a 429 that asks for more than 30 s", 429, { "retry-after": "31" }],
	] as const) {
		test(`${name} is not asked again (#491)`, async () => {
			const { model, sent } = modelOver([
				apiError(status, "some_type", headers),
				said(),
			]);
			await expect(model.generate(ASK)).rejects.toEqual(
				failure("some_type", status),
			);
			expect(sent).toHaveLength(1);
		});
	}

	test("waits what retry-after says (#491)", async () => {
		const { model } = modelOver([
			apiError(503, "provider_unavailable", { "retry-after": "1" }),
			said(),
		]);
		const from = performance.now();
		await model.generate(ASK);
		expect(performance.now() - from).toBeGreaterThan(900);
	});

	test("an abort ends the wait (#491)", async () => {
		const { model, sent } = modelOver([
			apiError(429, "rate_limit_exceeded", { "retry-after": "20" }),
			said(),
		]);
		const controller = new AbortController();
		const call = model.generate({ ...ASK, signal: controller.signal });
		setTimeout(() => controller.abort(), 20);
		await expect(call).rejects.toMatchObject({ name: "ModelAborted" });
		expect(sent).toHaveLength(1);
	});

	test("a stream that did not start is asked again (#491)", async () => {
		const { model, sent } = modelOver([
			apiError(503, "provider_unavailable", NOW),
			streamed(sseOf([chunk({ content: "Paris." }), ...end()])),
		]);
		expect((await model.stream(ASK).answer).text).toBe("Paris.");
		expect(sent).toHaveLength(2);
	});
});

describe("errors under status 200", () => {
	test("an error chunk after text fails the call, and nothing is asked again (#491)", async () => {
		const { parts, error, requests } = await broken(
			streamed(
				sseOf([
					chunk({ content: "Paris" }),
					errorChunk(429, "rate_limit_exceeded"),
				]),
			),
		);
		expect(parts).toEqual(["Paris"]);
		expect(error).toEqual(failure("rate_limit_exceeded", 429));
		expect(requests).toBe(1);
	});

	test("the error chunk may be the first and only one (#491)", async () => {
		const { parts, error, requests } = await broken(
			streamed(sseOf([errorChunk(502, "provider_unavailable")], false)),
		);
		expect(parts).toEqual([]);
		expect(error).toEqual(failure("provider_unavailable", 502));
		expect(requests).toBe(1);
	});

	for (const [name, body, code] of [
		[
			"a finish reason error alone",
			sseOf([chunk({}, "error")]),
			"stream_error",
		],
		[
			"an error on the choice",
			sseOf([
				{
					choices: [
						{ error: { metadata: { error_type: "timeout" } }, delta: {} },
					],
				},
			]),
			"timeout",
		],
	] as const) {
		test(`${name} fails a stream (#491)`, async () => {
			const { error } = await broken(streamed(body));
			expect(error).toEqual(failure(code));
		});
	}

	for (const [name, body, code, status] of [
		[
			"an error alone",
			{
				error: { code: 502, metadata: { error_type: "provider_unavailable" } },
			},
			"provider_unavailable",
			502,
		],
		[
			"an error on the choice, next to partial content",
			{
				model: "vendor/model-small",
				choices: [
					{
						finish_reason: "error",
						message: { content: "Par" },
						error: { code: 500, message: "quoted" },
					},
				],
			},
			"provider_error",
			500,
		],
	] as const) {
		test(`without a stream, ${name} fails the call and is not asked again (#491)`, async () => {
			const { model, sent } = modelOver([Response.json(body), said()]);
			await expect(model.generate(ASK)).rejects.toEqual(failure(code, status));
			expect(sent).toHaveLength(1);
		});
	}
});

describe("comments", () => {
	test("lines that start with `:` are skipped wherever they are (#491)", async () => {
		const body = sseOf([chunk({ content: "Paris." }), ...end()]).replaceAll(
			"\n\n",
			"\n\n: OPENROUTER PROCESSING\n\n",
		);
		const { model } = modelOver([streamed(`: first\r\n\r\n${body}`, 5)]);
		expect((await model.stream(ASK).answer).text).toBe("Paris.");
	});
});

test("a given fetch is called without a this (#491)", async () => {
	const thises: unknown[] = [];
	const { model } = modelOver([], {
		fetch: async function (this: unknown) {
			thises.push(this);
			return said();
		},
	});
	await model.generate(ASK);
	expect(thises).toEqual([undefined]);
});
