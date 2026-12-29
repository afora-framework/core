import { afterEach, describe, expect, test } from "bun:test";
import { feed, sitemap } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	listOf,
	outputOf,
	useCaseOf,
} from "../../index";
import { manualClock } from "../../testing/index";
import { setClock } from "../clock";
import { locsOf, xmlOf } from "./site.fixtures";
import { listingOf, rowsOf, siteDocumentOf } from "./site-document";
import { sinkOf } from "./stage";

const ORIGIN = "https://site.example";

afterEach(() => setClock(undefined));

type Page = {
	items: { slug: string }[];
	next?: string;
	total?: number;
	limit?: number;
};

/** A site over a listing that answers what `page` gives for each cursor or offset. */
function site(
	kind: "cursor" | "offset",
	page: (at: string | number, call: number) => Page,
) {
	const state = { calls: 0 };
	class Pages extends useCaseOf({
		name: "Pages",
		access: { public: true },
		blueprint: blueprintOf((ctx) => ({
			after: ctx.optionalOf(ctx.string),
			offset: ctx.optionalOf(ctx.integer),
		})),
		response: blueprintOf((ctx) => ({
			items: listOf(blueprintOf((inner) => ({ slug: inner.string }))),
			...(kind === "cursor"
				? { next: ctx.optionalOf(ctx.string) }
				: { total: ctx.integer, limit: ctx.optionalOf(ctx.integer) }),
		})) as never,
	}) {
		override async execute() {
			const input = this.input as { after?: string; offset?: number };
			const at = kind === "cursor" ? (input.after ?? "") : (input.offset ?? 0);
			return page(at, state.calls++) as never;
		}
	}
	const Site = commandOf({ name: "Site", useCases: { pages: Pages } });
	const built = (stage: ReturnType<typeof sitemap | typeof feed>) =>
		outputOf({ name: "seo", commands: [Site], pipe: [stage] }).build();
	return {
		Site,
		state,
		sitemap: () =>
			built(
				sitemap({
					origin: ORIGIN,
					entries: [{ from: "Site.pages", page: "/{slug}" }],
				}),
			),
		feed: () =>
			built(
				feed({
					origin: ORIGIN,
					path: "/feed.xml",
					format: "atom",
					from: "Site.pages",
					title: "News",
					map: { title: "slug", link: "slug", updated: () => "2026-01-02" },
				}),
			),
	};
}

const slugs = (...names: string[]) => names.map((slug) => ({ slug }));
const paths = async (
	document: ReturnType<ReturnType<typeof site>["sitemap"]>,
) =>
	locsOf((await document.handle()).body as string).map((loc) =>
		loc.slice(ORIGIN.length),
	);

describe("the pages of a listing", () => {
	test("an empty one with next goes on (#679)", async () => {
		const pages: Record<string, Page> = {
			"": { items: slugs("a"), next: "1" },
			"1": { items: [], next: "2" },
			"2": { items: slugs("c") },
		};
		const { sitemap } = site("cursor", (at) => pages[at] as Page);
		expect(await paths(sitemap())).toEqual(["/a", "/c"]);
	});

	test("by offset, goes on by the limit of the page (#679)", async () => {
		const all = slugs("s0", "s1", "s2", "s3", "s4", "s5");
		const { sitemap } = site("offset", (at) => ({
			// Filtered after the page was read: fewer rows than asked.
			items: all
				.slice(Number(at), Number(at) + 2)
				.filter(({ slug }) => !["s1", "s2", "s3"].includes(slug)),
			total: all.length,
			limit: 2,
		}));
		expect(await paths(sitemap())).toEqual(["/s0", "/s4", "/s5"]);
	});

	test("an address given twice is written once (#679)", async () => {
		const given = site("cursor", (at) =>
			at === "" ? { items: slugs("a", "a"), next: "1" } : { items: slugs("a") },
		);
		expect(await paths(given.sitemap())).toEqual(["/a"]);
		const atom = (await given.feed().handle()).body as string;
		expect(xmlOf(atom).names.filter((name) => name === "entry")).toHaveLength(
			1,
		);
	});

	test("a cursor that never ends fails the build in time, for all who wait (#679)", async () => {
		const clock = manualClock(0);
		setClock(clock);
		const given = site("cursor", (_, call) => {
			clock.advance(1000);
			return { items: [{ slug: "" }], next: String(call) };
		});
		for (const document of [given.sitemap(), given.feed()]) {
			given.state.calls = 0;
			const answers = await Promise.all([document.handle(), document.handle()]);
			expect(answers.map(({ status }) => status)).toEqual([500, 500]);
			expect(given.state.calls).toBeLessThan(100);
		}
	});

	test("has a top on rows and on calls (#679)", async () => {
		const given = site("cursor", (_, call) => ({
			items: slugs("", ""),
			next: String(call),
		}));
		const spy = sinkOf({ name: "spy", build: (operations) => operations });
		const operations = outputOf({
			name: "spied",
			commands: [given.Site],
			pipe: [spy()],
		}).build();
		const listing = listingOf("sitemap", operations, "Site.pages");
		const read = async (top: { rows: number; calls: number }) => {
			for await (const _ of rowsOf(listing, {}, 1000, top)) {
			}
		};
		await expect(read({ rows: 10, calls: 1000 })).rejects.toThrow(/10 rows/);
		await expect(read({ rows: 1000, calls: 3 })).rejects.toThrow(/3 calls/);
	});

	test("a call that never answers ends at the time of the build (#679)", async () => {
		const document = siteDocumentOf({
			source: "sitemap",
			path: "/sitemap.xml",
			paths: ["/sitemap.xml"],
			type: "application/xml",
			maxAge: 300,
			timeout: 20,
			build: () => new Promise(() => {}),
		});
		expect((await document.handle()).status).toBe(500);
	});
});

