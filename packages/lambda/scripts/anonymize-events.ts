/**
 * Turns events recorded from a real deploy (examples/lambda-deploy with
 * RECORD_EVENTS=1) into the fixtures of tests/fixtures/real/<source>/<case>.json.
 *
 *   bun scripts/anonymize-events.ts <events.json> [out dir]
 *
 * The input is a JSON array of events, as the function logged them. Every value
 * that names the account, the deploy or the client is replaced with a
 * placeholder, the same one wherever it appears: the account id, the region,
 * the ids of the APIs, of the function URL and of the load balancer, request,
 * trace and CloudFront ids, source IPv4 and IPv6 addresses (with addresses of
 * the documentation ranges), the CloudFront viewer headers (ASN and country
 * get placeholders, the other geolocation ones are removed) and the time of
 * the recording (moved to 2026-01-01T00:00:00Z, the gaps between requests
 * kept). What drives the handler is
 * kept as recorded: paths, raw query strings and their encoding, multi-value
 * fields, bodies, `isBase64Encoded`, the casing of headers, `version` and the
 * shape of `requestContext`.
 *
 * The deploy writes the cookies of a request as `[redacted]`, in `cookies`
 * and in a `cookie` header alike; they are put back here as the test cookies
 * the requests sent (`sid=abc; theme=dark`). The recording shows which fields
 * carried cookies, not their content: the values in the fixtures are
 * reconstructed, not recorded.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Event = { [key: string]: Json };

const [input, outDir = join(import.meta.dir, "../tests/fixtures/real")] =
	process.argv.slice(2);
if (!input) {
	console.error(
		"usage: bun scripts/anonymize-events.ts <events.json> [out dir]",
	);
	process.exit(1);
}

/** The test cookies the recorded requests sent. */
const COOKIES = ["sid=abc", "theme=dark"];
const REDACTED = "[redacted]";
const REGION = "us-east-1";
const ACCOUNT = "123456789012";
/** The placeholder ids of each source, as the synthetic fixtures name them. */
const API_ID = { "apigw-v1": "abcdef1234", "apigw-v2": "fghij56789" } as const;
const FUNCTION_URL_ID = "abcdefghijklmnopqrstuvwxyz012345";
const ALB_NAME = "afora-la-Alb-EXAMPLE0ALB01-1234567890";
const TARGET_GROUP = "afora-AlbTa-EXAMPLE0TG001/0123456789abcdef";
/** The recording is moved to this time (2026-01-01T00:00:00Z), in ms. */
const EPOCH = Date.UTC(2026, 0, 1);
/** CloudFront viewer headers kept as recorded: they name no place. */
const VIEWER_KEPT = new Set([
	"cloudfront-viewer-http-version",
	"cloudfront-viewer-tls",
]);

const events = (await Bun.file(input).json()) as Event[];

const obj = (value: Json | undefined): { [key: string]: Json } =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? value
		: {};

function sourceOf(event: Event): keyof typeof API_ID | "function-url" | "alb" {
	const context = obj(event.requestContext);
	if ("elb" in context) return "alb";
	if (event.version === "2.0")
		return String(context.domainName).includes(".lambda-url.")
			? "function-url"
			: "apigw-v2";
	return "apigw-v1";
}

/** Exact strings to replace, longest first, gathered from the events. */
const exact = new Map<string, string>();
const counters = new Map<string, number>();
/** The placeholders made, so that a rewritten value is not rewritten again. */
const placeholders = new Set<string>();
/** A placeholder of `length` characters, numbered per kind. */
function fake(kind: string, value: string, make: (n: number) => string) {
	const known = exact.get(value);
	if (known) return known;
	if (placeholders.has(value)) return value;
	const n = (counters.get(kind) ?? 0) + 1;
	counters.set(kind, n);
	const replacement = make(n);
	exact.set(value, replacement);
	placeholders.add(replacement);
	return replacement;
}
const hex = (n: number, length: number) => n.toString(16).padStart(length, "0");
const uuid = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** A fake with the length of the value: a prefix, then the number. */
const shaped = (prefix: string, value: string) => (n: number) => {
	const digits = String(n);
	return (
		(prefix + "0".repeat(value.length)).slice(0, value.length - digits.length) +
		digits
	);
};

