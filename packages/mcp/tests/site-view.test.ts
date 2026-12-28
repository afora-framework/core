import { describe, expect, test } from "bun:test";
import { projectViewOfSpec } from "../src/project-view";

const spec = {
	version: 1,
	name: "blog",
	output: { dir: "src" },
	provider: "inMemory",
	entities: { Post: { fields: { title: "string", slug: "slug" } } },
	repositories: { Posts: { entity: "Post", actions: ["findPage"] } },
	useCases: { ListPosts: { generic: "list", repository: "Posts" } },
	commands: { Site: { useCases: { pages: "ListPosts" } } },
	outputs: {
		Seo: {
			commands: ["Site"],
			pipe: [
				{
					sink: "sitemap",
					options: {
						origin: "https://site.example",
						entries: [{ from: "Site.pages", page: "/{slug}" }],
					},
				},
			],
		},
		News: {
			commands: ["Site"],
			pipe: [
				{
					sink: "feed",
					options: {
						origin: "https://site.example",
						path: "/feed.json",
						format: "json",
						from: "Site.pages",
						title: "News",
						map: { title: "title", link: "slug", updated: "createdAt" },
					},
				},
			],
		},
	},
};

describe("afora_project of a site", () => {
	test("says what a sitemap and a feed serve and read (#679)", () => {
		const view = projectViewOfSpec(spec as never);
		expect(view.outputs).toEqual([
			{
				name: "Seo",
				sink: "sitemap",
				authentication: "none: it reads as a caller with no principal",
				site: {
					origin: "https://site.example",
					path: "/sitemap.xml",
					from: ["Site.pages"],
				},
				routes: [],
			},
			{
				name: "News",
				sink: "feed",
				authentication: "none: it reads as a caller with no principal",
				site: {
					origin: "https://site.example",
					path: "/feed.json",
					from: ["Site.pages"],
					format: "json",
				},
				routes: [],
			},
		]);
		expect(view.notes).toContain(
			'Output "Seo": Site.pages declares no access, so the sitemap shows it to anyone; say { "public": true } where that is meant.',
		);
	});
});
