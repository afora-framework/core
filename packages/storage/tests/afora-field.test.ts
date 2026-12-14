import { expect, test } from "bun:test";
import { join } from "node:path";
import { services } from "../src/std";

// #318: codegen discovers the catalog in the "afora" field of package.json,
// without importing the package; it must be the array the package exports.
// Rewrite it with `bun scripts/afora-fields.ts` from the root.
test('the "afora" field of package.json is the catalog the package exports (#331)', async () => {
	const manifest = await Bun.file(
		join(import.meta.dir, "../package.json"),
	).json();
	expect(manifest.afora).toEqual({
		services: JSON.parse(JSON.stringify(services)),
	});
});

test("the README of the package is in the Packages section of the docs nav (#331)", async () => {
	const nav = await Bun.file(
		join(import.meta.dir, "../../../docs/nav.json"),
	).json();
	const packages = (
		nav.sections as { title: string; pages: { path: string }[] }[]
	).find((section) => section.title === "Packages");
	expect(
		packages?.pages.some((page) => page.path === "packages/storage/README.md"),
	).toBe(true);
});

test("the package is built, tested and released with the others (#331)", async () => {
	const root = join(import.meta.dir, "../../..");
	const read = (path: string) => Bun.file(join(root, path)).text();
	expect(await read("scripts/release-setup.sh")).toContain("packages/storage");
	expect(await read(".github/workflows/release.yml")).toContain(
		"packages/storage",
	);
	const ci = await read(".github/workflows/ci.yml");
	expect(ci).toContain("bun run --cwd packages/storage typecheck");
	expect(ci).toContain("bun run test:storage");
	expect(ci).toContain("bun run --cwd packages/storage build");
	expect(ci).toContain("STORAGE_INTEGRATION");
	const scripts = (await Bun.file(join(root, "package.json")).json()).scripts;
	expect(scripts["build:packages"]).toContain("packages/storage build");
	expect(scripts["test:storage"]).toBe("bun test --cwd packages/storage");
});
