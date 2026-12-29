import { expect, test } from "bun:test";
import { join } from "node:path";
import { stages } from "@afora/ai";
import { services as anthropic } from "@afora/ai/anthropic";
import { services as openRouter } from "@afora/ai/openrouter";
import { formulas } from "../src/chat";

// Codegen discovers the catalog in the "afora" field of package.json, without
// importing the package; it must be the array the package exports.
// Rewrite it with `bun scripts/afora-fields.ts` from the root.
test('the "afora" field of package.json is the catalog the package exports (#370) (#492) (#491) (#676)', async () => {
	const manifest = await Bun.file(
		join(import.meta.dir, "../package.json"),
	).json();
	expect(manifest.afora).toEqual({
		stages: JSON.parse(JSON.stringify(stages)),
		services: JSON.parse(JSON.stringify([...anthropic, ...openRouter])),
		formulas: JSON.parse(JSON.stringify(formulas)),
	});
});
