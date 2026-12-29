/** The key and the texts of a call stay out of errors, logs, spans and dumps. */
import { describe, expect, spyOn, test } from "bun:test";
import { inspect } from "node:util";
import { blueprintOf } from "@afora/core";
import {
	apiError,
	call,
	chunk,
	completion,
	errorChunk,
	KEY,
	sseOf,
	streamed,
} from "./chat-fake";
import { modelOver } from "./openrouter-fake";

const PROMPT = "marked-prompt-7f3a";
const ANSWER = "marked-answer-9c1d";
const SECRETS = [KEY, PROMPT, ANSWER];
const QUOTED = SECRETS.join(" ");

const ASK = {
	model: "fast",
	system: PROMPT,
	messages: [{ role: "user", content: PROMPT }],
} as const;

const quoting = (value: unknown) =>
	SECRETS.filter((secret) =>
		inspect(value, { depth: 20, showHidden: true }).includes(secret),
	);

const failures = {
	"an error of HTTP": () =>
		Response.json(
			{ error: { code: 400, message: QUOTED, metadata: { raw: QUOTED } } },
			{ status: 400 },
		),
	"an error type that quotes": () => apiError(400, `${PROMPT} ${KEY}`),
	"an error inside a success": () =>
		Response.json({ error: { code: 502, message: QUOTED } }),
	"a failed connection": () => {
		throw new Error(QUOTED, { cause: SECRETS });
	},
	"what is not JSON": () => new Response(QUOTED),
	"an unknown finish reason": () =>
		completion({ content: ANSWER }, `${ANSWER} ${KEY}`),
	"a refusal": () => completion({ refusal: QUOTED, content: ANSWER }),
	"a cut answer": () => completion({ content: ANSWER }, "length"),
	"an invalid output": () => completion({ content: `{"a":"${ANSWER}"}` }),
	"a call with no tool offered": () =>
		completion({ tool_calls: [call("c", "x", QUOTED)] }, "tool_calls"),
	"an error chunk": () =>
		streamed(
			sseOf([chunk({ content: ANSWER }), errorChunk(502, `${PROMPT} ${KEY}`)]),
		),
	"a stream cut": () => streamed(sseOf([chunk({ content: ANSWER })], false)),
};

describe("nothing secret", () => {
	for (const [name, answer] of Object.entries(failures)) {
		test(`in ${name}, its span or the log (#491)`, async () => {
			const spans: unknown[] = [];
			const logs = (["log", "info", "warn", "error", "debug"] as const).map(
				(level) => spyOn(console, level),
			);
			const { model } = modelOver([answer, answer], {
				scope: {
					principal: null,
					context: {},
					startSpan: (...started) => {
						spans.push(started);
						return {
							end: (attributes) => void spans.push(attributes),
							fail: (error) => void spans.push(error),
						};
					},
				},
			});
			const streams = name === "an error chunk" || name === "a stream cut";
			const error = await (streams
				? model.stream(ASK).answer
				: model.generate({
						...ASK,
						limits: { retries: 0 },
						...(name === "an invalid output"
							? { output: blueprintOf((ctx) => ({ a: ctx.integer })) }
							: {}),
					})
			).catch((thrown) => thrown);
			expect(error).toBeInstanceOf(Error);
			expect(spans.length).toBeGreaterThan(1);
			expect(quoting(error)).toEqual([]);
			expect(quoting(spans)).toEqual([]);
			expect(logs.flatMap((spy) => spy.mock.calls).flatMap(quoting)).toEqual(
				[],
			);
			for (const spy of logs) spy.mockRestore();
		});
	}

	test("in a dump or the JSON of the service (#491)", () => {
		const { model } = modelOver([]);
		expect(quoting(model)).toEqual([]);
		expect(JSON.stringify(model)).not.toContain(KEY);
	});
});