let region: string | undefined;
for (const event of events) {
	const source = sourceOf(event);
	const context = obj(event.requestContext);
	if (
		typeof context.accountId === "string" &&
		/^\d{12}$/.test(context.accountId)
	)
		exact.set(context.accountId, ACCOUNT);
	if (typeof context.domainName === "string")
		region ??= /\.([a-z]{2}-[a-z]+-\d)\./.exec(context.domainName)?.[1];
	if (source !== "alb" && typeof context.apiId === "string")
		exact.set(
			context.apiId,
			source === "function-url" ? FUNCTION_URL_ID : API_ID[source],
		);
	for (const key of ["requestId", "extendedRequestId"]) {
		const value = context[key];
		if (typeof value !== "string") continue;
		const padding = value.endsWith("=") ? "=" : "";
		const id = value.slice(0, value.length - padding.length);
		fake("request", value, (n) =>
			/^[0-9a-f-]{36}$/.test(value)
				? uuid(n)
				: shaped("EXAMPLEreqId", id)(n) + padding,
		);
	}
	for (const key of ["resourceId", "deploymentId"]) {
		const value = context[key];
		if (typeof value === "string")
			fake(key, value, shaped(key === "resourceId" ? "rsrc" : "depl", value));
	}
	const arn = obj(context.elb).targetGroupArn;
	if (typeof arn === "string") {
		const parts = /:targetgroup\/(.+)$/.exec(arn);
		if (parts?.[1]) exact.set(parts[1], TARGET_GROUP);
		const [, , , arnRegion, arnAccount] = arn.split(":");
		region ??= arnRegion;
		if (arnAccount && /^\d{12}$/.test(arnAccount))
			exact.set(arnAccount, ACCOUNT);
	}
	const headers = {
		...obj(event.headers),
		...obj(event.multiValueHeaders),
	};
	for (const [name, value] of Object.entries(headers)) {
		const values = (Array.isArray(value) ? value : [value]).map(String);
		const lower = name.toLowerCase();
		for (const v of values) {
			if (lower === "host" && v.includes(".elb."))
				exact.set(v.slice(0, v.indexOf(".")), ALB_NAME);
			if (lower === "x-amz-cf-id")
				fake("cf-id", v, (n) =>
					`EXAMPLE${"0".repeat(42)}${hex(n, 3)}==`.slice(-v.length),
				);
		}
	}
}
if (region) exact.set(region, REGION);

