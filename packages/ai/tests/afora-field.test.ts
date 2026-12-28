import { expect, test } from "bun:test";
import { join } from "node:path";
import { stages } from "@afora/ai";
import { services } from "@afora/ai/anthropic";
import { formulas } from "../src/chat";

// Codegen discovers the catalog in the "afora" field of package.json, without
// importing the package; it must be the array the package exports.
// Rewrite it with `bun scripts/afora-fields.ts` from the root.
test('the "afora" field of package.json is the catalog the package exports (#370) (#492) (#676)', async () => {
	const manifest = await Bun.file(
		join(import.meta.dir, "../package.json"),
	).json();
	expect(manifest.afora).toEqual({
		stages: JSON.parse(JSON.stringify(stages)),
		services: JSON.parse(JSON.stringify(services)),
		formulas: JSON.parse(JSON.stringify(formulas)),
	});
});
