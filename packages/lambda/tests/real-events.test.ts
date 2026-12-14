import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
	type AlbResult,
	type ApiGatewayV1Result,
	type ApiGatewayV2Result,
	type LambdaEvent,
	type LambdaResult,
	type LambdaSource,
	lambdaHandler,
} from "../src/index";
import { build } from "./app";

/**
 * Events recorded from a real deploy of examples/lambda-deploy on the four
 * sources, made anonymous by scripts/anonymize-events.ts. Each is replayed
 * through the handler over the app of tests/app.ts, which has the routes of the
 * example; the answers of the deploy were not recorded, so the assertions are
 * what the example's README says each request gets.
 */
const REAL = join(import.meta.dir, "fixtures", "real");
const SOURCES = ["apigw-v1", "apigw-v2", "function-url", "alb"] as const;
/** The host each source was called at, as the placeholders of the anonymizer name it. */
const HOSTS: Record<LambdaSource, string> = {
	"apigw-v1": "abcdef1234.execute-api.us-east-1.amazonaws.com",
	"apigw-v2": "fghij56789.execute-api.us-east-1.amazonaws.com",
	"function-url":
		"abcdefghijklmnopqrstuvwxyz012345.lambda-url.us-east-1.on.aws",
	alb: "afora-la-alb-example0alb01-1234567890.us-east-1.elb.amazonaws.com",
};

const real = async (source: string, name: string): Promise<LambdaEvent> =>
	Bun.file(join(REAL, source, `${name}.json`)).json();

const replay = (event: LambdaEvent, awsRequestId = "req-real-1") =>
	lambdaHandler(build().api)(event, {
		awsRequestId,
		functionName: "afora-lambda",
	});

function headersOf(result: LambdaResult): Record<string, string[]> {
	const headers: Record<string, string[]> = {};
	const single = (result as ApiGatewayV2Result | AlbResult).headers ?? {};
	for (const [name, value] of Object.entries(single))
		headers[name.toLowerCase()] = [value];
	const multi =
		(result as ApiGatewayV1Result | AlbResult).multiValueHeaders ?? {};
	for (const [name, values] of Object.entries(multi))
		headers[name.toLowerCase()] = [...values];
	return headers;
}

const jsonOf = (result: LambdaResult): Record<string, unknown> => {
	expect(result.isBase64Encoded).toBe(false);
	return JSON.parse(result.body);
};

/** The event with another path (and, if given, another query), in the fields of its source. */
function moved(event: LambdaEvent, path: string, query?: string): LambdaEvent {
	const copy = structuredClone(event) as Record<string, unknown>;
	if ("rawPath" in copy) {
		copy.rawPath = path;
		if (query !== undefined) {
			copy.rawQueryString = query;
			delete copy.queryStringParameters;
		}
	} else {
		copy.path = path;
		if (query !== undefined) {
			copy.queryStringParameters = null;
			copy.multiValueQueryStringParameters = null;
		}
	}
	return copy as LambdaEvent;
}

describe("lambdaHandler: events recorded from a real deploy (#332)", () => {
	for (const source of SOURCES) {
		describe(source, () => {
			test(`a valid note is a 201 (#332)`, async () => {
				const result = await replay(await real(source, "create-note"));
				expect(result.statusCode).toBe(201);
				const { note } = jsonOf(result) as { note: Record<string, unknown> };
				expect(note.title).toBe("Hello");
			});

			test(`a body that is not JSON is a 400 (#332)`, async () => {
				const result = await replay(await real(source, "invalid-json"));
				expect(result.statusCode).toBe(400);
				expect(jsonOf(result).title).toBe("InvalidRequestBody");
			});

			test(`two cookies are two separate Set-Cookie (#332)`, async () => {
				const result = await replay(await real(source, "session"));
				expect(result.statusCode).toBe(200);
				let cookies: readonly string[];
				if (source === "apigw-v2" || source === "function-url") {
					const v2 = result as ApiGatewayV2Result;
					cookies = v2.cookies;
					expect(v2.headers["set-cookie"]).toBeUndefined();
				} else {
					const multi = (result as ApiGatewayV1Result | AlbResult)
						.multiValueHeaders;
					cookies = multi?.["set-cookie"] ?? [];
					expect((result as AlbResult).headers).toBeUndefined();
				}
				expect(cookies).toHaveLength(2);
				expect(cookies[0]).toStartWith("sid=s-1;");
				expect(cookies[1]).toStartWith("theme=dark;");
			});

			test(`the multipart upload arrives with its 20 bytes (#332)`, async () => {
				const result = await replay(await real(source, "upload"));
				expect(result.statusCode).toBe(200);
				expect(jsonOf(result)).toMatchObject({
					name: "ana",
					bytes: 20,
					type: "image/png",
					// The sha256 of the 20-byte PNG the requests sent: the bytes, not only their count.
					sha256:
						"d51696591e6a664adeecee08d772d017975c6d8d466d015246afd911ca06d7e8",
				});
			});

			test(`/where with its query keys is the 400 of undeclared keys (#332)`, async () => {
				const result = await replay(await real(source, "where"), "req-where");
				expect(result.statusCode).toBe(400);
				expect(headersOf(result)["x-request-id"]).toEqual(["req-where"]);
				const { issues } = jsonOf(result) as {
					issues: { path: string[]; code: string }[];
				};
				expect(
					issues.map((issue) => `${issue.path.join(".")}:${issue.code}`).sort(),
				).toEqual(["plus:undeclared_key", "tag:undeclared_key"]);
			});

			test(`/where reads the request id and the source of the invocation (#332)`, async () => {
				const event = moved(await real(source, "where"), "/where", "");
				const result = await replay(event, "req-where");
				expect(result.statusCode).toBe(200);
				expect(headersOf(result)["x-request-id"]).toEqual(["req-where"]);
				const body = jsonOf(result);
				expect(body.awsRequestId).toBe("req-where");
				expect(body.source).toBe(source);
				expect(new URL(body.url as string).host).toBe(HOSTS[source]);
			});

			test(`the URL ignores X-Forwarded-Host and decodes the query (#332)`, async () => {
				const event = await real(source, "where");
				const result = await replay(moved(event, "/raw/echo"));
				expect(result.statusCode).toBe(200);
				const seen = jsonOf(result) as {
					url: string;
					host: string;
					cookie: string;
				};
				const url = new URL(seen.url);
				expect(seen.host).toBe(HOSTS[source]);
				expect(seen.url).not.toContain("evil.example");
				expect(url.pathname).toBe("/raw/echo");
				expect(url.searchParams.getAll("tag")).toEqual(["a b", "c&d"]);
				expect(url.searchParams.get("plus")).toBe("1+1 2");
				expect(seen.cookie).toBe("sid=abc; theme=dark");
			});
		});
	}
});

