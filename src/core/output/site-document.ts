/**
 * What the sinks `sitemap` and `feed` share: the listing read as an anonymous
 * caller, the addresses, the escaping of XML and the served document with its
 * validators.
 */
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { currentTime } from "../clock";
import { resolveLogger } from "../logger/logger";
import { parseField } from "../parse/parse";
import { sensitivePathOf } from "../record/sensitive";
import { responseJsonOf } from "../use-case/response";
import { guardedInvoke } from "./access";
import { coerceTextValues } from "./coerce";
import { InvalidOutputStage } from "./exceptions";
import { uncountedCallOf } from "./output";
import { PROBLEM_MEDIA_TYPE, problemOf } from "./problem";
import type { HttpRequest, HttpResult } from "./types/http.interface";
import type { OperationDescriptor } from "./types/output.interface";
import type { SiteDocument, SiteRow } from "./types/site.interface";

export function refuse(source: string, reason: string): never {
	throw new InvalidOutputStage({ source, details: { reason } });
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Refuses a key of `value` that is not one of `keys`. */
export function onlyKeys(
	source: string,
	value: Record<string, unknown>,
	keys: readonly string[],
	where: string,
): void {
	for (const key of Object.keys(value)) {
		if (!keys.includes(key)) refuse(source, `${where} has no option "${key}".`);
	}
}

const LOCAL = ["localhost", "127.0.0.1", "[::1]"];

/** `given`, when it is an origin: `https`, or `http` for this machine, and nothing else. */
export function originOf(source: string, given: unknown): string {
	let url: URL | undefined;
	try {
		url = typeof given === "string" ? new URL(given) : undefined;
	} catch {}
	if (
		url === undefined ||
		url.origin !== given ||
		(url.protocol !== "https:" &&
			!(url.protocol === "http:" && LOCAL.includes(url.hostname)))
	) {
		refuse(
			source,
			'Expected origin to be one such as "https://site.example", with no path, query or user; "http" only for localhost.',
		);
	}
	return given as string;
}

const PATH = /^\/(?:[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:\/|$))*$/;

export function pathOf(source: string, given: unknown): string {
	if (typeof given !== "string" || !PATH.test(given) || given === "/") {
		refuse(
			source,
			'Expected path to be one such as "/sitemap.xml", with no parameters.',
		);
	}
	return given;
}

export function maxAgeOf(source: string, given: unknown = 300): number {
	if (
		typeof given !== "number" ||
		!Number.isInteger(given) ||
		given < 0 ||
		given > 3600
	) {
		refuse(source, "Expected maxAge to be a whole number from 0 to 3600.");
	}
	return given;
}

/**
 * `value` as an address: relative ones are joined to `origin`. `undefined`
 * for what is no address of `http` or `https`, or one with a user.
 */
export function linkOf(value: unknown, origin: string): URL | undefined {
	if (typeof value !== "string" || value === "") return undefined;
	let url: URL;
	try {
		url = new URL(value, `${origin}/`);
	} catch {
		return undefined;
	}
	return (url.protocol === "https:" || url.protocol === "http:") &&
		url.username === "" &&
		url.password === ""
		? url
		: undefined;
}

/** `value`, an ISO date or date and time, as a full one; `undefined` for anything else. */
export function dateOf(value: unknown): string | undefined {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) {
		return undefined;
	}
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/** The date of `row` in `key`: an entity never changed has no `updatedAt`, so its `createdAt` says it. */
export const dateKeyOf = (row: SiteRow, key: string): string | undefined =>
	dateOf(
		(Object.hasOwn(row, key) ? row[key] : undefined) ??
			(key === "updatedAt" ? row.createdAt : undefined),
	);

/** A half of a surrogate pair with no other half. */
const LONE = /\p{Surrogate}/gu;
/** The characters XML 1.0 has no way to hold. */
const FORBIDDEN = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const ENTITIES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&apos;",
	// A parser would read a bare one as a line feed.
	"\r": "&#13;",
};

