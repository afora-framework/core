/**
 * A run by hand of the adapter against the real API, which costs money:
 * `OPENROUTER_API_KEY=... bun packages/ai/scripts/openrouter-live.ts <model id> [fallback id]`.
 * It prints how each case ended, the model that answered, its tokens and cost,
 * and no text.
 */
import { blueprintOf } from "@afora/core";
import { openRouterModel } from "../src/openrouter/model";

const [id, fallback] = process.argv.slice(2);
if (!process.env.OPENROUTER_API_KEY || !id) {
	console.error(
		"Set OPENROUTER_API_KEY and give a model id. This run is paid and is never made by CI.",
	);
	process.exit(1);
}

const model = openRouterModel({
	models: { fast: { id, ...(fallback ? { fallback: [fallback] } : {}) } },
});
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
		const { turns, usage, model: answered } = await run();
		console.log(name, "ok", JSON.stringify({ answered, turns, ...usage }));
	} catch (error) {
		const { name: kind, details } = error as Error & { details?: object };
		const { status, code } = (details ?? {}) as Record<string, unknown>;
		console.log(name, kind, JSON.stringify({ status, code }));
		process.exitCode = 1;
	}
}
