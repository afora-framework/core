import { describe, expect, test } from "bun:test";
import {
	InvalidModelDeclaration,
	ModelAborted,
	ModelAnswerCut,
	ModelRefused,
	type ModelStream,
	ModelTransportFailed,
	UnknownModel,
} from "@afora/ai";
import { fakeModel } from "@afora/ai/testing";

const ask = {
	model: "fast",
	messages: [{ role: "user", content: "hi" }],
} as const;

const failureOf = async (work: Promise<unknown>): Promise<Error> => {
	try {
		await work;
	} catch (error) {
		return error as Error;
	}
	throw new Error("Expected a failure.");
};

const collect = async (parts: ModelStream) => {
	const texts: string[] = [];
	for await (const part of parts)
		texts.push(part.type === "text" ? part.text : part.name);
	return texts;
};

describe("fakeModel", () => {
	test("answers from its script, one reply per request (#370)", async () => {
		const model = fakeModel([
			{ text: "one" },
			{ output: { name: "Ada", tags: [] } },
		]);
		expect(await model.generate(ask)).toMatchObject({
			output: "one",
			model: "fake-fast",
			turns: 1,
		});
		expect((await model.generate(ask)).text).toBe('{"name":"Ada","tags":[]}');
	});

	test("records what was asked (#370)", async () => {
		const model = fakeModel([{ text: "a" }, { text: "b" }]);
		const messages = [{ role: "user" as const, content: "hi" }];
		await model.generate({ model: "careful", system: "s", messages });
		messages.push({ role: "user", content: "later" });
		await model.stream(ask).answer;
		expect(model.requests).toEqual([
			{
				entry: "careful",
				system: "s",
				messages: [{ role: "user", content: "hi" }],
				tools: [],
				maxTokens: 1024,
			},
			expect.objectContaining({ entry: "fast" }),
		]);
	});

	test("takes a function of the request as its script (#370)", async () => {
		const model = fakeModel(async (request) => ({
			text: `${request.messages.at(-1)?.content}!`,
		}));
		expect((await model.generate(ask)).text).toBe("hi!");
		expect((await model.generate(ask)).text).toBe("hi!");
	});

	test("has the aliases it was given, and refuses the others (#370)", async () => {
		expect(fakeModel([]).models).toEqual(["fast", "careful"]);
		const model = fakeModel([], { models: ["mine"] });
		expect(model.models).toEqual(["mine"]);
		expect(await failureOf(model.generate(ask as never))).toBeInstanceOf(
			UnknownModel,
		);
		expect(model.requests).toEqual([]);
	});

	test("gives the usage of the reply, else a fixed one (#370)", async () => {
		const usage = { inputTokens: 7, outputTokens: 3, cost: 0.1 };
		const model = fakeModel([{ text: "a", usage }, { text: "b" }]);
		expect((await model.generate(ask)).usage).toEqual(usage);
		expect((await model.generate(ask)).usage).toEqual({
			inputTokens: 10,
			outputTokens: 5,
		});
	});

	test("refuses, cuts and fails as a provider would (#370)", async () => {
		const model = fakeModel([
			{ refusal: true },
			{ cut: true },
			{ error: Object.assign(new Error("x"), { status: 529 }) },
			{ toolCalls: [{ id: "1", name: "t", input: {} }] },
		]);
		for (const Failure of [
			ModelRefused,
			ModelAnswerCut,
			ModelTransportFailed,
			ModelTransportFailed,
		]) {
			expect(await failureOf(model.generate(ask))).toBeInstanceOf(Failure);
		}
	});

	test("a script that runs out says so (#370)", async () => {
		const model = fakeModel([{ text: "only" }]);
		await model.generate(ask);
		for (const error of [
			await failureOf(model.generate(ask)),
			await failureOf(model.stream(ask).answer),
		]) {
			expect(error).toBeInstanceOf(InvalidModelDeclaration);
			expect(error.message).toMatch(/fakeModel has 1 reply.*ran out/);
		}
	});

	test("what is not a reply says so (#370)", async () => {
		const model = fakeModel([{ txt: "typo" } as never]);
		const error = await failureOf(model.generate(ask));
		expect(error).toBeInstanceOf(InvalidModelDeclaration);
		expect(error.message).toContain("not a reply");
	});

	test("its stream cuts the text in several pieces, never inside a character (#370)", async () => {
		const text = "abc 👩‍🚀 déjà 𝔸𝔹";
		const model = fakeModel([{ text }, { text: "" }]);
		const parts = await collect(model.stream(ask));
		expect(parts.length).toBeGreaterThan(2);
		expect(parts.join("")).toBe(text);
		for (const part of parts) expect(part.isWellFormed()).toBe(true);
		expect(await collect(model.stream(ask))).toEqual([]);
	});

	test("`hang` gives its text and then nothing, until the call ends (#370)", async () => {
		const model = fakeModel([{ hang: true, text: "so far" }, { hang: true }]);
		const stream = model.stream(ask);
		let read = "";
		for await (const part of stream) {
			read += part.type === "text" ? part.text : part.name;
			if (read === "so far") break;
		}
		expect(await failureOf(stream.answer)).toBeInstanceOf(ModelAborted);
		const controller = new AbortController();
		const generated = failureOf(
			model.generate({ ...ask, signal: controller.signal }),
		);
		await Bun.sleep(1);
		controller.abort();
		expect(await generated).toBeInstanceOf(ModelAborted);
	});
});
