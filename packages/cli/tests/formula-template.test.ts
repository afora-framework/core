/**
 * The template of `afora new package --kind formula`, on the core of this
 * repository: its own contract test, with the `"afora"` field the package
 * gets. The package it writes is built and checked in tests-packed.
 */
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blueprintOf, entityOf } from "@afora/core";
import { formulaContract } from "@afora/core/testing";
import { PACKAGE_TEMPLATES_DIR } from "../src/scaffold";
import { AforaTemplateFormulas } from "../templates/formula/src/index";

const { formulas } = JSON.parse(
	readFileSync(join(PACKAGE_TEMPLATES_DIR, "formula/_catalog.json"), "utf8"),
);

describe("the formula template (#654)", () => {
	formulaContract({ describe, it, expect }, AforaTemplateFormulas, {
		entries: formulas,
		cases: {
			aforaTemplate: {
				entity: (listed) =>
					entityOf(
						blueprintOf((ctx) => ({ title: ctx.text })),
						{ name: "Post", formulas: listed },
					),
			},
		},
	});
});
