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
