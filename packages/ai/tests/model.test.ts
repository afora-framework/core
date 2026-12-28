import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	InvalidModelDeclaration,
	Model,
	ModelAborted,
	ModelAnswerCut,
	type ModelBackend,
	ModelOutputInvalid,
	ModelRefused,
	type ModelReply,
	type ModelRequest,
	type ModelStream,
	ModelTransportFailed,
	modelOf,
	UnknownModel,
} from "@afora/ai";
import { applicationOf, blueprintOf, useCaseOf } from "@afora/core";

const SECRET = "MARKED-SECRET-7f3a";

const reply = (given: Partial<ModelReply> = {}): ModelReply => ({
	text: "hello",
	toolCalls: [],
	model: "vendor/small-1",
	usage: { inputTokens: 3, outputTokens: 2 },
	end: "stop",
	...given,
});

type Entry = { readonly id: string };

/** A backend that answers `answer`, streaming its text in two parts, and records the requests. */
function backendOf(
	answer: () => ModelReply | Promise<ModelReply> = () => reply(),
) {
	const requests: ModelRequest<Entry>[] = [];
	const backend: ModelBackend<Entry> = {
		async request(request) {
			requests.push(request);
			return answer();
		},
		async *stream(request) {
			requests.push(request);
			const given = await answer();
			yield { text: given.text.slice(0, 2) };
			yield { text: given.text.slice(2) };
			yield { reply: given };
		},
	};
	return { backend, requests };
}

function modelWith(answer?: () => ModelReply | Promise<ModelReply>) {
	const { backend, requests } = backendOf(answer);
	const model = modelOf({
		name: "test",
		models: { fast: { id: "vendor/small-1" } },
		backend,
	});
	return { model, requests };
}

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

const collect = async (parts: AsyncIterable<{ text: string }>) => {
	const texts: string[] = [];
	for await (const part of parts) texts.push(part.text);
	return texts;
};

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => void unhandled.push(reason);
beforeAll(() => void process.on("unhandledRejection", onUnhandled));
afterAll(() => void process.off("unhandledRejection", onUnhandled));

describe("declaration", () => {
	const { backend } = backendOf();
	const good = { name: "test", models: { fast: { id: "a" } }, backend };

	test("refuses what it cannot use (#370)", () => {
		for (const bad of [
			undefined,
			{ ...good, name: "" },
			{ ...good, models: {} },
			{ ...good, models: undefined },
			{ ...good, models: [{ id: "a" }] },
			{ ...good, models: { "": { id: "a" } } },
			{ ...good, models: { fast: undefined } },
			{ ...good, backend: undefined },
			{ ...good, backend: { request: backend.request } },
		]) {
			expect(() => modelOf(bad as never)).toThrow(InvalidModelDeclaration);
		}
	});

	test("says its provider and its aliases (#370)", () => {
		const model = modelOf(good);
		expect([model.provider, model.models]).toEqual(["test", ["fast"]]);
		expect(Object.isFrozen(model.models)).toBe(true);
	});

	test("an alias that is not declared is refused before any request (#370)", async () => {
		const { model, requests } = modelWith();
		for (const alias of ["careful", "toString", "__proto__"]) {
			const options = { ...ask, model: alias as "fast" };
			expect(await failureOf(model.generate(options))).toBeInstanceOf(
				UnknownModel,
			);
			const stream = model.stream(options);
			expect(await failureOf(collect(stream))).toBeInstanceOf(UnknownModel);
			expect(await failureOf(stream.answer)).toBeInstanceOf(UnknownModel);
		}
		expect(requests).toEqual([]);
		// @ts-expect-error an alias that was not declared is refused by type
		await failureOf(model.generate({ ...ask, model: "careful" }));
	});

	test("refuses limits out of range before any request (#370)", async () => {
		const { model, requests } = modelWith();
		for (const limits of [
			{ maxTokens: 0 },
			{ maxTokens: 1.5 },
			{ retries: -1 },
			{ retries: 6 },
			{ turns: 0 },
			{ turns: 51 },
		]) {
			expect(
				await failureOf(model.generate({ ...ask, limits })),
			).toBeInstanceOf(InvalidModelDeclaration);
		}
		expect(requests).toEqual([]);
	});

	test("tools and output are refused until they are built, never ignored (#370)", async () => {
		const { model, requests } = modelWith();
		const output = blueprintOf((ctx) => ({ name: ctx.string }));
		const tool = {
			name: "t",
			description: "t",
			inputSchema: {},
			run: async () => ({ content: "" }),
		};
		for (const extra of [{ output }, { tools: [tool] }]) {
			expect(
				await failureOf(model.generate({ ...ask, ...extra })),
			).toBeInstanceOf(InvalidModelDeclaration);
		}
		const stream = model.stream({ ...ask, output: output as never });
		expect(await failureOf(stream.answer)).toBeInstanceOf(
			InvalidModelDeclaration,
		);
		// @ts-expect-error `stream` takes no `output`
		await failureOf(model.stream({ ...ask, output }).answer);
		expect(requests).toEqual([]);
	});
});

