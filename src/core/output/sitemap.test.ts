import { describe, expect, test } from "bun:test";
import { sitemap } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "../../index";
import { locsOf, xmlOf } from "./site.fixtures";
import { dividedInto } from "./sitemap";

const ORIGIN = "https://site.example";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string, slug: ctx.string })),
) {}

async function site(rows: readonly { title: string; slug: string }[]) {
	const Posts = repositoryOf({
		entity: Post,
		provider: inMemoryProvider(),
		actions: ["create", "findPage"],
	});
	for (const row of rows) await Posts.create(new Post(row));
	return commandOf({
		name: "Site",
		useCases: (ctx) => ({ pages: ctx.list(Posts) }),
	});
}

describe("sitemap", () => {
	test("lists every row of the listing, page after page (#679)", async () => {
		const Site = await site(
			Array.from({ length: 250 }, (_, n) => ({
				title: `t${n}`,
				slug: `post ${n}/é`,
			})),
		);
		const document = outputOf({
			name: "seo",
			commands: [Site],
			pipe: [
				sitemap({
					origin: ORIGIN,
					static: ["/", "/about"],
					entries: [
						{ from: "Site.pages", page: "/p/{slug}", lastmod: "createdAt" },
					],
				}),
			],
		}).build();
		const answer = await document.handle();
		expect(answer.status).toBe(200);
		expect(answer.headers["content-type"]).toBe(
			"application/xml; charset=utf-8",
		);
		const locs = locsOf(answer.body as string);
		expect(locs).toHaveLength(252);
		expect(locs.slice(0, 2)).toEqual([`${ORIGIN}/`, `${ORIGIN}/about`]);
		expect(locs).toContain(`${ORIGIN}/p/post%207%2F%C3%A9`);
		expect(xmlOf(answer.body as string).names).toContain("lastmod");
	});

	test("takes a function for the address, and only of its origin (#679)", async () => {
		const Site = await site([
			{ title: "a", slug: "a" },
			{ title: "b", slug: "https://other.example/b" },
			{ title: "c", slug: "//other.example/c" },
			{ title: "d", slug: "javascript:alert(1)" },
			{ title: "e", slug: `${ORIGIN}/e` },
			{ title: "f", slug: "" },
		]);
		const document = outputOf({
			name: "seo",
			commands: [Site],
			pipe: [
				sitemap({
					origin: ORIGIN,
					entries: [{ from: "Site.pages", page: (row) => row.slug as string }],
				}),
			],
		}).build();
		const { body } = await document.handle();
		expect(locsOf(body as string).sort()).toEqual([
			`${ORIGIN}/a`,
			`${ORIGIN}/e`,
		]);
	});

	test("skips a row without its address (#679)", async () => {
		const Site = await site([
			{ title: "a", slug: "a" },
			{ title: "dots", slug: ".." },
		]);
		const document = outputOf({
			name: "seo",
			commands: [Site],
			pipe: [
				sitemap({
					origin: ORIGIN,
					entries: [
						{ from: "Site.pages", page: "/p/{slug}" },
						{ from: "Site.pages", page: () => undefined },
					],
				}),
			],
		}).build();
		expect(locsOf((await document.handle()).body as string)).toEqual([
			`${ORIGIN}/p/a`,
		]);
	});

	test("divides past 50,000 addresses into files and an index (#679)", async () => {
		const Site = await site([]);
		const document = outputOf({
			name: "seo",
			commands: [Site],
			pipe: [
				sitemap({
					origin: ORIGIN,
					static: Array.from({ length: 50_001 }, (_, n) => `/s/${n}`),
					entries: [],
				}),
			],
		}).build();
		const index = await document.handle();
		expect(xmlOf(index.body as string).root).toBe("sitemapindex");
		expect(locsOf(index.body as string)).toEqual([
			`${ORIGIN}/sitemap-1.xml`,
			`${ORIGIN}/sitemap-2.xml`,
		]);
		const first = await document.handle(undefined, "/sitemap-1.xml");
		const second = await document.handle(undefined, "/sitemap-2.xml");
		expect(locsOf(first.body as string)).toHaveLength(50_000);
		expect(locsOf(second.body as string)).toEqual([`${ORIGIN}/s/50000`]);
		expect((await document.handle(undefined, "/sitemap-3.xml")).status).toBe(
			404,
		);
		expect(document.paths).toContain("/sitemap-50.xml");
	});

	test("divides by bytes too, and refuses a 51st file (#679)", () => {
		const parts = ["aaaa", "bbbb", "cccc"];
		expect(dividedInto(parts, { urls: 10, bytes: 9, files: 5 })).toEqual([
			["aaaa", "bbbb"],
			["cccc"],
		]);
		expect(() => dividedInto(parts, { urls: 1, bytes: 100, files: 2 })).toThrow(
			/2 files/,
		);
	});

	test("gives one address for each language, with its alternates (#679)", async () => {
		const Site = await site([{ title: "a", slug: "a" }]);
		const document = outputOf({
			name: "seo",
			commands: [Site],
			pipe: [
				sitemap({
					origin: ORIGIN,
					entries: [
						{
							from: "Site.pages",
							page: "/{lang}/p/{slug}",
							languages: ["pt", "en"],
						},
					],
				}),
			],
		}).build();
		const body = (await document.handle()).body as string;
		expect(locsOf(body)).toEqual([`${ORIGIN}/pt/p/a`, `${ORIGIN}/en/p/a`]);
		expect(body.match(/hreflang="en"/g)).toHaveLength(2);
		xmlOf(body);
	});

	test("refuses bad options when it is declared (#679)", () => {
		const entries = [{ from: "Site.pages", page: "/{slug}" }];
		for (const options of [
			{ origin: "https://site.example/", entries },
			{ origin: "https://site.example/blog", entries },
			{ origin: "https://a@site.example", entries },
			{ origin: "http://site.example", entries },
			{ origin: "ftp://site.example", entries },
			{ origin: ORIGIN, entries, path: "sitemap.xml" },
			{ origin: ORIGIN, entries, path: "/a/{b}" },
			{ origin: ORIGIN, entries, maxAge: 3601 },
			{ origin: ORIGIN, entries, static: ["https://other.example/"] },
			{ origin: ORIGIN, entries: [{ from: "Site.pages", page: "p/{slug}" }] },
			{
				origin: ORIGIN,
				entries: [{ from: "Site.pages", page: "/{lang}/{slug}" }],
			},
			{ origin: ORIGIN, entries, extra: true },
		]) {
			expect(() => sitemap(options as never)).toThrow();
		}
		expect(() =>
			sitemap({ origin: "http://localhost:3000", entries }),
		).not.toThrow();
	});
});
