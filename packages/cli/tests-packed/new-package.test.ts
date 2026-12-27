/**
 * Each kind of `afora new package` as an author gets it: written by `afora`
 * in a temporary directory, installed with the `@afora/core` of this
 * repository packed from its build (the rest from the registry), then its
 * contract test (`bun test`), its build (`tsc`) and a scan of what its
 * `src/` imports. For the kinds codegen names, the package is packed and
 * installed in a project whose afora.json names it, and `afora check`
 * (from the packed `@afora/cli`) passes with no flag, through the `"afora"`
 * field of its package.json.
 *
 * Run `bun run build:packages` at the root first, then
 * `bun run test:new-package` (as CI does).
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src";
import { PACKAGE_KINDS, type PackageKind } from "../src/scaffold";

const MINUTE = 60_000;
const ROOT = join(import.meta.dir, "../../..");

/** The packages of this repository the test installs, by name, with their directory. */
const WORKSPACE: Readonly<Record<string, string>> = {
	"@afora/core": ".",
	"@afora/codegen": "packages/codegen",
	"@afora/cli": "packages/cli",
};

/** Runs `cmd` in `cwd`; its exit code and its output, standard error included. */
function sh(cmd: readonly string[], cwd: string) {
	const result = Bun.spawnSync([...cmd], {
		cwd,
		env: { ...process.env, NO_COLOR: "1" },
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		code: result.exitCode ?? 1,
		output: `${result.stdout.toString()}${result.stderr.toString()}`,
	};
}

const ok = (result: { code: number; output: string }) => {
	if (result.code !== 0) throw new Error(result.output);
	return result.output;
};

/** Packs the package in `dir` into `dest`; the path of the tarball. */
function pack(dir: string, dest: string): string {
	const packed = sh(
		["bun", "pm", "pack", "--destination", dest, "--quiet", "--ignore-scripts"],
		dir,
	);
	const path =
		packed.output
			.split("\n")
			.map((line) => line.trim())
			.findLast((line) => line.endsWith(".tgz")) ?? "";
	if (packed.code !== 0 || !path.endsWith(".tgz"))
		throw new Error(`bun pm pack in ${dir} failed:\n${packed.output}`);
	return path;
}

const tempDir = (prefix: string) =>
	mkdtemp(join(tmpdir(), `afora-new-package-${prefix}-`));

/** A spec of a project that uses the package of each kind codegen names. */
const SPECS: Partial<Record<PackageKind, Record<string, unknown>>> = {
	provider: {
		version: 1,
		name: "demo",
		provider: { use: "audit" },
		entities: { Note: { fields: { title: "text" } } },
		repositories: {
			Notes: { entity: "Note", actions: ["create", "findById"] },
		},
	},
	sink: {
		version: 1,
		name: "demo",
		entities: { Note: { fields: { title: "text" } } },
		repositories: {
			Notes: { entity: "Note", actions: ["create", "findById"] },
		},
		useCases: {
			AddNote: {
				input: { fields: { title: "text" } },
				response: { fields: { note: "Note" } },
				dependencies: { notes: "Notes" },
				implementation: {
					steps: [
						{ build: "Note", values: { title: "$input.title" }, as: "note" },
						{ create: "notes", value: "$note", as: "saved" },
						{ return: { note: "$saved" } },
					],
				},
			},
		},
		commands: { Journal: { useCases: { add: "AddNote" } } },
		outputs: {
			Api: {
				commands: ["Journal"],
				pipe: [{ sink: "audit", options: { basePath: "/api" } }],
			},
		},
	},
	service: {
		version: 1,
		name: "demo",
		services: { store: { use: "audit", options: { prefix: "demo:" } } },
	},
	formula: {
		version: 1,
		name: "demo",
		entities: {
			Note: {
				fields: { title: "text" },
				change: ["title"],
				formulas: ["audit"],
			},
		},
		repositories: { Notes: { entity: "Note" } },
		commands: {
			Journal: {
				resources: { Notes: { path: "/notes", access: { public: true } } },
			},
		},
	},
};

let tarballs: Record<string, string>;
beforeAll(async () => {
	const dest = await tempDir("packs");
	tarballs = {};
	for (const [name, dir] of Object.entries(WORKSPACE)) {
		if (!existsSync(join(ROOT, dir, "dist")))
			throw new Error(
				`${name} has no dist/: run bun run build:packages at the root first.`,
			);
		tarballs[name] = pack(join(ROOT, dir), dest);
	}
}, 2 * MINUTE);

describe.each(PACKAGE_KINDS)("afora new package --kind %s", (kind) => {
	const name = `afora-${kind}-audit`;
	let dir: string;
	beforeAll(async () => {
		const parent = await tempDir(kind);
		let err = "";
		const code = await run(["new", "package", name, "--kind", kind], {
			out: () => {},
			err: (text) => {
				err += text;
			},
			env: {},
			isTTY: false,
			cwd: parent,
		});
		if (code !== 0) throw new Error(`afora new package exited ${code}: ${err}`);
		dir = join(parent, name);
		const path = join(dir, "package.json");
		const manifest = JSON.parse(await readFile(path, "utf8"));
		manifest.devDependencies["@afora/core"] = `file:${tarballs["@afora/core"]}`;
		await writeFile(path, `${JSON.stringify(manifest, null, "\t")}\n`);
		ok(sh(["bun", "install"], dir));
	}, 5 * MINUTE);

	test(
		"its contract test passes on the template (#324)",
		() => {
			const output = ok(sh(["bun", "test"], dir));
			expect(output).toContain(" 0 fail");
			expect(output).not.toContain(" 0 pass");
		},
		2 * MINUTE,
	);

	test(
		"it builds with tsc alone, and its test type-checks (#324)",
		async () => {
			ok(sh(["bun", "run", "build"], dir));
			expect(existsSync(join(dir, "dist/index.js"))).toBe(true);
			expect(existsSync(join(dir, "dist/index.d.ts"))).toBe(true);
			// The test too, as an editor sees it: src/ and tests/ with the types of Bun.
			await writeFile(
				join(dir, "tsconfig.test.json"),
				JSON.stringify({
					extends: "./tsconfig.json",
					compilerOptions: { noEmit: true, rootDir: ".", types: ["bun"] },
					include: ["src", "tests"],
				}),
			);
			ok(sh(["bunx", "tsc", "-p", "tsconfig.test.json"], dir));
		},
		2 * MINUTE,
	);

	test("its src/ imports no node: module, Buffer or Bun API (#324)", async () => {
		// The scan of the core's build (src/std/runtime.test.ts): the module
		// as a bundler gives it, its packages left out.
		const result = await Bun.build({
			entrypoints: [join(dir, "src/index.ts")],
			target: "node",
			format: "esm",
			packages: "external",
		});
		expect(result.success).toBe(true);
		const code = await (
			result.outputs[0] as { text(): Promise<string> }
		).text();
		expect(code).not.toMatch(/^\s*import\b[^;\n]*["']node:/m);
		expect(code).not.toMatch(/\bBuffer\b/);
		expect(code).not.toMatch(/\bBun\./);
	});

	const spec = SPECS[kind];
	test.skipIf(spec === undefined)(
		'a spec that names it passes afora check with no flag, through its "afora" field (#324)',
		async () => {
			const tarball = pack(dir, await tempDir(`${kind}-pack`));
			const project = await tempDir(`${kind}-project`);
			await writeFile(
				join(project, "package.json"),
				`${JSON.stringify(
					{
						name: "demo",
						private: true,
						type: "module",
						dependencies: {
							[name]: `file:${tarball}`,
							"@afora/core": `file:${tarballs["@afora/core"]}`,
							typebox: "^1.4.7",
						},
						devDependencies: {
							"@afora/cli": `file:${tarballs["@afora/cli"]}`,
							"@afora/codegen": `file:${tarballs["@afora/codegen"]}`,
						},
						overrides: Object.fromEntries(
							Object.entries(tarballs).map(([dep, path]) => [
								dep,
								`file:${path}`,
							]),
						),
					},
					null,
					"\t",
				)}\n`,
			);
			await writeFile(
				join(project, "afora.json"),
				`${JSON.stringify(spec, null, "\t")}\n`,
			);
			ok(sh(["bun", "install"], project));
			const afora = join(project, "node_modules/.bin/afora");
			expect(ok(sh([afora, "check"], project))).toContain("is valid.");
			// Without the package, the name is unknown: the field is what found it.
			const without = sh([afora, "check", "--no-discover"], project);
			expect(without.code).toBe(1);
			expect(without.output).toContain('"audit"');
		},
		5 * MINUTE,
	);
});
