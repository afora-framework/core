import { expect, test } from "bun:test";
import { join } from "node:path";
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
	});
});
