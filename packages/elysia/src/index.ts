import {
	type Authenticator,
	compileRoutes,
	HTTP_OPTION_KEYS,
	type HttpOptions,
	type HttpRequest,
	type HttpResult,
	httpOptionsIssue,
	sinkOf,
	stageCatalogOf,
} from "@afora/core/adapters";
import { type AnyElysia, Elysia, NotFound } from "elysia";

/**
 * The options of the `elysia` sink: those of every sink that serves HTTP
 * (`basePath`, `route`, `responses`, `requestId`, `security`, `docs`,
 * `contracts`, `debug`, `maxParts`, `context`, `auth`, `webhooks`). JSON, so
 * the stage can live in an `afora.json`. The `variables` of `context` are
 * what a plugin put in the context of the request (`derive`, `resolve`,
 * `decorate`), else in the `store`.
 */
export type ElysiaOptions = HttpOptions;

/** An Elysia plugin: an instance, or a function of the app. */
export type ElysiaPlugin = AnyElysia | ((app: AnyElysia) => AnyElysia);

/**
 * What the `elysia` sink takes that JSON cannot hold, as the second argument
 * of `elysia(options, hooks)`.
 */
export interface ElysiaHooks {
	/**
	 * Who calls, from the credentials of a request (`request.native` is the
	 * Elysia context). Asked for each operation with an `access` other than
	 * `public`; without it (and without `auth`) those operations answer 401.
	 */
	readonly authenticator?: Authenticator;
	/**
	 * Repositories by name, for `auth.check` and `auth.apiKey` to read the one each names;
	 * they come before the repositories of the application that serves the
	 * output (an output served outside an application needs them).
	 */
	readonly repositories?: Readonly<Record<string, unknown>>;
	/** Elysia plugins (`cors()`, an instance with `onBeforeHandle`, your own), used in order before the routes of the sink. */
	readonly middlewares?: readonly ElysiaPlugin[];
	/**
	 * The Elysia app to add the routes to, instead of a new one: its own
	 * plugins and `onError` are kept.
	 */
	readonly app?: AnyElysia;
}

function validate(options: ElysiaOptions): string | undefined {
	for (const key of Object.keys(options)) {
		if (!(HTTP_OPTION_KEYS as readonly string[]).includes(key)) {
			return `elysia has no option "${key}".`;
		}
	}
	return httpOptionsIssue(options, "elysia");
}

/** The parts of the Elysia context the sink reads. */
interface Call {
	readonly request: Request;
	readonly params?: Record<string, string | undefined>;
	readonly query?: Record<string, unknown>;
	readonly body?: unknown;
	readonly store?: Record<string, unknown>;
	/** What a plugin set for the response, `cors()` say. */
	readonly set?: { readonly headers: Record<string, unknown> };
}

/** What the body of a `multipart/form-data` request is, left unread: `form` reads it. */
const MULTIPART = Object.freeze({ multipart: true });

/**
 * The body stays the text that was sent, for the table to parse; a
 * `multipart/form-data` one is left unread, for `form` (or `text`) to read
 * when the route asks, so a malformed one is the table's 400, not a 500.
 */
const TEXT_BODY = {
	parse: [
		({ contentType }: { contentType: string }) =>
			/^\s*multipart\/form-data\s*(?:;|$)/i.test(contentType ?? "")
				? MULTIPART
				: undefined,
		"text",
	],
} as const;

/** What the body of a route of `webhooks` is, left unread: `bytes` reads it as sent. */
const UNREAD = Object.freeze({ unread: true });

/** The body of a route of `webhooks` is never parsed: its signature covers the bytes. */
const RAW_BODY = { parse: [() => UNREAD] } as const;

/** The part of an Elysia app the sink uses, with routes that come from data. */
interface Routable {
	onError(
		handler: (context: { error: unknown; request: Request }) => Response,
	): Routable;
	use(plugin: ElysiaPlugin): Routable;
	route(
		method: string,
		path: string,
		hook: typeof TEXT_BODY | typeof RAW_BODY,
		handler: (call: Call) => Response | Promise<Response>,
	): Routable;
}

/** The first value of a query name. */
function first(value: unknown): string | undefined {
	if (Array.isArray(value)) return first(value[0]);
	return typeof value === "string" ? value : undefined;
}

/** Set on a `Request` by what sends a response only once it is whole, as `@afora/lambda`. */
const WHOLE_RESPONSE = Symbol.for("afora.wholeResponse");

/** An Elysia context, as the route table reads it: one object per request, no closures. */
class ElysiaHttpRequest implements HttpRequest {
	constructor(readonly native: Call) {}
	get takesStream() {
		return WHOLE_RESPONSE in this.native.request ? undefined : (true as const);
	}
	get signal() {
		return this.native.request.signal;
	}
	param(name: string) {
		return this.native.params?.[name];
	}
	query() {
		const query: Record<string, string | undefined> = {};
		for (const [name, value] of Object.entries(this.native.query ?? {})) {
			query[name] = first(value);
		}
		return query;
	}
	queryAll(name: string) {
		return new URL(this.native.request.url).searchParams.getAll(name);
	}
	get method() {
		return this.native.request.method;
	}
	header(name: string) {
		return this.native.request.headers.get(name) ?? undefined;
	}
	async bytes() {
		return new Uint8Array(await this.native.request.arrayBuffer());
	}
	text() {
		const { body, request } = this.native;
		if (body === MULTIPART || body === UNREAD) return request.text();
		return typeof body === "string" ? body : "";
	}
	form() {
		const { body, request } = this.native;
		if (body !== MULTIPART) {
			return Promise.reject(
				new TypeError("The body is not multipart/form-data."),
			);
		}
		return request.formData();
	}
	variable(name: string) {
		return Object.hasOwn(this.native, name)
			? (this.native as unknown as Record<string, unknown>)[name]
			: this.native.store?.[name];
	}
}

