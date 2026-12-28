import {
	type Authenticator,
	compileRoutes,
	HTTP_OPTION_KEYS,
	type HttpOptions,
	type HttpRequest,
	type HttpResult,
	httpOptionsIssue,
	sinkOf,
} from "@afora/core/adapters";

/**
 * The options of the sink: those of every sink that serves HTTP
 * (`basePath`, `route`, `responses`, `docs`, `contracts`, `context`...).
 * JSON, so an afora.json can hold them.
 */
export type AforaTemplateOptions = HttpOptions;

/** What the sink takes that JSON cannot hold: code. */
export interface AforaTemplateHooks {
	/** Who calls, for the operations with an `access` other than `public`. */
	readonly authenticator?: Authenticator;
}

/** What the sink builds: a server with a standard `fetch`. */
export interface AforaTemplateServer {
	fetch(request: Request): Promise<Response>;
}

/** A standard `Request`, as the route table reads it. */
class FetchRequest implements HttpRequest {
	readonly #url: URL;
	readonly #params: Readonly<Record<string, string>>;

	constructor(
		readonly native: Request,
		params: Readonly<Record<string, string>> = {},
	) {
		this.#url = new URL(native.url);
		this.#params = params;
	}
	param(name: string) {
		return this.#params[name];
	}
	query() {
		const query: Record<string, string> = {};
		for (const [key, value] of this.#url.searchParams)
			if (!(key in query)) query[key] = value;
		return query;
	}
	get method() {
		return this.native.method;
	}
	header(name: string) {
		return this.native.headers.get(name) ?? undefined;
	}
	text() {
		return this.native.text();
	}
	async bytes() {
		return new Uint8Array(await this.native.arrayBuffer());
	}
	form() {
		return this.native.formData() as ReturnType<
			NonNullable<HttpRequest["form"]>
		>;
	}
}

/** The response of a result of the route table, as is. */
function send(result: HttpResult): Response {
	const headers = new Headers(result.headers);
	for (const cookie of result.cookies) headers.append("set-cookie", cookie);
	return new Response(result.body, { status: result.status, headers });
}

/** `/users/{id}` as a pattern that captures each parameter. */
function patternOf(path: string): RegExp {
	const source = path
		.split(/(\{[A-Za-z_][A-Za-z0-9_]*\})/)
		.map((part) =>
			part.startsWith("{")
				? "([^/]+)"
				: part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
		)
		.join("");
	return new RegExp(`^${source}$`);
}

function validate(options: AforaTemplateOptions): string | undefined {
	for (const key of Object.keys(options)) {
		if (!(HTTP_OPTION_KEYS as readonly string[]).includes(key))
			return `aforaTemplate has no option "${key}".`;
	}
	return httpOptionsIssue(options, "aforaTemplate");
}

/**
 * A sink that serves the operations of an output over HTTP, with a standard
 * `fetch(request)`. `aforaTemplateSink` is the export the `"afora"` field of
 * package.json names, so a pipe reaches it as `{ "sink": "aforaTemplate" }`.
 *
 * The requests are handled by the route table of the core
 * (`compileRoutes`): it parses and validates the input, runs the
 * operation and gives the status, the headers and the body. A sink for
 * another server adapts its request and its response, and keeps the rest.
 */
export const aforaTemplateSink = sinkOf<
	AforaTemplateServer,
	AforaTemplateOptions,
	AforaTemplateHooks
>({
	name: "aforaTemplate",
	validate,
	build: (operations, options, context, hooks) => {
		const table = compileRoutes(operations, options, context, {
			source: "aforaTemplate",
			bytes: true,
			...(hooks?.authenticator ? { authenticator: hooks.authenticator } : {}),
		});
		const routes = table.routes.map((route) => ({
			route,
			pattern: patternOf(route.path),
		}));
		const served = [table.docs, table.contracts].filter(
			(entry) => entry !== undefined,
		);
		return {
			async fetch(native) {
				const request = new FetchRequest(native);
				try {
					const { pathname } = new URL(native.url);
					const method = native.method.toLowerCase();
					for (const { route, pattern } of routes) {
						if (route.method !== method) continue;
						const match = pattern.exec(pathname);
						if (!match) continue;
						const params: Record<string, string> = {};
						route.parameters.forEach((name, index) => {
							params[name] = decodeURIComponent(match[index + 1] ?? "");
						});
						return send(await route.handle(new FetchRequest(native, params)));
					}
					// The sitemap and the feeds of the options, `HEAD` included.
					for (const document of table.documents ?? []) {
						if (
							(method === "get" || method === "head") &&
							pathname === document.path
						)
							return send(await document.handle(request));
					}
					for (const entry of served) {
						if (method === "get" && pathname === entry.path)
							return send(entry.handle(request));
					}
					return send(table.notFound(request));
				} catch (error) {
					return send(table.failure(error, { request }));
				}
			},
		};
	},
});