/** The earliest time of the recording, in ms; every time is moved by the same offset. */
const times = events.flatMap((event) => {
	const context = obj(event.requestContext);
	return [context.requestTimeEpoch, context.timeEpoch].filter(
		(value): value is number => typeof value === "number",
	);
});
const offset = times.length ? EPOCH - Math.min(...times) : 0;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
/** `14/Dec/2026:14:32:48 +0000`, the format of `requestTime` and `time`. */
function requestTimeOf(ms: number): string {
	const d = new Date(ms);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${two(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`;
}
function parseRequestTime(value: string): number | undefined {
	const m = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) \+0000$/.exec(
		value,
	);
	if (!m) return undefined;
	const [, day, month, year, h, min, sec] = m;
	return Date.UTC(
		Number(year),
		MONTHS.indexOf(month ?? ""),
		Number(day),
		Number(h),
		Number(min),
		Number(sec),
	);
}

/** Strings rewritten by pattern: trace ids, CloudFront hosts, IPv4 and IPv6 addresses. */
const ips = new Map<string, string>();
function ipOf(ip: string, client: boolean): string {
	const known = ips.get(ip);
	if (known) return known;
	const n = ips.size + 10;
	const replacement = `${client ? "203.0.113" : "198.51.100"}.${n}`;
	ips.set(ip, replacement);
	return replacement;
}
const ip6s = new Map<string, string>();
function ip6Of(ip: string): string {
	const known = ip6s.get(ip.toLowerCase());
	if (known) return known;
	const replacement = `2001:db8::${(ip6s.size + 10).toString(16)}`;
	ip6s.set(ip.toLowerCase(), replacement);
	return replacement;
}
/**
 * An IPv6 address: eight groups, or fewer around `::`. Times (`14:32:48`)
 * have neither, so they do not match.
 */
const IPV6 =
	/(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4})(?![\w:])/gi;
/** The first address of the first event is the client; the rest are proxies. */
function clientIp(): string | undefined {
	const context = obj(events[0]?.requestContext);
	const ip = obj(context.identity).sourceIp ?? obj(context.http).sourceIp;
	return typeof ip === "string" ? ip : undefined;
}
const client = clientIp();

const sortedExact = () =>
	[...exact.entries()].sort(([a], [b]) => b.length - a.length);

function rewrite(value: string, key: string): string {
	const lower = key.toLowerCase();
	if (lower === "cloudfront-viewer-asn") return "64496";
	if (lower === "cloudfront-viewer-country") return "US";
	if (lower.startsWith("cloudfront-viewer-") && !VIEWER_KEPT.has(lower))
		return REDACTED;
	if (lower === "requesttime" || lower === "time") {
		const ms = parseRequestTime(value);
		if (ms !== undefined) return requestTimeOf(ms + offset);
	}
	let out = value;
	for (const [from, to] of sortedExact()) out = out.split(from).join(to);
	out = out.replace(
		/Root=1-([0-9a-f]{8})-([0-9a-f]{24})/g,
		(_, time: string, id: string) =>
			`Root=1-${hex(Number.parseInt(time, 16) + Math.round(offset / 1000), 8)}-${fake("trace", id, (n) => hex(n, 24))}`,
	);
	out = out.replace(/\b[0-9a-f]{32}(?=\.cloudfront\.net)/g, (id) =>
		fake("via", id, (n) => hex(n, 32)),
	);
	out = out.replace(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\b/g, (ip) =>
		ipOf(ip, ip === client),
	);
	out = out.replace(IPV6, (ip) => (ip === "::" ? ip : ip6Of(ip)));
	return out;
}

/** The cookies the request sent, in place of `[redacted]`. */
function cookieValue(key: string, value: string, index: number): string {
	if (value !== REDACTED) return value;
	if (key === "cookies") return COOKIES[index] ?? value;
	if (key.toLowerCase() === "cookie") return COOKIES.join("; ");
	return value;
}

function walk(value: Json, key: string, index = 0): Json {
	// The body is kept as recorded: the requests sent no identifying data in it.
	if (key === "body") return value;
	if (typeof value === "string")
		return rewrite(cookieValue(key, value, index), key);
	if (
		typeof value === "number" &&
		(key === "requestTimeEpoch" || key === "timeEpoch")
	)
		return value + offset;
	if (Array.isArray(value)) return value.map((item, i) => walk(item, key, i));
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [k, walk(v, k)]),
		);
	return value;
}

const bodyOf = (event: Event): string => {
	const body = typeof event.body === "string" ? event.body : "";
	return event.isBase64Encoded ? atob(body) : body;
};

function caseOf(event: Event): string {
	const method = String(
		event.httpMethod ?? obj(obj(event.requestContext).http).method,
	);
	const path = String(event.path ?? event.rawPath);
	if (path === "/notes") {
		try {
			JSON.parse(bodyOf(event));
			return "create-note";
		} catch {
			return "invalid-json";
		}
	}
	if (path === "/session") return "session";
	if (method === "PUT" && path.startsWith("/avatars/")) return "upload";
	if (path === "/where") return "where";
	throw new Error(`an event that no case names: ${method} ${path}`);
}

const written = new Set<string>();
for (const event of events) {
	const source = sourceOf(event);
	const file = join(outDir, source, `${caseOf(event)}.json`);
	if (written.has(file)) throw new Error(`two events for ${file}`);
	written.add(file);
	await mkdir(join(outDir, source), { recursive: true });
	await Bun.write(file, `${JSON.stringify(walk(event, ""), null, "\t")}\n`);
}
console.log(`${written.size} fixtures in ${outDir}`);
