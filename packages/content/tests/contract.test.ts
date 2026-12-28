import { describe, expect, it, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	blueprintBuilderOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	optionalOf,
	repositoryOf,
	Std,
} from "@afora/core";
import { localizedPluginOf } from "@afora/core/experimental";
import { formulaContract } from "@afora/core/testing";
import {
	ContentFormulas,
	formulas,
	Revisioned,
	services,
} from "../src/index";

const root = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const provider = inMemoryProvider();
const localized = blueprintBuilderOf(
	Std,
	localizedPluginOf({ default: "pt", others: ["en"] }),
);
class Note extends entityOf(
	localized((ctx) => ({ title: ctx.localizedOf(ctx.text) })),
	{ name: "Note", change: ["title"] },
) {}
const Notes = repositoryOf({
	entity: Note,
	provider,
	actions: ["findById", "findPage", "update"],
});
class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
	{ name: "Post", change: ["title"] },
) {}
const Posts = repositoryOf({
	entity: Post,
	provider,
	actions: ["findById", "update"],
});

formulaContract({ describe, it, expect }, ContentFormulas, {
	entries: manifest.afora.formulas,
	cases: {
		revisioned: {
			entity: (formulas: never) =>
				entityOf(
					blueprintOf(() => ({ entry: optionalOf(Post) })),
					{ name: "PostRevision", formulas },
				),
			repository: (entity: never) =>
				repositoryOf({
					entity,
					provider,
					relations: [Posts],
					actions: [
						"findByNumberKey",
						"findByLiveOf",
						"findMany",
						"findPage",
						"create",
						"update",
					] as never,
				}),
		},
		scheduled: {
			entity: (formulas: never) =>
				entityOf(
					blueprintOf(() => ({ entry: optionalOf(Post) })),
					{ name: "PageRevision", plugins: [Revisioned], formulas },
				),
			repository: (entity: never) =>
				repositoryOf({
					entity,
					provider,
					relations: [Posts],
					actions: [
						"findByNumberKey",
						"findByLiveOf",
						"findMany",
						"findPage",
						"create",
						"update",
					] as never,
				}),
		},
		translated: {
			entity: (formulas: never) =>
				entityOf(
					blueprintOf(() => ({ entry: optionalOf(Note) })),
					{ name: "NoteRevision", plugins: [Revisioned], formulas },
				),
			repository: (entity: never) =>
				repositoryOf({
					entity,
					provider,
					relations: [Notes],
					actions: [
						"findByNumberKey",
						"findByLiveOf",
						"findMany",
						"findPage",
						"create",
						"update",
					] as never,
				}),
		},
		previewable: {
			entity: (formulas: never) =>
				entityOf(
					blueprintOf(() => ({ entry: optionalOf(Post) })),
					{ name: "DraftRevision", plugins: [Revisioned], formulas },
				),
			repository: (entity: never) =>
				repositoryOf({
					entity,
					provider,
					relations: [Posts],
					actions: [
						"findByNumberKey",
						"findByLiveOf",
						"findMany",
						"findPage",
						"create",
						"update",
					] as never,
				}),
		},
		tree: {
			entity: (formulas: never) =>
				entityOf(
					blueprintOf((ctx) => ({ slug: ctx.text })),
					{ name: "Leaf", versioned: true, formulas },
				),
		},
	},
} as never);

test('the "afora" field of package.json is what the package exports (#657)', () => {
	expect(manifest.afora).toEqual(
		JSON.parse(JSON.stringify({ services, formulas })),
	);
});

test("no module imports a runtime: it loads in a browser and on Workers (#657)", () => {
	const imports = readdirSync(join(root, "src")).flatMap((file) => {
		const text = readFileSync(join(root, "src", file), "utf8");
		return [...text.matchAll(/from "([^."][^"]*)"/g)].map((match) => match[1]);
	});
	expect([...new Set(imports)].sort()).toEqual([
		"@afora/core",
		"@afora/core/adapters",
		"@afora/core/experimental",
	]);
});
