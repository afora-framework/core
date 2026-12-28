/**
 * A run by hand of the adapter against the real API, which costs money:
 * `ANTHROPIC_API_KEY=... bun packages/ai/scripts/anthropic-live.ts <model id>`.
 * It prints how each case ended, its tokens, and no text.
 */
import { blueprintOf } from "@afora/core";
import { anthropicModel } from "../src/anthropic/model";

const id = process.argv[2];
if (!process.env.ANTHROPIC_API_KEY || !id) {
	console.error(
		"Set ANTHROPIC_API_KEY and give a model id. This run is paid and is never made by CI.",
	);
	process.exit(1);
}

const model = anthropicModel({ models: { fast: { id } } });
const ask = {
	model: "fast",
	messages: [{ role: "user", content: "What is the capital of France?" }],
	limits: { maxTokens: 4000 },
} as const;
const capital = {
	name: "capital_of",
	description: "The capital of a country.",
	inputSchema: {
		type: "object",
		properties: { country: { type: "string", maxLength: 60 } },
		required: ["country"],
		additionalProperties: false,
	},
	run: async () => ({ content: '"Paris"' }),
};

const cases = {
	text: () => model.generate(ask),
	output: () =>
		model.generate({
			...ask,
			output: blueprintOf((ctx) => ({ city: ctx.text, people: ctx.integer })),
		}),
	tool: () => model.generate({ ...ask, tools: [capital] }),
	stream: () => model.stream({ ...ask, tools: [capital] }).answer,
};

for (const [name, run] of Object.entries(cases)) {
	try {
		const { turns, usage } = await run();
		console.log(name, "ok", JSON.stringify({ turns, ...usage }));
	} catch (error) {
		const { name: kind, details } = error as Error & { details?: object };
		const { status, code } = (details ?? {}) as Record<string, unknown>;
		console.log(name, kind, JSON.stringify({ status, code }));
		process.exitCode = 1;
	}
}
