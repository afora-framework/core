import { describe, expect, test } from "bun:test";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
} from "@afora/core/experimental";
import { validateSpec } from "../src";

// A formula of a package, read as data.
type Loose = ReturnType<typeof JSON.parse>;

const mine = (formulaOf as Loose)("authored", {
	operations: {
		create: { owner: { key: "authorId", context: "userId" } },
		list: { maxLimit: 10 },
	},
});
const formulas = (formulaEntriesOf as Loose)(
	(formulaCatalogOf as Loose)(mine),
	{ module: "pkg", export: "F" },
).map((entry: object) => ({ package: "pkg", version: "1.0.0", ...entry }));

const issuesOf = (generic: string, columns: string[]) =>
	validateSpec(
		{
			version: 1,
			name: "n",
			provider: "inMemory",
			output: { dir: "src/domain" },
			entities: {
				Draft: {
					fields: { title: "text", authorId: "id" },
					formulas: ["authored"],
				},
			},
			repositories: {
				Drafts: { entity: "Draft", actions: ["create", "findCursor"] },
			},
			useCases: {
				File: { generic, repository: "Drafts", options: { columns } },
			},
			commands: { C: { useCases: { file: "File" } } },
		},
		{},
		{ formulas } as Loose,
	).map((found) => `${found.code}@${found.path.join(".")}`);

describe("what a formula of a package gives create and list, in a spec (SEC-140)", () => {
	test("its owner is no column of an import (SEC-140)", () => {
		expect(issuesOf("import", ["title"])).toEqual([]);
		expect(issuesOf("import", ["title", "authorId"])).toContain(
			"invalid_generic_option@useCases.File.options.columns",
		);
	});

	test("an option an export cannot take is refused (SEC-140)", () => {
		expect(issuesOf("export", ["title"])).toContain(
			"invalid_generic_option@useCases.File.options",
		);
	});
});
