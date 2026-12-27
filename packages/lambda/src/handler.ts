import { decodeBase64, encodeBase64 } from "./base64";
import type {
	AlbEvent,
	AlbResult,
	ApiGatewayV1Event,
	ApiGatewayV1Result,
	ApiGatewayV2Event,
	ApiGatewayV2Result,
	LambdaContext,
	LambdaEvent,
	LambdaResult,
	LambdaSource,
} from "./events";
import {
	InvalidLambdaHandlerOptions,
	UnsupportedLambdaEvent,
} from "./exceptions";

/**
 * What the handler gives the app as the second argument of `fetch`: the
 * event, the context of the invocation and where the event came from.
 * With `@afora/hono` it is the `env` of the Hono context, so a factory of
 * services reads it as `lambdaOf(scope.native)`.
 */
export interface LambdaBindings {
	readonly event: LambdaEvent;
	readonly context: LambdaContext;
	readonly source: LambdaSource;
}

/** Anything that answers a `Request`: the Hono app of `@afora/hono`, or any `fetch`. */
export interface FetchApp {
	fetch(
		request: Request,
		bindings: LambdaBindings,
	): Response | Promise<Response>;
}

/** The options of `lambdaHandler`. */
export interface LambdaHandlerOptions {
	/**
	 * The application to start before the first request (`app.start()`):
	 * started once per execution environment, and again on the next
	 * invocation when it failed.
	 */
	readonly start?: { start(): unknown };
	/**
	 * The header the output reads the request id from, as its `requestId`
	 * option: `true` (the default) for `x-request-id`, a header name, or
	 * `false` to leave the request as it is. A request without a valid id in
	 * that header gets the `awsRequestId` of the invocation; one the client
	 * sent is kept.
	 */
	readonly requestId?: boolean | string;
	/**
	 * The largest body, in bytes, that reaches the app; a larger one is a 413.
	 * An integer greater than 0 (`InvalidLambdaHandlerOptions` otherwise).
	 * Behind an ALB, which takes request bodies up to 1 MB, `1_000_000`.
	 *
	 * @default 6_291_456 (6 MiB, the payload limit of a synchronous invocation)
	 */
	readonly maxBodyBytes?: number;
}

/** A Lambda handler: an event and its context in, the result for its source out. */
export type LambdaHandler = (
	event: LambdaEvent,
	context: LambdaContext,
) => Promise<LambdaResult>;

const DEFAULT_MAX_BODY_BYTES = 6 * 1024 * 1024;
const REQUEST_ID_HEADER = "x-request-id";
/** A request id worth propagating: visible ASCII, at most 200 characters (as the HTTP sinks read it). */
const REQUEST_ID = /^[\x21-\x7e]{1,200}$/;
/** A host name, IPv4 or bracketed IPv6 address, with an optional port. */
const HOST =
	/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/;
const FUNCTION_URL = /\.lambda-url\.[a-z0-9-]+\.on\.aws$/;

/** The bindings the handler made, for `lambdaOf`. */
const made = new WeakSet<object>();

/**
 * The `{ event, context, source }` of the invocation, from the `native` of a
 * service scope: the bindings themselves (a sink whose native request is
 * the second argument of `fetch`), or the `env` of a Hono context.
 * `undefined` outside a Lambda invocation.
 */
