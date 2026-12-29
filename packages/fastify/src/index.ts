import { ExceptionLayers, exceptionOf } from "@afora/core";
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
import Fastify, {
	type FastifyInstance,
	type FastifyReply,
	type FastifyRequest,
	type onRequestHookHandler,
} from "fastify";

/**
 * The options of the `fastify` sink: those of every sink that serves HTTP
 * (`basePath`, `route`, `responses`, `requestId`, `security`, `docs`,
 * `contracts`, `debug`, `maxParts`, `context`, `auth`, `webhooks`). JSON, so
 * the stage can live in an `afora.json`. The `variables` of `context` are
 * properties a hook set on the request (`request.tenant`, after
 * `decorateRequest`).
 */
export type FastifyOptions = HttpOptions;

/**
 * What the `fastify` sink takes that JSON cannot hold, as the second
 * argument of `fastify(options, hooks)`.
 */
export interface FastifyHooks {
	/**
	 * Who calls, from the credentials of a request (`request.native` is the
	 * `FastifyRequest`). Asked for each operation with an `access` other than
	 * `public`; without it (and without `auth`) those operations answer 401.
	 */
	readonly authenticator?: Authenticator;
	/**
	 * Repositories by name, for `auth.check` and `auth.apiKey` to read the one each names;
	 * they come before the repositories of the application that serves the
	 * output (an output served outside an application needs them).
	 */
	readonly repositories?: Readonly<Record<string, unknown>>;
	/** `onRequest` hooks, run in order before every route of the sink. */
	readonly middlewares?: readonly onRequestHookHandler[];
	/**
	 * The Fastify instance to add the routes to, instead of a new one: its own
	 * plugins, hooks, not found and error handlers are kept.
	 */
	readonly app?: FastifyInstance;
}

function validate(options: FastifyOptions): string | undefined {
	for (const key of Object.keys(options)) {
		if (!(HTTP_OPTION_KEYS as readonly string[]).includes(key)) {
			return `fastify has no option "${key}".`;
		}
	}
	return httpOptionsIssue(options, "fastify");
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

/** A Fastify request, as the route table reads it: one object per request, no closures. */
class FastifyHttpRequest implements HttpRequest {
	readonly takesStream = true as const;
	constructor(
		readonly native: FastifyRequest,
		private readonly reply: FastifyReply,
	) {}
	get signal() {
		const gone = new AbortController();
		// The response, not the socket, which many requests share.
		const { raw } = this.reply;
		if (raw.destroyed) gone.abort();
		else raw.once("close", () => gone.abort());
		return gone.signal;
	}
	param(name: string) {
		return (this.native.params as Record<string, string>)[name];
	}
	query() {
		const query: Record<string, string | undefined> = {};
		for (const [name, value] of Object.entries(
			this.native.query as Record<string, unknown>,
		)) {
			query[name] = first(value);
		}
		return query;
	}
	queryAll(name: string) {
		return all((this.native.query as Record<string, unknown>)[name]);
	}
	get method() {
		return this.native.method;
	}
	header(name: string) {
		return first(this.native.headers[name]);
	}
	bytes() {
		const { body } = this.native;
		// The routes of `webhooks` keep the body as its bytes; any other
		// body was read as text, which is not what was signed.
		if (body instanceof Uint8Array) return body;
		if (body === undefined || body === null) return new Uint8Array();
		throw new TypeError("The body of this route was not kept as bytes.");
	}
	text() {
		const { body } = this.native;
		// A multipart body kept as bytes is read as the text it is: JSON it is not.
		if (body instanceof Uint8Array) return new TextDecoder().decode(body);
		return typeof body === "string" ? body : "";
	}
	form() {
		const { body, headers } = this.native;
		if (!(body instanceof Uint8Array)) {
			return Promise.reject(
				new TypeError("The body is not multipart/form-data."),
			);
		}
		// The platform reads the parts: no parser of our own, no dependency.
		return new Request("http://fastify.local/", {
			method: "POST",
			headers: { "content-type": first(headers["content-type"]) ?? "" },
			body: new Uint8Array(body),
		}).formData();
	}
	variable(name: string) {
		return (this.native as unknown as Record<string, unknown>)[name];
	}
}

const requestOf = (request: FastifyRequest, reply: FastifyReply): HttpRequest =>
	new FastifyHttpRequest(request, reply);

/** The body is larger than the `bodyLimit` of the instance. */
const RequestBodyTooLarge = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "RequestBodyTooLarge",
	message: "The request body is larger than the server takes.",
});

/** The `content-type` of the request is not one. */
const UnsupportedMediaType = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "UnsupportedMediaType",
	message: "The content-type of the request is not a media type.",
});

/** The body has not the length the request says. */
const InvalidRequestBody = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidRequestBody",
	message: "The request body does not have the length of its content-length.",
});

/**
 * The errors Fastify itself makes of a request it cannot read. Told by their
 * class: an error of anything else that has the same `code` or `statusCode`
 * is no answer to the caller.
 */
const REFUSED = [
	[Fastify.errorCodes.FST_ERR_CTP_BODY_TOO_LARGE, RequestBodyTooLarge, 413],
	[
		Fastify.errorCodes.FST_ERR_CTP_INVALID_MEDIA_TYPE,
		UnsupportedMediaType,
		415,
	],
	[
		Fastify.errorCodes.FST_ERR_CTP_INVALID_CONTENT_LENGTH,
		InvalidRequestBody,
		400,
	],
] as const;

/** What answers `error`, thrown by Fastify or by a hook, and its status when it is the caller's. */
function refusalOf(error: unknown): {
	readonly error: unknown;
	readonly status?: number;
} {
	for (const [Made, Refusal, status] of REFUSED) {
		if (error instanceof Made) {
			return { error: new Refusal({ source: "fastify" }), status };
		}
	}
	return { error };
}

