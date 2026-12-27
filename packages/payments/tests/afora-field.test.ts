import { expect, test } from "bun:test";
import { join } from "node:path";
import { formulas } from "../src/plans";
import { services } from "../src/std";

// #318: codegen discovers the catalog in the "afora" field of package.json,
// without importing the package; it must be the array the package exports.
// Rewrite it with `bun scripts/afora-fields.ts` from the root.
test('the "afora" field of package.json is the catalog the package exports (#316)', async () => {
	const manifest = await Bun.file(
		join(import.meta.dir, "../package.json"),
	).json();
	expect(manifest.afora).toEqual({
		services: JSON.parse(JSON.stringify(services)),
		formulas: JSON.parse(JSON.stringify(formulas)),
	});
});

test("the README of the package is in the Packages section of the docs nav (#316)", async () => {
	const nav = await Bun.file(
		join(import.meta.dir, "../../../docs/nav.json"),
	).json();
	const packages = (
		nav.sections as { title: string; pages: { path: string }[] }[]
	).find((section) => section.title === "Packages");
	expect(
		packages?.pages.some((page) => page.path === "packages/payments/README.md"),
	).toBe(true);
});