export function lambdaOf(native: unknown): LambdaBindings | undefined {
	if (typeof native !== "object" || native === null) return undefined;
	if (made.has(native)) return native as LambdaBindings;
	const env = (native as { readonly env?: unknown }).env;
	return typeof env === "object" && env !== null && made.has(env)
		? (env as LambdaBindings)
		: undefined;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Where `event` came from, or `UnsupportedLambdaEvent`. */
function sourceOf(event: unknown): LambdaSource {
	if (!isObject(event) || !isObject(event.requestContext)) {
		throw new UnsupportedLambdaEvent({
			source: "lambdaHandler",
			details: { reason: "the event has no requestContext." },
		});
	}
	const requestContext = event.requestContext;
	if (isObject(requestContext.elb)) {
		if (typeof event.httpMethod === "string" && typeof event.path === "string")
			return "alb";
	} else if (event.version === "2.0") {
		if (
			typeof event.rawPath === "string" &&
			isObject(requestContext.http) &&
			typeof requestContext.http.method === "string" &&
			typeof requestContext.domainName === "string"
		) {
			return FUNCTION_URL.test(requestContext.domainName)
				? "function-url"
				: "apigw-v2";
		}
	} else if (
		typeof event.httpMethod === "string" &&
		typeof event.path === "string"
	) {
		return "apigw-v1";
	}
	throw new UnsupportedLambdaEvent({
		source: "lambdaHandler",
		details: {
			reason:
				'the event matches none of them (an ALB event has requestContext.elb, a payload 2.0 event version "2.0" and rawPath, a REST event httpMethod and path).',
		},
	});
}

/** The query string of a payload 1.0 or ALB event, `encode`d per key and value. */
function queryOf(
	single: Readonly<Record<string, string | undefined>> | null | undefined,
	multi:
		| Readonly<Record<string, readonly string[] | undefined>>
		| null
		| undefined,
	encode: (text: string) => string,
): string {
	const pairs: string[] = [];
	if (isObject(multi)) {
		for (const [key, values] of Object.entries(multi)) {
			for (const value of values ?? []) {
				pairs.push(`${encode(key)}=${encode(value)}`);
			}
		}
	} else if (isObject(single)) {
		for (const [key, value] of Object.entries(single)) {
			if (value !== undefined && value !== null)
				pairs.push(`${encode(key)}=${encode(value)}`);
		}
	}
	return pairs.join("&");
}

/** The headers of a payload 1.0 or ALB event: every value of `multi` when it is there. */
function headersOf(
	single: Readonly<Record<string, string | undefined>> | null | undefined,
	multi:
		| Readonly<Record<string, readonly string[] | undefined>>
		| null
		| undefined,
): Headers {
	const headers = new Headers();
	if (isObject(multi)) {
		for (const [name, values] of Object.entries(multi)) {
			for (const value of values ?? []) headers.append(name, value);
		}
	} else if (isObject(single)) {
		for (const [name, value] of Object.entries(single)) {
			if (value !== undefined && value !== null) headers.set(name, value);
		}
	}
	return headers;
}

/** A path as a URL reads it: `?` and `#` (only there decoded) stay in the path. */
const pathOf = (path: string): string =>
	(path.startsWith("/") ? path : `/${path}`)
		.replaceAll("?", "%3F")
		.replaceAll("#", "%23");

interface Incoming {
	readonly method: string;
	readonly host: string | undefined;
	readonly path: string;
	readonly query: string;
	readonly headers: Headers;
	readonly body: string | null | undefined;
	readonly base64: boolean;
}

/**
 * What the request is made of, from the fields of the event alone. The host
 * is the domain name API Gateway or the function URL was called at, or the
 * `Host` an ALB received; `X-Forwarded-*` headers are never read.
 */
function incomingOf(event: LambdaEvent, source: LambdaSource): Incoming {
	if (source === "apigw-v2" || source === "function-url") {
		const v2 = event as ApiGatewayV2Event;
		const headers = new Headers();
		for (const [name, value] of Object.entries(v2.headers ?? {})) {
			if (value !== undefined && value !== null) headers.set(name, value);
		}
		// `cookies` holds every cookie of the request. A function URL also sends
		// them in a `cookie` header: replace it, so that none comes twice.
		const cookies = v2.cookies ?? [];
		if (cookies.length > 0) headers.set("cookie", cookies.join("; "));
		return {
			method: v2.requestContext.http.method,
			host: v2.requestContext.domainName,
			path: v2.rawPath,
			query: v2.rawQueryString ?? "",
			headers,
			body: v2.body,
			base64: v2.isBase64Encoded === true,
		};
	}
	if (source === "alb") {
		const alb = event as AlbEvent;
		const headers = headersOf(alb.headers, alb.multiValueHeaders);
		// The ALB passes the query as received, encoded.
		return {
			method: alb.httpMethod,
			host: headers.get("host")?.split(",")[0]?.trim(),
			path: alb.path,
			query: queryOf(
				alb.queryStringParameters,
				alb.multiValueQueryStringParameters,
				(text) => text,
			),
			headers,
			body: alb.body,
			base64: alb.isBase64Encoded === true,
		};
	}
	const v1 = event as ApiGatewayV1Event;
	// API Gateway REST decodes the query: encode it again.
	return {
		method: v1.httpMethod,
		host: v1.requestContext.domainName,
		path: v1.path,
		query: queryOf(
			v1.queryStringParameters,
			v1.multiValueQueryStringParameters,
			encodeURIComponent,
		),
		headers: headersOf(v1.headers, v1.multiValueHeaders),
		body: v1.body,
		base64: v1.isBase64Encoded === true,
	};
}

/** A problem the handler answers itself, without calling the app. */
class Refused {
	constructor(
		readonly status: number,
		readonly title: string,
		readonly detail: string,
	) {}
}

/** The `Request` of an event, or what to answer instead. */
function requestOf(
	event: LambdaEvent,
	source: LambdaSource,
	context: LambdaContext,
	requestIdHeader: string | undefined,
	maxBodyBytes: number,
): Request | Refused {
	let incoming: Incoming;
	try {
		incoming = incomingOf(event, source);
	} catch {
		// A header name or value the Headers of the runtime refuses.
		return new Refused(
			400,
			"Bad Request",
			"A header of the request is not valid.",
		);
	}
	const host =
		incoming.host === undefined || incoming.host === ""
			? "localhost"
			: incoming.host;
	if (!HOST.test(host)) {
		return new Refused(
			400,
			"Bad Request",
			"The Host of the request is not a valid host.",
		);
	}
	// A raw `#` would end the query and start a fragment: keep it in the query.
	const query =
		incoming.query === "" ? "" : `?${incoming.query.replaceAll("#", "%23")}`;
	let url: URL;
	try {
		url = new URL(`https://${host}${pathOf(incoming.path)}${query}`);
	} catch {
		return new Refused(
			400,
			"Bad Request",
			"The URL of the request is not valid.",
		);
	}

	let body: Uint8Array | undefined;
	const method = incoming.method.toUpperCase();
	const raw = incoming.body;
	if (
		raw !== undefined &&
		raw !== null &&
		raw !== "" &&
		method !== "GET" &&
		method !== "HEAD"
	) {
		if (incoming.base64) {
			// Four characters of base64 per three bytes: refuse before decoding.
			if (raw.length > Math.ceil(maxBodyBytes / 3) * 4) {
				return tooLarge(maxBodyBytes);
			}
			const bytes = decodeBase64(raw);
			if (bytes === undefined) {
				return new Refused(
					400,
					"Bad Request",
					"The body is marked as base64 and is not valid base64.",
				);
			}
			if (bytes.byteLength > maxBodyBytes) return tooLarge(maxBodyBytes);
			body = bytes;
		} else {
			const bytes = new TextEncoder().encode(raw);
			if (bytes.byteLength > maxBodyBytes) return tooLarge(maxBodyBytes);
			body = bytes;
		}
	}

	const headers = incoming.headers;
	if (requestIdHeader !== undefined) {
		const sent = headers.get(requestIdHeader);
		if (
			(sent === null || !REQUEST_ID.test(sent)) &&
			REQUEST_ID.test(context.awsRequestId)
		) {
			headers.set(requestIdHeader, context.awsRequestId);
		}
	}
	try {
		return new Request(url.href, {
			method,
			headers,
			...(body === undefined ? {} : { body }),
		});
	} catch {
		return new Refused(
			400,
			"Bad Request",
			"The method or a header of the request is not valid.",
		);
	}
}

const tooLarge = (max: number) =>
	new Refused(
		413,
		"Content Too Large",
		`The body is larger than ${max} bytes.`,
	);

/** Media types sent as text: `text/*`, JSON, XML, JavaScript, forms and YAML, in UTF-8. */
function isText(contentType: string | null): boolean {
	if (contentType === null) return true;
	const [type = "", ...parameters] = contentType.split(";");
	const media = type.trim().toLowerCase();
	for (const parameter of parameters) {
		const [name = "", value = ""] = parameter.split("=");
		if (name.trim().toLowerCase() === "charset") {
			const charset = value.trim().replace(/^"|"$/g, "").toLowerCase();
			if (charset !== "utf-8" && charset !== "utf8" && charset !== "us-ascii")
				return false;
		}
	}
	return (
		media.startsWith("text/") ||
		media.endsWith("+json") ||
		media.endsWith("+xml") ||
		[
			"application/json",
			"application/xml",
			"application/javascript",
			"application/ecmascript",
			"application/x-www-form-urlencoded",
			"application/yaml",
			"application/x-yaml",
			"application/graphql",
			"application/x-ndjson",
		].includes(media)
	);
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The body of a response: text for text types (or no type) that are valid
 * UTF-8, base64 for anything else, so bytes are never decoded lossily.
 */
async function bodyOf(
	response: Response,
	method: string,
): Promise<{ body: string; isBase64Encoded: boolean }> {
	if (method === "HEAD" || response.body === null) {
		return { body: "", isBase64Encoded: false };
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	if (bytes.byteLength === 0) return { body: "", isBase64Encoded: false };
	if (
		!response.headers.has("content-encoding") &&
		isText(response.headers.get("content-type"))
	) {
		try {
			return { body: UTF8.decode(bytes), isBase64Encoded: false };
		} catch {
			// Not UTF-8 (a binary body without a type, or a wrong type): bytes.
		}
	}
	return { body: encodeBase64(bytes), isBase64Encoded: true };
}

/**
 * `response`, or a 501 problem in the place of a stream of events: a result
 * is given whole, so one that does not end would hold the invocation until it
 * times out. The stream is cancelled, which lets go of what it follows.
 */
async function wholeOf(response: Response): Promise<Response> {
	const type = response.headers.get("content-type") ?? "";
	if (!/^\s*text\/event-stream\s*(?:;|$)/i.test(type)) return response;
	await response.body?.cancel().catch(() => {});
	return Response.json(
		{
			type: "urn:afora:exception:StreamNotSupported",
			title: "StreamNotSupported",
			status: 501,
			detail:
				"lambdaHandler gives a response once it is complete, so it cannot send a stream of events: serve this route from a server.",
		},
		{ status: 501, headers: { "content-type": "application/problem+json" } },
	);
}

/** The result for `source` of a `Response`. */
async function resultOf(
	given: Response,
	source: LambdaSource,
	event: LambdaEvent,
	method: string,
): Promise<LambdaResult> {
	const response = await wholeOf(given);
	const { body, isBase64Encoded } = await bodyOf(response, method);
	const cookies = response.headers.getSetCookie();
	const headers: Record<string, string> = {};
	response.headers.forEach((value, name) => {
		if (name !== "set-cookie") headers[name] = value;
	});
	const statusCode = response.status;

	if (source === "apigw-v2" || source === "function-url") {
		return {
			statusCode,
			headers,
			cookies,
			body,
			isBase64Encoded,
		} satisfies ApiGatewayV2Result;
	}
	const multiValueHeaders: Record<string, string[]> = {};
	for (const [name, value] of Object.entries(headers))
		multiValueHeaders[name] = [value];
	if (cookies.length > 0) multiValueHeaders["set-cookie"] = cookies;
	if (source === "apigw-v1") {
		return {
			statusCode,
			multiValueHeaders,
			body,
			isBase64Encoded,
		} satisfies ApiGatewayV1Result;
	}
	const statusDescription =
		`${statusCode} ${response.statusText || REASONS[statusCode] || ""}`.trim();
	if (isObject((event as AlbEvent).multiValueHeaders)) {
		return {
			statusCode,
			statusDescription,
			multiValueHeaders,
			body,
			isBase64Encoded,
		} satisfies AlbResult;
	}
	// Without multi-value headers, an ALB result holds one value per header:
	// several cookies cannot be sent, and sending one of them would break a
	// session in silence. Fail loudly, naming the setting.
	if (cookies.length > 1) {
		return {
			statusCode: 500,
			statusDescription: "500 Internal Server Error",
			headers: { "content-type": "application/problem+json" },
			body: JSON.stringify({
				type: "about:blank",
				title: "Internal Server Error",
				status: 500,
				detail: `The response sets ${cookies.length} cookies and the target group of the ALB has no multi-value headers, so they cannot all be sent. Enable lambda.multi_value_headers.enabled on the target group.`,
			}),
			isBase64Encoded: false,
		} satisfies AlbResult;
	}
	const [cookie] = cookies;
	if (cookie !== undefined) headers["set-cookie"] = cookie;
	return {
		statusCode,
		statusDescription,
		headers,
		body,
		isBase64Encoded,
	} satisfies AlbResult;
}

const REASONS: Readonly<Record<number, string>> = {
	200: "OK",
	201: "Created",
	202: "Accepted",
	204: "No Content",
	301: "Moved Permanently",
	302: "Found",
	304: "Not Modified",
	400: "Bad Request",
	401: "Unauthorized",
	403: "Forbidden",
	404: "Not Found",
	405: "Method Not Allowed",
	409: "Conflict",
	413: "Content Too Large",
	415: "Unsupported Media Type",
	422: "Unprocessable Content",
	429: "Too Many Requests",
	500: "Internal Server Error",
	501: "Not Implemented",
	502: "Bad Gateway",
	503: "Service Unavailable",
};

/**
 * A Lambda handler for `app`, anything with `fetch(request)`: the Hono app
 * an `@afora/hono` output builds, or any other.
 *
 * - The source is detected from the event: API Gateway REST (payload 1.0),
 *   an HTTP API (payload 2.0), a function URL or an ALB target. Any other
 *   event throws `UnsupportedLambdaEvent`.
 * - The URL is made from the fields of the event (the domain name, or the
 *   `Host` an ALB received), never from `X-Forwarded-*`. A body marked as
 *   base64 is decoded to bytes; one that is not valid base64 is a 400, and
 *   one larger than `maxBodyBytes` a 413, without calling the app.
 * - With `start`, `start.start()` runs before the first request, once; when
 *   it fails, the invocation fails and the next one tries again.
 * - The app gets `{ event, context, source }` as the second argument of
 *   `fetch` (`lambdaOf` reads it from the `native` of a service scope), and
 *   the `awsRequestId` as the request id when the client sent none.
 * - The response is text for text types and base64 for the others, its
 *   `Set-Cookie` values kept apart (`cookies` for payload 2.0,
 *   `multiValueHeaders` for REST and the ALB).
 *
 * Experimental, as the package: stable once CI checks the handler against
 * events recorded from each of the four sources and the recipe has been
 * deployed by a maintainer.
 */
export function lambdaHandler(
	app: FetchApp,
	options: LambdaHandlerOptions = {},
): LambdaHandler {
	const requestIdHeader =
		options.requestId === false
			? undefined
			: typeof options.requestId === "string"
				? options.requestId.toLowerCase()
				: REQUEST_ID_HEADER;
	const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
	if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
		throw new InvalidLambdaHandlerOptions({
			source: "lambdaHandler",
			details: {
				reason: `maxBodyBytes must be an integer greater than 0; got ${String(maxBodyBytes)}.`,
			},
		});
	}
	const start = options.start;
	// Kept across the invocations of one execution environment.
	let starting: Promise<unknown> | undefined;
	const started = (): Promise<unknown> | undefined => {
		if (start === undefined) return undefined;
		starting ??= Promise.resolve()
			.then(() => start.start())
			.catch((error: unknown) => {
				starting = undefined;
				throw error;
			});
		return starting;
	};

	return async (event, context) => {
		const source = sourceOf(event);
		const request = requestOf(
			event,
			source,
			context,
			requestIdHeader,
			maxBodyBytes,
		);
		if (request instanceof Refused) {
			const headers: Record<string, string> = {
				"content-type": "application/problem+json",
			};
			if (
				requestIdHeader !== undefined &&
				REQUEST_ID.test(context.awsRequestId)
			)
				headers[requestIdHeader] = context.awsRequestId;
			const response = new Response(
				JSON.stringify({
					type: "about:blank",
					title: request.title,
					status: request.status,
					detail: request.detail,
				}),
				{ status: request.status, headers },
			);
			return resultOf(response, source, event, "POST");
		}
		await started();
		const bindings: LambdaBindings = Object.freeze({ event, context, source });
		made.add(bindings);
		const response = await app.fetch(request, bindings);
		return resultOf(response, source, event, request.method);
	};
}
