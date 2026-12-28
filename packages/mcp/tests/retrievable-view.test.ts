import { expect, test } from "bun:test";
import type { Spec } from "@afora/codegen";
import { projectViewOfSpec } from "../src/project-view";

test("afora_project shows `retrievable` and `retrieve` (#402)", () => {
	const view = projectViewOfSpec({
		version: 1,
		name: "articles",
		services: { retrieval: { use: "retrievalSearch" } },
		entities: {
			Article: {
				fields: { title: "text" },
				formulas: [{ use: "retrievable", text: ["title"] }],
			},
		},
		repositories: { Readers: { entity: "Article", actions: ["findById"] } },
		useCases: {
			SearchArticles: {
				generic: "retrieve",
				repository: "Readers",
				access: { public: true },
			},
		},
		commands: { Search: { useCases: { articles: "SearchArticles" } } },
	} as unknown as Spec);
	expect(view.entities[0]?.formulas).toEqual([
		{ use: "retrievable", text: ["title"] },
	]);
	expect(view.operations[0]).toMatchObject({
		id: "Search.articles",
		implementation: "standard:retrieve",
	});
});
