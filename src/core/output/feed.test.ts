import { describe, expect, test } from "bun:test";
import { feed } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "../../index";
import { xmlOf } from "./site.fixtures";

const ORIGIN = "https://site.example";

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		slug: ctx.string,
		text: ctx.optionalOf(ctx.string),
		day: ctx.string,
	})),
) {}

async function built(
	rows: readonly {
		title: string;
		slug: string;
		text?: string;
		day?: string;
	}[],
	options: Partial<Parameters<typeof feed>[0]> = {},
) {
	const Posts = repositoryOf({
		entity: Post,
		provider: inMemoryProvider(),
		actions: ["create", "findPage"],
	});
	for (const row of rows) {
		await Posts.create(new Post({ day: "2026-01-02", ...row }));
	}
	const Site = commandOf({
		name: "Site",
		useCases: (ctx) => ({
			posts: ctx.list(Posts, { orderBy: [{ key: "day", direction: "desc" }] }),
		}),
	});
	return outputOf({
		name: "news",
		commands: [Site],
		pipe: [
			feed({
				origin: ORIGIN,
				path: "/feed.xml",
				format: "atom",
				from: "Site.posts",
				title: "News & <more>",
				map: {
					title: "title",
					link: (row) => `/p/${row.slug}`,
					content: "text",
					updated: "day",
				},
				...options,
			}),
		],
	}).build();
}

/** Every character XML minds, and some it cannot hold at all. */
const HOSTILE = `<a href="x">&amp; 'q' ]]> \u0000\u0001\u000B\u001F\uFFFE \uD800 \uDC00 \r\n\t 😀</a>`;
const HELD = `<a href="x">&amp; 'q' ]]>  \uFFFD \uFFFD \r\n\t 😀</a>`;

describe("feed", () => {
	test("is an Atom document of the listing, in its order (#679)", async () => {
		const document = await built([
			{ title: "one", slug: "1", day: "2026-01-02" },
			{ title: "two", slug: "2", day: "2026-03-04T05:06:07Z" },
		]);
		const answer = await document.handle();
		expect(answer.headers["content-type"]).toBe(
			"application/atom+xml; charset=utf-8",
		);
		const { root, names, texts } = xmlOf(answer.body as string);
		expect(root).toBe("feed");
		expect(texts.title).toEqual(["News & <more>", "two", "one"]);
		expect(texts.id).toEqual([
			`${ORIGIN}/feed.xml`,
			`${ORIGIN}/p/2`,
			`${ORIGIN}/p/1`,
		]);
		expect(texts.updated?.[0]).toBe("2026-03-04T05:06:07.000Z");
		// Atom asks an author of the feed when an entry has none.
		expect(names).toContain("author");
		expect(answer.headers["last-modified"]).toBe(
			"Wed, 04 Mar 2026 05:06:07 GMT",
		);
	});

	test("escapes every character XML minds (#679)", async () => {
		// Given by the map: a repository refuses to store half a surrogate pair.
		const document = await built([{ title: "one", slug: 'a"<b>&' }], {
			map: {
				title: () => HOSTILE,
				link: (row) => `/p/${row.slug}`,
				content: () => HOSTILE,
				updated: "day",
			},
		});
		const { texts } = xmlOf((await document.handle()).body as string);
		expect(texts.title?.[1]).toBe(HELD);
		expect(texts.content?.[0]).toBe(HELD);
	});

	test("is a JSON Feed (#679)", async () => {
		const document = await built([{ title: "one", slug: "1", text: "body" }], {
			format: "json",
			path: "/feed.json",
			map: {
				title: "title",
				link: (row) => `https://elsewhere.example/${row.slug}`,
				id: "slug",
				content: "text",
				updated: "day",
				author: "title",
			},
		});
		const answer = await document.handle();
		expect(answer.headers["content-type"]).toBe(
			"application/feed+json; charset=utf-8",
		);
		expect(JSON.parse(answer.body as string)).toEqual({
			version: "https://jsonfeed.org/version/1.1",
			title: "News & <more>",
			home_page_url: `${ORIGIN}/`,
			feed_url: `${ORIGIN}/feed.json`,
			items: [
				{
					id: "1",
					url: "https://elsewhere.example/1",
					title: "one",
					content_text: "body",
					date_modified: "2026-01-02T00:00:00.000Z",
					authors: [{ name: "one" }],
				},
			],
		});
	});

	test("gives an id that is an IRI in Atom (#679)", async () => {
		const document = await built(
			[
				{
					title: "a",
					slug: "0190b8a0-0000-7000-8000-000000000000",
					day: "2026-01-03",
				},
				{ title: "b", slug: "tag:site.example,2026:b" },
				{ title: "c", slug: "c d", day: "2026-01-01" },
			],
			{ map: { title: "title", link: "slug", id: "slug", updated: "day" } },
		);
		const { texts } = xmlOf((await document.handle()).body as string);
		expect(texts.id?.slice(1)).toEqual([
			"urn:uuid:0190b8a0-0000-7000-8000-000000000000",
			// Its link is no address of http, so the row is left out.
			`${ORIGIN}/feed.xml#c%20d`,
		]);
	});

	test("keeps to its limit, and passes over what it cannot show (#679)", async () => {
		const document = await built(
			[
				{ title: "no day", slug: "x", day: "soon" },
				...Array.from({ length: 150 }, (_, n) => ({
					title: `t${n}`,
					slug: `${n}`,
					day: `2026-01-02T00:00:00.${String(999 - n)}Z`,
				})),
			],
			{ limit: 100 },
		);
		const { texts } = xmlOf((await document.handle()).body as string);
		expect(texts.title).toHaveLength(101);
		expect(texts.title?.[1]).toBe("t0");
	});

	test("is well formed with nothing to list (#679)", async () => {
		const { texts } = xmlOf((await (await built([])).handle()).body as string);
		expect(texts.updated).toEqual(["1970-01-01T00:00:00.000Z"]);
	});

	test("refuses bad options when it is declared (#679)", () => {
		const good = {
			origin: ORIGIN,
			path: "/feed.xml",
			format: "atom",
			from: "Site.posts",
			title: "News",
			map: { title: "title", link: "slug", updated: "day" },
		} as const;
		for (const bad of [
			{ path: undefined },
			{ format: "rss" },
			{ from: "" },
			{ title: "" },
			{ limit: 0 },
			{ limit: 101 },
			{ map: { title: "title", link: "slug" } },
			{ map: { ...good.map, other: "x" } },
			{ map: { ...good.map, link: 1 } },
		]) {
			expect(() => feed({ ...good, ...bad } as never)).toThrow();
		}
	});
});
