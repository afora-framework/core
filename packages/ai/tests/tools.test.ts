import { describe, expect, test } from "bun:test";
import {
	InvalidModelDeclaration,
	ModelAborted,
	ModelAnswerCut,
	type ModelMessage,
	type ModelTool,
	type ModelToolCall,
	type ModelTools,
	ModelTransportFailed,
	modelOf,
	modelTools,
	toolsOf,
} from "@afora/ai";
import { type FakeReply, fakeModel } from "@afora/ai/testing";
import {
	blueprintOf,
	commandOf,
	ExceptionLayers,
	exceptionOf,
	InvalidOutputStage,
	listOf,
	outputOf,
	type Principal,
	useCaseOf,
} from "@afora/core";

/** A password hash, as stored: its marked part must never reach the model. */
const SECRET = "$argon2id$v=19$m=65536,t=2,p=1$TUFSS0VEc2FsdA$TUFSS0VEU0VDUkVU";

/** What the use cases changed, and who the use case saw. */
const store: { notes: { owner: string; team: string; text: string }[] } = {
	notes: [],
};
const seen: unknown[] = [];

const Declared = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Declared",
	message: "Not possible.",
});

class Write extends useCaseOf({
	name: "Write",
	blueprint: blueprintOf((ctx) => ({
		owner: ctx.string,
		team: ctx.string,
		text: ctx.string,
	})),
	response: blueprintOf((ctx) => ({ count: ctx.number })),
	context: blueprintOf((ctx) => ({ team: ctx.string, by: ctx.string })),
	access: {
		scopes: ["write"],
		tenant: { context: "team" },
		owner: { input: "owner" },
		context: { by: "subject" },
	},
}) {
	override async execute() {
		seen.push({ by: this.context.by, team: this.context.team });
		store.notes.push({ ...this.input, team: this.context.team });
		return { count: store.notes.length };
	}
}

const Vault = blueprintOf((ctx) => ({
	name: ctx.string,
	password: ctx.password,
}));
const stored = () => ({ name: "a", password: SECRET as never });

class Read extends useCaseOf({
	name: "Read",
	blueprint: blueprintOf(() => ({})),
	response: Vault,
	access: { public: true },
}) {
	override async execute() {
		return stored();
	}
}
class List extends useCaseOf({
	name: "List",
	blueprint: blueprintOf(() => ({})),
	response: listOf(Vault),
	access: { public: true },
}) {
	override async execute() {
		return [stored()];
	}
}
class Break extends useCaseOf({
	name: "Break",
	blueprint: blueprintOf((ctx) => ({ how: ctx.string })),
	response: Vault,
	errors: [Declared],
	access: { public: true },
}) {
	override async execute() {
		if (this.input.how === "declared") throw new Declared({ source: "Break" });
		if (this.input.how === "crash") throw new Error(SECRET);
		return { name: 1 as never, password: SECRET as never };
	}
}
class Big extends useCaseOf({
	name: "Big",
	blueprint: blueprintOf((ctx) => ({ size: ctx.number })),
	response: blueprintOf((ctx) => ({ text: ctx.string })),
	access: { public: true },
}) {
	override async execute() {
		return { text: "x".repeat(this.input.size) };
	}
}

const Notes = commandOf({
	name: "Notes",
	useCases: { write: Write, read: Read, list: List, break: Break, big: Big },
});

const sink = (options: Parameters<typeof modelTools>[0]) =>
	outputOf({
		name: "Tools",
		commands: [Notes],
		pipe: [modelTools(options)],
	}).build() as ModelTools;

const ALL = [
	"Notes.write",
	"Notes.read",
	"Notes.list",
	"Notes.break",
	"Notes.big",
];
const built = sink({ include: ALL });
const ada: Principal = {
	subject: "ada",
	scopes: [],
	tenants: { blue: ["write"] },
};
const forAda = () =>
	toolsOf(built, { principal: ada, context: { team: "blue" } });

const ask = {
	model: "fast",
	messages: [{ role: "user", content: "Go." }],
} as const;
const call = (name: string, input: unknown = {}, id = "c1"): ModelToolCall => ({
	id,
	name,
	input,
});
const calls = (...toolCalls: ModelToolCall[]): FakeReply => ({ toolCalls });
const done: FakeReply = { text: "done" };

/** The tool messages of one call, after the model asked for `toolCalls`. */
async function resultsOf(
	tools: readonly ModelTool[],
	...toolCalls: ModelToolCall[]
) {
	const model = fakeModel([calls(...toolCalls), done]);
	const answer = await model.generate({ ...ask, tools });
	const results = answer.messages.filter(
		(message): message is Extract<ModelMessage, { role: "tool" }> =>
			message.role === "tool",
	);
	return { model, answer, results };
}
const problemOfResult = (result: { content: string } | undefined) =>
	JSON.parse(result?.content ?? "null") as { status: number; title: string };

