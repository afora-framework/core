import {
	type Authenticator,
	compileRoutes,
	HTTP_OPTION_KEYS,
	type HttpOptions,
	type HttpRequest,
	type HttpResult,
	httpOptionsIssue,
	requestIdHeaderOf,
	sinkOf,
	stageCatalogOf,
} from "@afora/core/adapters";
import { type Context, Hono, type MiddlewareHandler } from "hono";

/** What `mountMcp` needs of the tools of `@afora/mcp`: its `fetch`. */
export interface McpFetch {
	fetch(request: Request): Promise<Response>;
}

/**
 * Serves the MCP tools of an output (`app.outputs.Mcp.build()`) over
 * Streamable HTTP at `path` of a Hono app. Every method reaches `tools.fetch`,
 * which answers 401, 403 and 405 itself.
 */
export function mountMcp<App extends { all: Hono["all"] }>(
	app: App,
	path: string,
	tools: McpFetch,
): App {
	app.all(path, (c) => tools.fetch(c.req.raw));
	return app;
}

export { InvalidWebhookSignature, WebhookSecretMissing } from "./exceptions";
export {
	signatureHeadersOf,
	verifyWebhook,
	WEBHOOK_SCHEMES,
	type WebhookFailure,
	type WebhookOptions,
	type WebhookRequest,
	type WebhookScheme,
} from "./webhook";

/**
 * The options of the `hono` sink: those of every sink that serves HTTP
 * (`basePath`, `route`, `responses`, `requestId`, `security`, `docs`,
 * `contracts`, `debug`, `maxParts`, `context`, `auth`, `webhooks`). JSON, so
 * the stage can live in an `afora.json`. The `variables` of `context` are
 * what a Hono middleware set with `c.set`; the secrets of `webhooks` are
 * read from the bindings of the request (`c.env`) first.
 */
export type HonoOptions = HttpOptions;

/**
 * What the `hono` sink takes that JSON cannot hold, as the second argument
 * of `hono(options, hooks)`.
 */
export interface HonoHooks {
	/**
	 * Who calls, from the credentials of a request (`request.native` is the
	 * Hono `Context`). Asked for each operation with an `access` other than
	 * `public`; without it those operations answer 401.
	 */
	readonly authenticator?: Authenticator;
	/**
	 * Repositories by name, for `auth.check` and `auth.apiKey` to read the one each names;
	 * they come before the repositories of the application that serves the
	 * output (an output served outside an application needs them).
	 */
	readonly repositories?: Readonly<Record<string, unknown>>;
	/** Hono middlewares, run in order before every route of the sink. */
	readonly middlewares?: readonly MiddlewareHandler[];
	/**
	 * The Hono app to add the routes to, instead of a new one: its own
	 * middlewares, `notFound` and `onError` are kept.
	 */
	readonly app?: Hono;
}

function validate(options: HonoOptions): string | undefined {
	for (const key of Object.keys(options)) {
		if (!(HTTP_OPTION_KEYS as readonly string[]).includes(key)) {
			return `hono has no option "${key}".`;
		}
	}
	return httpOptionsIssue(options, "hono");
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

/** Set on a `Request` by what sends a response only once it is whole, as `@afora/lambda`. */
const WHOLE_RESPONSE = Symbol.for("afora.wholeResponse");

/** A Hono request, as the route table reads it. A class, so a request costs one object and no closures. */
class HonoRequest implements HttpRequest {
	constructor(readonly native: Context) {}
	get takesStream() {
		return WHOLE_RESPONSE in this.native.req.raw ? undefined : (true as const);
	}
	get signal() {
		return this.native.req.raw.signal;
	}
	param(name: string) {
		return this.native.req.param(name);
	}
	query() {
		return this.native.req.query();
	}
	queryAll(name: string) {
		return this.native.req.queries(name) ?? [];
	}
	get method() {
		return this.native.req.method;
	}
	header(name: string) {
		return this.native.req.header(name);
	}
	text() {
		return this.native.req.text();
	}
	async bytes() {
		return new Uint8Array(await this.native.req.arrayBuffer());
	}
	form() {
		return this.native.req.formData();
	}
	variable(name: string) {
		return (this.native.get as (name: string) => unknown)(name);
	}
}

const requestOf = (c: Context): HttpRequest => new HonoRequest(c);

/** The bindings of a request (Workers, or the third argument of `app.request`). */
const bindingsOf = (request: HttpRequest) =>
	(request.native as Context).env as
		| Readonly<Record<string, unknown>>
		| undefined;

/** A request id worth propagating: visible ASCII, at most 200 characters. */
const REQUEST_ID = /^[\x21-\x7e]{1,200}$/;

/** `/entries/{slug}` -> `/entries/:slug`. */
function honoPath(path: string): string {
	return path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, ":$1");
}