describe("text answer", () => {
	test("one request, with the system, the entry of the alias and 1024 tokens (#370)", async () => {
		const { model, requests } = modelWith(() =>
			reply({ usage: { inputTokens: 3, outputTokens: 2, cost: 0.5 } }),
		);
		const answer = await model.generate({ ...ask, system: "be brief" });
		expect(answer).toEqual({
			output: "hello",
			text: "hello",
			model: "vendor/small-1",
			usage: { inputTokens: 3, outputTokens: 2, cost: 0.5 },
			turns: 1,
			messages: [{ role: "assistant", content: "hello" }],
		});
		expect(requests).toEqual([
			{
				entry: { id: "vendor/small-1" },
				system: "be brief",
				messages: [{ role: "user", content: "hi" }],
				tools: [],
				maxTokens: 1024,
			},
		]);
	});

	test("maxTokens of the call reaches the request (#370)", async () => {
		const { model, requests } = modelWith();
		await model.generate({ ...ask, limits: { maxTokens: 7 } });
		expect(requests[0]?.maxTokens).toBe(7);
	});

	test("a use case gets the model as the service Model (#370)", async () => {
		const { model } = modelWith();
		class Greet extends useCaseOf({
			name: "Greet",
			blueprint: blueprintOf((ctx) => ({ name: ctx.string })),
			response: blueprintOf((ctx) => ({ text: ctx.string })),
			dependencies: { model: Model },
		}) {
			override async execute({ model = this.dependencies.model } = {}) {
				const { output } = await model.generate({
					model: "fast",
					messages: [{ role: "user", content: this.input.name }],
				});
				const text: string = output;
				return { text };
			}
		}
		const app = applicationOf({
			name: "test",
			useCases: { Greet },
			services: { model: () => model },
		});
		expect(await app.useCases.Greet.run({ name: "Ada" })).toEqual({
			text: "hello",
		});
	});

	test("the stream gives the parts, and its answer is their text (#370)", async () => {
		const { model } = modelWith();
		const stream = model.stream(ask);
		expect(await collect(stream)).toEqual(["he", "llo"]);
		expect(await collect(stream)).toEqual(["he", "llo"]);
		expect((await stream.answer).text).toBe("hello");
		expect((await stream.answer).messages).toEqual([
			{ role: "assistant", content: "hello" },
		]);
	});

	test("the answer of a stream resolves without iterating (#370)", async () => {
		const { model } = modelWith();
		expect((await model.stream(ask).answer).output).toBe("hello");
	});
});

