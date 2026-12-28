/** The `sitemap` sink: the public rows of listings, as the pages of a site. */
import { isBlueprint } from "../blueprint/is-blueprint";
import { recordFieldOf } from "../blueprint/record-field";
import { isBlueprintVariant } from "../blueprint/variant";
import { isProperty } from "../property/is-property";
import {
	type Budget,
	dateKeyOf,
	isObject,
	type Listing,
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
	warn,
	xmlText,
} from "./site-document";
import { codedSinkOf, sinkOf } from "./stage";
import type { OperationDescriptor, SinkStage } from "./types/output.interface";
import type {
	SiteDocument,
	SitemapEntry,
	SitemapOptions,
	SiteRow,
} from "./types/site.interface";

const SOURCE = "sitemap";
/** What one file of a sitemap may hold, and how many files there may be. */
const LIMITS = { urls: 50_000, bytes: 50 * 1024 * 1024, files: 50 };

const HEAD = '<?xml version="1.0" encoding="UTF-8"?>\n';
const NAMESPACE = "http://www.sitemaps.org/schemas/sitemap/0.9";
const OPEN = `<urlset xmlns="${NAMESPACE}" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n`;
const PLAIN = `<urlset xmlns="${NAMESPACE}">\n`;
const CLOSE = "</urlset>\n";

const PLACEHOLDER = /\{([^{}]*)\}/g;
const LANGUAGE = /^[A-Za-z0-9-]{1,35}$/;

const tooLarge = (files: number): Error =>
	new Error(
		`The sitemap takes more than ${files} files: list less in one sitemap, or declare another.`,
	);

/**
 * `parts` in files of at most `urls` of them and `bytes` of text; throws
 * when they take more than `files`. @internal
 */
export function dividedInto(
	parts: readonly string[],
	{ urls, bytes, files }: typeof LIMITS,
	overhead = 0,
): string[][] {
	const encoder = new TextEncoder();
	const divided: string[][] = [];
	let file: string[] = [];
	let size = overhead;
	for (const part of parts) {
		const length = encoder.encode(part).byteLength;
		if (file.length > 0 && (file.length >= urls || size + length > bytes)) {
			divided.push(file);
			if (divided.length >= files) throw tooLarge(files);
			file = [];
			size = overhead;
		}
		file.push(part);
		size += length;
	}
	divided.push(file);
	return divided;
}

/** The path of the file `n` of the sitemap at `path`: `/sitemap-1.xml`. */
const numbered = (path: string, n: number): string =>
	path.endsWith(".xml") ? `${path.slice(0, -4)}-${n}.xml` : `${path}-${n}`;

/** The values of the row in the segments of `page`; `undefined` when one is absent. */
function filled(
	page: string,
	row: SiteRow,
	language: string | undefined,
): string | undefined {
	let absent = false;
	const address = page.replace(PLACEHOLDER, (_, key: string) => {
		if (key === "lang" && language !== undefined) return language;
		let value = Object.hasOwn(row, key) ? row[key] : undefined;
		// A localized value, one for each language.
		if (language !== undefined && isObject(value)) value = value[language];
		const text =
			typeof value === "string" || typeof value === "number"
				? String(value)
				: "";
		// "." and ".." would name another page.
		if (text === "" || text === "." || text === "..") {
			absent = true;
			return "";
		}
		return encodeURIComponent(text.replace(/\p{Surrogate}/gu, "\uFFFD"));
	});
	return absent ? undefined : address;
}

interface Source {
	readonly listing: Listing;
	readonly entry: SitemapEntry;
}

/** Whether a row may hold `key`, as far as the response tells. */
function declares(item: unknown, key: string): boolean {
	const held = recordFieldOf(item)?.record.blueprint ?? item;
	if (isBlueprint(held)) return Object.hasOwn(held.properties, key);
	if (isBlueprintVariant(held)) {
		return Object.values(held.variants).some((one) => declares(one, key));
	}
	return !isProperty(held);
}

function sourcesOf(
	entries: readonly SitemapEntry[],
	operations: readonly OperationDescriptor[],
): Source[] {
	return entries.map((entry) => {
		const listing = listingOf(SOURCE, operations, entry.from);
		const { page, lastmod } = entry;
		const inPage =
			typeof page === "string"
				? [...page.matchAll(PLACEHOLDER)]
						.map(([, key = ""]) => key)
						.filter((key) => key !== "lang" || !entry.languages)
				: [];
		for (const key of inPage) {
			if (!declares(listing.item, key)) {
				refuse(
					SOURCE,
					`"{${key}}" names a key that "${entry.from}" does not declare.`,
				);
			}
		}
		refuseSecrets(SOURCE, listing, [...inPage, lastmod]);
		return { entry, listing };
	});
}

