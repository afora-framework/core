import { describe, expect, test } from "bun:test";
import {
	InvalidModelDeclaration,
	InvalidModelSchema,
	ModelAnswerCut,
	type ModelBackend,
	ModelOutputInvalid,
	ModelRefused,
	ModelTransportFailed,
} from "@afora/ai";
import { fakeModel } from "@afora/ai/testing";
import { blueprintOf, propertyOf, toOpenAPI } from "@afora/core";
import { Type } from "typebox";
import { modelOf } from "../src/model";

const SECRET = "MARKED-SECRET-7f3a";

const City = blueprintOf((ctx) => ({ city: ctx.string, people: ctx.number }));
const VALID = { city: "Paris", people: 2 };

const ask = {
	model: "fast",
	messages: [{ role: "user", content: "hi" }],
	output: City,
} as const;

const failureOf = async (work: Promise<unknown>): Promise<Error> => {
	try {
		await work;
	} catch (error) {
		return error as Error;
	}
	throw new Error("Expected a failure.");
};

const issuesOf = (error: Error) =>
	(
		error as unknown as {
			details: { issues: { path: unknown[]; code: string }[] };
		}
	).details.issues;

const shown = (error: Error) =>
	`${Bun.inspect(error)}${JSON.stringify(error)}${String(error)}`;

