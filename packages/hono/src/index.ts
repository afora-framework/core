import { InvalidOutputStage, stripUndeclared } from "@afora/core";
import {
	type Authenticator,
	compileRoutes,
	HTTP_OPTION_KEYS,
	type HttpOptions,
	type HttpRequest,
	type HttpResult,
	httpOptionsIssue,
	type OperationRoute,
	operationRoutes,
	PROBLEM_MEDIA_TYPE,
	requestIdHeaderOf,
	sinkOf,
	stageCatalogOf,
} from "@afora/core/adapters";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { InvalidWebhookSignature, WebhookSecretMissing } from "./exceptions";
import {
	signatureHeadersOf,
	TIMESTAMPED_SCHEMES,
	verifyWebhook,
	WEBHOOK_SCHEMES,
	type WebhookOptions,
} from "./webhook";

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
	verifyWebhook,
	type WebhookFailure,
	type WebhookOptions,
	type WebhookRequest,
	type WebhookScheme,
} from "./webhook";

/**
 * The options of the `hono` sink. JSON, so the stage can live in an
 * `afora.json`: the options of every sink that serves HTTP (`basePath`,
 * `route`, `responses`, `requestId`, `security`, `docs`, `contracts`,
 * `debug`, `context`; the `variables` of `context` are what a Hono middleware set
 * with `c.set`), plus `webhooks`.
 */
export interface HonoOptions extends HttpOptions {
	/**
	 * Operations that receive webhooks, by operation id: the signature of each
	 * request is verified over the raw body before it is parsed (a 401 problem
	 * otherwise). Every input key comes from the signed body: a webhook route
	 * that reads one from the path, the query, a header or a cookie throws
	 * `InvalidOutputStage` at build. See {@link WebhookOptions}.
	 */
	readonly webhooks?: { readonly [operationId: string]: WebhookOptions };
}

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
	 * Repositories by name, for `auth.check` to read the one it names;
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

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Obj, allowed: readonly string[], where: string) {
	for (const key of Object.keys(value)) {
		if (!allowed.includes(key)) return `${where} has no option "${key}".`;
	}
	return undefined;
}

function validate(options: HonoOptions): string | undefined {
	const given = options as unknown as Obj;
	const bad = onlyKeys(given, [...HTTP_OPTION_KEYS, "webhooks"], "hono");
	if (bad) return bad;
	const shared = httpOptionsIssue(options, "hono");
	if (shared) return shared;
	const { webhooks } = given;
	if (webhooks !== undefined) {
		if (!isObject(webhooks)) return "Expected hono.webhooks to be an object.";
		for (const [id, entry] of Object.entries(webhooks)) {
			const bad = webhookIssue(entry, `hono.webhooks["${id}"]`);
			if (bad) return bad;
		}
	}
	return undefined;
}

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

function webhookIssue(entry: unknown, where: string): string | undefined {
	if (!isObject(entry)) return `Expected ${where} to be an object.`;
	const bad = onlyKeys(
		entry,
		[
			"scheme",
			"secret",
			"header",
			"encoding",
			"prefix",
			"tolerance",
			"unknownKeys",
		],
		where,
	);
	if (bad) return bad;
	const { scheme, secret, header, encoding, prefix, tolerance, unknownKeys } =
		entry;
	if (!(WEBHOOK_SCHEMES as readonly unknown[]).includes(scheme)) {
		return `Expected ${where}.scheme to be one of ${WEBHOOK_SCHEMES.map((name) => `"${name}"`).join(", ")}.`;
	}
	const names = isObject(secret) ? [secret.env].flat() : [];
	if (
		!isObject(secret) ||
		onlyKeys(secret, ["env"], `${where}.secret`) ||
		names.length === 0 ||
		names.some((name) => typeof name !== "string" || name === "")
	) {
		return `Expected ${where}.secret to be { "env": "NAME" } or { "env": ["NAME", ...] }.`;
	}
	const generic = scheme === "hmac-sha256";
	for (const [key, value] of [
		["header", header],
		["encoding", encoding],
		["prefix", prefix],
	] as const) {
		if (value !== undefined && !generic) {
			return `${where}.${key} is only for the "hmac-sha256" scheme.`;
		}
	}
	if (generic && (typeof header !== "string" || !HEADER_NAME.test(header))) {
		return `Expected ${where}.header to be a header name.`;
	}
	if (encoding !== undefined && encoding !== "hex" && encoding !== "base64") {
		return `Expected ${where}.encoding to be "hex" or "base64".`;
	}
	if (prefix !== undefined && typeof prefix !== "string") {
		return `Expected ${where}.prefix to be a string.`;
	}
	if (tolerance !== undefined) {
		if (!(TIMESTAMPED_SCHEMES as readonly unknown[]).includes(scheme)) {
			return `${where}.tolerance is only for the "stripe" and "standard-webhooks" schemes.`;
		}
		if (!Number.isInteger(tolerance) || (tolerance as number) < 0) {
			return `Expected ${where}.tolerance to be a whole number of seconds, 0 or more.`;
		}
	}
	if (
		unknownKeys !== undefined &&
		unknownKeys !== "reject" &&
		unknownKeys !== "strip"
	) {
		return `Expected ${where}.unknownKeys to be "reject" or "strip".`;
	}
	return undefined;
}

