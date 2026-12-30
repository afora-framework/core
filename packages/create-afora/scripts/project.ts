/**
 * A project made from a template the way a user makes one, but on the
 * packages of this repository: they are packed from their builds (`bun run
 * build:packages` first) and installed from the tarballs, never from the
 * registry, so the template is tested against the code it ships with. The
 * other dependencies (typebox, hono, drizzle-orm...) come from the registry.
 * Used by tests/templates.test.ts and scripts/regenerate.ts.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { run } from "../src/run";

/** The root of the repository. */
export const ROOT = join(import.meta.dir, "../../..");

/** The packages a template may depend on, by name, with their directory. */
const WORKSPACE: Readonly<Record<string, string>> = {
	"@afora/core": ".",
	"@afora/codegen": "packages/codegen",
	"@afora/cli": "packages/cli",
	"@afora/hono": "packages/hono",
	"@afora/drizzle": "packages/drizzle",
	"@afora/dynamodb": "packages/dynamodb",
};

/** Runs `cmd` in `cwd`; its exit code and its output, standard error included. */
export function sh(
	cmd: readonly string[],
	cwd: string,
	env: Record<string, string | undefined> = {},
): { readonly code: number; readonly output: string } {
	const result = Bun.spawnSync([...cmd], {
		cwd,
		env: { ...process.env, ...env },
		stdout: "pipe",
		stderr: "pipe",
	});
	return {
		code: result.exitCode ?? 1,
		output: `${result.stdout.toString()}${result.stderr.toString()}`,
	};
}

/** Packs each package of `WORKSPACE` into `dest`: the path of each tarball, by name. */
export function packWorkspace(dest: string): Record<string, string> {
	const tarballs: Record<string, string> = {};
	for (const [name, dir] of Object.entries(WORKSPACE)) {
		if (!existsSync(join(ROOT, dir, "dist")))
			throw new Error(
				`${name} has no dist/: run bun run build:packages at the root first.`,
			);
		const packed = sh(
			[
				"bun",
				"pm",
				"pack",
				"--destination",
				dest,
				"--quiet",
				"--ignore-scripts",
			],
			join(ROOT, dir),
		);
		const path =
			packed.output
				.split("\n")
				.map((line) => line.trim())
				.findLast((line) => line.endsWith(".tgz")) ?? "";
		if (packed.code !== 0 || !path.endsWith(".tgz"))
			throw new Error(`bun pm pack of ${name} failed:\n${packed.output}`);
		tarballs[name] = path;
	}
	return tarballs;
}

/** A directory of its own under the temporary directory of the system. */
export const tempDir = (prefix: string) =>
	mkdtemp(join(tmpdir(), `create-afora-${prefix}-`));

/**
 * Makes `name` in `parent` from `template` with create-afora itself, then
 * points its `@afora/*` dependencies at `tarballs` (and overrides the
 * `@afora/*` packages they depend on, so none comes from the registry), and
 * installs it with Bun. `flags` are more flags for create-afora. Gives the
 * directory of the project.
 */
export async function projectOf(
	template: string,
	parent: string,
	tarballs: Readonly<Record<string, string>>,
	name = "app",
	flags: readonly string[] = [],
): Promise<string> {
	let err = "";
	const code = await run(["--template", template, ...flags, "--plain", name], {
		out: () => {},
		err: (text) => {
			err += text;
		},
		env: {},
		isTTY: false,
		cwd: parent,
	});
	if (code !== 0) throw new Error(`create-afora exited with ${code}: ${err}`);
	const dir = join(parent, name);
	const path = join(dir, "package.json");
	const manifest = JSON.parse(await readFile(path, "utf8"));
	for (const field of ["dependencies", "devDependencies"]) {
		for (const dep of Object.keys(manifest[field] ?? {})) {
			if (!dep.startsWith("@afora/")) continue;
			const tarball = tarballs[dep];
			if (!tarball) throw new Error(`${dep} is not packed by packWorkspace.`);
			manifest[field][dep] = `file:${tarball}`;
		}
	}
	manifest.overrides = Object.fromEntries(
		Object.entries(tarballs).map(([dep, tarball]) => [dep, `file:${tarball}`]),
	);
	await writeFile(path, `${JSON.stringify(manifest, null, "\t")}\n`);
	const install = sh(["bun", "install"], dir);
	if (install.code !== 0)
		throw new Error(`bun install failed in ${dir}:\n${install.output}`);
	return dir;
}

/** The files under `dir`, relative to it, sorted; nothing when it does not exist. */
export async function filesUnder(dir: string): Promise<string[]> {
	if (!existsSync(dir)) return [];
	const entries = await readdir(dir, { recursive: true, withFileTypes: true });
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => relative(dir, join(entry.parentPath, entry.name)))
		.sort();
}
