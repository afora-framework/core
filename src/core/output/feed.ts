/** The `feed` sink: the public rows of a listing, as Atom or JSON Feed. */
import {
	type Budget,
	dateKeyOf,
	dateOf,
	isObject,
	linkOf,
	listingOf,
	maxAgeOf,
	onlyKeys,
	originOf,
	pathOf,
	refuse,
	refuseSecrets,
	rowsOf,
	type SiteFile,
	siteDocumentOf,
	textOf,
	warn,
	xmlText,
} from "./site-document";
import { codedSinkOf, sinkOf } from "./stage";
import type { SinkStage } from "./types/output.interface";
import type {
	FeedOptions,
	FeedValue,
	SiteDocument,
	SiteRow,
} from "./types/site.interface";

const SOURCE = "feed";
/** The keys of `map`, the required ones first. */
const REQUIRED = ["title", "link", "updated"] as const;
const OPTIONAL = ["id", "summary", "content", "published", "author"] as const;
type MapKey = (typeof REQUIRED)[number] | (typeof OPTIONAL)[number];
/** The most rows read to find enough that can be shown. */
const MOST_READ = 1000;
const NEVER = "1970-01-01T00:00:00.000Z";

interface Settings extends Omit<FeedOptions, "limit" | "maxAge"> {
	readonly limit: number;
	readonly maxAge: number;
}

/** `options`, with its defaults, or why it cannot be used. */
function settingsOf(options: unknown): Settings {
	if (!isObject(options)) refuse(SOURCE, "Expected options to be an object.");
	onlyKeys(
		SOURCE,
		options,
		[
			"origin",
			"path",
			"format",
			"from",
			"title",
			"id",
			"limit",
			"input",
			"map",
			"maxAge",
		],
		SOURCE,
	);
	const { format, from, title, id, limit = 20, input, map } = options;
	const origin = originOf(SOURCE, options.origin);
	const path = pathOf(SOURCE, options.path);
	if (format !== "atom" && format !== "json") {
		refuse(SOURCE, 'Expected format to be "atom" or "json".');
	}
	if (typeof from !== "string" || from === "") {
		refuse(SOURCE, "Expected from to be the id of an operation.");
	}
	if (typeof title !== "string" || title.trim() === "") {
		refuse(SOURCE, "Expected title to be a non-empty string.");
	}
	if (id !== undefined && (typeof id !== "string" || id === "")) {
		refuse(SOURCE, "Expected id to be a non-empty string.");
	}
	if (
		typeof limit !== "number" ||
		!Number.isInteger(limit) ||
		limit < 1 ||
		limit > 100
	) {
		refuse(SOURCE, "Expected limit to be a whole number from 1 to 100.");
	}
	if (input !== undefined && !isObject(input)) {
		refuse(SOURCE, "Expected input to be an object.");
	}
	if (!isObject(map)) refuse(SOURCE, "Expected map to be an object.");
	onlyKeys(SOURCE, map, [...REQUIRED, ...OPTIONAL], "map");
	for (const key of [...REQUIRED, ...OPTIONAL]) {
		const value = map[key];
		if (value === undefined && !(REQUIRED as readonly string[]).includes(key)) {
			continue;
		}
		if (
			typeof value !== "function" &&
			(typeof value !== "string" || value === "")
		) {
			refuse(SOURCE, `Expected map.${key} to be a key of the row.`);
		}
	}
	return {
		...(options as unknown as FeedOptions),
		origin,
		path,
		limit,
		maxAge: maxAgeOf(SOURCE, options.maxAge),
	};
}

interface Item {
	readonly id: string;
	readonly url: string;
	readonly title: string;
	readonly summary?: string | undefined;
	readonly content?: string | undefined;
	readonly published?: string | undefined;
	readonly updated: string;
	readonly author?: string | undefined;
}

const text = (value: unknown): string | undefined =>
	typeof value === "string" || typeof value === "number"
		? textOf(String(value))
		: undefined;

/** The item of `row`; `undefined` without a title, an address or a date. */
function itemOf(row: SiteRow, { map, origin }: Settings): Item | undefined {
	const read = (key: MapKey): unknown => {
		const from: FeedValue | undefined = map[key];
		if (typeof from === "function") return from(row);
		return from !== undefined && Object.hasOwn(row, from)
			? row[from]
			: undefined;
	};
	const url = linkOf(read("link"), origin)?.href;
	const title = text(read("title"));
	const updated =
		typeof map.updated === "string"
			? dateKeyOf(row, map.updated)
			: dateOf(read("updated"));
	if (url === undefined || title === undefined || updated === undefined) {
		return undefined;
	}
	return {
		id: text(read("id")) || url,
		url,
		title,
		summary: text(read("summary")),
		content: text(read("content")),
		published: dateOf(read("published")),
		updated,
		author: text(read("author")),
	};
}

