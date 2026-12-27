import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	validateSpec,
} from "../src";
import { makeProject, removeProject } from "./project";

const spec: Spec = {
	version: 1,
	name: "probed",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: { Note: { fields: { title: "string" } } },
	repositories: { Notes: { entity: "Note", actions: ["create"] } },
	useCases: {
		Health: { generic: "health" },
		Ready: { generic: "ready", options: { timeoutMs: 500 } },
	},
	commands: { Probes: { useCases: { health: "Health", ready: "Ready" } } },
	outputs: {
		Api: { commands: ["Probes"], access: { required: true }, pipe: [] },
	},
};

const dirs: string[] = [];
afterAll(async () => {
	for (const dir of dirs) await removeProject(dir);
});

describe("health and ready in afora.json", () => {
	test("they need no repository, and the generated code extracts back unchanged (#680)", async () => {
		expect(validateSpec(spec)).toEqual([]);
		const files = generate(spec);
		const dir = await makeProject(files);
		dirs.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		expect(
			App.outputs.Api.operations.map(
				(operation: { route: { path: string } }) => operation.route.path,
			),
		).toEqual(["/health", "/ready"]);
		const extracted = extractSpec(App, { outputDir: "src/domain" });
		expect(validateSpec(extracted)).toEqual([]);
		expect(extracted.useCases).toEqual(spec.useCases);
		expect(normalizeSpec(extracted)).toEqual(normalizeSpec(spec));
		expect(generate(extracted)).toEqual(files);
	});

	test("a repository, limits or an option they do not take is refused (#680)", () => {
		const issuesOf = (useCase: object) =>
			validateSpec({
				...spec,
				useCases: { ...spec.useCases, Health: useCase },
			} as Spec).map((issue) => issue.code);
		expect(issuesOf({ generic: "health", repository: "Notes" })).toContain(
			"unknown_key",
		);
		expect(
			issuesOf({ generic: "health", options: { timeoutMs: 1 } }),
		).toContain("invalid_option");
	});
});
