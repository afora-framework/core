import { pipeline, Readable } from "node:stream";
import { ExceptionLayers, exceptionOf } from "@afora/core";
import {
	type Authenticator,
	compileRoutes,
	type FormParts,
	HTTP_OPTION_KEYS,
	type HttpOptions,
	type HttpRequest,
	type HttpResult,
	httpOptionsIssue,
	sinkOf,
	stageCatalogOf,
} from "@afora/core/adapters";
import createExpress, {
	type ErrorRequestHandler,
	type Express,
	type Request,
	type RequestHandler,
	type Response,
} from "express";

/**
 * The options of the `express` sink: those of every sink that serves HTTP
 * (`basePath`, `route`, `responses`, `requestId`, `security`, `docs`,
 * `contracts`, `debug`, `maxParts`, `context`, `auth`, `webhooks`). JSON, so
 * the stage can live in an `afora.json`. The `variables` of `context` are
 * what a middleware set in `res.locals`, else on the request (`req.user`).
 * `bodyLimit` is the express sink's own.
 */
export interface ExpressOptions extends HttpOptions {
	/**
	 * The most bytes the body of a route of `webhooks` may have, read with
	 * `express.raw()`; a larger one is a 413 `RequestBodyTooLarge` problem
	 * and the operation does not run. 1 MiB by default, as Fastify's
	 * `bodyLimit`.
	 *
	 * @default 1048576
	 */
	readonly bodyLimit?: number;
}

/** The default of `bodyLimit`: 1 MiB, as Fastify's. */
const DEFAULT_BODY_LIMIT = 1024 * 1024;

/**
 * What the `express` sink takes that JSON cannot hold, as the second
 * argument of `express(options, hooks)`.
 */
export interface ExpressHooks {
	/**
	 * Who calls, from the credentials of a request (`request.native` is the
	 * Express `Request`). Asked for each operation with an `access` other
	 * than `public`; without it (and without `auth`) those operations answer
	 * 401.
	 */
	readonly authenticator?: Authenticator;
	/**
	 * Repositories by name, for `auth.check` and `auth.apiKey` to read the one each names;
	 * they come before the repositories of the application that serves the
	 * output (an output served outside an application needs them).
	 */
	readonly repositories?: Readonly<Record<string, unknown>>;
	/** Express middlewares (`cors()`, `helmet()`, your own), run in order before every route of the sink. */
	readonly middlewares?: readonly RequestHandler[];
	/**
	 * The Express app to add the routes to, instead of a new one: its own
	 * middlewares and handlers are kept, and the sink adds no not found or
	 * error handler.
	 */
	readonly app?: Express;
}

function validate(options: ExpressOptions): string | undefined {
	for (const key of Object.keys(options)) {
		if (
			key !== "bodyLimit" &&
			!(HTTP_OPTION_KEYS as readonly string[]).includes(key)
		) {
			return `express has no option "${key}".`;
		}
	}
	const { bodyLimit } = options;
	if (
		bodyLimit !== undefined &&
		(typeof bodyLimit !== "number" ||
			!Number.isInteger(bodyLimit) ||
			bodyLimit < 1)
	) {
		return "Expected express.bodyLimit to be a whole number of bytes, 1 or more.";
	}
	return httpOptionsIssue(options, "express");
}

/** The first value of a header or of a query name. */
function first(value: unknown): string | undefined {
	if (Array.isArray(value)) return first(value[0]);
	return typeof value === "string" ? value : undefined;
}

/** Every value of a query name, as text. */
function all(value: unknown): string[] {
	const values = Array.isArray(value) ? value : [value];
	return values.filter((item): item is string => typeof item === "string");
}

/** The bytes of the body, read from the stream. */
function bytesOf(request: Request): Promise<Uint8Array> {
	return new Promise((resolve, reject) => {
		const chunks: Uint8Array[] = [];
		request.on("data", (chunk: Uint8Array) => chunks.push(chunk));
		request.on("end", () => {
			let size = 0;
			for (const chunk of chunks) size += chunk.byteLength;
			const bytes = new Uint8Array(size);
			let at = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, at);
				at += chunk.byteLength;
			}
			resolve(bytes);
		});
		request.on("error", reject);
	});
}

/** The body as text: as sent, unless a parser of the app already read it. */
function textOf(request: Request): string | Promise<string> {
	const parsed: unknown = request.body;
	if (typeof parsed === "string") return parsed;
	if (parsed instanceof Uint8Array) return new TextDecoder().decode(parsed);
	if (parsed !== undefined && parsed !== null && request.readableEnded) {
		return JSON.stringify(parsed);
	}
	return bytesOf(request).then((bytes) => new TextDecoder().decode(bytes));
}

/**
 * A `multipart/form-data` body that a parser of the app (multer,
 * `express.text()`...) read before the route: there is nothing left to read,
 * so the server is misconfigured (a 500). Mount the afora routes before
 * that parser, or keep the bytes with `express.raw()`.
 */