interface Address {
	readonly xml: string;
	readonly modified: string | undefined;
}

function addressOf(
	loc: string,
	modified?: string,
	alternates: readonly (readonly [string, string])[] = [],
): Address {
	const links = alternates
		.map(
			([language, href]) =>
				`<xhtml:link rel="alternate" hreflang="${xmlText(language)}" href="${xmlText(href)}"/>`,
		)
		.join("");
	const lastmod = modified ? `<lastmod>${modified}</lastmod>` : "";
	return {
		xml: `<url><loc>${xmlText(loc)}</loc>${lastmod}${links}</url>\n`,
		modified,
	};
}

const newest = (a: string | undefined, b: string | undefined) =>
	a === undefined || (b !== undefined && b > a) ? b : a;

async function addressesOf(
	{ listing, entry }: Source,
	origin: string,
	into: Address[],
	written: Set<string>,
	budget: Budget,
): Promise<void> {
	const { page, lastmod, languages, input } = entry;
	let skipped = 0;
	for await (const row of rowsOf(listing, input, 1000, budget)) {
		const found: (readonly [string, string])[] = [];
		for (const language of languages ?? [undefined]) {
			const given =
				typeof page === "function" ? page(row) : filled(page, row, language);
			const url = linkOf(given, origin);
			if (url === undefined || url.origin !== origin) continue;
			found.push([language ?? "", url.href]);
		}
		if (found.length === 0) skipped++;
		const modified =
			lastmod === undefined ? undefined : dateKeyOf(row, lastmod);
		for (const [, loc] of found) {
			if (written.has(loc)) continue;
			written.add(loc);
			into.push(addressOf(loc, modified, languages ? found : []));
		}
		if (into.length > LIMITS.urls * LIMITS.files) {
			throw tooLarge(LIMITS.files);
		}
	}
	if (skipped > 0) {
		warn("output.site_rows_skipped", {
			sink: SOURCE,
			from: entry.from,
			rows: skipped,
		});
	}
}

interface Settings {
	readonly origin: string;
	readonly path: string;
	readonly maxAge: number;
	readonly entries: readonly SitemapEntry[];
	readonly static: readonly string[];
}

async function filesOf(
	{ origin, path, static: fixed }: Settings,
	sources: readonly Source[],
	budget: Budget,
): Promise<Map<string, SiteFile>> {
	const written = new Set(
		fixed.map((page) => (linkOf(page, origin) as URL).href),
	);
	const addresses = [...written].map((loc) => addressOf(loc));
	for (const source of sources) {
		await addressesOf(source, origin, addresses, written, budget);
	}
	const open = sources.some(({ entry }) => entry.languages) ? OPEN : PLAIN;
	const divided = dividedInto(
		addresses.map(({ xml }) => xml),
		LIMITS,
		HEAD.length + open.length + CLOSE.length,
	);
	let at = 0;
	const files = divided.map((parts): SiteFile => {
		let modified: string | undefined;
		for (const end = at + parts.length; at < end; at++) {
			modified = newest(modified, addresses[at]?.modified);
		}
		return { body: `${HEAD}${open}${parts.join("")}${CLOSE}`, modified };
	});
	if (files.length === 1) return new Map([[path, files[0] as SiteFile]]);
	const named = files.map((file, n) => [numbered(path, n + 1), file] as const);
	const index = named
		.map(([name, { modified }]) => {
			const lastmod = modified ? `<lastmod>${modified}</lastmod>` : "";
			return `<sitemap><loc>${xmlText(origin + name)}</loc>${lastmod}</sitemap>\n`;
		})
		.join("");
	return new Map<string, SiteFile>([
		[
			path,
			{
				body: `${HEAD}<sitemapindex xmlns="${NAMESPACE}">\n${index}</sitemapindex>\n`,
				modified: files.reduce<string | undefined>(
					(latest, { modified }) => newest(latest, modified),
					undefined,
				),
			},
		],
		...named,
	]);
}

/** The functions of the options, by the index of their entry. */
interface Hooks {
	readonly pages?: Readonly<
		Record<string, (row: SiteRow) => string | undefined>
	>;
}

type Stored = Omit<SitemapOptions, "entries"> & {
	readonly entries: readonly (Omit<SitemapEntry, "page"> & {
		readonly page?: string;
	})[];
};

