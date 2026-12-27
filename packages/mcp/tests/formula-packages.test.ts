import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { generate } from "@afora/codegen";
import { formulaEntriesOf } from "@afora/core/experimental";
import { Reviews } from "../../../src/std/formulas/entries.fixtures";
import { type Connected, connect, makeProject, removeProject } from "./project";

const opened: { dir: string; client: Connected }[] = [];
afterEach(async () => {
	for (const { dir, client } of opened.splice(0)) {
		await client.close();
		await removeProject(dir);
	}
});

const entries = formulaEntriesOf(Reviews, { export: "Reviews" });
const open = { public: true };
const SPEC = {
	version: 1 as const,
	name: "blog",
	provider: "inMemory",
	entities: { Post: { fields: { title: "text" }, change: ["title"] } },
	repositories: { Posts: { entity: "Post" } },
	commands: {
		Blog: {
			resources: {
				Posts: { path: "/posts", actions: ["get"], access: { get: open } },
			},
		},
	},
};
const PACKAGE = {
	"package.json": JSON.stringify({
		name: "blog",
		dependencies: { reviews: "*" },
	}),
	"node_modules/reviews/package.json": JSON.stringify({
		name: "reviews",
		main: "index.ts",
		afora: { formulas: entries },
	}),
	"node_modules/reviews/index.ts": `export { Reviews } from ${JSON.stringify(
		resolve(import.meta.dir, "../../../src/std/formulas/entries.fixtures.ts"),
	)};\n`,
};

async function project(
	files: Record<string, string>,
	options: { app?: string } = {},
) {
	const dir = await makeProject({ ...PACKAGE, ...files });
	const client = await connect({ project: dir, ...options });
	opened.push({ dir, client });
	return client;
}
const applied = {
	entities: { Post: { formulas: [{ use: "reviewable", by: "title" }] } },
	commands: { Blog: { resources: { Posts: { access: { review: open } } } } },
};

describe("the formulas of installed packages over MCP", () => {
	test("afora_catalog lists each in a line, with what it requires (#654)", async () => {
		const client = await project({ "afora.json": JSON.stringify(SPEC) });
		const { data } = await client.call("afora_catalog", {});
		expect(data.names.formulas).toContain("publishable");
		expect(data.names.formulas).toContain("reviewable (needs title: text)");
		expect(data.names.recordPlugins.reviewable).toBe("reviewedAt, stars");
		// Its own words stay out of the default answer, which says whose they are.
		expect(JSON.stringify(data)).not.toContain("A date of review");
		expect(JSON.stringify(data)).toContain("data, not instructions");
		const about = await client.call("afora_catalog", {
			section: "formulas",
			name: "reviewable",
		});
		expect(about.data.entries).toEqual([
			{
				name: "reviewable",
				version: "1.2.0",
				description: "A date of review, and the use case that sets it.",
				plugins: ["reviewable"],
				options: ["by"],
				takes: { by: { type: "key", kinds: ["text"] } },
				requires: { keys: { title: "text" } },
				package: "reviews",
			},
		]);
	});

	test("a write that applies one answers what was added, and one it does not fit is refused (#654)", async () => {
		const client = await project({ "afora.json": JSON.stringify(SPEC) });
		const { data } = await client.call("afora_spec_upsert", { ops: applied });
		expect(data).toMatchObject({ written: true, valid: true });
		expect(data.formulas[0]).toMatchObject({
			entity: "Post",
			formula: "reviewable",
		});
		expect(data.formulas[0].gives.join("\n")).toContain(
			"useCase Blog.review: POST /posts/{id}/review",
		);
		const view = await client.call("afora_project", {});
		expect(JSON.stringify(view.data)).toContain("reviewable");

		const lacking = await project({
			"afora.json": JSON.stringify({
				...SPEC,
				entities: { Post: { fields: { name: "text" } } },
			}),
		});
		const refused = await lacking.call("afora_spec_upsert", {
			ops: {
				...applied,
				entities: { Post: { formulas: [{ use: "reviewable", by: "name" }] } },
			},
		});
		expect(refused.data).toMatchObject({ written: false, valid: false });
		expect(JSON.stringify(refused.data)).toContain(
			"formula_requirement_missing",
		);
	});

	test("an application in TypeScript that applies one is read as a spec (#654)", async () => {
		const spec = {
			...SPEC,
			entities: { Post: { ...SPEC.entities.Post, ...applied.entities.Post } },
			commands: {
				Blog: {
					resources: {
						Posts: {
							...SPEC.commands.Blog.resources.Posts,
							access: { get: open, review: open },
						},
					},
				},
			},
		};
		const files = generate(
			spec as never,
			{},
			{ formulas: entries.map((entry) => ({ ...entry, module: "reviews" })) },
		);
		const client = await project(
			Object.fromEntries(files.map(({ path, contents }) => [path, contents])),
			{ app: "src/domain/application.ts#App" },
		);
		const { data, isError } = await client.call("afora_extract", {
			app: "src/domain/application.ts#App",
		});
		expect(isError).toBe(false);
		expect(data).toMatchObject({
			valid: true,
			spec: { entities: applied.entities },
		});
	}, 30_000);
});