/**
 * The secrets of a webhook that are set: a binding of the request (Workers,
 * or the third argument of `app.request`), else a process variable.
 */
function secretsOf(c: Context, webhook: WebhookOptions): string[] {
	const bindings = (c.env ?? {}) as Record<string, unknown>;
	const variables = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process?.env;
	const secrets: string[] = [];
	for (const name of [webhook.secret.env].flat()) {
		const value = Object.hasOwn(bindings, name)
			? bindings[name]
			: variables?.[name];
		if (typeof value === "string" && value !== "") secrets.push(value);
	}
	return secrets;
}

/** The OpenAPI document with the signature headers and the 401 of each webhook route. */
function withWebhooks(
	document: unknown,
	webhooks: Readonly<Record<string, WebhookOptions>>,
	routes: ReadonlyMap<string, OperationRoute>,
): unknown {
	const copy = structuredClone(document) as {
		paths: Record<string, Record<string, Record<string, unknown>>>;
	};
	for (const [id, webhook] of Object.entries(webhooks)) {
		const { method, path } = routes.get(id) as OperationRoute;
		const operation = copy.paths[path]?.[method];
		if (!operation) continue;
		operation.parameters = [
			...((operation.parameters as unknown[] | undefined) ?? []),
			...signatureHeadersOf(webhook).map((name) => ({
				name,
				in: "header",
				required: true,
				schema: { type: "string" },
			})),
		];
		const responses = operation.responses as Record<
			string,
			{ headers?: unknown } | undefined
		>;
		// A problem like the others: the same headers (the request id) as the 400.
		const headers = responses["400"]?.headers;
		const merged: Record<string, unknown> = {
			...responses,
			"401": {
				description: "Missing, invalid or expired webhook signature.",
				...(headers ? { headers } : {}),
				content: {
					[PROBLEM_MEDIA_TYPE]: {
						schema: { $ref: "#/components/schemas/Problem" },
					},
				},
			},
		};
		operation.responses = Object.fromEntries(
			Object.entries(merged).sort(([a], [b]) => Number(a) - Number(b)),
		);
		operation["x-afora-webhook"] = { scheme: webhook.scheme };
	}
	return copy;
}

/** The response of a result of the route table, as is. */
function send(result: HttpResult): Response {
	if (result.cookies.length === 0) {
		return new Response(result.body, {
			status: result.status,
			headers: result.headers as Record<string, string>,
		});
	}
	const headers = new Headers(result.headers as Record<string, string>);
	for (const cookie of result.cookies) headers.append("set-cookie", cookie);
	return new Response(result.body, { status: result.status, headers });
}

/**
 * A Hono request, as the route table reads it; `body` replaces the body,
 * once read. A class, so a request costs one object and no closures.
 */
