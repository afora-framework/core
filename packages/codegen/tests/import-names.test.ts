import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** A view whose keys are made by the exports `names` of one module, and a use case written as its default export. */
const spec = (names: readonly string[]): Spec => ({
	version: 1,
	name: "blog",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: { Post: { fields: { title: "string" } } },
	views: {
		PostView: {
			of: "Post",
			fields: Object.fromEntries(
				names.map((name, index) => [
					`key${index}`,
					{
						run: `run${index}`,
						fn: { import: `../labels.ts#${name}` },
						returns: "string",
					},
				]),
			),
		},
	},
	useCases: {
		Ping: {
			input: { fields: {} },
			response: { fields: { done: "boolean" } },
			implementation: { import: "../ping.ts#default" },
		},
	},
	commands: { Posts: { useCases: { ping: "Ping" } } },
});

describe("an import of an export named with a reserved word", () => {
	test("is bound to another name, so that the generated code compiles", async () => {
		const names = ["default", "class", "await", "eval", "enum", "null"];
		const given = spec([...names, "label"]);
		expect(validateSpec(given)).toEqual([]);
		const files = generate(given);
		const views = files.find(({ path }) => path.endsWith("/views.ts"));
		for (const name of names) {
			expect(views?.contents).toContain(`${name} as ${name}2`);
		}
		expect(views?.contents).toMatch(/\blabel\b(?! as)/);
		const dir = await makeProject(files, {
			"src/labels.ts": `export const label = () => "x";\nexport { ${names.map((name) => `label as ${name}`).join(", ")} };\n`,
			"src/ping.ts": `import { PingBase } from "./domain/ping.use-case";\n\nexport default class Ping extends PingBase {\n\toverride async execute() {\n\t\treturn { done: true };\n\t}\n}\n`,
		});
		projects.push(dir);
		const checked = await run(dir, "bunx", "tsc", "--noEmit", "-p", ".");
		expect(checked).toMatchObject({ code: 0 });
		const domain = await import(join(dir, "src/domain/index.ts"));
		expect(await domain.App.commands.Posts.run("ping", {})).toEqual({
			done: true,
		});
	});
});
