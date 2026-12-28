import { describe, expect, test } from "bun:test";
import { feed, sitemap } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	InvalidOutputStage,
	inMemoryProvider,
	listOf,
	operationOf,
	outputOf,
	repositoryOf,
	transformOf,
	useCaseOf,
} from "../../index";
import { locsOf, xmlOf } from "./site.fixtures";

const ORIGIN = "https://site.example";
const SECRET = "only-the-author-reads-this";

class Post extends entityOf(
	blueprintOf((ctx) => ({
		slug: ctx.string,
		status: ctx.string,
		note: ctx.string,
	})),
	{ sensitive: ["note"] },
) {}

const Posts = repositoryOf({
	entity: Post,
	actions: ["create", "delete", "findPage"],
});

/** What a blog lists: its published posts, whoever asks. */
class Published extends useCaseOf({
	name: "Published",
	access: { public: true },
	limits: [{ max: 1, per: "input.site", window: { minutes: 1 } }],
	blueprint: blueprintOf((ctx) => ({
		site: ctx.string,
		limit: ctx.optionalOf(ctx.integer),
		offset: ctx.optionalOf(ctx.integer),
	})),
	response: blueprintOf((ctx) => ({
		items: listOf(Post),
		total: ctx.integer,
		limit: ctx.integer,
		offset: ctx.integer,
	})),
	dependencies: { Posts },
}) {
	override async execute({ Posts = this.dependencies.Posts } = {}) {
		const page = await Posts.findPage({
			where: { status: "published" },
			// Two rows a page: the sinks have to follow, past the `limits`.
			limit: 2,
			offset: this.input.offset ?? 0,
		});
		return { ...page, items: [...page.items] };
	}
}

const Site = commandOf({ name: "Site", useCases: { published: Published } });

const seo = outputOf({
	name: "seo",
	commands: [Site],
	access: { required: true },
	pipe: [
		sitemap({
			origin: ORIGIN,
			entries: [
				{
					from: "Site.published",
					page: "/posts/{slug}",
					input: { site: "blog" },
				},
			],
		}),
	],
});
const news = outputOf({
	name: "news",
	commands: [Site],
	pipe: [
		feed({
			origin: ORIGIN,
			path: "/feed.xml",
			format: "atom",
			from: "Site.published",
			input: { site: "blog" },
			title: "News",
			map: {
				title: "slug",
				link: "slug",
				content: (row) => JSON.stringify(row),
				updated: "updatedAt",
			},
		}),
	],
});

async function blog() {
	const app = applicationOf({
		name: "blog",
		entities: { Post },
		repositories: { Posts },
		commands: { Site },
		outputs: { seo, news },
		provider: inMemoryProvider(),
	});
	const post = (slug: string, status = "published") =>
		new Post({ slug, status, note: SECRET });
	for (const slug of ["one", "two", "three", "four", "five"]) {
		await app.repositories.Posts.create(post(slug));
	}
	await app.repositories.Posts.create(post("a-draft", "draft"));
	const removed = post("removed");
	await app.repositories.Posts.create(removed);
	await app.repositories.Posts.delete(removed);
	return {
		sitemap: app.outputs.seo.build(),
		feed: app.outputs.news.build(),
	};
}

const asking = (headers: Record<string, string> = {}) => ({
	method: "GET",
	header: (name: string) => headers[name],
});

describe("what a site shows", () => {
	test("never a draft nor a removed row, in pages past the limits (#679)", async () => {
		const documents = await blog();
		const body = (await documents.sitemap.handle()).body as string;
		expect(locsOf(body).sort()).toEqual(
			["five", "four", "one", "three", "two"].map(
				(slug) => `${ORIGIN}/posts/${slug}`,
			),
		);
		const atom = (await documents.feed.handle()).body as string;
		expect(xmlOf(atom).names.filter((name) => name === "entry")).toHaveLength(
			5,
		);
		for (const text of [body, atom]) {
			expect(text).not.toContain("draft");
			expect(text).not.toContain("removed");
		}
	});

	test("never a sensitive value, asked for by function (#679)", async () => {
		const documents = await blog();
		const atom = (await documents.feed.handle()).body as string;
		expect(atom.match(/<entry>/g)).toHaveLength(5);
		expect(atom).not.toContain(SECRET);
	});

	test("the same addresses whatever Host and X-Forwarded-* say (#679)", async () => {
		const documents = await blog();
		for (const document of [documents.sitemap, documents.feed]) {
			const forged = await document.handle(
				asking({
					host: "evil.example",
					"x-forwarded-host": "evil.example",
					"x-forwarded-proto": "http",
					forwarded: "host=evil.example",
				}),
			);
			expect(forged).toEqual(await document.handle(asking()));
			expect(forged.body).not.toContain("evil");
		}
	});
});