describe("how an answer ends", () => {
	const ends = [
		["refusal", ModelRefused],
		["length", ModelAnswerCut],
		["schema", ModelOutputInvalid],
	] as const;

	for (const [end, Failure] of ends) {
		test(`${end} is ${Failure.name}, and is not retried (#370)`, async () => {
			const { model, requests } = modelWith(() => reply({ end, text: SECRET }));
			const error = await failureOf(model.generate(ask));
			expect(error).toBeInstanceOf(Failure);
			expect(requests).toHaveLength(1);
			const stream = model.stream(ask);
			expect(await failureOf(collect(stream))).toBeInstanceOf(Failure);
			expect(JSON.stringify(error)).not.toContain(SECRET);
		});
	}

	test("tool calls nobody asked for are not an answer (#370)", async () => {
		const { model } = modelWith(() =>
			reply({
				end: "tools",
				toolCalls: [{ id: "1", name: "t", input: {} }],
			}),
		);
		expect(await failureOf(model.generate(ask))).toBeInstanceOf(
			ModelTransportFailed,
		);
	});

	test("a reply that is not a reply is a transport failure (#370)", async () => {
		for (const bad of [
			undefined,
			{ ...reply(), text: 1 },
			{ ...reply(), end: SECRET },
			{ ...reply(), usage: { inputTokens: Number.NaN, outputTokens: 1 } },
		]) {
			const { model } = modelWith(() => bad as never);
			const error = await failureOf(model.generate(ask));
			expect(error).toBeInstanceOf(ModelTransportFailed);
			expect(Bun.inspect(error)).not.toContain(SECRET);
		}
	});

	test("a stream without a reply is a transport failure (#370)", async () => {
		const model = modelOf({
			name: "test",
			models: { fast: {} },
			backend: {
				request: async () => reply(),
				async *stream() {
					yield { text: "he" };
				},
			},
		});
		expect(await failureOf(model.stream(ask).answer)).toBeInstanceOf(
			ModelTransportFailed,
		);
	});
});

describe("transport errors", () => {
	const leaky = () =>
		Object.assign(new Error(`body: ${SECRET}`, { cause: new Error(SECRET) }), {
			status: 503,
			code: "overloaded",
			headers: { authorization: SECRET },
			body: SECRET,
		});

	test("keep the status and the code, never a prompt, an answer or a key (#370)", async () => {
		const { model } = modelWith(() => {
			throw leaky();
		});
		const options = {
			model: "fast",
			system: SECRET,
			messages: [{ role: "user", content: SECRET }],
		} as const;
		const stream = model.stream(options);
		for (const error of [
			await failureOf(model.generate(options)),
			await failureOf(collect(stream)),
		]) {
			expect(error).toBeInstanceOf(ModelTransportFailed);
			expect((error as { details?: unknown }).details).toEqual({
				status: 503,
				code: "overloaded",
			});
			expect(error.cause).toBeUndefined();
			expect(`${Bun.inspect(error)}${JSON.stringify(error)}`).not.toContain(
				SECRET,
			);
		}
	});

	test("a code is kept when it is short, of letters, digits, `_` and `-` (#370)", async () => {
		for (const [code, kept] of [
			["ERR_HTTP2-reset", "ERR_HTTP2-reset"],
			["a".repeat(40), "a".repeat(40)],
			["a".repeat(41), "request_failed"],
			["2many", "request_failed"],
			[`key ${SECRET}`, "request_failed"],
			[`Bearer.${SECRET}`, "request_failed"],
		] as const) {
			const { model } = modelWith(() => {
				throw Object.assign(new Error("x"), { code, status: SECRET });
			});
			const error = await failureOf(model.generate(ask));
			expect((error as { details?: unknown }).details).toEqual({ code: kept });
		}
	});

	test("an error an adapter raised is made again without its cause (#370)", async () => {
		const { model } = modelWith(() => {
			throw new ModelTransportFailed({
				source: "adapter",
				details: { status: 429, code: "rate_limited" },
				cause: new Error(SECRET),
			});
		});
		const error = await failureOf(model.generate(ask));
		expect((error as { details?: unknown }).details).toEqual({
			status: 429,
			code: "rate_limited",
		});
		expect(Bun.inspect(error)).not.toContain(SECRET);
	});
});

