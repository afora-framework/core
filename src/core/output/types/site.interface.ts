import type { JsonValue } from "../../json";
import type { HttpRequest, HttpResult } from "./http.interface";

/** A row of a listing as an anonymous caller reads it: JSON, sensitive values masked. @experimental */
export type SiteRow = Readonly<Record<string, unknown>>;

/** A listing whose rows are pages of a site. @experimental */
export interface SitemapEntry {
	/** The listing, by operation id (`"Site.pages"`). */
	readonly from: string;
	/**
	 * The address of a row: a path with `{key}` for each value of the row
	 * (`"/posts/{slug}"`), or a function that gives a path or a URL of the origin.
	 */
	readonly page: string | ((row: SiteRow) => string | undefined);
	/** The key of the row that says when the page changed. */
	readonly lastmod?: string;
	/** The input of the listing, besides its paging. */
	readonly input?: Readonly<Record<string, JsonValue>>;
	/**
	 * One address for each language, each with the others as its alternates:
	 * `page` has `{lang}`, and a localized value of the row is read in it.
	 */
	readonly languages?: readonly string[];
}

/** What `sitemap` takes. @experimental */
export interface SitemapOptions {
	/** Where the site is served, as `https://site.example`: every address starts with it. */
	readonly origin: string;
	/** @default "/sitemap.xml" */
	readonly path?: string;
	readonly entries: readonly SitemapEntry[];
	/** Pages that come from no listing, as `"/about"`. */
	readonly static?: readonly string[];
	/**
	 * The seconds a built document is kept, from 0 to 3600.
	 *
	 * @default 300
	 */
	readonly maxAge?: number;
}

/** Where a value of an item of a feed comes from: a key of the row, or a function of it. @experimental */
export type FeedValue = string | ((row: SiteRow) => unknown);

/** What `feed` takes. @experimental */
export interface FeedOptions {
	/** Where the site is served, as `https://site.example`. */
	readonly origin: string;
	readonly path: string;
	readonly format: "atom" | "json";
	/** The listing, by operation id (`"Site.posts"`). */
	readonly from: string;
	readonly title: string;
	/** The `id` of an Atom feed. The address of the feed by default. */
	readonly id?: string;
	/**
	 * The most items, from 1 to 100.
	 *
	 * @default 20
	 */
	readonly limit?: number;
	/** The input of the listing, besides its paging. */
	readonly input?: Readonly<Record<string, JsonValue>>;
	readonly map: {
		readonly title: FeedValue;
		readonly link: FeedValue;
		/** The link by default. */
		readonly id?: FeedValue;
		readonly summary?: FeedValue;
		/** Plain text: it is not sent as HTML. */
		readonly content?: FeedValue;
		readonly published?: FeedValue;
		readonly updated: FeedValue;
		readonly author?: FeedValue;
	};
	/**
	 * The seconds a built document is kept, from 0 to 3600.
	 *
	 * @default 300
	 */
	readonly maxAge?: number;
}

/**
 * What the sinks `sitemap` and `feed` build: documents a server sends as they
 * are, with their validators. @experimental
 */
export interface SiteDocument {
	readonly path: string;
	/** Every path it may serve: a large sitemap is divided into numbered files. */
	readonly paths: readonly string[];
	/**
	 * The answer to a `GET` or a `HEAD` of `path` (the first one by default).
	 * Only `if-none-match` and `if-modified-since` are read of the request.
	 * Never rejects.
	 */
	handle(
		request?: Pick<HttpRequest, "header" | "method">,
		path?: string,
	): Promise<HttpResult>;
}