/** What would name the account, the deploy or the client in a recorded event. */
const LEAKS: [string, RegExp, (match: string) => boolean][] = [
	[
		"a 12-digit account id",
		/(?<![\w.-])\d{12}(?![\w.-])/g,
		(id) => id === "123456789012",
	],
	[
		"an IPv4 address outside the documentation ranges",
		/(?<![\d.])\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![\d.])/g,
		(ip) =>
			ip.startsWith("192.0.2.") ||
			ip.startsWith("198.51.100.") ||
			ip.startsWith("203.0.113."),
	],
	[
		"an IPv6 address outside the documentation range",
		/(?<![\w:])(?:(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}|(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4}::(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{0,4})(?![\w:])/gi,
		(ip) => ip === "::" || ip.toLowerCase().startsWith("2001:db8:"),
	],
	[
		"a CloudFront viewer ASN or country other than the placeholders",
		/"CloudFront-Viewer-(?:ASN|Country)":\s*\[?"([^"]*)"/gi,
		(header) => header.endsWith('"64496"') || header.endsWith('"US"'),
	],
	[
		"a CloudFront viewer location header",
		/"CloudFront-Viewer-(?!ASN"|Country"|TLS"|Http-Version")[\w-]+":\s*\[?"(?!\[redacted\]")[^"]*"/gi,
		() => false,
	],
	[
		"an AWS hostname other than the placeholders",
		/[a-z0-9.-]+\.(?:amazonaws\.com|on\.aws)/gi,
		(host) =>
			Object.values(HOSTS).includes(host.toLowerCase()) ||
			host ===
				"afora-la-Alb-EXAMPLE0ALB01-1234567890.us-east-1.elb.amazonaws.com",
	],
];

test("the recorded events hold no account id, client IP, viewer location or AWS hostname (#332)", async () => {
	const files = (await readdir(REAL, { recursive: true })).filter((file) =>
		file.endsWith(".json"),
	);
	expect(files).toHaveLength(20);
	const found: string[] = [];
	for (const file of files) {
		const text = await Bun.file(join(REAL, file)).text();
		for (const [what, pattern, allowed] of LEAKS)
			for (const [match] of text.matchAll(pattern))
				if (!allowed(match)) found.push(`${file}: ${what}: ${match}`);
	}
	expect(found).toEqual([]);
});

// The recording shows that a function URL sends a `cookie` header beside
// `cookies`; the deploy redacted both, so their values here are the ones the
// anonymizer put back, the cookies the request sent.
test("a function URL sends a cookie header beside its cookies; the app gets them once (#332)", async () => {
	const event = (await real("function-url", "where")) as Extract<
		LambdaEvent,
		{ version: "2.0" }
	>;
	expect(event.cookies).toEqual(["sid=abc", "theme=dark"]);
	expect(event.headers?.cookie).toBe("sid=abc; theme=dark");
	const result = await replay(moved(event, "/raw/echo"));
	expect(jsonOf(result).cookie).toBe("sid=abc; theme=dark");
});
