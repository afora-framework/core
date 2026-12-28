/**
 * The formulas of `@afora/content` in an `afora.json` (#657): validated,
 * generated, run, described and extracted back as it was written.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { formulaEntriesOf } from "@afora/core/experimental";
import { ContentFormulas, services } from "../../content/src/index";
import {
	type CodegenOptions,
	extractSpec,
	specWarnings,
	validateSpec,
} from "../src";
import {
	type Any,
	buildProject,
	canonical,
	cleanProjects,
	lintAndTypecheck,
} from "./roundtrip/harness";

const SOURCE = resolve(import.meta.dir, "../../content/src/index.ts");

/** As a package.json has them: read as JSON, with nothing of the code. */
const catalogs: CodegenOptions = {
	formulas: JSON.parse(
		JSON.stringify(
			formulaEntriesOf(ContentFormulas, {
				module: "../../content",
				export: "ContentFormulas",
			}),
		),
	),
	services: JSON.parse(JSON.stringify(services)).map((entry: object) => ({
		...entry,
		module: "../../content",
	})),
};
const extra = { "content.ts": `export * from ${JSON.stringify(SOURCE)};\n` };
afterAll(cleanProjects);

const write = { scopes: ["content:write"] };
const open = { public: true };

const spec: Any = {
	version: 1,
	name: "site",
	provider: "inMemory",
	delivery: {},
	languages: { default: "pt", others: ["en"] },
	services: {
		previewSigner: {
			use: "previewSigner",
			options: { secret: { env: "PREVIEW_SECRET" } },
		},
	},
	entities: {
		Post: {
			fields: { title: { localized: "text" } },
			versioned: true,
			change: ["title"],
		},
		PostRevision: {
			fields: { entry: "Post?" },
			formulas: ["revisioned", "scheduled", "translated", "previewable"],
		},
		Page: {
			fields: { slug: "text", title: "text" },
			versioned: true,
			change: ["title"],
			formulas: ["tree"],
		},
	},
	repositories: {
		Posts: {
			entity: "Post",
			actions: ["findById", "findPage", "create", "update"],
		},
		PostRevisions: {
			entity: "PostRevision",
			relations: ["Posts"],
			actions: [
				"findById",
				"findByNumberKey",
				"findByLiveOf",
				"findMany",
				"findPage",
				"create",
				"update",
			],
		},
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
			context: { fields: { userId: "text?" } },
			resources: {
				Posts: {
					path: "/posts",
					actions: ["create"],
					access: { create: write },
				},
				PostRevisions: {
					path: "/revisions",
					actions: [],
					access: { published: open, publishedList: open },
				},
				Pages: {
					path: "/pages",
					actions: ["create"],
					names: { create: "createPage" },
					access: { create: write },
				},
			},
		},
	},
};

describe("@afora/content in an afora.json", () => {
	test("the spec is valid, with no warning (#657)", () => {
		expect(validateSpec(spec, undefined, catalogs)).toEqual([]);
		expect(specWarnings(spec, undefined, catalogs)).toEqual([]);
	});

	test("a tree with its standard delete, and a secret written in the spec, are refused (#657)", () => {
		const served = structuredClone(spec);
		served.commands.Site.resources.Pages.actions = ["create", "delete"];
		served.commands.Site.resources.Pages.access.delete = write;
		expect(validateSpec(served, undefined, catalogs).length).toBeGreaterThan(0);
		const written = structuredClone(spec);
		written.services.previewSigner.options = { secret: "x".repeat(40) };
		expect(validateSpec(written, undefined, catalogs).length).toBeGreaterThan(
			0,
		);
	});

	test("generates an application that runs them, and is extracted back (#657)", async () => {
		process.env.PREVIEW_SECRET = "a secret of at least 32 characters, one";
		const project = await buildProject([{ root: ".", spec }], catalogs, extra);
		await lintAndTypecheck(project);
		const { App } = project.domains["."] as Any;
		const run = (operation: string, input: object) =>
			App.commands.Site.run(operation, input, {
				context: {},
				principal: { subject: "u1", scopes: ["content:write"] },
			});
		const { item: post } = await run("create", {
			title: { pt: "Um", en: "One" },
		});
		await run("revise", { entryId: post.id });
		await run("publish", { entryId: post.id });
		expect(
			(await run("published", { entryId: post.id })).item.values.title,
		).toEqual({ pt: "Um" });
		await run("publishLanguage", { entryId: post.id, lang: "en" });
		expect(
			(await run("published", { entryId: post.id, lang: "en" })).item.values
				.title,
		).toBe("One");
		const { token } = await run("previewLink", { entryId: post.id });
		expect((await run("preview", { entryId: post.id, token })).entryId).toBe(
			post.id,
		);

		const described = JSON.stringify(App.describe());
		for (const name of [
			"revisioned",
			"scheduled",
			"translated",
			"previewable",
			"tree",
			"previewSigner",
			"removePage",
		]) {
			expect(described).toContain(name);
		}
		expect(described).not.toContain(process.env.PREVIEW_SECRET as string);

		const extracted = extractSpec(App, {
			formulas: catalogs.formulas,
			services: catalogs.services,
			outputDir: "src/domain",
		} as never);
		expect(canonical(extracted)).toEqual(canonical(spec));
	}, 180_000);
});
