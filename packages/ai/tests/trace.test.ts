import { expect, test } from "bun:test";
import { Model, type ModelService } from "@afora/ai";
import { type FakeReply, fakeModel } from "@afora/ai/testing";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	memoryLogProvider,
	memoryTracer,
	useCaseOf,
} from "@afora/core";

const SECRET = "MARKED-SECRET-5d2e";

const call: FakeReply = {
	toolCalls: [{ id: "c1", name: "lookup", input: { q: SECRET } }],
	text: SECRET,
};

/** Every way a call of a model ends, and whether it fails. */
const ENDS: readonly [string, FakeReply[], boolean][] = [
	["a text", [{ text: SECRET }], false],
	["a tool turn", [call, { text: SECRET }], false],
	["a refusal", [{ refusal: true }], true],
	["a cut answer", [{ cut: true, text: SECRET }], true],
	["an output invalid to the end", [{ text: SECRET }, { text: SECRET }], true],
	["a transport error", [{ error: new Error(SECRET) }], true],
	["too many turns", [call, call], true],
];

test.each(ENDS)(
	"no span, log or error holds a word of the call: %s (#370)",
	async (end, script, fails) => {
		const trace = memoryTracer();
		const logs = memoryLogProvider();
		const invalid = end === "an output invalid to the end";
		class Ask extends useCaseOf({
			name: "Ask",
			blueprint: blueprintOf((ctx) => ({ question: ctx.string })),
			response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
			access: { public: true },
			dependencies: { model: Model },
		}) {
			override async execute() {
				const model = this.dependencies.model as ModelService;
				await model.generate({
					model: "fast",
					system: SECRET,
					messages: [{ role: "user", content: this.input.question }],
					tools: [
						{
							name: "lookup",
							description: SECRET,
							inputSchema: { type: "object" },
							run: async () => ({ content: SECRET }),
						},
					],
					...(invalid
						? { output: blueprintOf((ctx) => ({ city: ctx.string })) }
						: {}),
					limits: { turns: 2 },
				});
				return { ok: true };
			}
		}
		const Talk = commandOf({ name: "Talk", useCases: { ask: Ask } });
		const app = applicationOf({
			name: "talk",
			commands: { Talk },
			trace,
			log: { level: "debug", providers: [logs] },
			services: { model: (scope) => fakeModel(script, { scope }) },
		});
		const error = await app.commands.Talk.run("ask", { question: SECRET }).then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect(error !== undefined).toBe(fails);
		const own = trace.spans.filter((span) => span.name === "ai.generate");
		expect(own).toHaveLength(1);
		expect(own[0]?.parent?.name).toBe("use-case Ask");
		expect(own[0]?.status).toBe(fails ? "error" : "ok");
		expect(own[0]?.attributes).toMatchObject({
			"afora.model.provider": "fake",
			"afora.model.alias": "fast",
		});
		const seen = [
			JSON.stringify(trace.spans, (key, value) =>
				key === "parent" ? undefined : value,
			),
			JSON.stringify(logs.entries),
			String(error),
			JSON.stringify(error ?? null),
			Bun.inspect(error),
		].join("\n");
		expect(seen).not.toContain(SECRET);
	},
);

const ask = {
	model: "fast",
	messages: [{ role: "user", content: SECRET }],
} as const;

/** A traced application whose use case calls the model as `work` says. */
function traced(
	script: FakeReply[] | (() => Promise<FakeReply>),
	work: (model: ModelService) => Promise<unknown>,
) {
	const trace = memoryTracer();
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		access: { public: true },
		dependencies: { model: Model },
	}) {
		override async execute() {
			await work(this.dependencies.model as ModelService);
			return { ok: true };
		}
	}
	const Talk = commandOf({ name: "Talk", useCases: { ask: Ask } });
	const app = applicationOf({
		name: "talk",
		commands: { Talk },
		trace,
		services: { model: (scope) => fakeModel(script, { scope }) },
	});
	const done = app.commands.Talk.run("ask", {});
	const spans = () => trace.spans.filter((span) => span.name.startsWith("ai."));
	return { done, spans };
}

test("two calls at once have a span each, with their own counts (#370)", async () => {
	let asked = 0;
	const { done, spans } = traced(
		async () => {
			const one = ++asked;
			// The first to start is the last to end.
			await Bun.sleep(one === 1 ? 15 : 1);
			return {
				text: SECRET,
				usage: { inputTokens: one, outputTokens: one * 10 },
			};
		},
		(model) => Promise.all([model.generate(ask), model.stream(ask).answer]),
	);
	await done;
	const counted = (name: string, one: number) => [
		name,
		"ok",
		{
			"afora.model.provider": "fake",
			"afora.model.alias": "fast",
			"afora.model.id": "fake-fast",
			"afora.model.input_tokens": one,
			"afora.model.output_tokens": one * 10,
			"afora.model.end": "stop",
			"afora.model.turns": 1,
			"afora.outcome": "ok",
		},
	];
	expect(
		spans().map((span) => [span.name, span.status, span.attributes]),
	).toEqual([counted("ai.generate", 1), counted("ai.stream", 2)]);
});

test.each(["left", "aborted", "of an alias not declared"])(
	"a stream that is %s ends its span (#370)",
	async (how) => {
		const { done, spans } = traced(
			[{ hang: true, text: SECRET }],
			async (model) => {
				const controller = new AbortController();
				const stream = model.stream({
					...ask,
					...(how === "of an alias not declared" ? { model: SECRET } : {}),
					signal: controller.signal,
				});
				if (how === "aborted") controller.abort();
				if (how === "left") for await (const _ of stream) break;
				await stream.answer.catch(() => {});
			},
		);
		await done;
		expect(spans().map((span) => span.status)).toEqual(["error"]);
		expect(spans()[0]?.attributes["afora.exception.name"]).toBe(
			how === "of an alias not declared" ? "UnknownModel" : "ModelAborted",
		);
		expect(JSON.stringify(spans()[0]?.attributes)).not.toContain(SECRET);
	},
);

test("a model without the scope has no span (#370)", async () => {
	const { done, spans } = traced([], async () => {
		await fakeModel([{ text: "x" }]).generate(ask);
	});
	await done;
	expect(spans()).toEqual([]);
});