export const MultipartBodyAlreadyRead = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "MultipartBodyAlreadyRead",
	message:
		"A parser of the app read the multipart/form-data body before the afora route: mount the afora routes before it (multer, express.text()...), or keep the bytes with express.raw().",
});

/**
 * The `multipart/form-data` body, read by the platform (`Request.formData`):
 * from the bytes a raw parser of the app kept, else from the stream. A body
 * another parser already took (multer, say) cannot be read again:
 * `MultipartBodyAlreadyRead`.
 */
async function formOf(request: Request): Promise<FormParts> {
	const parsed: unknown = request.body;
	let bytes: Uint8Array;
	if (parsed instanceof Uint8Array) bytes = parsed;
	else if (request.readableEnded || (parsed !== undefined && parsed !== null)) {
		throw new MultipartBodyAlreadyRead({ source: "express" });
	} else bytes = await bytesOf(request);
	return new globalThis.Request("http://express.local/", {
		method: "POST",
		headers: { "content-type": first(request.headers["content-type"]) ?? "" },
		body: new Uint8Array(bytes),
	}).formData();
}

/**
 * The body of a route of `webhooks` that a parser of the app (such as
 * `express.json()`) read before the route: the bytes that were signed are
 * gone, so the server is misconfigured (a 500). Mount the afora routes
 * before that parser.
 */
export const RawBodyAlreadyRead = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "RawBodyAlreadyRead",
	message:
		"A parser of the app read the body of a webhook route before the afora route: mount the afora routes before it (express.json(), express.text()...).",
});

/**
 * The body of a route of `webhooks` is larger than the `bodyLimit` of the
 * sink (1 MiB by default): a 413, and the operation does not run.
 */
export const RequestBodyTooLarge = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "RequestBodyTooLarge",
	message: ({ limit }: { readonly limit: number }) =>
		`The request body is larger than ${limit} bytes.`,
});

/** A segment of the path is not percent-encoded text. */
const InvalidRequestPath = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidRequestPath",
	message: "The path of the request is not valid percent-encoded text.",
});

/**
 * Whether `error` is the one the router of Express makes of a path parameter
 * it cannot decode: the `URIError` of `decodeURIComponent`, to which it gives
 * the status 400. No other error is read for a status.
 */
const isUndecodedPath = (error: unknown): boolean =>
	error instanceof URIError &&
	(error as { readonly status?: unknown }).status === 400;

/**
 * The body of a route of `webhooks`, as sent: the bytes `express.raw()` kept,
 * else the stream. A body another parser already turned into a value cannot
 * be verified: `RawBodyAlreadyRead`.
 */
function rawBytesOf(request: Request): Uint8Array | Promise<Uint8Array> {
	const parsed: unknown = request.body;
	if (parsed instanceof Uint8Array) return parsed;
	if (parsed !== undefined && parsed !== null) {
		// `express.raw()` leaves `{}` when there is no body to read.
		const empty =
			typeof parsed === "object" && Object.keys(parsed).length === 0;
		if (!empty) throw new RawBodyAlreadyRead({ source: "express" });
	}
	if (request.readableEnded) return new Uint8Array();
	return bytesOf(request);
}

/** An Express request, as the route table reads it: one object per request, no closures. */
class ExpressHttpRequest implements HttpRequest {
	readonly takesStream = true as const;
	constructor(
		readonly native: Request,
		private readonly response: Response,
	) {}
	get signal() {
		const gone = new AbortController();
		// A client that left before this is read closed the response already.
		if (this.response.destroyed) gone.abort();
		else this.response.once("close", () => gone.abort());
		return gone.signal;
	}
	param(name: string) {
		return first(this.native.params[name]);
	}
	query() {
		const query: Record<string, string | undefined> = {};
		for (const [name, value] of Object.entries(this.native.query)) {
			query[name] = first(value);
		}
		return query;
	}
	queryAll(name: string) {
		return all(this.native.query[name]);
	}
	get method() {
		return this.native.method;
	}
	header(name: string) {
		return first(this.native.headers[name]);
	}
	text() {
		return textOf(this.native);
	}
	bytes() {
		return rawBytesOf(this.native);
	}
	form() {
		return formOf(this.native);
	}
	variable(name: string) {
		return Object.hasOwn(this.response.locals, name)
			? this.response.locals[name]
			: (this.native as unknown as Record<string, unknown>)[name];
	}
}

const requestOf = (request: Request, response: Response): HttpRequest =>
	new ExpressHttpRequest(request, response);

/** Sends a result of the route table, as is. */
function send(response: Response, result: HttpResult): void {
	response.status(result.status);
	for (const [name, value] of Object.entries(result.headers)) {
		// What a middleware already varies on, `cors` say, stays.
		if (name.toLowerCase() === "vary") response.vary(value);
		else response.setHeader(name, value);
	}
	if (result.cookies.length > 0) {
		response.setHeader("set-cookie", [...result.cookies]);
	}
	if (result.stream) {
		response.flushHeaders();
		// Ends the stream when the client goes away, and waits for a slow one.
		pipeline(Readable.fromWeb(result.stream as never), response, () => {});
		return;
	}
	if (result.body === null) response.end();
	else response.end(result.body);
}