const hand = (name: string, run: ModelTool["run"]): ModelTool => ({
	name,
	description: name,
	inputSchema: { type: "object" },
	run,
});

const failureOf = async (work: Promise<unknown>) => {
	try {
		await work;
	} catch (error) {
		return error as Error;
	}
	throw new Error("Expected a failure.");
};

const note = { owner: "ada", team: "blue", text: "hi" };

describe("tools", () => {
	test("run, and their results go back until the model answers (#370)", async () => {
		store.notes = [];
		const { model, answer } = await resultsOf(
			forAda(),
			call("notes_write", note),
		);
		expect(store.notes).toHaveLength(1);
		expect(answer.output).toBe("done");
		expect(answer.turns).toBe(2);
		expect(answer.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
		expect(answer.messages).toEqual([
			{
				role: "assistant",
				content: "",
				toolCalls: [call("notes_write", note)],
			},
			{ role: "tool", toolCallId: "c1", content: '{"count":1}' },
			{ role: "assistant", content: "done" },
		]);
		expect(model.requests[1]?.messages).toEqual([
			...ask.messages,
			...answer.messages.slice(0, 2),
		]);
	});

	test("the caller gives who calls, never the model (#370)", async () => {
		store.notes = [];
		seen.length = 0;
		const mallory = {
			...note,
			principal: { subject: "root", scopes: ["write"] },
			context: { team: "red" },
			userId: "root",
		};
		const { results } = await resultsOf(forAda(), call("notes_write", mallory));
		expect(problemOfResult(results[0]).status).toBe(400);
		expect(store.notes).toEqual([]);
		await resultsOf(forAda(), call("notes_write", note));
		expect(seen).toEqual([{ by: "ada", team: "blue" }]);
		expect(() => built.for({} as never)).toThrow(InvalidModelDeclaration);
		expect(() => built.for({ principal: undefined as never })).toThrow(
			InvalidModelDeclaration,
		);
		const anonymous = built.for({ principal: null, context: { team: "blue" } });
		const refused = await resultsOf(anonymous, call("notes_write", note));
		expect(problemOfResult(refused.results[0]).status).toBe(401);
	});

	test.each([
		["scope", { subject: "ada", scopes: [] }, "blue", note],
		["owner", ada, "blue", { ...note, owner: "bob" }],
		["tenant", ada, "red", note],
	])(
		"what the %s does not allow is a problem, and nothing changes (#370)",
		async (_, principal, team, input) => {
			store.notes = [];
			const tools = toolsOf(built, { principal, context: { team } });
			const { results, answer } = await resultsOf(
				tools,
				call("notes_write", input),
			);
			expect(results[0]?.isError).toBe(true);
			expect(problemOfResult(results[0]).status).toBe(403);
			expect(answer.output).toBe("done");
			expect(store.notes).toEqual([]);
		},
	);

	test("only the operations listed are offered, and the list is required (#370)", async () => {
		const only = toolsOf(sink({ include: ["Notes.read"] }), {
			principal: ada,
		});
		expect(only.map((tool) => tool.name)).toEqual(["notes_read"]);
		for (const options of [undefined, {}, { include: [] }]) {
			expect(() => sink(options as never)).toThrow(InvalidOutputStage);
		}
		expect(() => sink({ include: ["Notes.gone"] })).toThrow("Notes.gone");
		store.notes = [];
		const { results, answer } = await resultsOf(
			only,
			call("notes_write", note),
		);
		expect(problemOfResult(results[0])).toMatchObject({
			status: 404,
			title: "NotFound",
		});
		expect(results[0]?.isError).toBe(true);
		expect(store.notes).toEqual([]);
		expect(answer.output).toBe("done");
	});

	test("a name no provider takes is refused when declared (#370)", async () => {
		for (const prefix of ["x".repeat(60), "a."]) {
			expect(() => sink({ include: ["Notes.write"], prefix })).toThrow(
				prefix === "a." ? "prefix" : "Notes.write",
			);
		}
		const run = async () => ({ content: "" });
		for (const tools of [
			[hand("a.b", run)],
			[hand("x".repeat(65), run)],
			[hand("same", run), hand("same", run)],
			[{ ...hand("norun", run), run: undefined as never }],
		]) {
			const model = fakeModel([done]);
			const error = await failureOf(model.generate({ ...ask, tools }));
			expect(error).toBeInstanceOf(InvalidModelDeclaration);
			expect(model.requests).toHaveLength(0);
		}
	});

	test("no sensitive value reaches the model (#370)", async () => {
		const model = fakeModel([
			calls(
				call("notes_read", {}, "c1"),
				call("notes_list", {}, "c2"),
				call("notes_break", { how: "declared" }, "c3"),
				call("notes_break", { how: "crash" }, "c4"),
				call("notes_break", { how: "response" }, "c5"),
				call("notes_break", {}, "c6"),
			),
			done,
		]);
		const answer = await model.generate({ ...ask, tools: forAda() });
		const sent = JSON.stringify([model.requests, answer]);
		expect(sent).toContain("********");
		expect(sent).toContain("Declared");
		expect(sent).not.toContain("TUFSS0VE");
		expect(sent).not.toContain("argon2");
	});

	test("a list goes to the model as the list, not wrapped (#370)", async () => {
		const { results } = await resultsOf(forAda(), call("notes_list"));
		expect(results[0]?.content).toBe('[{"name":"a","password":"********"}]');
	});

	test("results are tool results, cut at 20,000 characters (#370)", async () => {
		const { model, results } = await resultsOf(
			forAda(),
			call("notes_big", { size: 30_000 }),
		);
		expect(results[0]?.content).toHaveLength(20_000);
		expect(results[0]?.content.endsWith("\n[cut]")).toBe(true);
		expect(model.requests[1]?.system).toBeUndefined();
		expect(model.requests[1]?.messages.map(({ role }) => role)).toEqual([
			"user",
			"assistant",
			"tool",
		]);
		const emoji = hand("emoji", async () => ({ content: "😀".repeat(20_000) }));
		const second = await resultsOf([emoji], call("emoji"));
		expect(second.results[0]?.content.isWellFormed()).toBe(true);
		expect(second.results[0]?.content.length).toBeLessThanOrEqual(20_000);
	});

	test("calls of one turn run one by one, each answered once (#370)", async () => {
		const order: string[] = [];
		const slow = hand("slow", async (input) => {
			const { id, wait } = input as { id: string; wait: number };
			order.push(`start ${id}`);
			await Bun.sleep(wait);
			order.push(`end ${id}`);
			return { content: id };
		});
		const { results } = await resultsOf(
			[slow],
			call("slow", { id: "a", wait: 10 }, "c1"),
			call("slow", { id: "b", wait: 1 }, "c2"),
		);
		expect(order).toEqual(["start a", "end a", "start b", "end b"]);
		expect(results.map((one) => [one.toolCallId, one.content])).toEqual([
			["c1", "a"],
			["c2", "b"],
		]);
		for (const twice of [
			calls(call("slow", {}, "c1"), call("slow", {}, "c1")),
			calls(call("slow", {}, "")),
		]) {
			order.length = 0;
			const model = fakeModel([twice, done]);
			const error = await failureOf(model.generate({ ...ask, tools: [slow] }));
			expect(error).toBeInstanceOf(ModelTransportFailed);
			expect(order).toEqual([]);
		}
	});

	test("a tool that throws says nothing of why (#370)", async () => {
		const bad = hand("bad", async () => {
			throw new Error(SECRET);
		});
		const odd = hand("odd", async () => ({ content: 1 as never }));
		const { model, results } = await resultsOf(
			[bad, odd],
			call("bad", {}, "c1"),
			call("odd", {}, "c2"),
		);
		expect(results.map((one) => problemOfResult(one).status)).toEqual([
			500, 500,
		]);
		expect(JSON.stringify(model.requests)).not.toContain(SECRET);
	});

	test("an abort stops between tools, and a started one ends (#370)", async () => {
		const controller = new AbortController();
		const ran: string[] = [];
		const first = hand("first", async (_, { signal }) => {
			expect(signal).toBe(controller.signal);
			controller.abort();
			await Bun.sleep(5);
			ran.push("first");
			return { content: "" };
		});
		const second = hand("second", async () => {
			ran.push("second");
			return { content: "" };
		});
		const model = fakeModel([
			calls(call("first", {}, "c1"), call("second", {}, "c2")),
			done,
		]);
		const error = await failureOf(
			model.generate({
				...ask,
				tools: [first, second],
				signal: controller.signal,
			}),
		);
		expect(error).toBeInstanceOf(ModelAborted);
		expect(ran).toEqual(["first"]);
		expect(model.requests).toHaveLength(1);
	});

	test("`output` is checked on the final answer only (#370)", async () => {
		const model = fakeModel([
			{ toolCalls: [call("notes_read")], text: "Let me look." },
			{ output: { city: "Paris" } },
		]);
		const answer = await model.generate({
			...ask,
			tools: forAda(),
			output: blueprintOf((ctx) => ({ city: ctx.string })),
		});
		expect(answer.output).toEqual({ city: "Paris" });
		expect(answer.turns).toBe(2);
	});

	test("the tools of a cut answer never run (#370)", async () => {
		let ran = 0;
		const count = hand("count", async () => ({ content: `${++ran}` }));
		const cut = modelOf({
			name: "cut",
			models: { fast: 1 },
			backend: {
				request: async () => ({
					text: "",
					toolCalls: [call("count")],
					model: "m",
					usage: { inputTokens: 1, outputTokens: 1 },
					end: "length",
				}),
				stream: async function* () {},
			},
		});
		const error = await failureOf(cut.generate({ ...ask, tools: [count] }));
		expect(error).toBeInstanceOf(ModelAnswerCut);
		expect(ran).toBe(0);
	});
});
