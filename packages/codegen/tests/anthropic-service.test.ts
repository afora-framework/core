import { afterAll, expect, spyOn, test } from "bun:test";
import { join, resolve } from "node:path";
import { Value } from "typebox/value";
import { services } from "../../ai/src/anthropic";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const ENTRY = resolve(import.meta.dir, "../../ai/src/anthropic.ts");

const spec = {
	version: 1,
	name: "desk",
	output: { dir: "src/domain" },
	provider: "inMemory",
	services: {
		model: {
			use: "anthropicModel",
			options: {
				models: { fast: { id: "claude-haiku-5-5", maxTokens: 2000 } },
				limits: {
					calls: { max: 5, per: "context.team", window: { days: 1 } },
				},
				timeoutMs: 5000,
			},
		},
	},
	useCases: {
		Ask: {
			input: { fields: { question: "string" } },
			response: { fields: { answer: "string" } },
			context: { fields: { team: "string" } },
			implementation: {
				steps: [
					{
						service: "model.generate",
						args: [
							{
								model: "fast",
								messages: [{ role: "user", content: "$input.question" }],
							},
						],
						as: "answer",
					},
					{ return: { answer: "$answer.text" } },
				],
			},
		},
	},
} as unknown as Spec;

const catalog = {
	services: services.map((service) => ({ ...service, module: ENTRY })),
};

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

test("`anthropicModel` in afora.json: checked, generated, run and extracted back (#492)", async () => {
	expect(validateSpec(spec, {}, catalog)).toEqual([]);
	expect(Value.Check(specSchema, spec)).toBe(true);
	const unknown = structuredClone(spec) as unknown as {
		services: { model: { options: Record<string, unknown> } };
	};
	unknown.services.model.options.apiKey = "sk-ant-in-a-file";
	expect(validateSpec(unknown as unknown as Spec, {}, catalog)).not.toEqual([]);

	const dir = await makeProject(generate(spec, {}, catalog));
	projects.push(dir);
	const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
	expect(tsc.output).toBe("");

	const { App } = await import(join(dir, "src/domain/index.ts"));
	const key = process.env.ANTHROPIC_API_KEY;
	process.env.ANTHROPIC_API_KEY = "sk-ant-test";
	const fetched = spyOn(globalThis, "fetch").mockImplementation((async () =>
		Response.json({
			model: "claude-haiku-5-5",
			content: [{ type: "text", text: "Paris." }],
			stop_reason: "end_turn",
			usage: { input_tokens: 3, output_tokens: 2 },
		})) as unknown as typeof fetch);
	try {
		expect(
			await App.useCases.Ask.run(
				{ question: "France?" },
				{ context: { team: "a" } },
			),
		).toEqual({ answer: "Paris." });
		expect(fetched).toHaveBeenCalledTimes(1);
	} finally {
		fetched.mockRestore();
		if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
		else process.env.ANTHROPIC_API_KEY = key;
	}

	const extracted = extractSpec(App, catalog);
	expect(extracted.services).toEqual(spec.services as never);
	expect(normalizeSpec(extracted).useCases?.Ask).toMatchObject(
		normalizeSpec(spec).useCases?.Ask as object,
	);
}, 60_000);
