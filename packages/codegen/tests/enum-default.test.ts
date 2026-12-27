import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { extractSpec, generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const spec: Spec = {
	version: 1,
	name: "clinic",
	output: { dir: "src/domain" },
	provider: "inMemory",
	properties: { Ward: { enum: ["north", "south"], default: "south" } },
	entities: {
		Patient: {
			fields: {
				name: "text",
				diagnosis: { enum: ["CKD", "AKI"], name: "Diagnosis", default: "AKI" },
				ward: "Ward",
				status: { enum: ["active", "discharged"] },
			},
		},
	},
	repositories: { Patients: { entity: "Patient", actions: ["create"] } },
	useCases: { CreatePatient: { generic: "create", repository: "Patients" } },
	commands: { Clinic: { useCases: { admit: "CreatePatient" } } },
};

describe("an enum with a default in the generated create", () => {
	test("the generated create type-checks without the key and gives the default, and the spec round-trips (#554)", async () => {
		expect(validateSpec(spec)).toEqual([]);
		const dir = await makeProject(generate(spec), {
			"src/main.ts": `import { App } from "./domain";
const { item } = await App.commands.Clinic.run("admit", { name: "Ana", status: "active" });
console.log(JSON.stringify([item.diagnosis, item.ward]));
// @ts-expect-error: status has no default
export const missing = () => App.commands.Clinic.run("admit", { name: "Ana" });
`,
		});
		projects.push(dir);
		const checked = await run(dir, "bun", "check");
		expect(checked).toMatchObject({ code: 0 });
		const ran = await run(dir, "bun", "src/main.ts");
		expect(ran.output.trim()).toBe('["AKI","south"]');
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const again = extractSpec(App) as Spec;
		expect(again.entities?.Patient).toMatchObject({
			fields: { diagnosis: { default: "AKI" } },
		});
		expect(again.useCases?.CreatePatient).toMatchObject({ generic: "create" });
	}, 60_000);
});
