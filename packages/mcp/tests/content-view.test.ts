import { expect, test } from "bun:test";
import { checkSpec, type Spec } from "@afora/codegen";
import { formulaEntriesOf } from "@afora/core/experimental";
import { ContentFormulas } from "../../content/src/index";
import { projectViewOfSpec } from "../src/project-view";

const spec = {
	version: 1,
	name: "site",
	provider: "inMemory",
	entities: {
		Page: {
			fields: { slug: "text" },
			versioned: true,
			formulas: ["tree"],
		},
	},
	repositories: {
		Pages: {
			entity: "Page",
			actions: [
				"findById",
				"findByPath",
				"findMany",
				"findPage",
				"create",
				"update",
				"delete",
			],
		},
	},
	commands: {
		Site: {
			transaction: true,
			resources: { Pages: { path: "/pages", actions: [] } },
		},
	},
} as unknown as Spec;

test("afora_project shows the use cases a formula of content gives (#657)", () => {
	const formulas = JSON.parse(
		JSON.stringify(
			formulaEntriesOf(ContentFormulas, {
				module: "@afora/content",
				export: "ContentFormulas",
			}),
		),
	);
	// As the tool reads the file: completed, with what its formulas give.
	const { issues, spec: complete } = checkSpec(spec, {}, { formulas });
	expect(issues).toEqual([]);
	const view = JSON.stringify(projectViewOfSpec(complete));
	for (const name of [
		"addPage",
		"move",
		"reorder",
		"children",
		"byPath",
		"removePage",
	]) {
		expect(view).toContain(name);
	}
});
