import { afterAll, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { generate, type Spec, validateSpec } from "@afora/codegen";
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
	entities: {
		Author: { fields: { name: "string" }, id: "uuid" },
		Post: { fields: { title: "string", author: "Author" }, id: "serial" },
	},
	views: {
		PostView: {
			of: "Post",
			fields: { id: "$.id", title: "$.title", authorId: "$.author.id" },
		},
	},
	repositories: {
		Authors: { entity: "Author", actions: ["create", "findById"] },
		Posts: { entity: "Post", actions: ["findMany"], relations: ["Authors"] },
	},
	useCases: {
		ListPosts: {
			input: { fields: {} },
			response: { type: "PostView", list: true },
			dependencies: { posts: "Posts" },
			implementation: {
				steps: [
					{ find: "posts.findMany", as: "posts" },
					{ return: { view: "PostView", of: "$posts" } },
				],
			},
		},
	},
	commands: { Blog: { useCases: { list: "ListPosts" } } },
} as unknown as Spec;

test("afora_project shows the views, and the ids they give, from the file and from the application (#354)", async () => {
	expect(validateSpec(spec)).toEqual([]);
	const dir = await makeProject();
	projects.push(dir);
	for (const file of generate(spec)) {
		await mkdir(dirname(join(dir, file.path)), { recursive: true });
		await writeFile(join(dir, file.path), file.contents);
	}
	const { App } = await import(join(dir, "src/domain/index.ts"));
	for (const view of [
		projectViewOfSpec(spec),
		projectViewOfDescription(App.describe()),
	]) {
		expect(view.views).toEqual([
			{ name: "PostView", of: "Post", fields: ["id", "title", "authorId"] },
		]);
		expect(view.operations[0]?.ids.response).toEqual({
			"[].id": "integer",
			"[].authorId": "string",
		});
	}
});
