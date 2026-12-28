import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { applicationOf, blueprintOf, serviceOf, useCaseOf } from "@afora/core";
import type { VectorStore } from "@afora/rag/experimental";
import { services, sqliteVectorStoreService } from "@afora/vector-sqlite/std";
import { generate, type Spec, validateSpec } from "../../codegen/src";
import { removeTemporaryFolders, temporaryFolder } from "./setup";

afterAll(removeTemporaryFolders);

const Vectors = serviceOf<VectorStore>("vectors");

test("a spec names the store with its JSON options, checked and generated (#398)", () => {
	const spec = (options: Record<string, unknown>) =>
		({
			version: 1,
			name: "search",
			output: { dir: "src/domain" },
			services: { vectors: { use: "sqliteVectorStore", options } },
		}) as Spec;
	const good = spec({ path: "vectors.db", table: "docs" });
	expect(validateSpec(good, {}, { services })).toEqual([]);
	const files = generate(good, {}, { services });
	expect(files.map((file) => file.contents).join("\n")).toContain(
		"sqliteVectorStoreService",
	);
	for (const wrong of [{}, { path: "" }, { path: "a", table: "a-b" }]) {
		expect(validateSpec(spec(wrong), {}, { services })).not.toEqual([]);
	}
});

test("an application makes one store for its calls and describes it (#398)", async () => {
	const path = join(temporaryFolder(), "vectors.db");
	const seen = new Set<VectorStore>();
	class Count extends useCaseOf({
		name: "Count",
		blueprint: blueprintOf((ctx) => ({ limit: ctx.integer })),
		response: blueprintOf((ctx) => ({ hits: ctx.integer })),
		dependencies: { vectors: Vectors },
	}) {
		override async execute({ vectors = this.dependencies.vectors } = {}) {
			seen.add(vectors);
			const hits = await vectors.search([1], { limit: this.input.limit });
			return { hits: hits.length };
		}
	}
	const App = applicationOf({
		name: "search",
		useCases: { Count },
		services: { vectors: sqliteVectorStoreService({ path }) },
	});
	await new App.useCases.Count({ limit: 1 }).execute();
	await new App.useCases.Count({ limit: 1 }).execute();
	expect(seen.size).toBe(1);
	expect(App.describe().services?.vectors).toMatchObject({
		kind: "catalog",
		use: "sqliteVectorStore",
		options: { path },
	});
});
