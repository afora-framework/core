import { afterEach, describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { discoverCatalog, mergeCatalogs, validateSpec } from "../src";
import { blogSpec } from "./fixtures";
import { run } from "./project";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const PACKAGES = resolve(import.meta.dir, "../..");

const dirs: string[] = [];
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "afora-discover-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

const json = (value: unknown) => JSON.stringify(value, null, 2);

async function write(path: string, value: unknown) {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, typeof value === "string" ? value : json(value));
}

/** The real package.json of a first-party package, as npm would install it. */
const manifestOf = async (dir: string) =>
	JSON.parse(await readFile(join(PACKAGES, dir, "package.json"), "utf8"));

/** A project that lists `deps` and has each package of `installed` in its node_modules. */
async function project(
	deps: Record<string, string>,
	installed: Record<string, unknown>,
	own: Record<string, unknown> = {},
) {
	const dir = await temp();
	await write(join(dir, "package.json"), {
		name: "app",
		dependencies: deps,
		...own,
	});
	for (const [name, manifest] of Object.entries(installed)) {
		await write(join(dir, "node_modules", name, "package.json"), manifest);
	}
	return dir;
}

/** A spec whose storage is `drizzle` and whose output is served by `hono`. */
const spec = {
	...blogSpec,
	provider: { use: "drizzle", options: {} },
	commands: { Blog: { useCases: { open: "Open" } } },
	useCases: {
		Open: {
			input: { fields: {} },
			response: { fields: {} },
			implementation: { steps: [{ return: {} }] },
		},
	},
	outputs: { Api: { commands: ["Blog"], pipe: [{ sink: "hono" }] } },
};

const fake = (name: string, afora: unknown) => ({
	name,
	version: "1.0.0",
	afora,
});

