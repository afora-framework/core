import { afterAll, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { Value } from "typebox/value";
import { stages } from "../../ai/src/index";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const AI = resolve(import.meta.dir, "../../ai/src");

const spec = {
	version: 1,
	name: "desk",
	output: { dir: "src/domain" },
	provider: "inMemory",
	services: { model: { import: "../services.ts#model" } },
	useCases: {
		Ask: {
			input: { fields: { question: "string" } },
			response: { fields: { answer: "string" } },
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
	commands: { Desk: { useCases: { ask: "Ask" } } },
	outputs: {
		Assistant: {
			commands: ["Desk"],
			pipe: [{ sink: "modelTools", options: { include: ["Desk.ask"] } }],
		},
	},
} as unknown as Spec;

const catalog = {
	stages: stages.map((stage) => ({
		...stage,
		module: join(AI, "index.ts"),
	})),
};

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

test("a model as a service and `modelTools` as a stage: checked, generated, run, described and extracted back (#370)", async () => {
	expect(validateSpec(spec, {}, catalog)).toEqual([]);
	expect(Value.Check(specSchema, spec)).toBe(true);
	const dir = await makeProject(generate(spec, {}, catalog), {
		"src/services.ts": `import { fakeModel } from ${JSON.stringify(join(AI, "testing.ts"))};
export const model = () => fakeModel([{ text: "Paris." }]);
`,
	});
	projects.push(dir);
	const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
	expect(tsc.output).toBe("");
	const { App } = await import(join(dir, "src/domain/index.ts"));
	expect(await App.useCases.Ask.run({ question: "France?" })).toEqual({
		answer: "Paris.",
	});
	const built = App.outputs.Assistant.build();
	const [tool] = built.for({ principal: null });
	expect(tool.name).toBe("desk_ask");
	expect(App.describe().outputs.Assistant.pipe).toEqual([
		{ kind: "sink", name: "modelTools", options: { include: ["Desk.ask"] } },
	]);
	const extracted = extractSpec(App, {
		imports: { "services.model": "../services.ts#model" },
		...catalog,
	});
	expect(extracted.services).toEqual(spec.services as never);
	expect(extracted.outputs?.Assistant?.pipe).toEqual(
		spec.outputs?.Assistant?.pipe as never,
	);
	expect(normalizeSpec(extracted).useCases?.Ask).toMatchObject(
		normalizeSpec(spec).useCases?.Ask as object,
	);
}, 120_000);