describe("a build that failed", () => {
	test("is not tried again for ten seconds (#679)", async () => {
		const clock = manualClock(0);
		setClock(clock);
		let fails = true;
		const given = site("cursor", () => {
			if (fails) throw new Error("away");
			return { items: slugs("a") };
		});
		const document = given.sitemap();
		expect((await document.handle()).status).toBe(500);
		fails = false;
		clock.advance(9_000);
		expect((await document.handle()).status).toBe(500);
		expect(given.state.calls).toBe(1);
		clock.advance(1_000);
		expect((await document.handle()).status).toBe(200);
		expect(given.state.calls).toBe(2);
	});
});

test("a name in braces that the answer does not declare is refused (#679)", () => {
	class Pages extends useCaseOf({
		name: "Pages",
		blueprint: blueprintOf(() => ({})),
		response: listOf(blueprintOf((ctx) => ({ slug: ctx.string }))),
	}) {
		override async execute() {
			return [];
		}
	}
	const Site = commandOf({ name: "Site", useCases: { pages: Pages } });
	const declared = (page: string) => () =>
		outputOf({
			name: "seo",
			commands: [Site],
			pipe: [
				sitemap({ origin: ORIGIN, entries: [{ from: "Site.pages", page }] }),
			],
		});
	expect(declared("/p/{slug}")).not.toThrow();
	for (const page of ["/p/{post-slug}", "/p/{slgu}", "/p/{}"]) {
		expect(declared(page)).toThrow(/does not declare/);
	}
	for (const page of ["/p/{slug", "/p/slug}"]) {
		expect(declared(page)).toThrow(/brace/);
	}
});

test("a number and a boolean in input are taken (#679)", async () => {
	const seen: unknown[] = [];
	class Pages extends useCaseOf({
		name: "Pages",
		access: { public: true },
		blueprint: blueprintOf((ctx) => ({
			featured: ctx.boolean,
			category: ctx.integer,
			tag: ctx.integer,
		})),
		response: listOf(blueprintOf((ctx) => ({ slug: ctx.string }))),
	}) {
		override async execute() {
			seen.push({ ...this.input });
			return [{ slug: "a" }];
		}
	}
	const Site = commandOf({ name: "Site", useCases: { pages: Pages } });
	const input = { featured: true, category: 3, tag: "7" };
	for (const stage of [
		sitemap({
			origin: ORIGIN,
			entries: [{ from: "Site.pages", page: "/{slug}", input }],
		}),
		feed({
			origin: ORIGIN,
			path: "/f.json",
			format: "json",
			from: "Site.pages",
			title: "News",
			input,
			map: { title: "slug", link: "slug", updated: () => "2026-01-02" },
		}),
	]) {
		const document = outputOf({
			name: "seo",
			commands: [Site],
			pipe: [stage],
		}).build();
		expect((await document.handle()).status).toBe(200);
	}
	expect(seen).toEqual(Array(2).fill({ featured: true, category: 3, tag: 7 }));
});
