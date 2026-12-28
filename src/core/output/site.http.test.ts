import { describe, expect, test } from "bun:test";
import { compileRoutes, type HttpOptions } from "../../adapters";
import { feed, sitemap } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	listOf,
	outputOf,
	useCaseOf,
} from "../../index";
import { locsOf } from "./site.fixtures";
import { sinkOf, stageDescriptionOf } from "./stage";

const ORIGIN = "https://site.example";

class Pages extends useCaseOf({
	name: "Pages",
	access: { public: true },
	blueprint: blueprintOf(() => ({})),
	response: listOf(blueprintOf((ctx) => ({ slug: ctx.string }))),
	route: { method: "get", path: "/pages" },
}) {
	override async execute() {
		return [{ slug: "a" }];
	}
}
class Hidden extends useCaseOf({
	name: "Hidden",
	access: {},
	blueprint: blueprintOf(() => ({})),
	response: listOf(blueprintOf((ctx) => ({ slug: ctx.string }))),
}) {
	override async execute() {
		return [];
	}
}
const Site = commandOf({
	name: "Site",
	useCases: { pages: Pages, hidden: Hidden },
});

const web = sinkOf({
	name: "web",
	build: (operations, options: HttpOptions, context) =>
		compileRoutes(operations, options, context, { source: "web" }),
});

const map = { title: "slug", link: "slug", updated: () => "2026-01-02" };
const map2 = { title: "slug", link: "slug", updated: "slug" };
const entries = [{ from: "Site.pages", page: "/{slug}" }];
const siteMap = sitemap({ origin: ORIGIN, entries });
const news = feed({
	origin: ORIGIN,
	path: "/feed.xml",
	format: "atom",
	from: "Site.pages",
	title: "News",
	map,
});
const json = feed({
	origin: ORIGIN,
	path: "/feed.json",
	format: "json",
	from: "Site.pages",
	title: "News",
	map: map2,
});

const built = (options: HttpOptions) =>
	outputOf({ name: "web", commands: [Site], pipe: [web(options)] }).build();

const asking = (headers: Record<string, string> = {}, method = "GET") =>
	({ method, header: (name: string) => headers[name] }) as never;

describe("the documents of an HTTP sink", () => {
	test("are one list of the route table, by path (#679)", async () => {
		const table = built({ sitemap: siteMap, feed: [news, json] });
		const paths = table.documents?.map(({ path }) => path) ?? [];
		expect(paths).toContain("/sitemap.xml");
		expect(paths).toContain("/sitemap-50.xml");
		expect(paths).toContain("/feed.xml");
		expect(paths).toContain("/feed.json");
		const at = (path: string) =>
			table.documents?.find((one) => one.path === path);
		const answer = await at("/sitemap.xml")?.handle(asking());
		expect(locsOf(answer?.body as string)).toEqual([`${ORIGIN}/a`]);
		const etag = answer?.headers.etag as string;
		expect(
			(await at("/sitemap.xml")?.handle(asking({ "if-none-match": etag })))
				?.status,
		).toBe(304);
		expect(
			(await at("/feed.xml")?.handle(asking({}, "HEAD")))?.body,
		).toBeNull();
		expect((await at("/sitemap-3.xml")?.handle(asking()))?.status).toBe(404);
		expect(built({ feed: news }).documents?.map(({ path }) => path)).toEqual([
			"/feed.xml",
		]);
		expect(built({}).documents).toBeUndefined();
	});

	test("carry the request id like every answer (#679)", async () => {
		const table = built({ feed: news, requestId: true });
		const answer = await table.documents?.[0]?.handle(
			asking({ "x-request-id": "abc" }),
		);
		expect(answer?.headers["x-request-id"]).toBe("abc");
	});

	test("refuse what is not the stage, when the output is built (#679)", () => {
		for (const options of [
			{ sitemap: { origin: ORIGIN, entries } },
			{ sitemap: news },
			{ feed: siteMap },
			{ feed: [news, { path: "/x" }] },
			{ sitemap },
		]) {
			expect(() => built(options as never)).toThrow(
				/Expected web\.(sitemap|feed)/,
			);
		}
	});

	test("refuse a path that is taken (#679)", () => {
		const at = (path: string) =>
			feed({
				origin: ORIGIN,
				path,
				format: "json",
				from: "Site.pages",
				title: "News",
				map: map2,
			});
		const info = { title: "t", version: "1" };
		for (const [options, what] of [
			[{ feed: at("/pages") }, /route/],
			[{ feed: at("/d.json"), docs: { path: "/d.json", info } }, /docs\.path/],
			[{ feed: at("/c"), contracts: { path: "/c" } }, /contracts\.path/],
			[{ feed: [news, news] }, /another document/],
			[{ sitemap: siteMap, feed: at("/sitemap-7.xml") }, /another document/],
		] as const) {
			expect(() => built(options as never)).toThrow(what);
		}
	});

	test("are refused when declared for a listing that is not public (#679)", () => {
		expect(() =>
			outputOf({
				name: "web",
				commands: [Site],
				pipe: [
					web({
						sitemap: sitemap({
							origin: ORIGIN,
							entries: [{ from: "Site.hidden", page: "/{slug}" }],
						}),
					}),
				],
			}),
		).toThrow(/asks who calls/);
	});

	test("are described as JSON, with hooks when one holds a function (#679)", () => {
		const plain = web({ sitemap: siteMap, feed: [json] });
		expect(stageDescriptionOf(plain)).toEqual({
			kind: "sink",
			name: "web",
			options: {
				sitemap: (stageDescriptionOf(siteMap) as { options?: unknown }).options,
				feed: [(stageDescriptionOf(json) as { options?: unknown }).options],
			},
		} as never);
		expect(plain.options).toEqual(
			(stageDescriptionOf(plain) as { options?: unknown }).options as never,
		);
		expect(
			(stageDescriptionOf(web({ feed: news })) as { hooks?: boolean }).hooks,
		).toBe(true);
	});
});
