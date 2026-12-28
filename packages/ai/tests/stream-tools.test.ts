import { describe, expect, test } from "bun:test";
import {
	ModelAborted,
	ModelAnswerCut,
	ModelOutputInvalid,
	ModelRefused,
	type ModelStream,
	type ModelStreamPart,
	type ModelTool,
	ModelTurnsReached,
} from "@afora/ai";
import { type FakeReply, fakeModel } from "@afora/ai/testing";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { compileRoutes } from "@afora/core/adapters";

const ask = {
	model: "fast",
	messages: [{ role: "user", content: "Go." }],
} as const;

const asks = (id: string, text = ""): FakeReply => ({
	toolCalls: [{ id, name: "lookup", input: { q: "secret-argument" } }],
	text,
});

function lookup(run: ModelTool["run"] = async () => ({ content: "found-it" })) {
	const ran = { times: 0 };
	const tool: ModelTool = {
		name: "lookup",
		description: "Looks up.",
		inputSchema: { type: "object" },
		run: async (input, call) => {
			ran.times++;
			return run(input, call);
		},
	};
	return { tools: [tool], ran };
}

async function read(stream: ModelStream) {
	const parts: ModelStreamPart[] = [];
	let error: unknown;
	try {
		for await (const part of stream) parts.push(part);
	} catch (thrown) {
		error = thrown;
	}
	const text = parts
		.map((part) => (part.type === "text" ? part.text : `<${part.name}>`))
		.join("");
	return { parts, text, error };
}

describe("a stream with tools", () => {
	test("gives the text of every turn and each tool that starts (#370)", async () => {
		const { tools, ran } = lookup();
		const model = fakeModel([asks("c1", "Looking. "), { text: "Done." }]);
		const stream = model.stream({ ...ask, tools });
		const { parts, text, error } = await read(stream);
		expect(error).toBeUndefined();
		expect(text).toBe("Looking. <lookup>Done.");
		expect(parts.filter((part) => part.type === "tool")).toEqual([
			{ type: "tool", name: "lookup" },
		]);
		expect(JSON.stringify(parts)).not.toContain("secret-argument");
		expect(JSON.stringify(parts)).not.toContain("found-it");
		const answer = await stream.answer;
		expect([answer.text, answer.output, answer.turns]).toEqual([
			"Done.",
			"Done.",
			2,
		]);
		expect(answer.messages.map((message) => message.role)).toEqual([
			"assistant",
			"tool",
			"assistant",
		]);
		expect(answer.messages[0]).toMatchObject({ content: "Looking. " });
		expect(ran.times).toBe(1);
	});

	test("a tool the model invents is not a part (#370)", async () => {
		const model = fakeModel([
			{ toolCalls: [{ id: "c1", name: "invented", input: {} }] },
			{ text: "Done." },
		]);
		const { text } = await read(
			model.stream({ ...ask, tools: lookup().tools }),
		);
		expect(text).toBe("Done.");
	});

	test("holds the turns of a call (#370)", async () => {
		const { tools, ran } = lookup();
		const model = fakeModel([asks("c1"), asks("c2")]);
		const stream = model.stream({ ...ask, tools, limits: { turns: 2 } });
		const { error } = await read(stream);
		expect(error).toBeInstanceOf(ModelTurnsReached);
		expect(ran.times).toBe(1);
	});

	test.each([
		[{ refusal: true }, ModelRefused],
		[{ cut: true }, ModelAnswerCut],
	] as const)(
		"an error after a tool turn rejects the iteration and `answer`, once (%p) (#370)",
		async (last, Failure) => {
			const unhandled: unknown[] = [];
			const listen = (error: unknown) => unhandled.push(error);
			process.on("unhandledRejection", listen);
			const model = fakeModel([asks("c1", "Looking."), last]);
			const stream = model.stream({ ...ask, tools: lookup().tools });
			const iterator = stream[Symbol.asyncIterator]();
			let thrown = 0;
			for (let at = 0; at < 10; at++) {
				try {
					if ((await iterator.next()).done) break;
				} catch (error) {
					expect(error).toBeInstanceOf(Failure);
					thrown++;
				}
			}
			await expect(stream.answer).rejects.toBeInstanceOf(Failure);
			// A stream nobody reads fails quietly too.
			fakeModel([last]).stream(ask);
			await Bun.sleep(10);
			process.off("unhandledRejection", listen);
			expect(thrown).toBe(1);
			expect(unhandled).toEqual([]);
		},
	);

	test("leaving early lets no other tool start, and the started one ends (#370)", async () => {
		let release = () => {};
		let ended = false;
		let aborted: boolean | undefined;
		const { tools, ran } = lookup(async (_, { signal }) => {
			await new Promise<void>((resolve) => {
				release = resolve;
			});
			aborted = signal?.aborted;
			ended = true;
			return { content: "" };
		});
		const model = fakeModel([
			{
				toolCalls: [
					{ id: "c1", name: "lookup", input: {} },
					{ id: "c2", name: "lookup", input: {} },
				],
			},
			{ text: "Done." },
		]);
		const stream = model.stream({ ...ask, tools });
		for await (const part of stream) if (part.type === "tool") break;
		await Bun.sleep(1);
		release();
		await expect(stream.answer).rejects.toBeInstanceOf(ModelAborted);
		expect([ran.times, ended, aborted]).toEqual([1, true, true]);
		expect(model.requests).toHaveLength(1);
	});
});

describe("an answer that does not pass the output, over HTTP", () => {
	test("is a masked 500, with no issues (#370)", async () => {
		const Model = serviceOf<ReturnType<typeof fakeModel>>("model");
		class Ask extends useCaseOf({
			name: "Ask",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ city: ctx.string })),
			errors: [ModelOutputInvalid],
			dependencies: { model: Model },
		}) {
			override async execute() {
				const { output } = await this.dependencies.model.generate({
					...ask,
					output: blueprintOf((ctx) => ({ city: ctx.string })),
				});
				return output;
			}
		}
		const Places = commandOf({ name: "Places", useCases: { ask: Ask } });
		const app = applicationOf({
			name: "places",
			commands: { Places },
			outputs: { Api: outputOf({ name: "Api", commands: [Places] }) },
			services: {
				model: () => fakeModel([{ output: {} }, { output: {} }]),
			},
		});
		const { routes } = compileRoutes(
			app.outputs.Api.operations,
			{},
			{ output: { name: "Api", statuses: {} } },
			{ source: "test" },
		);
		const response = await routes[0]?.handle({
			header: (name: string) =>
				name === "content-type" ? "application/json" : undefined,
			param: () => undefined,
			query: () => ({}),
			text: async () => "{}",
		} as never);
		expect(response?.status).toBe(500);
		const body = JSON.parse(response?.body as string);
		expect(body.detail).toBe("Internal error.");
		expect(body.issues).toBeUndefined();
		expect(response?.body).not.toContain("city");
	});
});
