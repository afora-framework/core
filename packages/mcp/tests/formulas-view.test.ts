import { afterAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { deriveSpec, generate, type Spec } from "@afora/codegen";
import {
	projectViewOfDescription,
	projectViewOfSpec,
} from "../src/project-view";
import { makeProject, removeProject } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const spec = {
	version: 1,
	name: "blog",
	provider: "inMemory",
	entities: {
		Post: { fields: { title: "string" }, formulas: ["publishable"] },
		Note: {
			fields: { text: "string" },
			formulas: [{ use: "publishable", without: ["unpublish"] }],
		},
	},
	repositories: { Posts: { entity: "Post" }, Notes: { entity: "Note" } },
	commands: {
		Blog: {
			resources: {
				Posts: {
					path: "/posts",
					actions: ["create"],
					access: { public: true },
				},
			},
		},
		Desk: {
			resources: {
				Notes: { path: "/notes", actions: [], access: { public: true } },
			},
		},
	},
} as unknown as Spec;

test("afora_project shows the formulas of an entity and what they serve, from the file and from the application (#652)", async () => {
	const dir = await makeProject();
	projects.push(dir);
	for (const file of generate(spec)) {
		await mkdir(dirname(join(dir, file.path)), { recursive: true });
		await writeFile(join(dir, file.path), file.contents);
	}
	const { App } = await import(join(dir, "src/domain/index.ts"));
	for (const view of [
		projectViewOfSpec(deriveSpec(spec).spec),
		projectViewOfDescription(App.describe()),
	]) {
		expect(
			view.entities
				.map(({ name, plugins, formulas }) => [name, plugins, formulas])
				.sort(([a], [b]) => String(a).localeCompare(String(b))),
		).toEqual([
			[
				"Note",
				["publishable"],
				[{ use: "publishable", without: ["unpublish"] }],
			],
			["Post", ["publishable"], ["publishable"]],
		]);
		expect(
			view.operations.map(({ id, implementation, route }) => [
				id,
				implementation,
				(route as { path?: string } | undefined)?.path,
			]),
		).toEqual([
			["Blog.create", "standard:create", "/posts"],
			["Blog.publish", "standard:publish", "/posts/{id}/publish"],
			["Blog.unpublish", "standard:unpublish", "/posts/{id}/unpublish"],
			["Desk.publish", "standard:publish", "/notes/{id}/publish"],
		]);
	}
	expect(
		projectViewOfSpec({
			version: 1,
			entities: { Tag: { fields: { label: "string" } } },
		} as unknown as Spec).entities[0],
	).not.toHaveProperty("formulas");
});

test("afora_project reports a replacement that is wider than the use case of the formula, from the file and from the application (#690)", async () => {
	const publish = { import: "./publish.ts#MyPublish" };
	const replaced = {
		version: 1,
		name: "blog",
		provider: "inMemory",
		entities: {
			Post: {
				fields: { title: "string" },
				formulas: [
					{
						use: "publishable",
						without: ["unpublish"],
						replace: { publish: { ...publish, access: { public: true } } },
					},
				],
			},
		},
		repositories: { Posts: { entity: "Post" } },
		commands: {
			Blog: {
				resources: {
					Posts: {
						path: "/posts",
						actions: [],
						access: { publish: { scopes: ["editor"] } },
					},
				},
			},
			// Public here before it is replaced: it is not wider in this one.
			Open: {
				resources: {
					Posts: {
						path: "/posts",
						actions: [],
						access: { publish: { public: true } },
					},
				},
			},
		},
	} as unknown as Spec;
	const dir = await makeProject();
	projects.push(dir);
	for (const file of [
		...generate(replaced),
		{
			path: "src/domain/publish.ts",
			contents: `import { blueprintOf, UseCaseEntityNotFound, useCaseOf } from "@afora/core";
import { Post } from "./entities";

export class MyPublish extends useCaseOf({
	name: "MyPublish",
	blueprint: blueprintOf((ctx) => ({ id: ctx.id })),
	response: blueprintOf(() => ({ item: Post })),
	route: { method: "post", path: "/posts/{id}/publish" },
	errors: [UseCaseEntityNotFound],
	access: { public: true },
}) {
	override async execute(): Promise<any> {
		throw new Error("not run");
	}
}
`,
		},
	]) {
		await mkdir(dirname(join(dir, file.path)), { recursive: true });
		await writeFile(join(dir, file.path), file.contents);
	}
	const { App } = await import(join(dir, "src/domain/index.ts"));
	for (const view of [
		projectViewOfSpec(deriveSpec(replaced).spec),
		projectViewOfDescription(App.describe()),
	]) {
		expect(view.entities[0]?.formulas).toEqual(
			replaced.entities?.Post?.formulas as never,
		);
		const operation = view.operations.find(({ id }) => id === "Blog.publish");
		expect(operation?.implementation).toBe("code");
		expect(operation?.around).toHaveLength(1);
		expect(operation?.access).toEqual({ public: true });
		expect(
			view.notes.filter(
				(note) =>
					note.includes('"Blog.publish" replaces') && note.includes("wider"),
			),
		).toHaveLength(1);
		expect(view.notes.join()).not.toContain('"Open.publish" replaces');
		expect(
			view.operations.find(({ id }) => id === "Open.publish")?.around,
		).toHaveLength(1);
	}
});