describe("abort", () => {
	const never = () => new Promise<ModelReply>(() => {});

	test("a signal already aborted makes no request (#370)", async () => {
		const { model, requests } = modelWith();
		const signal = AbortSignal.abort();
		expect(await failureOf(model.generate({ ...ask, signal }))).toBeInstanceOf(
			ModelAborted,
		);
		expect(
			await failureOf(model.stream({ ...ask, signal }).answer),
		).toBeInstanceOf(ModelAborted);
		expect(requests).toEqual([]);
	});

	test("an abort ends the call, even with a backend that ignores it (#370)", async () => {
		const { model, requests } = modelWith(never);
		const controller = new AbortController();
		const given = { ...ask, signal: controller.signal };
		const generated = failureOf(model.generate(given));
		const stream = model.stream(given);
		const iterated = failureOf(collect(stream));
		await Bun.sleep(1);
		controller.abort(new Error(SECRET));
		// what the backend was given aborts too
		expect(requests.map((request) => request.signal?.aborted)).toEqual([
			true,
			true,
		]);
		for (const error of [await generated, await iterated]) {
			expect(error).toBeInstanceOf(ModelAborted);
			expect(Bun.inspect(error)).not.toContain(SECRET);
		}
	});
});

describe("leaving a stream early", () => {
	/** A model whose stream gives one part and then nothing more. */
	function hanging() {
		const signals: AbortSignal[] = [];
		const model = modelOf({
			name: "test",
			models: { fast: {} },
			backend: {
				request: async () => reply(),
				async *stream(request) {
					signals.push(request.signal as AbortSignal);
					yield { text: "he" };
					await new Promise(() => {});
				},
			},
		});
		return { model, signals };
	}

	const leaves = {
		break: async (stream: ModelStream) => {
			for await (const _ of stream) break;
		},
		return: async (stream: ModelStream) => {
			await (async () => {
				for await (const _ of stream) return;
			})();
		},
		throw: async (stream: ModelStream) => {
			const failure = await failureOf(
				(async () => {
					for await (const _ of stream) throw new Error("mine");
				})(),
			);
			expect(failure.message).toBe("mine");
		},
		"return() while a part is awaited": async (stream: ModelStream) => {
			const parts = stream[Symbol.asyncIterator]();
			await parts.next();
			const pending = parts.next();
			await parts.return?.();
			expect((await pending).done).toBe(true);
		},
	};

	for (const [how, leave] of Object.entries(leaves)) {
		test(`by ${how} aborts the request (#370)`, async () => {
			const { model, signals } = hanging();
			const stream = model.stream(ask);
			await leave(stream);
			expect(signals.map((signal) => signal.aborted)).toEqual([true]);
			expect(await failureOf(stream.answer)).toBeInstanceOf(ModelAborted);
		});
	}

	test("nobody has to await the answer of a stream that was left (#370)", async () => {
		const { model } = hanging();
		await leaves.break(model.stream(ask));
		await Bun.sleep(5);
		expect(unhandled).toEqual([]);
	});

	test("after the answer is complete it changes nothing (#370)", async () => {
		const { model } = modelWith();
		const stream = model.stream(ask);
		await stream.answer;
		for await (const _ of stream) break;
		expect((await stream.answer).text).toBe("hello");
	});
});

test("a stream that is only iterated, or left alone, has no unhandled rejection (#370)", async () => {
	const { model } = modelWith(() => reply({ end: "refusal" }));
	expect(await failureOf(collect(model.stream(ask)))).toBeInstanceOf(
		ModelRefused,
	);
	model.stream(ask);
	await Bun.sleep(5);
	expect(unhandled).toEqual([]);
});