/** `/entries/{slug}` -> `/entries/:slug`. */
function expressPath(path: string): string {
	return path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, ":$1");
}

/**
 * An Express app that serves the operations of an output: the route each use
 * case declares (`route` or `@Route`), else
 * `POST {basePath}/{command}/{operation}`. The requests are handled by the
 * route table of the core (`compileRoutes`), as in every sink that serves
 * HTTP: the input from the body, the query, the path, headers and cookies,
 * the context, the access of each use case (401 and 403), statuses,
 * `application/problem+json` errors, the request id, the OpenAPI document
 * at `docs.path` and the contracts at `contracts.path`.
 *
 * The body is read as text and parsed by the table, so it needs no
 * `express.json()`; behind one, the parsed body is used. `hooks` (the second
 * argument) holds what is not JSON: `authenticator`, `repositories` (for `auth.check` and `auth.apiKey`), `middlewares` and an
 * `app` to add the routes to.
 */
export const express = sinkOf<Express, ExpressOptions, ExpressHooks>({
	name: "express",
	validate,
	build: (operations, options, context, hooks) => {
		const { bodyLimit = DEFAULT_BODY_LIMIT, ...shared } = options;
		const table = compileRoutes(operations, shared, context, {
			source: "express",
			bytes: true,
			streams: true,
			...(hooks?.authenticator ? { authenticator: hooks.authenticator } : {}),
			...(hooks?.repositories ? { repositories: hooks.repositories } : {}),
		});
		const app = hooks?.app ?? createExpress();
		if (!hooks?.app) app.disable("x-powered-by");
		const middlewares = hooks?.middlewares ?? [];
		const webhooks = options.webhooks ?? {};
		// The routes of `webhooks` verify the bytes as sent, whatever the type.
		// A body over the limit is the table's 413 problem, with or without
		// an app of the user, never the error page of Express.
		const parse = createExpress.raw({ type: () => true, limit: bodyLimit });
		const raw: RequestHandler = (request, response, next) => {
			parse(request, response, (error?: unknown) => {
				if (
					(error as { type?: unknown } | undefined)?.type !== "entity.too.large"
				) {
					next(error);
					return;
				}
				send(
					response,
					table.failure(
						new RequestBodyTooLarge({
							source: "express",
							details: { limit: bodyLimit },
						}),
						{ status: 413, request: requestOf(request, response) },
					),
				);
			});
		};
		for (const route of table.routes) {
			app[route.method](
				expressPath(route.path),
				...middlewares,
				...(Object.hasOwn(webhooks, route.operation.id) ? [raw] : []),
				async (request: Request, response: Response) => {
					send(response, await route.handle(requestOf(request, response)));
				},
			);
		}
		// The OpenAPI document and the contracts, when the options serve them.
		for (const served of [table.docs, table.contracts]) {
			if (!served) continue;
			app.get(served.path, ...middlewares, (request, response) => {
				send(response, served.handle(requestOf(request, response)));
			});
		}
		const { flags } = table;
		if (flags) {
			app.get(flags.path, ...middlewares, async (request, response) => {
				send(response, await flags.handle(requestOf(request, response)));
			});
		}
		// The streams of the stages before this one, such as `sse`.
		// The sitemap and the feeds of the options, `HEAD` included.
		for (const { path, handle } of table.documents ?? []) {
			app.get(path, ...middlewares, (request, response, next) => {
				handle(requestOf(request, response))
					.then((result) => send(response, result))
					.catch(next);
			});
		}

		for (const stream of table.streams ?? []) {
			app.get(stream.path, ...middlewares, async (request, response) => {
				let left = false;
				response.once("close", () => {
					left = true;
				});
				const result = await stream.handle(requestOf(request, response));
				// A client that left while it was made: nothing would end it.
				if (left || response.destroyed) {
					await result.stream?.cancel();
					return;
				}
				send(response, result);
			});
		}
		if (!hooks?.app) {
			app.use((request, response) => {
				send(response, table.notFound(requestOf(request, response)));
			});
			const failed: ErrorRequestHandler = (error, request, response, _next) => {
				const incoming = requestOf(request, response);
				send(
					response,
					isUndecodedPath(error)
						? table.failure(new InvalidRequestPath({ source: "express" }), {
								status: 400,
								request: incoming,
							})
						: table.failure(error, { request: incoming }),
				);
			};
			app.use(failed);
		}
		return app;
	},
});

/** The runtime catalog of this package: the stage name `express` resolves to the sink. */
export const ExpressStages = stageCatalogOf(express);

/** The catalog entries codegen reads (`--stages`): `{ name, module, export, kind }`. */
export const stages = [
	{
		name: "express",
		module: "@afora/express",
		export: "express",
		kind: "sink",
	},
] as const;
