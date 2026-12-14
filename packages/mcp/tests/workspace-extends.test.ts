import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { generate, loadSpec } from "@afora/codegen";
import { type Connected, connect, removeProject } from "./project";
import { appSpec, libSpec, link, memberFiles, workspace } from "./workspace";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

async function open(options: Parameters<typeof workspace>[0] = {}) {
	const { dir, outside } = await workspace(options);
	projects.push(dir, outside);
	const client = await connect({ project: dir });
	clients.push(client);
	return { dir, outside, client };
}

const _codes = (issues: { code: string; path: (string | number)[] }[]) =>
	issues.map(({ code, path }) => `${code}@${path.join(".")}`);

describe("an extends of a workspace package", () => {
	test("afora_spec_validate accepts a spec that extends a workspace package (#279)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_validate");
		expect(result.data, JSON.stringify(result.data)).toEqual({
			valid: true,
			issues: [],
			warnings: [],
		});
	});

	test("afora_spec_read validates the root spec against the workspace package (#279)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_read");
		expect(result.data.issues, JSON.stringify(result.data.issues)).toEqual([]);
	});

	test("afora_generate writes the files the CLI would, importing the package by name (#279)", async () => {
		const { dir, client } = await open();
		const loaded = await loadSpec(join(dir, "afora.json"));
		const expected = generate(loaded.spec, loaded.extended);
		const result = await client.call("afora_generate", { dryRun: true });
		expect(result.data.generated, JSON.stringify(result.data)).toBe(true);
		const files = result.data.files as { path: string; contents: string }[];
		expect(files.map((file) => file.path).sort()).toEqual(
			expected.map((file) => file.path).sort(),
		);
		for (const file of expected) {
			expect(files.find((f) => f.path === file.path)?.contents).toBe(
				file.contents,
			);
		}
		const application = files.find((file) =>
			file.path.endsWith("application.ts"),
		)?.contents as string;
		expect(application).toContain('import { App as LibApp } from "@acme/lib";');
		expect(application).toContain("extends: [LibApp]");
	});

	test("afora_generate writes them to disk, the same as with a dry run (#279)", async () => {
		const { dir, client } = await open();
		const result = await client.call("afora_generate", { typecheck: false });
		expect(result.data.generated, JSON.stringify(result.data)).toBe(true);
		expect(
			await readFile(join(dir, "src/domain/application.ts"), "utf8"),
		).toContain('from "@acme/lib"');
	});

	test("a workspace package that extends another one, by name and by path, is validated and generated (#279)", async () => {
		const { client } = await open({
			lib: { ...libSpec, extends: ["@acme/base", "./more"] },
			files: {
				...memberFiles("packages/base", "@acme/base", {
					version: 1,
					name: "base",
					output: { dir: "src/domain" },
					properties: { Cep: { base: "string" } },
				}),
				"packages/lib/more/afora.json": JSON.stringify({
					version: 1,
					name: "more",
					output: { dir: "src/domain" },
				}),
			},
			links: [["@acme/base", "../../packages/base"]],
			app: {
				...appSpec,
				blueprints: { Order: { fields: { address: "Address", cep: "Cep" } } },
			},
		});
		const validated = await client.call("afora_spec_validate");
		expect(validated.data, JSON.stringify(validated.data)).toEqual({
			valid: true,
			issues: [],
			warnings: [],
		});
		const generated = await client.call("afora_generate", { dryRun: true });
		expect(generated.data.generated, JSON.stringify(generated.data)).toBe(true);
	});

	test("a link in node_modules that leaves the project is still refused, (#279)", async () => {
		const { dir, outside, client } = await open();
		await writeFile(
			join(outside, "package.json"),
			JSON.stringify({
				name: "@acme/out",
				exports: { "./afora.json": "./afora.json" },
			}),
		);
		await writeFile(
			join(outside, "afora.json"),
			JSON.stringify({ version: 1, name: "OUTSIDE-SPEC" }),
		);
		await link(dir, "@acme/out", outside);
		const result = await client.call("afora_spec_validate", {
			spec: { ...appSpec, extends: ["@acme/out"] },
		});
		expect(result.data.valid).toBe(false);
		expect(result.data.issues.length).toBeGreaterThan(0);
		const text = JSON.stringify(result.data);
		expect(text).not.toContain("OUTSIDE-SPEC");
		expect(text).not.toContain(outside);
	});
});