/** `value` as text a document may hold, in any runtime. */
export const textOf = (value: string): string =>
	value.replace(LONE, "\uFFFD").replace(FORBIDDEN, "");

/** `value` as the text of an element or of a quoted attribute of XML. */
export const xmlText = (value: string): string =>
	textOf(value).replace(/[&<>"'\r]/g, (one) => ENTITIES[one] as string);

export const warn = (event: string, details: Record<string, unknown>): void =>
	resolveLogger(undefined, undefined)?.warn(event, details);

/** One listing a site document reads. */
export interface Listing {
	readonly operation: OperationDescriptor;
	/** How it is paged: a list answers at once, a page by offset or by cursor. */
	readonly paging: "list" | "offset" | "cursor";
	/** What each row is, as the response declares it. */
	readonly item: AnyBlueprint;
}

/**
 * The operation `from`, when it is a listing an anonymous caller may call;
 * refuses any other.
 */
export function listingOf(
	source: string,
	operations: readonly OperationDescriptor[],
	from: string,
): Listing {
	const operation = operations.find(({ id }) => id === from);
	if (operation === undefined) {
		refuse(source, `The output has no operation "${from}".`);
	}
	const { access } = operation;
	if (access?.flag !== undefined) {
		refuse(
			source,
			`"${from}" asks for a flag: a listing behind one is not read for a site.`,
		);
	}
	if (
		(access !== undefined &&
			!(Object.keys(access).length === 1 && access.public === true)) ||
		guardedInvoke.has(operation.invoke)
	) {
		refuse(
			source,
			`"${from}" asks who calls: only a listing whose access is { public: true } can be read for a site.`,
		);
	}
	if (
		(operation.route?.method !== undefined &&
			operation.route.method !== "get") ||
		operation.postOnly
	) {
		refuse(source, `"${from}" is not routed as a get: it is no listing.`);
	}
	const { response, input } = operation;
	if (isBlueprintList(response)) {
		return { operation, paging: "list", item: response.item as AnyBlueprint };
	}
	const keys = isBlueprint(response)
		? (response as AnyBlueprint).properties
		: {};
	if (!Object.hasOwn(keys, "items") || !isBlueprintList(keys.items)) {
		refuse(source, `"${from}" answers no list: it is no listing.`);
	}
	const paging = Object.hasOwn(keys, "next")
		? "cursor"
		: Object.hasOwn(keys, "total")
			? "offset"
			: "list";
	const asked = { cursor: "after", offset: "offset", list: undefined }[paging];
	if (asked !== undefined && !Object.hasOwn(input.properties, asked)) {
		refuse(
			source,
			`"${from}" answers in pages and its input has no "${asked}" to ask for the next.`,
		);
	}
	const item = (keys.items as { readonly item: unknown }).item;
	return { operation, paging, item: item as AnyBlueprint };
}

/** Refuses a key of the rows of `listing` that is sensitive: a document would hold its mask. */
export function refuseSecrets(
	source: string,
	{ operation, item }: Listing,
	mapped: readonly unknown[],
): void {
	for (const key of mapped) {
		if (typeof key !== "string") continue;
		if (sensitivePathOf(item, [key]) === undefined) continue;
		refuse(
			source,
			`"${key}" is sensitive in what "${operation.id}" answers: a public document would hold only its mask. Map another key.`,
		);
	}
}

/** The largest page the input of `operation` takes, up to `wanted`. */
function pageSizeOf(
	operation: OperationDescriptor,
	wanted: number,
): number | undefined {
	const { properties } = operation.input;
	if (!Object.hasOwn(properties, "limit")) return undefined;
	return [wanted, 1000, 500, 100, 50, 20, 10, 1].find(
		(size) =>
			size <= wanted &&
			parseField(
				properties.limit as BlueprintField,
				size,
				["limit"],
				operation.id,
			).issues === undefined,
	);
}

/** What one build may read, of all its listings together. */
export interface Budget {
	readonly rows: number;
	readonly calls: number;
	/** When the build ends, as `currentTime` tells it. */
	readonly until?: number;
	read?: number;
	called?: number;
}

/** The rows the 50 files of a sitemap hold, calls enough for them, and the time. */
const TOP = { rows: 2_500_000, calls: 50_000 };
const BUILD_MS = 60_000;
/** How long a build that failed is not tried again. */
const RETRY_MS = 10_000;

const tooLong = (what: string): Error =>
	new Error(
		`The listing did not end within ${what}: does its next page come to an end?`,
	);

/**
 * The rows of `listing`, in its order, page after page, as a caller with no
 * principal gets them: the same coercion and access, masked as answered, and
 * not counted in its `limits`.
 */
export async function* rowsOf(
	{ operation, paging }: Listing,
	given: Readonly<Record<string, unknown>> = {},
	wanted = 1000,
	budget: Budget = { ...TOP },
): AsyncGenerator<SiteRow> {
	const limit = Object.hasOwn(given, "limit")
		? undefined
		: pageSizeOf(operation, wanted);
	// What is not text is typed already.
	const texts = Object.fromEntries(
		Object.entries(given).filter(
			(entry): entry is [string, string] => typeof entry[1] === "string",
		),
	);
	const first: Record<string, unknown> = {
		...given,
		...coerceTextValues(operation.input, texts),
		...(limit === undefined ? {} : { limit }),
	};
	let next: Record<string, unknown> | undefined = first;
	let offset = typeof first.offset === "number" ? first.offset : 0;
	while (next !== undefined) {
		if (budget.until !== undefined && currentTime() >= budget.until) {
			throw tooLong("the time of a build");
		}
		budget.called = (budget.called ?? 0) + 1;
		if (budget.called > budget.calls) throw tooLong(`${budget.calls} calls`);
		const answer: unknown = JSON.parse(
			JSON.stringify(
				responseJsonOf(
					await operation.invoke(next, uncountedCallOf({ principal: null })),
				),
			) ?? "null",
		);
		const page = isObject(answer) ? answer : undefined;
		const items = Array.isArray(answer) ? answer : page?.items;
		if (!Array.isArray(items)) return;
		for (const item of items) {
			budget.read = (budget.read ?? 0) + 1;
			if (budget.read > budget.rows) throw tooLong(`${budget.rows} rows`);
			if (isObject(item)) yield item;
		}
		const before = next;
		next = undefined;
		if (paging === "offset") {
			// A page may hold fewer rows than it took: its limit is how far it went.
			const limit = Number(page?.limit);
			const step = Number.isInteger(limit) && limit > 0 ? limit : items.length;
			offset += step;
			if (step > 0 && offset < Number(page?.total)) {
				next = { ...first, offset };
			}
		} else if (paging === "cursor") {
			const cursor = page?.next;
			// A cursor that does not move would be read for ever.
			if (typeof cursor === "string" && cursor !== before.after) {
				next = { ...first, after: cursor };
			}
		}
	}
}

/** A file of a site document: its text and when what it lists last changed. */
export interface SiteFile {
	readonly body: string;
	readonly modified?: string | undefined;
}

interface Served {
	readonly headers: Readonly<Record<string, string>>;
	readonly etag: string;
	readonly modified: number | undefined;
	readonly body: string;
}

const opaque = (tag: string) => tag.trim().replace(/^W\//, "");

/** Whether the client that sent `request` has `served` already. */
function hasIt(
	request: Pick<HttpRequest, "header"> | undefined,
	{ etag, modified }: Served,
): boolean {
	const tags = request?.header("if-none-match");
	if (tags !== undefined) {
		return tags.split(",").some((tag) => {
			const one = opaque(tag);
			return one === "*" || one === etag;
		});
	}
	const since = Date.parse(request?.header("if-modified-since") ?? "");
	// An HTTP date has no milliseconds.
	return modified !== undefined && since >= modified - (modified % 1000);
}

async function servedOf(
	{ body, modified }: SiteFile,
	type: string,
	maxAge: number,
): Promise<Served> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(body),
	);
	const etag = `"${[...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("")}"`;
	const time = modified === undefined ? undefined : Date.parse(modified);
	return {
		etag,
		modified: time,
		body,
		headers: {
			"content-type": type,
			"cache-control": `public, max-age=${maxAge}`,
			etag,
			...(time === undefined
				? {}
				: { "last-modified": new Date(time).toUTCString() }),
		},
	};
}

const problem = (status: number, body: unknown): HttpResult => ({
	status,
	headers: { "content-type": PROBLEM_MEDIA_TYPE },
	cookies: [],
	body: JSON.stringify(body),
});

/**
 * The document `build` gives, by path, kept for `maxAge` seconds and built
 * once at a time, whoever asks meanwhile. A build that failed is not tried
 * again for ten seconds.
 */
export function siteDocumentOf({
	source,
	path,
	paths,
	type,
	maxAge,
	timeout = BUILD_MS,
	build,
}: {
	readonly source: string;
	readonly path: string;
	readonly paths: readonly string[];
	readonly type: string;
	readonly maxAge: number;
	readonly timeout?: number;
	readonly build: (budget: Budget) => Promise<ReadonlyMap<string, SiteFile>>;
}): SiteDocument {
	let kept:
		| { readonly at: number; readonly files: ReadonlyMap<string, Served> }
		| undefined;
	let building: Promise<ReadonlyMap<string, Served>> | undefined;
	let failed: { readonly at: number; readonly error: unknown } | undefined;
	/** `build`, ended when its time is over, whatever it waits for. */
	const inTime = async (): Promise<ReadonlyMap<string, SiteFile>> => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const over = new Promise<never>((_, reject) => {
			timer = setTimeout(() => reject(tooLong("the time of a build")), timeout);
		});
		try {
			return await Promise.race([
				build({ ...TOP, until: currentTime() + timeout }),
				over,
			]);
		} finally {
			clearTimeout(timer);
		}
	};
	const files = (): Promise<ReadonlyMap<string, Served>> => {
		if (kept && currentTime() - kept.at < maxAge * 1000) {
			return Promise.resolve(kept.files);
		}
		if (failed && currentTime() - failed.at < RETRY_MS) {
			return Promise.reject(failed.error);
		}
		building ??= (async () => {
			try {
				const built = new Map<string, Served>();
				for (const [name, file] of await inTime()) {
					built.set(name, await servedOf(file, type, maxAge));
				}
				kept = { at: currentTime(), files: built };
				failed = undefined;
				return built;
			} catch (error) {
				failed = { at: currentTime(), error };
				resolveLogger(undefined, undefined)?.error("output.site_failed", {
					sink: source,
					path,
					error,
				});
				throw error;
			}
		})().finally(() => {
			building = undefined;
		});
		return building;
	};
	return Object.freeze({
		path,
		paths: Object.freeze([...paths]),
		async handle(request, asked = path) {
			let served: Served | undefined;
			try {
				served = (await files()).get(asked);
			} catch (error) {
				return problem(500, problemOf(error, { status: 500 }));
			}
			if (served === undefined) {
				return problem(404, {
					type: "urn:afora:exception:NotFound",
					title: "NotFound",
					status: 404,
					detail: "No document is served at this path.",
				});
			}
			if (hasIt(request, served)) {
				const { "content-type": _, ...headers } = served.headers;
				return { status: 304, headers, cookies: [], body: null };
			}
			return {
				status: 200,
				headers: served.headers,
				cookies: [],
				body: request?.method === "HEAD" ? null : served.body,
			};
		},
	} satisfies SiteDocument);
}