const requestOf = (call: Call): HttpRequest => new ElysiaHttpRequest(call);

/** `result` of a stream, whose client may have left while it was made: nothing would end it. */
async function sendStream(
	result: HttpResult,
	{ signal }: Request,
): Promise<Response> {
	if (!signal.aborted) return send(result);
	await result.stream?.cancel();
	return new Response(null, { status: 204 });
}

/**
 * `result`, varying also on what a plugin said before the route, which the
 * headers of a `Response` would replace.
 */
function withVaryOf(result: HttpResult, { set }: Call): HttpResult {
	const before = set?.headers.vary;
	const { vary } = result.headers;
	return typeof before === "string" && vary !== undefined
		? {
				...result,
				headers: { ...result.headers, vary: `${before}, ${vary}` },
			}
		: result;
}

/** The response of a result of the route table, as is. */
function send(result: HttpResult): Response {
	const body = result.stream ?? result.body;
	if (result.cookies.length === 0) {
		return new Response(body, {
			status: result.status,
			headers: result.headers as Record<string, string>,
		});
	}
	const headers = new Headers(result.headers as Record<string, string>);
	for (const cookie of result.cookies) headers.append("set-cookie", cookie);
	return new Response(body, { status: result.status, headers });
}

/** `/entries/{slug}` -> `/entries/:slug`. */
function elysiaPath(path: string): string {
	return path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, ":$1");
}

/**
 * An Elysia app that serves the operations of an output: the route each use
 * case declares (`route` or `@Route`), else
 * `POST {basePath}/{command}/{operation}`. The requests are handled by the
 * route table of the core (`compileRoutes`), as in every sink that serves
 * HTTP: the input from the body, the query, the path, headers and cookies,
 * the context, the access of each use case (401 and 403), statuses,
 * `application/problem+json` errors, the request id, the OpenAPI document
 * at `docs.path` and the contracts at `contracts.path`.
 *
 * The routes carry no Elysia schema: the blueprint of each use case
 * validates, once, and the body reaches the table as the text that was
 * sent. `hooks` (the second argument) holds what is not JSON:
 * `authenticator`, `repositories` (for `auth.check` and `auth.apiKey`), `middlewares` (Elysia plugins) and an `app` to add the
 * routes to.
 */
export const elysia = sinkOf<AnyElysia, ElysiaOptions, ElysiaHooks>({
	name: "elysia",
	validate,
	build: (operations, options, context, hooks) => {
		const table = compileRoutes(operations, options, context, {
			source: "elysia",
			bytes: true,
			streams: true,
			...(hooks?.authenticator ? { authenticator: hooks.authenticator } : {}),
			...(hooks?.repositories ? { repositories: hooks.repositories } : {}),
		});
		// Elysia types every route of an app; the routes here come from data.
		let app = (hooks?.app ?? new Elysia()) as unknown as Routable;
		if (!hooks?.app) {
			app = app.onError(({ error, request }) =>
				send(
					error instanceof NotFound
						? table.notFound(requestOf({ request }))
						: table.failure(error, { request: requestOf({ request }) }),
				),
			);
		}
		for (const middleware of hooks?.middlewares ?? []) {
			app = app.use(middleware);
		}
		const webhooks = options.webhooks ?? {};
		for (const route of table.routes) {
			app = app.route(
				route.method.toUpperCase(),
				elysiaPath(route.path),
				Object.hasOwn(webhooks, route.operation.id) ? RAW_BODY : TEXT_BODY,
				(call) =>
					route
						.handle(requestOf(call))
						.then((result) => send(withVaryOf(result, call))),
			);
		}
		// The OpenAPI document and the contracts, when the options serve them.
		for (const served of [table.docs, table.contracts]) {
			if (!served) continue;
			app = app.route("GET", served.path, TEXT_BODY, (call) =>
				send(served.handle(requestOf(call))),
			);
		}
		const { flags } = table;
		if (flags) {
			app = app.route("GET", flags.path, TEXT_BODY, (call) =>
				flags.handle(requestOf(call)).then(send),
			);
		}
		// The sitemap and the feeds of the options.
		for (const { path, handle } of table.documents ?? []) {
			for (const method of ["GET", "HEAD"]) {
				app = app.route(method, path, TEXT_BODY, (call) =>
					handle(requestOf(call)).then(send),
				);
			}
		}
		// The streams of the stages before this one, such as `sse`.
		for (const stream of table.streams ?? []) {
			app = app.route("GET", stream.path, TEXT_BODY, (call) =>
				stream
					.handle(requestOf(call))
					.then((result) => sendStream(result, call.request)),
			);
		}
		return app as unknown as AnyElysia;
	},
});

/** The runtime catalog of this package: the stage name `elysia` resolves to the sink. */
export const ElysiaStages = stageCatalogOf(elysia);

/** The catalog entries codegen reads (`--stages`): `{ name, module, export, kind }`. */
export const stages = [
	{
		name: "elysia",
		module: "@afora/elysia",
		export: "elysia",
		kind: "sink",
	},
] as const;
