import { expect, test } from "bun:test";
import { join } from "node:path";
import { services } from "../src/std";

// #318: codegen discovers the catalog in the "afora" field of package.json,
// without importing the package; it must be the array the package exports.
// Rewrite it with `bun scripts/afora-fields.ts` from the root.
test('the "afora" field of package.json is the catalog the package exports (#336)', async () => {
	const manifest = await Bun.file(
		join(import.meta.dir, "../package.json"),
	).json();
	expect(manifest.afora).toEqual({
		services: JSON.parse(JSON.stringify(services)),
	});
});

test("the README of the package is in the Packages section of the docs nav (#336)", async () => {
	const nav = await Bun.file(
		join(import.meta.dir, "../../../docs/nav.json"),
	).json();
	const packages = (
		nav.sections as { title: string; pages: { path: string }[] }[]
	).find((section) => section.title === "Packages");
	expect(
		packages?.pages.some((page) => page.path === "packages/cache/README.md"),
	).toBe(true);
});

test("the package is built, tested and released with the others (#336)", async () => {
	const root = join(import.meta.dir, "../../..");
	const read = (path: string) => Bun.file(join(root, path)).text();
	expect(await read("scripts/release-setup.sh")).toContain("packages/cache");
	expect(await read(".github/workflows/release.yml")).toContain(
		"packages/cache",
	);
	const ci = await read(".github/workflows/ci.yml");
	expect(ci).toContain("bun run --cwd packages/cache typecheck");
	expect(ci).toContain("bun run test:cache");
	expect(ci).toContain("bun run --cwd packages/cache build");
	expect(ci).toContain("AFORA_REDIS_URL");
	const scripts = (await Bun.file(join(root, "package.json")).json()).scripts;
	expect(scripts["build:packages"]).toContain("packages/cache build");
	expect(scripts["test:cache"]).toBe("bun test --cwd packages/cache");
});
