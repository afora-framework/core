/** The key and the texts of a call stay out of errors, logs, spans and dumps. */
import { describe, expect, spyOn, test } from "bun:test";
import { inspect } from "node:util";
import { blueprintOf } from "@afora/core";
import {
	apiError,
	KEY,
	message,
	modelOver,
	sseOf,
	start,
	streamed,
	textBlock,
	textEvents,
} from "./anthropic-fake";

const PROMPT = "marked-prompt-7f3a";
const ANSWER = "marked-answer-9c1d";
const SECRETS = [KEY, PROMPT, ANSWER];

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
			{ error: { type: "invalid_request_error", message: SECRETS.join(" ") } },
			{ status: 400 },
		),
	"a failed connection": () => {
		throw new Error(SECRETS.join(" "), { cause: SECRETS });
	},
	"what is not JSON": () => new Response(SECRETS.join(" ")),
	"an unknown stop reason": () =>
		message([textBlock(ANSWER)], `${ANSWER} ${KEY}`),
	"an error type that quotes": () => apiError(400, `${PROMPT} ${KEY}`),
	"a refusal": () => message([textBlock(ANSWER)], "refusal"),
	"a cut answer": () => message([textBlock(ANSWER)], "max_tokens"),
	"an invalid output": () => message([textBlock(`{"a":"${ANSWER}"}`)]),
	"an event of error": () =>
		streamed(
			sseOf([
				start(),
				{
					type: "error",
					error: { type: "api_error", message: ANSWER },
				} as never,
			]),
		),
	"a stream cut": () => streamed(sseOf([start(), ...textEvents(0, ANSWER)])),
};

describe("nothing secret", () => {
	for (const [name, answer] of Object.entries(failures)) {
		test(`in ${name}, its span or the log (#492)`, async () => {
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
			const streams = name === "an event of error" || name === "a stream cut";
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

	test("in a dump or the JSON of the service (#492)", () => {
		const { model } = modelOver([]);
		expect(quoting(model)).toEqual([]);
		expect(JSON.stringify(model)).not.toContain(KEY);
	});
});
