import { afterEach, describe, expect, test } from "bun:test";
import { sitemap } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	listOf,
	outputOf,
	useCaseOf,
} from "../../index";
import { manualClock } from "../../testing/index";
import { setClock } from "../clock";
import { locsOf } from "./site.fixtures";

const ORIGIN = "https://site.example";

afterEach(() => setClock(undefined));

function site(maxAge?: number) {
	const state = {
		builds: 0,
		fails: false,
		rows: [{ slug: "a", at: "2026-03-04T05:06:07.800Z" }],
	};
	class Pages extends useCaseOf({
		name: "Pages",
		access: { public: true },
		blueprint: blueprintOf(() => ({})),
		response: listOf(
			blueprintOf((ctx) => ({ slug: ctx.string, at: ctx.string })),
		),
	}) {
		override async execute() {
			state.builds++;
			await new Promise((resolve) => setTimeout(resolve, 5));
			if (state.fails) throw new Error("the store is away: secret-host");
			return state.rows;
		}
	}
	const Site = commandOf({ name: "Site", useCases: { pages: Pages } });
	const document = outputOf({
		name: "seo",
		commands: [Site],
		pipe: [
			sitemap({
				origin: ORIGIN,
				entries: [{ from: "Site.pages", page: "/{slug}", lastmod: "at" }],
				...(maxAge === undefined ? {} : { maxAge }),
			}),
		],
	}).build();
	return { state, document };
}

const asking = (headers: Record<string, string>, method = "GET") => ({
	method,
	header: (name: string) => headers[name],
});

describe("a site document", () => {
	test("has validators, and answers 304 to who has it (#679)", async () => {
		const { document } = site();
		const first = await document.handle();
		const etag = first.headers.etag as string;
		expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
		expect(etag).toBe(
			`"${new Bun.CryptoHasher("sha256").update(first.body as string).digest("hex")}"`,
		);
		expect(first.headers["cache-control"]).toBe("public, max-age=300");
		expect(first.headers["last-modified"]).toBe(
			"Wed, 04 Mar 2026 05:06:07 GMT",
		);
		for (const given of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
			const again = await document.handle(asking({ "if-none-match": given }));
			expect(again).toEqual({
				status: 304,
				headers: {
					"cache-control": "public, max-age=300",
					etag,
					"last-modified": "Wed, 04 Mar 2026 05:06:07 GMT",
				},
				cookies: [],
				body: null,
			});
		}
	});

	test("reads If-None-Match before If-Modified-Since (#679)", async () => {
		const { document } = site();
		const since = "Wed, 04 Mar 2026 05:06:07 GMT";
		const status = async (headers: Record<string, string>) =>
			(await document.handle(asking(headers))).status;
		expect(await status({ "if-modified-since": since })).toBe(304);
		expect(
			await status({ "if-modified-since": "Wed, 04 Mar 2026 05:06:06 GMT" }),
		).toBe(200);
		expect(await status({ "if-modified-since": "never" })).toBe(200);
		expect(
			await status({ "if-none-match": '"old"', "if-modified-since": since }),
		).toBe(200);
	});

	test("answers a HEAD as its GET, with no body (#679)", async () => {
		const { document } = site();
		const get = await document.handle(asking({}));
		const head = await document.handle(asking({}, "HEAD"));
		expect(head).toEqual({ ...get, body: null });
	});

	test("is built once for those who ask together, and kept for maxAge (#679)", async () => {
		const clock = manualClock();
		setClock(clock);
		const { state, document } = site(60);
		const answers = await Promise.all(
			Array.from({ length: 20 }, () => document.handle()),
		);
		expect(state.builds).toBe(1);
		expect(new Set(answers.map(({ headers }) => headers.etag)).size).toBe(1);
		state.rows.push({ slug: "b", at: "2026-05-01T00:00:00Z" });
		clock.advance(59_000);
		expect(locsOf((await document.handle()).body as string)).toHaveLength(1);
		clock.advance(1_000);
		expect(locsOf((await document.handle()).body as string)).toHaveLength(2);
		expect(state.builds).toBe(2);
	});

	test("is built on each request with maxAge 0 (#679)", async () => {
		const { state, document } = site(0);
		await document.handle();
		await document.handle();
		expect(state.builds).toBe(2);
	});

	test("answers a masked 500 when it cannot be built, and tries again (#679)", async () => {
		const clock = manualClock(0);
		setClock(clock);
		const { state, document } = site();
		state.fails = true;
		const failed = await document.handle();
		expect(failed.status).toBe(500);
		expect(failed.body).not.toContain("secret-host");
		expect(failed.headers.etag).toBeUndefined();
		state.fails = false;
		clock.advance(10_000);
		expect((await document.handle()).status).toBe(200);
	});
});