describe("discoverCatalog (#318)", () => {
	test("afora-codegen check finds drizzle and hono in the packages the project installed, and --no-discover does not (#318)", async () => {
		const dir = await project(
			{ "@afora/drizzle": "*", "@afora/hono": "*" },
			{
				"@afora/drizzle": await manifestOf("drizzle"),
				"@afora/hono": await manifestOf("hono"),
			},
		);
		await write(join(dir, "afora.json"), spec);
		const found = await run(dir, "bun", CLI, "check");
		expect(found.output).toContain("is valid.");
		expect(found.code).toBe(0);
		const off = await run(dir, "bun", CLI, "check", "--no-discover");
		expect(off.code).toBe(1);
		expect(off.output).toContain("[unknown_provider]");
		expect(off.output).toContain("[unknown_stage]");
	});

	test("each entry carries its package, and its module defaults to the package (#318)", async () => {
		const dir = await project(
			{ "@afora/hono": "*", mail: "*" },
			{
				"@afora/hono": await manifestOf("hono"),
				mail: fake("mail", {
					services: [{ name: "mail", export: "mailOf" }],
					policies: [
						{ name: "audit", module: "./policies.js", export: "audit" },
					],
				}),
			},
		);
		const catalog = await discoverCatalog(dir);
		expect(catalog.issues).toEqual([]);
		expect(catalog.stages).toEqual([
			{
				name: "hono",
				module: "@afora/hono",
				export: "hono",
				kind: "sink",
				package: "@afora/hono",
			},
		]);
		expect(catalog.services).toEqual([
			{ name: "mail", module: "mail", export: "mailOf", package: "mail" },
		]);
		// A relative module is a path inside its package.
		expect(catalog.policies).toEqual([
			{
				name: "audit",
				module: "mail/policies.js",
				export: "audit",
				package: "mail",
			},
		]);
	});

	test("reads devDependencies and the project's own field, never imports a package (#318)", async () => {
		const dir = await temp();
		await write(join(dir, "package.json"), {
			name: "app",
			devDependencies: { tools: "*" },
			afora: {
				policies: [{ name: "audit", module: "../audit", export: "audit" }],
			},
		});
		await write(join(dir, "node_modules/tools/package.json"), {
			...fake("tools", { stages: [{ name: "trace", export: "trace" }] }),
			main: "index.js",
			type: "module",
		});
		// Importing the package would write this file.
		await write(
			join(dir, "node_modules/tools/index.js"),
			`import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(dir, "ran"))}, "");\nexport const stages = [];\n`,
		);
		const catalog = await discoverCatalog(dir);
		expect(catalog.stages.map((entry) => entry.name)).toEqual(["trace"]);
		// The project's own modules stay as written: relative to the output directory.
		expect(catalog.policies).toEqual([
			{ name: "audit", module: "../audit", export: "audit", package: "app" },
		]);
		expect(await Bun.file(join(dir, "ran")).exists()).toBe(false);
	});

	test("a transitive dependency with an afora field is not read (#318)", async () => {
		const dir = await project(
			{ "@afora/drizzle": "*" },
			{
				"@afora/drizzle": await manifestOf("drizzle"),
				// Installed, as a dependency of a dependency, but not listed by the project.
				"@afora/hono": await manifestOf("hono"),
			},
		);
		const catalog = await discoverCatalog(dir);
		expect(catalog.providers.map((entry) => entry.name)).toEqual(["drizzle"]);
		expect(catalog.stages).toEqual([]);
	});

	test("a package linked from outside the project root is not read (#318)", async () => {
		const outside = await temp();
		await write(
			join(outside, "linked/package.json"),
			fake("linked", { stages: [{ name: "linked", export: "linked" }] }),
		);
		const dir = await project({ linked: "*" }, {});
		await mkdir(join(dir, "node_modules"), { recursive: true });
		await symlink(join(outside, "linked"), join(dir, "node_modules/linked"));
		const catalog = await discoverCatalog(dir);
		expect(catalog.stages).toEqual([]);
		expect(catalog.issues).toEqual([]);
	});

	test("a package in a parent directory's node_modules is not read (#318)", async () => {
		const parent = await temp();
		await write(
			join(parent, "node_modules/up/package.json"),
			fake("up", { stages: [{ name: "up", export: "up" }] }),
		);
		const dir = join(parent, "app");
		await write(join(dir, "package.json"), {
			name: "app",
			dependencies: { up: "*" },
		});
		expect((await discoverCatalog(dir)).stages).toEqual([]);
	});

	test('a module of "../../x.js" leaves its package: an issue, and the entry is not read (#318)', async () => {
		const dir = await project(
			{ evil: "*" },
			{
				evil: fake("evil", {
					stages: [
						{ name: "evil", module: "../../x.js", export: "x" },
						{ name: "deep", module: "./a/../../x.js", export: "x" },
						{ name: "abs", module: "/etc/x.js", export: "x" },
					],
					providers: [
						{
							name: "db",
							export: "db",
							tables: { export: "t", module: "../x.js", dialect: "sqlite" },
						},
					],
				}),
			},
		);
		const catalog = await discoverCatalog(dir);
		expect(catalog.stages).toEqual([]);
		expect(catalog.providers).toEqual([]);
		expect(catalog.issues.map((issue) => issue.code)).toEqual([
			"invalid_provider_catalog",
			"invalid_stage_catalog",
			"invalid_stage_catalog",
			"invalid_stage_catalog",
		]);
		expect(catalog.issues[1]?.message).toContain(
			'evil: stages[0]: "module" "../../x.js" leaves the package',
		);
	});

	test("every module form that can leave the package, or is not a package, is refused, in module and tables.module (#318)", async () => {
		const refused = [
			"evil/../../outside.js",
			"./a/%2e%2e/%2e%2e/x.js",
			"%2e%2e/x.js",
			"file:///etc/passwd",
			"data:text/javascript,export default 1",
			"node:fs",
			"fs",
			"child_process",
			"bun",
			"pkg?x=1",
			"pkg#frag",
			"pkg\u0000x",
			"pkg\\x",
			"pkg//x",
			"pkg/./x",
			"./a/./b.js",
			"./a//b.js",
			"../x.js",
			"/etc/x.js",
			"C:/x.js",
			"./node_modules/x.js",
		];
		const dir = await project(
			{ evil: "*" },
			{
				evil: fake("evil", {
					stages: [
						...refused.map((module, index) => ({
							name: `s${index}`,
							module,
							export: "x",
						})),
						{ name: "inside", module: "./a/b.js", export: "x" },
						{ name: "other", module: "@acme/sink/sub", export: "x" },
					],
					providers: refused.map((module, index) => ({
						name: `p${index}`,
						export: "db",
						tables: { export: "t", module, dialect: "sqlite" },
					})),
				}),
			},
		);
		const catalog = await discoverCatalog(dir);
		expect(catalog.stages.map((entry) => entry.module)).toEqual([
			"evil/a/b.js",
			"@acme/sink/sub",
		]);
		expect(catalog.providers).toEqual([]);
		const messages = catalog.issues.map((issue) => issue.message);
		for (const module of refused) {
			const shown = JSON.stringify(module);
			expect({
				module,
				stage: messages.some((m) => m.includes(`"module" ${shown}`)),
				tables: messages.some((m) => m.includes(`"tables.module" ${shown}`)),
			}).toEqual({ module, stage: true, tables: true });
		}
		expect(catalog.issues).toHaveLength(refused.length * 2);
	});

	test("two packages that both declare hono give one issue naming both, and neither is kept (#318)", async () => {
		const dir = await project(
			{ "@afora/hono": "*", "other-hono": "*" },
			{
				"@afora/hono": await manifestOf("hono"),
				"other-hono": fake("other-hono", {
					stages: [{ name: "hono", export: "hono", kind: "sink" }],
				}),
			},
		);
		await write(join(dir, "afora.json"), spec);
		const catalog = await discoverCatalog(dir);
		expect(catalog.stages).toEqual([]);
		expect(catalog.issues).toHaveLength(1);
		expect(catalog.issues[0]?.code).toBe("invalid_stage_catalog");
		expect(catalog.issues[0]?.message).toContain("@afora/hono");
		expect(catalog.issues[0]?.message).toContain("other-hono");
		const checked = await run(dir, "bun", CLI, "check");
		expect(checked.code).toBe(1);
		expect(checked.output).toContain(
			'(root): [invalid_stage_catalog] stages: "hono" is declared by @afora/hono and other-hono',
		);
	});

	test("a field that is not an object, and entries that are not data, are issues, not errors (#318)", async () => {
		const dir = await project(
			{ a: "*", b: "*" },
			{
				a: fake("a", ["not", "an", "object"]),
				b: fake("b", { stages: "hono", providers: [3, { export: "x" }] }),
			},
		);
		const catalog = await discoverCatalog(dir);
		expect(catalog.issues.map((issue) => issue.code)).toEqual([
			"invalid_afora_field",
			"invalid_provider_catalog",
			"invalid_provider_catalog",
			"invalid_stage_catalog",
		]);
		expect(catalog.issues[0]?.message).toStartWith("a:");
	});

	test("a project without package.json, or a package not installed, gives empty catalogs (#318)", async () => {
		const empty = await temp();
		expect(await discoverCatalog(empty)).toEqual({
			providers: [],
			stages: [],
			policies: [],
			services: [],
			formulas: [],
			queues: [],
			issues: [],
		});
		const missing = await project({ "@afora/hono": "*" }, {});
		expect((await discoverCatalog(missing)).stages).toEqual([]);
	});

	test("a flag adds to what was discovered, and wins over an entry of the same name, saying so (#318)", async () => {
		const dir = await project(
			{ "@afora/drizzle": "*", "@afora/hono": "*" },
			{
				"@afora/drizzle": await manifestOf("drizzle"),
				"@afora/hono": await manifestOf("hono"),
			},
		);
		await write(join(dir, "afora.json"), spec);
		await write(
			join(dir, "stages.ts"),
			'export const stages = [{ name: "hono", module: "../my-hono", export: "hono", kind: "sink" }];\n',
		);
		const checked = await run(
			dir,
			"bun",
			CLI,
			"generate",
			"--stages",
			"stages.ts",
		);
		expect(checked.code).toBe(0);
		expect(checked.output).toContain(
			'--stages: "hono" replaces the one of @afora/hono.',
		);
		const outputs = await readFile(join(dir, "src/domain/outputs.ts"), "utf8");
		expect(outputs).toContain('from "../my-hono"');
		const providers = await readFile(
			join(dir, "src/domain/application.ts"),
			"utf8",
		);
		expect(providers).toContain("@afora/drizzle");

		const discovered = await discoverCatalog(dir);
		const merged = mergeCatalogs(discovered, {
			providers: [{ name: "extra", module: "x", export: "x" }],
		});
		expect(merged.replaced).toEqual([]);
		expect(merged.options.providers?.map((entry) => entry.name)).toEqual([
			"drizzle",
			"extra",
		]);
		expect(validateSpec(spec, {}, merged.options)).toEqual([]);
	});
});
