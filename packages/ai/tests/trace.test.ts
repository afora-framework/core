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
			services: { model: () => fakeModel(script) },
		});
		const error = await app.commands.Talk.run("ask", { question: SECRET }).then(
			() => undefined,
			(thrown: unknown) => thrown,
		);
		expect(error !== undefined).toBe(fails);
		expect(trace.spans.map((span) => span.name)).toContain(
			"service model.generate",
		);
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