describe("output", () => {
	test("is the value of the blueprint, typed (#370)", async () => {
		const model = fakeModel([{ output: VALID }, { text: "x" }]);
		const answer = await model.generate(ask);
		const city: string = answer.output.city;
		const people: number = answer.output.people;
		expect([city, people, answer.turns]).toEqual(["Paris", 2, 1]);
		expect(answer.text).toBe(JSON.stringify(VALID));
		expect(answer.messages).toEqual([
			{ role: "assistant", content: answer.text },
		]);
		// @ts-expect-error a key the blueprint does not declare
		answer.output.country;
		const plain = await model.generate({
			model: "fast",
			messages: ask.messages,
		});
		const text: string = plain.output;
		expect(text).toBe("x");
	});

	test("its input schema reaches the backend (#370)", async () => {
		const model = fakeModel([{ output: VALID }]);
		await model.generate(ask);
		expect(model.requests[0]?.schema).toEqual(
			toOpenAPI(City, { input: true }) as object,
		);
	});

	test("what is not a blueprint is refused before any request (#370)", async () => {
		const model = fakeModel([]);
		const error = await failureOf(
			model.generate({ ...ask, output: {} as never }),
		);
		expect(error).toBeInstanceOf(InvalidModelDeclaration);
		expect(model.requests).toEqual([]);
	});

	test("`check` of the backend sees schema and entry before any request (#370)", async () => {
		const seen: unknown[] = [];
		let requests = 0;
		const backend: ModelBackend<{ id: string }> = {
			check(schema, entry) {
				seen.push(schema, entry);
				throw new InvalidModelSchema({
					source: "test",
					details: { reason: "too deep" },
				});
			},
			async request() {
				requests++;
				throw new Error("unreachable");
			},
			async *stream() {},
		};
		const model = modelOf({
			name: "test",
			models: { fast: { id: "a" } },
			backend,
		});
		expect(await failureOf(model.generate(ask))).toBeInstanceOf(
			InvalidModelSchema,
		);
		expect(seen).toEqual([
			toOpenAPI(City, { input: true }) as object,
			{ id: "a" },
		]);
		expect(requests).toBe(0);
	});

	const fence = (text: string) => `\`\`\`json\n${text}\n\`\`\``;

	test("one surrounding ```json fence is tolerated (#370)", async () => {
		const model = fakeModel([{ text: `  ${fence(JSON.stringify(VALID))}\n` }]);
		expect((await model.generate(ask)).output).toEqual(VALID);
	});

	const invalid = {
		"invalid JSON": "{city: Paris",
		"a wrong shape": '{"city":1,"people":"many"}',
		"an extra key": '{"city":"Paris","people":2,"admin":true}',
		"prose around the JSON": `Here: ${JSON.stringify(VALID)}`,
		"prose around a fence": `Here:\n${fence(JSON.stringify(VALID))}`,
		"two fences": `${fence("{}")}\n${fence("{}")}`,
		"another fence": `\`\`\`\n${JSON.stringify(VALID)}\n\`\`\``,
		nothing: "",
	};
	for (const [what, text] of Object.entries(invalid)) {
		test(`${what} is never returned (#370)`, async () => {
			const model = fakeModel([{ text }, { text }]);
			const error = await failureOf(model.generate(ask));
			expect(error).toBeInstanceOf(ModelOutputInvalid);
			expect(issuesOf(error).length).toBeGreaterThan(0);
			expect(model.requests).toHaveLength(2);
		});
	}

	test("retries with the answer and its issues, and the history stays clean (#370)", async () => {
		const bad = '{"city":1,"people":2}';
		const model = fakeModel([
			{ text: bad, usage: { inputTokens: 1, outputTokens: 2, cost: 0.5 } },
			{ output: VALID, usage: { inputTokens: 10, outputTokens: 20 } },
		]);
		const answer = await model.generate(ask);
		expect(answer.output).toEqual(VALID);
		expect(answer.turns).toBe(2);
		expect(answer.usage).toEqual({
			inputTokens: 11,
			outputTokens: 22,
			cost: 0.5,
		});
		expect(answer.messages).toEqual([
			{ role: "assistant", content: JSON.stringify(VALID) },
		]);
		const [first, second] = model.requests;
		expect(first?.messages).toEqual([...ask.messages]);
		expect(second?.messages.slice(0, 2)).toEqual([
			...ask.messages,
			{ role: "assistant", content: bad },
		]);
		const correction = second?.messages[2];
		expect(correction?.role).toBe("user");
		expect(correction?.content).toContain('["city"]');
		expect(correction?.content).toContain("invalid_value");
		expect(second?.schema).toEqual(first?.schema as object);
	});

	test("never more retries than declared, with the issues of the last answer (#370)", async () => {
		for (const retries of [0, 3, 5]) {
			const model = fakeModel((request) => ({
				text: request.messages.length > 2 * retries ? "{}" : "nope",
			}));
			const error = await failureOf(
				model.generate({ ...ask, limits: { retries } }),
			);
			expect(model.requests).toHaveLength(retries + 1);
			expect(issuesOf(error).map((issue) => issue.code)).toEqual([
				"required",
				"required",
			]);
		}
	});

	test("refusal, cut and schema ends and transport errors are not retried (#370)", async () => {
		for (const [reply, Failure] of [
			[{ refusal: true }, ModelRefused],
			[{ cut: true, text: "{" }, ModelAnswerCut],
			[{ error: new Error("x") }, ModelTransportFailed],
		] as const) {
			const model = fakeModel([reply, { output: VALID }]);
			expect(
				await failureOf(model.generate({ ...ask, limits: { retries: 5 } })),
			).toBeInstanceOf(Failure);
			expect(model.requests).toHaveLength(1);
		}
		let requests = 0;
		const model = modelOf({
			name: "test",
			models: { fast: {} },
			backend: {
				async request() {
					requests++;
					return {
						text: "{}",
						toolCalls: [],
						model: "m",
						usage: { inputTokens: 1, outputTokens: 1 },
						end: "schema" as const,
					};
				},
				async *stream() {},
			},
		});
		expect(await failureOf(model.generate(ask))).toBeInstanceOf(
			ModelOutputInvalid,
		);
		expect(requests).toBe(1);
	});

	test("a failure never carries what the model gave, the request to fix it may (#370)", async () => {
		const Code = propertyOf({
			name: "code",
			schema: Type.String(),
			preHandle: (value) => {
				throw new Error(`no such code: ${value}`);
			},
		});
		const Guarded = blueprintOf((ctx) => ({
			code: Code,
			colour: ctx.string,
			deep: blueprintOf((inner) => ({ inner: inner.number })),
		}));
		for (const text of [
			JSON.stringify({ code: SECRET, colour: "x", deep: { inner: 1 } }),
			JSON.stringify({ code: "a", [SECRET]: 1, deep: { [SECRET]: SECRET } }),
			`${SECRET} is not JSON`,
			JSON.stringify(SECRET),
		]) {
			const model = fakeModel([{ text }, { text }]);
			const error = await failureOf(
				model.generate({ ...ask, output: Guarded }),
			);
			expect(error).toBeInstanceOf(ModelOutputInvalid);
			expect(shown(error)).not.toContain(SECRET);
			expect(error.cause).toBeUndefined();
			for (const issue of issuesOf(error)) {
				expect(Object.keys(issue)).toEqual(["path", "code", "message"]);
			}
		}
		const model = fakeModel([
			{ output: { code: SECRET, colour: "x", deep: { inner: 1 } } },
			{ output: {} },
		]);
		await failureOf(model.generate({ ...ask, output: Guarded }));
		expect(model.requests[1]?.messages.at(-1)?.content).toContain(SECRET);
	});

	test("a path keeps the declared keys and hides the others (#370)", async () => {
		const Nested = blueprintOf((ctx) => ({
			list: ctx.listOf(City),
		}));
		const text = JSON.stringify({ list: [{ ...VALID, [SECRET]: 1 }] });
		const model = fakeModel([{ text }]);
		const error = await failureOf(
			model.generate({ ...ask, output: Nested, limits: { retries: 0 } }),
		);
		expect(issuesOf(error).map(({ path, code }) => [path, code])).toEqual([
			[["list", 0, "*"], "undeclared_key"],
		]);
	});

	test("a sensitive key comes back, and is in no error (#370)", async () => {
		const Token = propertyOf({
			name: "token",
			schema: Type.String({ pattern: "^[0-9]+$" }),
			sensitive: true,
		});
		const Account = blueprintOf((ctx) => ({ token: Token, age: ctx.number }));
		const good = fakeModel([{ output: { token: "12345678", age: 1 } }]);
		const answer = await good.generate({ ...ask, output: Account });
		expect(answer.output.token).toBe("12345678");
		const bad = fakeModel([{ output: { token: SECRET, age: "x" } }]);
		const error = await failureOf(
			bad.generate({ ...ask, output: Account, limits: { retries: 0 } }),
		);
		expect(error).toBeInstanceOf(ModelOutputInvalid);
		expect(shown(error)).not.toContain("MARKED");
	});

	test("an abort between two requests stops there (#370)", async () => {
		const controller = new AbortController();
		const model = fakeModel(() => {
			controller.abort();
			return { text: "nope" };
		});
		const error = await failureOf(
			model.generate({ ...ask, signal: controller.signal }),
		);
		expect(error.name).toBe("ModelAborted");
		expect(model.requests).toHaveLength(1);
	});
});