/** Sends a result of the route table, as is. */
function send(reply: FastifyReply, result: HttpResult): FastifyReply {
	// What a plugin already varies on, `@fastify/cors` say, stays.
	const varied = reply.getHeader("vary");
	reply.code(result.status).headers(result.headers);
	const vary = result.headers.vary ?? result.headers.Vary;
	if (varied !== undefined && vary !== undefined) {
		reply.header("vary", `${[varied].flat().join(", ")}, ${vary}`);
	}
	if (result.cookies.length > 0) reply.header("set-cookie", result.cookies);
	if (result.stream) return reply.send(result.stream);
	return result.body === null ? reply.send() : reply.send(result.body);
}

/** `/entries/{slug}` -> `/entries/:slug`. */
function fastifyPath(path: string): string {
	return path.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, ":$1");
}

/**
 * A Fastify instance that serves the operations of an output: the route each
 * use case declares (`route` or `@Route`), else
 * `POST {basePath}/{command}/{operation}`. The requests are handled by the
 * route table of the core (`compileRoutes`), as in every sink that serves
 * HTTP: the input from the body, the query, the path, headers and cookies,
 * the context, the access of each use case (401 and 403), statuses,
 * `application/problem+json` errors, the request id, the OpenAPI document
 * at `docs.path` and the contracts at `contracts.path`.
 *
 * The routes live in a plugin of their own, where the body is read as text
 * (the table parses it, so an invalid one is a problem like the others), so
 * the content type parsers of the instance are not touched. `hooks` (the
 * second argument) holds what is not JSON: `authenticator`, `repositories` (for `auth.check` and `auth.apiKey`), `middlewares`
 * (`onRequest` hooks) and an `app` to add the routes to.
 */
export const fastify = sinkOf<FastifyInstance, FastifyOptions, FastifyHooks>({
	name: "fastify",
	validate,
	build: (operations, options, context, hooks) => {
		const table = compileRoutes(operations, options, context, {
			source: "fastify",
			bytes: true,
			streams: true,
			...(hooks?.authenticator ? { authenticator: hooks.authenticator } : {}),
			...(hooks?.repositories ? { repositories: hooks.repositories } : {}),
		});
		const app = hooks?.app ?? Fastify();
		if (!hooks?.app) {
			app.setNotFoundHandler((request, reply) =>
				send(reply, table.notFound(requestOf(request, reply))),
			);
			app.setErrorHandler((given, request, reply) => {
				const { error, ...status } = refusalOf(given);
				return send(
					reply,
					table.failure(error, {
						...status,
						request: requestOf(request, reply),
					}),
				);
			});
		}
		const webhooks = options.webhooks ?? {};
		app.register(async (scope) => {
			// The table parses the body: here it stays the text that was sent.
			scope.removeAllContentTypeParsers();
			scope.addContentTypeParser(
				"*",
				{ parseAs: "string" },
				(_request, body, done) => done(null, body),
			);
			// A multipart body is kept as its bytes, read as FormData by the
			// routes whose input holds a file.
			scope.addContentTypeParser(
				"multipart/form-data",
				{ parseAs: "buffer" },
				(_request, body, done) => done(null, body),
			);
			for (const middleware of hooks?.middlewares ?? []) {
				scope.addHook("onRequest", middleware);
			}
			const verified = table.routes.filter((route) =>
				Object.hasOwn(webhooks, route.operation.id),
			);
			for (const route of table.routes) {
				if (verified.includes(route)) continue;
				scope.route({
					method: route.method.toUpperCase() as "GET",
					url: fastifyPath(route.path),
					handler: async (request, reply) =>
						send(reply, await route.handle(requestOf(request, reply))),
				});
			}
			// The routes of `webhooks` verify the bytes as sent: whatever the
			// content type, their body is kept as a buffer.
			if (verified.length > 0) {
				scope.register(async (raw) => {
					raw.removeAllContentTypeParsers();
					raw.addContentTypeParser(
						"*",
						{ parseAs: "buffer" },
						(_request, body, done) => done(null, body),
					);
					for (const route of verified) {
						raw.route({
							method: route.method.toUpperCase() as "GET",
							url: fastifyPath(route.path),
							handler: async (request, reply) =>
								send(reply, await route.handle(requestOf(request, reply))),
						});
					}
				});
			}
			// The OpenAPI document and the contracts, when the options serve them.
			for (const served of [table.docs, table.contracts]) {
				if (!served) continue;
				scope.get(served.path, (request, reply) =>
					send(reply, served.handle(requestOf(request, reply))),
				);
			}
			const { flags } = table;
			if (flags) {
				scope.get(flags.path, async (request, reply) =>
					send(reply, await flags.handle(requestOf(request, reply))),
				);
			}
			// The streams of the stages before this one, such as `sse`.
			// The sitemap and the feeds of the options, `HEAD` included.
			for (const { path, handle } of table.documents ?? []) {
				scope.get(path, (request, reply) =>
					handle(requestOf(request, reply)).then((result) =>
						send(reply, result),
					),
				);
			}

			for (const stream of table.streams ?? []) {
				scope.get(stream.path, async (request, reply) =>
					send(reply, await stream.handle(requestOf(request, reply))),
				);
			}
		});
		return app;
	},
});

/** The runtime catalog of this package: the stage name `fastify` resolves to the sink. */
export const FastifyStages = stageCatalogOf(fastify);

/** The catalog entries codegen reads (`--stages`): `{ name, module, export, kind }`. */
export const stages = [
	{
		name: "fastify",
		module: "@afora/fastify",
		export: "fastify",
		kind: "sink",
	},
] as const;