/** A listing with the given access and route, and a transform that may lie about it. */
function declare(
	settings: { access?: object; route?: object; response?: unknown },
	changed?: (operation: object) => object,
	required = false,
) {
	class Listing extends useCaseOf({
		name: "Listing",
		blueprint: blueprintOf(() => ({})),
		response: listOf(blueprintOf((ctx) => ({ slug: ctx.string }))),
		...(settings as object),
	} as never) {
		override async execute() {
			return [];
		}
	}
	const Command = commandOf({
		name: "Site",
		useCases: { list: Listing as never },
	});
	const lie = transformOf({
		name: "lie",
		apply: (operation) => ({
			...operationOf(operation, {}),
			...changed?.(operation),
		}),
	});
	const entries = [{ from: "Site.list", page: "/{slug}" }];
	for (const sink of [
		sitemap({ origin: ORIGIN, entries }),
		feed({
			origin: ORIGIN,
			path: "/feed.json",
			format: "json",
			from: "Site.list",
			title: "News",
			map: { title: "slug", link: "slug", updated: "slug" },
		}),
	]) {
		outputOf({
			name: "seo",
			commands: [Command],
			...(required ? { access: { required: true } } : {}),
			pipe: [lie(), sink],
		});
	}
}

describe("a listing that is not for anyone", () => {
	test("is refused when the output is declared (#679)", () => {
		for (const access of [
			{},
			{ scopes: ["admin"] },
			{ scopes: ["admin"], public: false },
		]) {
			expect(() => declare({ access })).toThrow(InvalidOutputStage);
		}
		// What a transform says is not what the use case asks.
		expect(() =>
			declare({ access: {} }, () => ({ access: { public: true } })),
		).toThrow(InvalidOutputStage);
		// Nor is a public access that asks for something more.
		expect(() =>
			declare({ access: { public: true } }, () => ({
				access: { public: true, flag: "beta" },
			})),
		).toThrow(InvalidOutputStage);
		expect(() => declare({ access: { public: true } })).not.toThrow();
	});

	test("nor one behind a flag, whoever its access lets in (#679)", () => {
		expect(() => declare({ access: { public: true, flag: "beta" } })).toThrow(
			/asks for a flag/,
		);
	});

	test("an undeclared access follows access.required (#679)", () => {
		expect(() => declare({}, undefined, true)).toThrow(/declares no access/);
		expect(() => declare({})).not.toThrow();
	});

	test("and one that maps a sensitive key, which is named (#679)", () => {
		const map = { title: "slug", link: "slug", updated: "updatedAt" };
		const declared = (stage: ReturnType<typeof sitemap | typeof feed>) => () =>
			outputOf({ name: "seo", commands: [Site], pipe: [stage] });
		for (const entry of [{ page: "/posts/{note}" }, { lastmod: "note" }]) {
			expect(
				declared(
					sitemap({
						origin: ORIGIN,
						entries: [{ from: "Site.published", page: "/{slug}", ...entry }],
					}),
				),
			).toThrow(/"note" is sensitive/);
		}
		for (const key of ["title", "summary", "content", "author", "id"]) {
			expect(
				declared(
					feed({
						origin: ORIGIN,
						path: "/feed.json",
						format: "json",
						from: "Site.published",
						title: "News",
						map: { ...map, [key]: "note" },
					}),
				),
			).toThrow(/"note" is sensitive/);
		}
	});

	test("and so is what is no listing (#679)", () => {
		expect(() => declare({ route: { method: "post", path: "/p" } })).toThrow(
			/no listing/,
		);
		expect(() =>
			declare({ response: blueprintOf((ctx) => ({ slug: ctx.string })) }),
		).toThrow(/no list/);
		expect(() =>
			declare({
				response: blueprintOf((ctx) => ({
					items: listOf(ctx.string),
					total: ctx.integer,
				})),
			}),
		).toThrow(/offset/);
		expect(() =>
			outputOf({
				name: "seo",
				commands: [Site],
				pipe: [
					sitemap({
						origin: ORIGIN,
						entries: [{ from: "Site.nothing", page: "/{slug}" }],
					}),
				],
			}),
		).toThrow(/no operation "Site.nothing"/);
	});
});
