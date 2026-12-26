/**
 * Writes the formulas of the package in the "afora" field of its
 * package.json, as data: codegen and the MCP server read them there, and
 * never run the package. Run it after each change: bun run catalog.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { formulaEntriesOf } from "@afora/core/experimental";
import { AforaTemplateFormulas } from "../src/index.js";

const path = new URL("../package.json", import.meta.url);
const manifest = JSON.parse(readFileSync(path, "utf8"));
manifest.afora = {
	...manifest.afora,
	formulas: formulaEntriesOf(AforaTemplateFormulas, {
		export: "AforaTemplateFormulas",
	}),
};
writeFileSync(path, `${JSON.stringify(manifest, null, "\t")}\n`);
