/**
 * Makes the build context of the image: the example, and the packages of this
 * repository packed from their builds, since they are not published.
 *
 *   bun scripts/context.ts <directory>
 */
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { sh } from "./docker.ts";

export const EXAMPLE = join(import.meta.dir, "..");
const ROOT = join(EXAMPLE, "../..");

/** The packages the application runs on, with their directory. */
const PACKAGES: Readonly<Record<string, string>> = {
	"@afora/core": ".",
	"@afora/drizzle": "packages/drizzle",
	"@afora/hono": "packages/hono",
	"@afora/mail": "packages/mail",
	"@afora/payments": "packages/payments",
	"@afora/ws": "packages/ws",
};

/** Those from the registry, with the ranges the example declares. */
const REGISTRY = ["drizzle-orm", "hono", "typebox"];

export async function contextOf(into: string, example = EXAMPLE) {
	const packs = join(into, ".packs");
	await mkdir(packs, { recursive: true });
	const dependencies: Record<string, string> = {};
	for (const [name, dir] of Object.entries(PACKAGES)) {
		if (!existsSync(join(ROOT, dir, "dist"))) {
			throw new Error(`${name} has no dist/: build it at the root first.`);
		}
		const packed = sh(
			[
				"bun",
				"pm",
				"pack",
				"--destination",
				packs,
				"--quiet",
				"--ignore-scripts",
			],
			{ cwd: join(ROOT, dir) },
		);
		const tarball = packed.output
			.split("\n")
			.findLast((line) => line.trim().endsWith(".tgz"));
		if (tarball === undefined) {
			throw new Error(`bun pm pack of ${name} failed:\n${packed.output}`);
		}
		dependencies[name] = `file:./.packs/${basename(tarball.trim())}`;
	}
	const overrides = { ...dependencies };
	const manifest = JSON.parse(
		await readFile(join(example, "package.json"), "utf8"),
	);
	for (const name of REGISTRY) {
		dependencies[name] = manifest.devDependencies[name];
	}
	await writeFile(
		join(into, "package.json"),
		JSON.stringify(
			{
				name: "memberships",
				private: true,
				type: "module",
				dependencies,
				overrides,
			},
			null,
			"\t",
		),
	);
	for (const path of [
		"Dockerfile",
		"afora.json",
		"src",
		"scripts/schema.ts",
		"scripts/upgrade-note.ts",
	]) {
		await cp(join(example, path), join(into, path), { recursive: true });
	}
	return into;
}

if (import.meta.main) {
	const [into] = process.argv.slice(2);
	if (into === undefined) throw new Error("Which directory?");
	await contextOf(resolve(into));
}
