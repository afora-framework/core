import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	listOf,
	outputOf,
	type Stage,
	useCaseOf,
} from "@afora/core";
import { feed, sitemap } from "@afora/core/experimental";
import { extractSpec, generate, validateSpec } from "../src";

const sitemapOptions = {
	origin: "https://site.example",
	entries: [
		{ from: "Site.pages", page: "/posts/{slug}", lastmod: "updatedAt" },
	],
	static: ["/", "/about"],
};
const feedOptions = {
	origin: "https://site.example",
	path: "/feed.xml",
	format: "atom",
	from: "Site.pages",
	title: "News",
	map: { title: "title", link: "slug", updated: "updatedAt" },
};

const spec = (
	sitemap: object = sitemapOptions,
	feed: object = feedOptions,
	useCase: object = { access: { public: true } },
) => ({
	version: 1,
	name: "blog",
	output: { dir: "src" },
	provider: "inMemory",
	entities: {
		Post: { fields: { title: "string", slug: "slug" } },
	},
	repositories: { Posts: { entity: "Post", actions: ["findPage"] } },
	useCases: {
		ListPosts: { generic: "list", repository: "Posts", ...useCase },
	},
	commands: { Site: { useCases: { pages: "ListPosts" } } },
	outputs: {
		Seo: { commands: ["Site"], pipe: [{ sink: "sitemap", options: sitemap }] },
		News: { commands: ["Site"], pipe: [{ sink: "feed", options: feed }] },
	},
});

const issuesOf = (given: unknown) =>
	validateSpec(given as never).map(
		({ code, path }) => `${code}@${path.join(".")}`,
	);

describe("sitemap and feed in afora.json", () => {
	test("are valid sinks (#679)", () => {
		expect(issuesOf(spec())).toEqual([]);
	});

	test("say what is wrong with their options (#679)", () => {
		const at = "invalid_stage_options@outputs.Seo.pipe.0.options";
		expect(
			issuesOf(spec({ ...sitemapOptions, origin: "http://site.example" })),
		).toEqual([at]);
		expect(
			issuesOf(spec(sitemapOptions, { ...feedOptions, limit: 0 })),
		).toEqual(["invalid_stage_options@outputs.News.pipe.0.options"]);
		expect(
			issuesOf(
				spec({
					...sitemapOptions,
					entries: [{ from: "Site.nothing", page: "/{slug}" }],
				}),
			),
		).toEqual([`unknown_operation@outputs.Seo.pipe.0.options.entries.0.from`]);
	});

	test("refuse a listing that asks who calls (#679)", () => {
		expect(
			issuesOf(spec(undefined, undefined, { access: { scopes: ["admin"] } })),
		).toEqual([
			"invalid_stage_options@outputs.News.pipe.0.options.from",
			"invalid_stage_options@outputs.Seo.pipe.0.options.entries.0.from",
		]);
	});

	test("refuse a listing behind a flag (#679)", () => {
		const flagged = {
			...spec(undefined, undefined, {
				access: { public: true, flag: "newList" },
			}),
			flags: { newList: { field: "boolean", default: false } },
		};
		const found = validateSpec(flagged as never).filter(({ message }) =>
			message.includes("asks for a flag"),
		);
		expect(found.map(({ path }) => path.join("."))).toEqual([
			"outputs.News.pipe.0.options.from",
			"outputs.Seo.pipe.0.options.entries.0.from",
		]);
	});

	test("are generated with their options (#679)", () => {
		const files = JSON.stringify(generate(spec() as never));
		expect(files).toContain("@afora/core/experimental");
		expect(files).toContain("sitemap({");
		expect(files).toContain("feed({");
	});

	test("are extracted back unchanged (#679)", () => {
		class Pages extends useCaseOf({
			name: "Pages",
			access: { public: true },
			blueprint: blueprintOf(() => ({})),
			response: listOf(blueprintOf((ctx) => ({ slug: ctx.string }))),
		}) {
			async execute() {
				return [];
			}
		}
		const Site = commandOf({ name: "Site", useCases: { pages: Pages } });
		const output = (name: string, sink: Stage) =>
			outputOf({ name, commands: [Site], pipe: [sink] });
		const App = applicationOf({
			name: "blog",
			useCases: { Pages },
			commands: { Site },
			outputs: {
				Seo: output("Seo", sitemap(sitemapOptions)),
				News: output("News", feed(feedOptions as never)),
			},
		});
		const extracted = extractSpec(App, {
			imports: { "useCases.Pages": "./pages.ts#Pages" },
		}) as never as ReturnType<typeof spec>;
		expect(extracted.outputs.Seo.pipe).toEqual(spec().outputs.Seo.pipe);
		expect(extracted.outputs.News.pipe).toEqual(spec().outputs.News.pipe);
	});
});