/**
 * A Hono app that serves the operations: `POST {basePath}/{command}/{operation}`
 * per operation (kebab-case), or the route its use case declares; `route`
 * changes the method, path and status as in the `openapi` sink, so the two
 * agree. The requests are handled by the route table of the core
 * (`compileRoutes`), as in every sink that serves HTTP:
 *
 * - Body methods (and a `delete` with `body: true`) read a JSON body, `get`
 *   and `delete` the query string, with what the route places over it:
 *   `{name}` segments of the path, and the query keys, headers and cookies
 *   a use case route declares. Text is
 *   coerced to the numbers and booleans the input takes, and the operation
 *   validates it (a 400 problem with `issues`).
 * - The context comes from `context.headers` (`{ contextKey: headerName }`,
 *   coerced) and `context.variables` (`{ contextKey: variableName }`, what a
 *   middleware set with `c.set`, as is); a missing one leaves the key out.
 * - An operation with an `access` asks `hooks.authenticator` who calls, and
 *   answers 401 or 403 when the caller may not.
 * - Success is the route status (`200` by default) with the response as
 *   JSON (sensitive values masked), or no body for `204`, plus the
 *   `responses` headers. Errors are `application/problem+json`, with the
 *   status of `statusOf` (the output `statuses` first). An unknown route is
 *   a 404 problem, and anything thrown outside an operation a 500 one.
 *   `requestId` puts the request id on every response.
 * - `docs.path` serves the `openapi` document of the same operations, and
 *   `contracts.path` their contracts (`contractsDocumentOf`).
 *
 * - `auth.check` reads, on each request with a token, the entity the token
 *   was issued for, and answers 401 when its token version changed or it
 *   is gone.
 * - `auth.apiKey` takes the keys `apiKeyCreate` makes, alone or beside
 *   `auth.jwt`: one that is unknown, revoked or expired is a 401.
 *
 * `hooks` (the second argument) holds what is not JSON: `authenticator`,
 * `repositories` (for `auth.check` and `auth.apiKey`), `middlewares` and an `app` to add the
 * routes to.
 */
export const hono = sinkOf<Hono, HonoOptions, HonoHooks>({
	name: "hono",
	validate,
	build: (operations, options, context, hooks) => {
		const table = compileRoutes(operations, options, context, {
			source: "hono",
			bytes: true,
			streams: true,
			bindings: bindingsOf,
			...(hooks?.authenticator ? { authenticator: hooks.authenticator } : {}),
			...(hooks?.repositories ? { repositories: hooks.repositories } : {}),
		});

		const app = hooks?.app ?? new Hono();
		if (!hooks?.app) {
			app.notFound((c) => send(table.notFound(requestOf(c))));
			app.onError((error, c) =>
				send(table.failure(error, { request: requestOf(c) })),
			);
		}
		// The results of the table carry the request id; this covers what the
		// table did not answer (a 404 of a parent app, a middleware response).
		const requestIdHeader = requestIdHeaderOf(options);
		if (requestIdHeader) {
			app.use(async (c, next) => {
				await next();
				if (c.res.headers.has(requestIdHeader)) return;
				const sent = c.req.header(requestIdHeader);
				c.res.headers.set(
					requestIdHeader,
					sent !== undefined && REQUEST_ID.test(sent)
						? sent
						: crypto.randomUUID(),
				);
			});
		}
		for (const middleware of hooks?.middlewares ?? []) app.use(middleware);

		for (const route of table.routes) {
			app.on(route.method.toUpperCase(), honoPath(route.path), (c) =>
				route.handle(new HonoRequest(c)).then(send),
			);
		}

		// The OpenAPI document and the contracts, when the options serve them.
		for (const served of [table.docs, table.contracts]) {
			if (served)
				app.get(served.path, (c) => send(served.handle(requestOf(c))));
		}

		// The sitemap and the feeds of the options, `HEAD` included.
		for (const { path, handle } of table.documents ?? []) {
			app.get(path, (c) => handle(requestOf(c)).then(send));
		}

		const { flags } = table;
		if (flags) {
			app.get(flags.path, (c) => flags.handle(requestOf(c)).then(send));
		}

		// The streams of the stages before this one, such as `sse`.
		for (const stream of table.streams ?? []) {
			app.get(stream.path, (c) => stream.handle(requestOf(c)).then(send));
		}

		return app;
	},
});

/** The runtime catalog of this package: the stage name `hono` resolves to the sink. */
export const HonoStages = stageCatalogOf(hono);

/** The catalog entries codegen reads (`--stages @afora/hono`): `{ name, module, export, kind }`. */
export const stages = [
	{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
] as const;