class HonoRequest implements HttpRequest {
	constructor(
		readonly native: Context,
		private readonly body?: string,
	) {}
	param(name: string) {
		return this.native.req.param(name);
	}
	query() {
		return this.native.req.query();
	}
	header(name: string) {
		return this.native.req.header(name);
	}
	text() {
		return this.body === undefined ? this.native.req.text() : this.body;
	}
	form() {
		return this.native.req.formData();
	}
	variable(name: string) {
		return (this.native.get as (name: string) => unknown)(name);
	}
}

const requestOf = (c: Context, body?: string): HttpRequest =>
	new HonoRequest(c, body);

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
 *
 * `hooks` (the second argument) holds what is not JSON: `authenticator`,
 * `repositories` (for `auth.check`), `middlewares` and an `app` to add the
 * routes to.
 */
export const hono = sinkOf<Hono, HonoOptions, HonoHooks>({
	name: "hono",
	validate,
	build: (operations, options, context, hooks) => {
		const webhooks = options.webhooks ?? {};
		const routes = operationRoutes(operations, options, "hono");
		for (const id of Object.keys(webhooks)) {
			const route = routes.get(id);
			// The signature covers only the body: an input key the route places
			// from the path, the query, a header or a cookie would be unsigned.
			const placed = route
				? [
						...route.parameters,
						...route.query,
						...Object.keys(route.requestHeaders),
						...Object.keys(route.cookies),
					]
				: [];
			const reason = !route
				? `hono.webhooks["${id}"] names no operation of the output.`
				: !route.body
					? `hono.webhooks["${id}"] is routed with "${route.method}", which has no body to sign; route it with "post" (or a "delete" with body: true).`
					: placed.length > 0
						? `hono.webhooks["${id}"] reads the input keys ${placed.map((key) => `"${key}"`).join(", ")} from the path, the query, headers or cookies, which the signature does not cover; a webhook takes its whole input from the signed body.`
						: undefined;
			if (reason) {
				throw new InvalidOutputStage({ source: "hono", details: { reason } });
			}
		}
		const { webhooks: _, ...shared } = options;
		const table = compileRoutes(operations, shared, context, {
			source: "hono",
			...(hooks?.authenticator ? { authenticator: hooks.authenticator } : {}),
			...(hooks?.repositories ? { repositories: hooks.repositories } : {}),
			...(Object.keys(webhooks).length > 0
				? {
						document: (document: unknown) =>
							withWebhooks(document, webhooks, routes),
					}
				: {}),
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
			const { operation } = route;
			const webhook = Object.hasOwn(webhooks, operation.id)
				? webhooks[operation.id]
				: undefined;
			const path = honoPath(route.path);
			if (!webhook) {
				app.on(route.method.toUpperCase(), path, (c) =>
					route.handle(new HonoRequest(c)).then(send),
				);
				continue;
			}
			app.on(route.method.toUpperCase(), path, async (c) => {
				// The signature covers the bytes as sent: read them before any decoding.
				const body = new Uint8Array(await c.req.arrayBuffer());
				const secrets = secretsOf(c, webhook);
				if (secrets.length === 0) {
					return send(
						table.failure(
							new WebhookSecretMissing({
								source: "hono",
								details: { variables: [webhook.secret.env].flat() },
							}),
							{ request: requestOf(c) },
						),
					);
				}
				const failure = await verifyWebhook(webhook, secrets, {
					header: (name) => c.req.header(name) ?? undefined,
					body,
				});
				if (failure) {
					// A 401, unless the output `statuses` say otherwise.
					return send(
						table.failure(
							new InvalidWebhookSignature({
								source: "hono",
								details: { scheme: webhook.scheme, reason: failure },
							}),
							{ status: 401, request: requestOf(c) },
						),
					);
				}
				let text = new TextDecoder().decode(body);
				if (webhook.unknownKeys === "strip" && text.trim() !== "") {
					try {
						text = JSON.stringify(
							stripUndeclared(operation.input, JSON.parse(text)),
						);
					} catch {
						// Not JSON: the route answers the 400 of an invalid body.
					}
				}
				return send(await route.handle(requestOf(c, text)));
			});
		}

		// The OpenAPI document and the contracts, when the options serve them.
		for (const served of [table.docs, table.contracts]) {
			if (served)
				app.get(served.path, (c) => send(served.handle(requestOf(c))));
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
