import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { blueprintOf, entityOf } from "@afora/core";
import { formulaContract } from "@afora/core/testing";
import { AforaTemplateFormulas } from "../src/index.js";

const manifest = JSON.parse(
	readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

// The contract of the formulas of a package: the package.json says what the
// code says, and each formula applies, refuses, and is served as it tells.
formulaContract({ describe, it, expect }, AforaTemplateFormulas, {
	entries: manifest.afora.formulas,
	cases: {
		aforaTemplate: {
			// An entity that has what the formula requires.
			entity: (formulas) =>
				entityOf(
					blueprintOf((ctx) => ({ title: ctx.text })),
					{ name: "Post", formulas },
				),
		},
	},
});