/** `options`, with its defaults, or why it cannot be used. */
function settingsOf(options: unknown): Settings {
	if (!isObject(options)) refuse(SOURCE, "Expected options to be an object.");
	onlyKeys(
		SOURCE,
		options,
		["origin", "path", "entries", "static", "maxAge"],
		SOURCE,
	);
	const origin = originOf(SOURCE, options.origin);
	const { entries, static: fixed = [] } = options;
	if (!Array.isArray(entries)) {
		refuse(SOURCE, "Expected entries to be a list.");
	}
	entries.forEach((entry: unknown, index) => {
		const where = `entries[${index}]`;
		if (!isObject(entry)) refuse(SOURCE, `Expected ${where} to be an object.`);
		onlyKeys(
			SOURCE,
			entry,
			["from", "page", "lastmod", "input", "languages"],
			where,
		);
		const { from, page, lastmod, input, languages } = entry;
		if (typeof from !== "string" || from === "") {
			refuse(SOURCE, `Expected ${where}.from to be the id of an operation.`);
		}
		if (
			typeof page !== "function" &&
			(typeof page !== "string" || !page.startsWith("/"))
		) {
			refuse(
				SOURCE,
				`Expected ${where}.page to be a path such as "/posts/{slug}", or a function.`,
			);
		}
		if (
			typeof page === "string" &&
			/[{}]/.test(page.replace(PLACEHOLDER, ""))
		) {
			refuse(SOURCE, `${where}.page has a brace with no pair.`);
		}
		if (lastmod !== undefined && typeof lastmod !== "string") {
			refuse(SOURCE, `Expected ${where}.lastmod to be a key of the row.`);
		}
		if (input !== undefined && !isObject(input)) {
			refuse(SOURCE, `Expected ${where}.input to be an object.`);
		}
		if (
			languages !== undefined &&
			(!Array.isArray(languages) ||
				languages.length === 0 ||
				languages.some((one) => typeof one !== "string" || !LANGUAGE.test(one)))
		) {
			refuse(SOURCE, `Expected ${where}.languages to be a list of tags.`);
		}
		if (
			typeof page === "string"
				? page.includes("{lang}") !== (languages !== undefined)
				: languages !== undefined
		) {
			refuse(
				SOURCE,
				`${where}: languages goes with a page path that has {lang}.`,
			);
		}
	});
	if (
		!Array.isArray(fixed) ||
		fixed.some(
			(page) =>
				typeof page !== "string" ||
				!page.startsWith("/") ||
				linkOf(page, origin)?.origin !== origin,
		)
	) {
		refuse(SOURCE, "Expected static to be a list of paths of the site.");
	}
	return {
		origin,
		path: pathOf(SOURCE, options.path ?? "/sitemap.xml"),
		maxAge: maxAgeOf(SOURCE, options.maxAge),
		entries: entries as readonly SitemapEntry[],
		static: fixed as readonly string[],
	};
}

const stored = sinkOf<SiteDocument, Stored, Hooks>({
	name: SOURCE,
	build: (operations, options, _context, hooks) => {
		const settings = settingsOf({
			...options,
			entries: options.entries.map((entry, index) => {
				const page = hooks?.pages?.[index];
				return page ? { ...entry, page } : entry;
			}),
		});
		const sources = sourcesOf(settings.entries, operations);
		for (const { listing, entry } of sources) {
			if (listing.operation.access === undefined) {
				warn("output.undeclared_access", { sink: SOURCE, from: entry.from });
			}
		}
		const { path, maxAge } = settings;
		return siteDocumentOf({
			source: SOURCE,
			path,
			paths: [
				path,
				...Array.from({ length: LIMITS.files }, (_, n) =>
					numbered(path, n + 1),
				),
			],
			type: "application/xml; charset=utf-8",
			maxAge,
			build: (budget) => filesOf(settings, sources, budget),
		});
	},
});

const coded = codedSinkOf(stored, (given: SitemapOptions) => {
	const { entries } = settingsOf(given);
	const pages: Record<string, (row: SiteRow) => string | undefined> = {};
	const plain = entries.map(({ page, ...entry }, index) => {
		if (typeof page !== "function") return { ...entry, page };
		pages[index] = page;
		return entry;
	});
	return {
		options: { ...given, entries: plain } as Stored,
		hooks: Object.keys(pages).length > 0 ? { pages } : undefined,
		check: (operations) => {
			sourcesOf(entries, operations);
		},
	};
});

/**
 * A sink that builds the sitemap of a site from listings of the output: each
 * entry reads one as a caller with no principal and gives an address for each
 * row. Only a listing anyone may call is taken. Experimental.
 */
export const sitemap: (options: SitemapOptions) => SinkStage<SiteDocument> =
	coded;
