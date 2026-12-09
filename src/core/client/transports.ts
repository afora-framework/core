import { InvalidClientDeclaration } from "./exceptions";
import type {
	FetchTransportOptions,
	HandlerTransportOptions,
	Transport,
	TransportHeaders,
	TransportRequest,
} from "./types/client.interface";

const invalid = (source: string, reason: string): never => {
	throw new InvalidClientDeclaration({ source, details: { reason } });
};

/** `base` without its trailing slashes, so that a path joins it with one. */
const trimmed = (base: string): string => {
	let end = base.length;
	while (end > 0 && base.charCodeAt(end - 1) === 47) end--;
	return base.slice(0, end);
};

/**
 * The headers of `request` over those of the transport, by name in lower
 * case; the `cookie` of both is joined, the transport's first.
 */
async function headersOf(
	headers: TransportHeaders | undefined,
	request: TransportRequest,
): Promise<Record<string, string>> {
	const given = typeof headers === "function" ? await headers() : headers;
	const merged: Record<string, string> = Object.create(null);
	for (const [name, value] of Object.entries(given ?? {})) {
		merged[name.toLowerCase()] = value;
	}
	for (const [name, value] of Object.entries(request.headers)) {
		const key = name.toLowerCase();
		merged[key] =
			key === "cookie" && merged.cookie !== undefined
				? `${merged.cookie}; ${value}`
				: value;
	}
	return merged;
}

function checkHeaders(source: string, headers: unknown): void {
	if (
		headers !== undefined &&
		typeof headers !== "function" &&
		(typeof headers !== "object" || headers === null)
	) {
		invalid(
			source,
			"Expected headers to be an object or a function giving one.",
		);
	}
}

/**
 * A transport that sends each request with `fetch` to `baseUrl` joined with
 * the path of the route. `fetch` is the global one, read at each request,
 * unless given; `headers` (an object, or a function called for each
 * request) are sent with every request.
 *
 * @throws {@link InvalidClientDeclaration} when `baseUrl` is not a string, or `fetch` or `headers` is of the wrong kind.
 *
 * @example
 * ```ts
 * import { fetchTransport } from "@afora/core/client";
 *
 * const transport = fetchTransport({
 * 	baseUrl: "https://api.example.com",
 * 	headers: () => ({ authorization: `Bearer ${localStorage.getItem("token")}` }),
 * });
 * ```
 */
export function fetchTransport(options: FetchTransportOptions): Transport {
	const { baseUrl, fetch: given, headers } = options ?? ({} as never);
	if (typeof baseUrl !== "string") {
		invalid("fetchTransport", "Expected baseUrl to be a string.");
	}
	if (given !== undefined && typeof given !== "function") {
		invalid("fetchTransport", "Expected fetch to be a function.");
	}
	checkHeaders("fetchTransport", headers);
	const base = trimmed(baseUrl);
	return Object.freeze({
		async send(request: TransportRequest): Promise<Response> {
			const send = given ?? globalThis.fetch;
			return send(`${base}${request.path}`, {
				method: request.method,
				headers: await headersOf(headers, request),
				...(request.body === undefined ? {} : { body: request.body }),
				...(request.signal === undefined ? {} : { signal: request.signal }),
			});
		},
	});
}

/**
 * A transport that calls `handler.fetch(request)` in the same process,
 * without a socket: a Hono app (an output built by the `hono` sink), or
 * anything that answers a `Request` with a `Response`. The requests are made
 * for `baseUrl` (`http://localhost` by default), joined with the path of the
 * route.
 *
 * @throws {@link InvalidClientDeclaration} when `handler` has no `fetch`, or an option is of the wrong kind.
 *
 * @example
 * ```ts
 * import { handlerTransport } from "@afora/core/client";
 *
 * // A Hono app, such as an output built by the `hono` sink, has this `fetch`.
 * const app = { fetch: async (request: Request) => Response.json({ url: request.url }) };
 * const transport = handlerTransport(app, { baseUrl: "http://localhost/api" });
 * ```
 */
export function handlerTransport(
	handler: {
		fetch(request: Request): Response | Promise<Response>;
	},
	options: HandlerTransportOptions = {},
): Transport {
	if (
		(typeof handler !== "object" && typeof handler !== "function") ||
		handler === null ||
		typeof handler.fetch !== "function"
	) {
		invalid(
			"handlerTransport",
			"Expected a handler with fetch(request), such as a Hono app.",
		);
	}
	const { baseUrl = "http://localhost", headers } = options;
	if (typeof baseUrl !== "string") {
		invalid("handlerTransport", "Expected baseUrl to be a string.");
	}
	checkHeaders("handlerTransport", headers);
	const base = trimmed(baseUrl);
	return Object.freeze({
		async send(request: TransportRequest): Promise<Response> {
			return handler.fetch(
				new Request(`${base}${request.path}`, {
					method: request.method,
					headers: await headersOf(headers, request),
					...(request.body === undefined ? {} : { body: request.body }),
					...(request.signal === undefined ? {} : { signal: request.signal }),
				}),
			);
		},
	});
}