const element = (name: string, value: string | undefined, attributes = "") =>
	value === undefined
		? ""
		: `<${name}${attributes}>${xmlText(value)}</${name}>`;

const author = (name: string | undefined) =>
	name ? `<author>${element("name", name)}</author>` : "";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `id` as the IRI Atom asks for: a key of a row is often not one. */
const iriOf = (id: string, self: string): string => {
	if (UUID.test(id)) return `urn:uuid:${id}`;
	return /^[a-z][a-z0-9+.-]+:\S+$/i.test(id)
		? id
		: `${self}#${encodeURIComponent(id)}`;
};

function atomOf(
	items: readonly Item[],
	{ origin, path, title, id }: Settings,
	updated: string,
): string {
	const self = origin + path;
	const entries = items
		.map(
			(item) =>
				`<entry>${element("id", item.id === item.url ? item.url : iriOf(item.id, self))}${element("title", item.title)}<link rel="alternate" href="${xmlText(item.url)}"/>${element("updated", item.updated)}${element("published", item.published)}${author(item.author)}${element("summary", item.summary)}${element("content", item.content, ' type="text"')}</entry>\n`,
		)
		.join("");
	const signed = items.length > 0 && items.every((item) => item.author);
	return `<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n${element("id", id ?? self)}${element("title", title)}${element("updated", updated)}<link rel="self" href="${xmlText(self)}"/>${signed ? "" : author(title)}\n${entries}</feed>\n`;
}

const jsonOf = (
	items: readonly Item[],
	{ origin, path, title }: Settings,
): string =>
	JSON.stringify({
		version: "https://jsonfeed.org/version/1.1",
		title: textOf(title),
		home_page_url: `${origin}/`,
		feed_url: origin + path,
		items: items.map((item) => ({
			id: item.id,
			url: item.url,
			title: item.title,
			summary: item.summary,
			// An item has a text, whatever the row holds.
			content_text: item.content ?? item.summary ?? item.title,
			date_published: item.published,
			date_modified: item.updated,
			authors: item.author ? [{ name: item.author }] : undefined,
		})),
	});

/** The functions of `map`, by its keys. */
interface Hooks {
	readonly map?: Readonly<Record<string, FeedValue>>;
}

const stored = sinkOf<SiteDocument, FeedOptions, Hooks>({
	name: SOURCE,
	build: (operations, options, _context, hooks) => {
		const settings = settingsOf({
			...options,
			map: { ...options.map, ...hooks?.map },
		});
		const { from, path, format, limit, input, maxAge } = settings;
		const listing = listingOf(SOURCE, operations, from);
		refuseSecrets(SOURCE, listing, Object.values(settings.map));
		if (listing.operation.access === undefined) {
			warn("output.undeclared_access", { sink: SOURCE, from });
		}
		const build = async (budget: Budget): Promise<Map<string, SiteFile>> => {
			const items: Item[] = [];
			const written = new Set<string>();
			let read = 0;
			let skipped = 0;
			for await (const row of rowsOf(listing, input, limit, budget)) {
				const item = itemOf(row, settings);
				if (item === undefined) skipped++;
				else if (!written.has(item.id)) {
					written.add(item.id);
					items.push(item);
				}
				if (items.length >= limit || ++read >= MOST_READ) break;
			}
			if (skipped > 0) {
				warn("output.site_rows_skipped", {
					sink: SOURCE,
					from,
					rows: skipped,
				});
			}
			const modified = items.reduce<string | undefined>(
				(latest, { updated }) =>
					latest === undefined || updated > latest ? updated : latest,
				undefined,
			);
			const body =
				format === "atom"
					? atomOf(items, settings, modified ?? NEVER)
					: jsonOf(items, settings);
			return new Map([[path, { body, modified }]]);
		};
		return siteDocumentOf({
			source: SOURCE,
			path,
			paths: [path],
			type: `application/${format === "atom" ? "atom+xml" : "feed+json"}; charset=utf-8`,
			maxAge,
			build,
		});
	},
});

const coded = codedSinkOf(stored, (given: FeedOptions) => {
	const { map, from } = settingsOf(given);
	const functions: Record<string, FeedValue> = {};
	const plain: Record<string, string> = {};
	for (const [key, value] of Object.entries(map)) {
		if (typeof value === "function") functions[key] = value;
		else if (value !== undefined) plain[key] = value;
	}
	return {
		options: { ...given, map: plain as FeedOptions["map"] },
		hooks: Object.keys(functions).length > 0 ? { map: functions } : undefined,
		check: (operations) => {
			refuseSecrets(
				SOURCE,
				listingOf(SOURCE, operations, from),
				Object.values(plain),
			);
		},
	};
});

/**
 * A sink that builds the Atom or JSON Feed of a listing of the output, read as
 * a caller with no principal, in its order. Only a listing anyone may call is
 * taken. Experimental.
 */
export const feed: (options: FeedOptions) => SinkStage<SiteDocument> = coded;
