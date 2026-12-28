# Sitemap and feed

A site with content needs a sitemap and a feed, and both are a listing in another format. The sinks `sitemap` and `feed` build them from the listings of an output, so what is public is said once, in the use case. They are **experimental** and may change in any release.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	listOf,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { feed, sitemap } from "@afora/core/experimental";

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		slug: ctx.string,
		status: ctx.string,
	})),
) {}
const Posts = repositoryOf({ entity: Post, actions: ["findPage", "create"] });

/** What the blog lists: the published posts, whoever asks. */
class PublishedPosts extends useCaseOf({
	name: "PublishedPosts",
	access: { public: true },
	blueprint: blueprintOf((ctx) => ({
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
			limit: 100,
			offset: this.input.offset ?? 0,
		});
		return { ...page, items: [...page.items] };
	}
}

const Site = commandOf({
	name: "Site",
	useCases: { posts: PublishedPosts },
});

export const Blog = applicationOf({
	name: "blog",
	entities: { Post },
	repositories: { Posts },
	commands: { Site },
	provider: inMemoryProvider(),
	outputs: {
		Sitemap: outputOf({
			name: "Sitemap",
			commands: [Site],
			pipe: [
				sitemap({
					origin: "https://site.example",
					entries: [
						{ from: "Site.posts", page: "/posts/{slug}", lastmod: "updatedAt" },
					],
					static: ["/", "/about"],
				}),
			],
		}),
		News: outputOf({
			name: "News",
			commands: [Site],
			pipe: [
				feed({
					origin: "https://site.example",
					path: "/feed.xml",
					format: "atom",
					from: "Site.posts",
					title: "News of the site",
					map: {
						title: "title",
						link: (row) => `/posts/${row.slug}`,
						updated: "updatedAt",
					},
				}),
			],
		}),
	},
});
```

## Serve them

The sinks that serve HTTP ([`@afora/hono`](../packages/hono/README.md), `@afora/express`, `@afora/fastify`, `@afora/elysia`) take the two stages as options, and serve the documents beside the routes, with `HEAD` and conditional requests:

```ts
import { feed, sitemap } from "@afora/core/experimental";
import { hono } from "@afora/hono";

hono({
	sitemap: sitemap({
		origin: "https://site.example",
		entries: [{ from: "Site.posts", page: "/posts/{slug}" }],
	}),
	// One feed, or a list of them.
	feed: feed({
		origin: "https://site.example",
		path: "/feed.xml",
		format: "atom",
		from: "Site.posts",
		title: "News",
		map: { title: "title", link: "slug", updated: "updatedAt" },
	}),
});
```

The listings are operations of the same output. A path a route, `docs`, `contracts` or another document takes is refused when the output is built, and so is a value that is not one of these stages. In an `afora.json` they are the JSON options of each, and the calls are generated:

```json
{
	"sink": "hono",
	"options": {
		"sitemap": {
			"origin": "https://site.example",
			"entries": [{ "from": "Site.posts", "page": "/posts/{slug}" }]
		}
	}
}
```

The options of a sink that hold them are built from code: `resolve` of a stage catalog does not turn their JSON into stages.

### Without an HTTP sink

Each sink builds a document: `paths`, what it may be asked for, and `handle(request, path)`, which answers a `GET` or a `HEAD`. It reads `if-none-match` and `if-modified-since` of the request and nothing else, so any server can send it. With the web `Request` and `Response`:

<!-- docs:code continue -->
```ts
const documents = [
	Blog.outputs.Sitemap.build(),
	Blog.outputs.News.build(),
];

export async function site(request: Request): Promise<Response> {
	const { pathname } = new URL(request.url);
	const document = documents.find(({ paths }) => paths.includes(pathname));
	if (document === undefined) return new Response(null, { status: 404 });
	const { status, headers, body } = await document.handle(
		{
			method: request.method,
			header: (name) => request.headers.get(name) ?? undefined,
		},
		pathname,
	);
	return new Response(body, { status, headers });
}
```

## What is shown

The listing is called as a request with no principal: the same coercion, the same `access`, no cookie and no header. Its `limits` do not count these calls, since the document is kept. What it answers is what is listed, so a draft stays out because the listing leaves it out, a soft-deleted row because no query gives it, and a sensitive key is masked as in any answer. Mapping one, in `page`, `lastmod` or `map`, is refused when the output is declared, with the key named: its mask in a public document would be of no use and would say that there is a secret. A function of `page` or `map` is not looked into.

- **Only for anyone.** A listing whose `access` is anything but `{ public: true }` is refused when the output is declared, one behind a [flag](flags.md) included. One with no `access` is refused under `access.required`, and else read, with a warning in the log (`output.undeclared_access`).
- **Only a listing.** A list, or a page: `{ items, total, limit, offset }`, followed by `offset`, or `{ items, next }`, followed by `after`. The input needs that key. A route that is not a `get` is refused. A page may hold fewer rows than asked, or none: an offset goes on by the `limit` of the page, and a cursor while there is a `next`. An address, or an item of a feed by its `id`, is written once. In an afora.json, `validateSpec` also says when `from` clearly answers one item and not a list.
- **Addresses** start with `origin`, never with a header of the request. `origin` is `https://site.example`, with no path; `http` only for localhost.

## Sitemap

`sitemap({ origin, path, entries, static, maxAge })`, at `/sitemap.xml` by default.

| Option of an entry | What it says |
| --- | --- |
| `from` | The listing, by operation id. |
| `page` | The path of a row, with `{key}` for its values, each encoded as one segment; or a function giving a path or an address. |
| `lastmod` | The key with the date of the page. An entity never changed has no `updatedAt`, so its `createdAt` says it. |
| `input` | The input of the listing, besides its paging. |
| `languages` | One address for each language, each with the others as `xhtml:link` alternates. `page` has `{lang}`, and a localized value of the row is read in it. |

A name in braces in `page` must be a key the listing declares, or the output is refused when declared. A row whose address has no value is left out, and so is an address of another origin. Past 50,000 addresses or 50 MB, `path` is an index of `/sitemap-1.xml`, `/sitemap-2.xml` and so on, up to 50 files; a site larger than that is a `500`, with the reason in the log.

## Feed

`feed({ origin, path, format, from, title, id, limit, input, map, maxAge })`. `format` is `"atom"` or `"json"` ([JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/)), and `limit` the most items, 20 by default and at most 100, in the order of the listing.

`map` says where each part of an item comes from, a key of the row or a function of it: `title`, `link` and `updated`, required, and `id` (the link by default), `summary`, `content` (plain text), `published` and `author`. A row without a title, an `http` address or a date is left out. A link may be of another origin.

Text is escaped for XML, the characters XML 1.0 cannot hold are removed, and half a surrogate pair is replaced.

## Caching

A document is built when it is first asked for and kept in memory for `maxAge` seconds (300 by default, 0 to 3600), one build at a time whoever asks meanwhile. It is sent with `Cache-Control: public, max-age=<maxAge>`, a strong `ETag` (the SHA-256 of its bytes) and, when its rows have dates, `Last-Modified`, the newest of them. A request that has it gets a `304`; `If-None-Match` is read before `If-Modified-Since`.

One build reads at most 2,500,000 rows, what 50 files hold, in at most 50,000 calls and 60 seconds; past any of them it fails, so a listing whose cursor never ends is a `500` and not an endless build. A build that failed is not tried again for 10 seconds: requests in that time get the same `500`.

## In `afora.json`

The same options, with strings alone: a function is code, and an output given one is imported.

```json afora:outputs
{
	"Sitemap": {
		"commands": ["Site"],
		"pipe": [
			{
				"sink": "sitemap",
				"options": {
					"origin": "https://site.example",
					"entries": [{ "from": "Site.posts", "page": "/posts/{slug}" }]
				}
			}
		]
	}
}
```

What these do not do is in [Known limits](limits.md#sitemap-and-feed).
