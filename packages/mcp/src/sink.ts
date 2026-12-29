import {
	InvalidOutputStage,
	type Principal,
	Unauthenticated,
} from "@afora/core";
import {
	type Authenticator,
	coerceTextValues,
	type HttpOptions,
	httpOptionsIssue,
	jwtOf,
	type OperationDescriptor,
	problemOf,
	sinkOf,
	stageCatalogOf,
	statusOf,
} from "@afora/core/adapters";
import { type OperationTool, operationToolsOf } from "@afora/core/experimental";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

/** The options of the `mcpTools` sink. JSON, so the stage can live in an `afora.json`. */
export interface McpToolsOptions {
	/** Name of the MCP server that `server()` creates. */
	readonly name: string;
	/** Version of the MCP server that `server()` creates. */
	readonly version: string;
	/** Prepended to every tool name, e.g. `"blog_"`. Empty by default. */
	readonly prefix?: string;
	/** Operation ids to expose (`"Users.register"`); every operation when omitted. */
	readonly include?: readonly string[];
	/**
	 * The context of an operation, by key: `{ token: "authorization" }` fills
	 * `context.token` from the value named `authorization` in the `extra` of
	 * the call (`extra.values`). A missing value leaves the key out.
	 */
	readonly context?: { readonly [contextKey: string]: string };
	/**
	 * Who calls, from a JSON Web Token in the values of the call: the
	 * `auth` of the sinks that serve HTTP. The token is read
	 * from the value `authorization` (`Bearer <token>`; another with
	 * `header`), which `register` fills from the HTTP headers and the
	 * request `_meta`. An `authenticator` given in the hooks replaces it.
	 */
	readonly auth?: Required<Pick<NonNullable<HttpOptions["auth"]>, "jwt">>;
	/**
	 * Scopes the caller must hold to reach `fetch` at all: without every one
	 * the endpoint answers 403 before the handshake. Needs an authenticator
	 * (`auth` or the hook).
	 */
	readonly requiredScopes?: readonly string[];
}

/** What the `mcpTools` sink takes that JSON cannot hold: `mcpTools(options, hooks)`. */
export interface McpToolsHooks {
	/**
	 * Who calls a tool: `request.header(name)` reads the values of the call
	 * (`extra.values`), and `request.native` is the `extra` itself. Asked
	 * for each operation with an `access` other than `public`; without it
	 * (and without `auth`) those tools answer a 401 problem.
	 */
	readonly authenticator?: Authenticator;
}

/**
 * One MCP tool: what `tools/list` returns for it, and `operation`, the id of
 * the operation it runs. `inputSchema` is inline; `outputSchema` describes
 * `structuredContent`, a list wrapped as `{ items }`; `annotations` are the
 * hints of the route.
 */
export interface McpToolDefinition extends OperationTool {}

/**
 * What the host knows about a call. `values` feeds the `context` mapping of
 * the options; `register` fills it from the HTTP headers (lower-case names)
 * and the string entries of the request `_meta`.
 */
export interface McpCallExtra {
	readonly values?: Readonly<Record<string, string | undefined>>;
	/**
	 * Who calls, when the host already knows: used as is, in place of the
	 * authenticator. `null` is an anonymous caller.
	 */
	readonly principal?: Principal | null;
	/** Aborted when the client leaves: the `this.signal` of the use case. */
	readonly signal?: AbortSignal;
}

/** The result of a tool call, as MCP expects it. */
export interface McpToolResult {
	readonly isError?: true;
	/** The response as JSON text, for clients that do not read `structuredContent`. */
	readonly content: readonly { readonly type: "text"; readonly text: string }[];
	/**
	 * The response as a value, valid against the tool `outputSchema`: the
	 * same masked value as the text, a list wrapped as `{ items }`. Absent
	 * on an error.
	 */
	readonly structuredContent?: { readonly [key: string]: unknown };
}

/** What the `mcpTools` sink builds. */
export interface McpTools {
	readonly tools: readonly McpToolDefinition[];
	/** Runs a tool. Never throws: an unknown tool or an error is `isError: true`. */
	call(
		name: string,
		args?: unknown,
		extra?: McpCallExtra,
	): Promise<McpToolResult>;
	/** Handles `tools/list` and `tools/call` on a low-level MCP SDK `Server`. */
	register(server: Server): Server;
	/** A new `Server` (capability `tools`) with the tools registered. */
	server(): Server;
	/**
	 * Stateless Streamable HTTP on web `Request`/`Response`: serve it at one
	 * path (`app.all("/mcp", (c) => mcp.fetch(c.req.raw))`). Only `POST` is
	 * accepted (405 otherwise). With an authenticator (`auth` or the hook) the
	 * caller is asked before the handshake: no principal is a 401 with
	 * `WWW-Authenticate`, a principal without the `requiredScopes` a 403.
	 * Never rejects for a bad request: it answers a problem.
	 */
	fetch(request: Request): Promise<Response>;
}

type Obj = Record<string, unknown>;

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function validate(options: McpToolsOptions): string | undefined {
	const given = options as unknown as Obj;
	for (const key of Object.keys(given)) {
		if (
			![
				"name",
				"version",
				"prefix",
				"include",
				"context",
				"auth",
				"requiredScopes",
			].includes(key)
		) {
			return `mcpTools has no option "${key}".`;
		}
	}
	for (const key of ["name", "version"] as const) {
		if (typeof given[key] !== "string" || given[key] === "") {
			return `Expected mcpTools.${key} to be a non-empty string.`;
		}
	}
	const { prefix, include, context } = given;
	if (
		prefix !== undefined &&
		(typeof prefix !== "string" || !/^[A-Za-z0-9_.-]*$/.test(prefix))
	) {
		return "Expected mcpTools.prefix to use only letters, digits, _, . and -.";
	}
	if (
		include !== undefined &&
		(!Array.isArray(include) ||
			include.some((id) => typeof id !== "string" || id === ""))
	) {
		return "Expected mcpTools.include to be a list of operation ids.";
	}
	if (context !== undefined) {
		if (!isObject(context)) return "Expected mcpTools.context to be an object.";
		for (const [key, name] of Object.entries(context)) {
			if (typeof name !== "string" || name === "") {
				return `Expected mcpTools.context["${key}"] to be a value name.`;
			}
		}
	}
	if (given.auth !== undefined) {
		const issue = httpOptionsIssue(
			{ auth: options.auth } as HttpOptions,
			"mcpTools",
		);
		if (issue) return issue;
		// The tools do not read a repository for each call: refused rather
		// than ignored, so a token is never taken as checked when it is not.
		if (isObject(given.auth) && given.auth.check !== undefined) {
			return "mcpTools has no option auth.check: check the token in an authenticator given in the hooks.";
		}
		if (isObject(given.auth) && given.auth.team !== undefined) {
			return "mcpTools has no option auth.team: give tenants to the caller in an authenticator given in the hooks.";
		}
		if (isObject(given.auth) && given.auth.verified !== undefined) {
			return "mcpTools has no option auth.verified: say emailVerified of the caller in an authenticator given in the hooks.";
		}
		if (isObject(given.auth) && given.auth.apiKey !== undefined) {
			return "mcpTools has no option auth.apiKey: give the authenticator of apiKeysOf({ repository }) in the hooks.";
		}
	}
	const { requiredScopes } = given;
	if (
		requiredScopes !== undefined &&
		(!Array.isArray(requiredScopes) ||
			requiredScopes.some((scope) => typeof scope !== "string" || scope === ""))
	) {
		return "Expected mcpTools.requiredScopes to be a list of scopes.";
	}
	return undefined;
}

const problemResponse = (
	status: number,
	title: string,
	detail: string,
	headers: Record<string, string> = {},
) =>
	new Response(JSON.stringify({ type: "about:blank", title, status, detail }), {
		status,
		headers: { "content-type": "application/problem+json", ...headers },
	});

const text = (value: unknown, isError?: true): McpToolResult => ({
	...(isError ? { isError } : {}),
	content: [{ type: "text", text: JSON.stringify(value) }],
});

/** The `structuredContent` of a response value: an object, a list wrapped as `{ items }`. */
function structuredOf(value: unknown): McpToolResult["structuredContent"] {
	if (Array.isArray(value)) return { items: value };
	return isObject(value) ? value : undefined;
}

/** What `serveOf` needs of a built sink, besides the tools it serves. */
interface ServeContext {
	readonly options: McpToolsOptions;
	readonly operations: readonly OperationDescriptor[];
	readonly authenticator: Authenticator | undefined;
	readonly requiredScopes: readonly string[];
}

/** One tool `serveOf` lists: an operation tool, or one a host added (`execute_code`). */
interface ServedTool {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: McpToolDefinition["inputSchema"];
	readonly outputSchema?: McpToolDefinition["outputSchema"];
	readonly annotations?: McpToolDefinition["annotations"];
}

/**
 * The operation an authenticator is asked about for a call that names no
 * operation (the HTTP gate, `execute_code`): the first served operation
 * that requires access, else the first served one. Never an operation
 * `include` leaves out.
 */
function probeOf(
	operations: readonly OperationDescriptor[],
	include: readonly string[] | undefined,
): OperationDescriptor | undefined {
	const served = include
		? operations.filter((operation) => include.includes(operation.id))
		: operations;
	return (
		served.find(
			(operation) => operation.access && operation.access.public !== true,
		) ?? served[0]
	);
}

/** `register`, `server` and `fetch` over `tools` and `call`, as `mcpTools` serves them. */
function serveOf(
	{ options, operations, authenticator, requiredScopes }: ServeContext,
	tools: readonly ServedTool[],
	call: McpTools["call"],
): Pick<McpTools, "register" | "server" | "fetch"> {
	const include = options.include;
	// `left` is the request over HTTP: a client that goes sends no cancellation
	const register = (server: Server, left?: AbortSignal) => {
		server.setRequestHandler(ListToolsRequestSchema, async () => ({
			tools: tools.map(
				({ name, description, inputSchema, outputSchema, annotations }) => ({
					name,
					description,
					inputSchema,
					...(outputSchema ? { outputSchema } : {}),
					...(annotations ? { annotations } : {}),
				}),
			),
		}));
		server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
			const values: Record<string, string | undefined> = {};
			const meta = request.params._meta as Obj | undefined;
			for (const [key, value] of Object.entries(meta ?? {})) {
				if (typeof value === "string") values[key] = value;
			}
			const headers = extra.requestInfo?.headers ?? {};
			for (const [key, value] of Object.entries(headers)) {
				const one = Array.isArray(value) ? value[0] : value;
				if (one !== undefined) values[key.toLowerCase()] = one;
			}
			const result = await call(request.params.name, request.params.arguments, {
				values,
				signal: left ? AbortSignal.any([extra.signal, left]) : extra.signal,
			});
			return { ...result, content: [...result.content] };
		});
		return server;
	};

	const challenge = (extra = "") => `Bearer realm="${options.name}"${extra}`;
	const fetch: McpTools["fetch"] = async (request) => {
		if (request.method !== "POST") {
			return problemResponse(
				405,
				"MethodNotAllowed",
				"This endpoint accepts POST only.",
				{ allow: "POST" },
			);
		}
		if (authenticator) {
			const probe = probeOf(operations, include);
			let principal: Principal | null = null;
			let refused = false;
			try {
				principal = probe
					? await authenticator({
							header: (name) => request.headers.get(name) ?? undefined,
							cookie: () => undefined,
							operation: probe,
							native: request,
						})
					: null;
			} catch (error) {
				if (authenticatorFailed(error)) {
					return problemResponse(500, "InternalError", "Internal error.");
				}
				refused = true;
			}
			if (!principal) {
				const sent = refused || request.headers.has("authorization");
				return problemResponse(
					401,
					"Unauthorized",
					"Authentication is required.",
					{
						"www-authenticate": challenge(
							sent ? ', error="invalid_token"' : "",
						),
					},
				);
			}
			const missing = requiredScopes.filter(
				(scope) => !principal.scopes.includes(scope),
			);
			if (missing.length > 0) {
				return problemResponse(
					403,
					"Forbidden",
					"The caller lacks a required scope.",
					{
						"www-authenticate": challenge(
							`, error="insufficient_scope", scope="${requiredScopes.join(" ")}"`,
						),
					},
				);
			}
		}
		const server = buildServer(request.signal);
		const transport = new WebStandardStreamableHTTPServerTransport({
			enableJsonResponse: true,
		});
		await server.connect(transport);
		try {
			return await transport.handleRequest(request);
		} finally {
			void server.close();
		}
	};
	const buildServer = (left?: AbortSignal) =>
		register(
			new Server(
				{ name: options.name, version: options.version },
				{ capabilities: { tools: {} } },
			),
			left,
		);

	return {
		register: (server) => register(server),
		fetch,
		server: () => buildServer(),
	};
}

/**
 * Serves the tools of `mcp` and `extra`, `call` running each: what
 * `codeModeTool` uses to add `execute_code` beside the operation tools.
 * `undefined` for a value `mcpTools` did not build.
 */
export function serveWith(
	mcp: McpTools,
	extra: readonly ServedTool[],
	call: McpTools["call"],
): Pick<McpTools, "register" | "server" | "fetch"> | undefined {
	const context = served.get(mcp);
	return context && serveOf(context, [...mcp.tools, ...extra], call);
}

const served = new WeakMap<McpTools, ServeContext>();

/**
 * Whether what an authenticator threw is a failure (the 500 `InternalError`
 * problem) rather than a refusal of the caller (401): anything not named
 * `Unauthenticated`, whatever it is. The HTTP gate and `callerOf` share it.
 */
function authenticatorFailed(error: unknown): boolean {
	try {
		return (error as { name?: unknown } | null)?.name !== "Unauthenticated";
	} catch {
		return true;
	}
}

const isPrincipal = (value: unknown): value is Principal =>
	isObject(value) &&
	typeof value.subject === "string" &&
	Array.isArray(value.scopes);

/**
 * Who calls a tool of `mcp` that is not an operation (`execute_code`), asked
 * as an operation with an `access` asks: `extra.principal`, else the
 * authenticator of the sink over `extra.values`. No principal is the 401
 * problem such an operation answers; an authenticator that fails otherwise,
 * whatever it throws, is the 500 `InternalError` problem of the HTTP gate. `undefined` for a value `mcpTools` did not build.
 */
export async function callerOf(
	mcp: McpTools,
	name: string,
	extra: McpCallExtra | undefined,
): Promise<
	| { readonly principal: Principal }
	| { readonly problem: Record<string, unknown> }
	| undefined
> {
	const context = served.get(mcp);
	if (!context) return undefined;
	const { options, operations, authenticator } = context;
	const include = options.include;
	let principal: unknown = null;
	try {
		if (extra?.principal !== undefined) {
			principal = extra.principal;
		} else if (authenticator) {
			const probe = probeOf(operations, include);
			const values = extra?.values ?? {};
			principal = probe
				? await authenticator({
						header: (header) => values[header],
						cookie: () => undefined,
						operation: probe,
						native: extra,
					})
				: null;
		}
	} catch (error) {
		if (authenticatorFailed(error)) {
			// What the HTTP gate answers for the same failure.
			return {
				problem: {
					type: "about:blank",
					title: "InternalError",
					status: 500,
					detail: "Internal error.",
				},
			};
		}
		principal = null;
	}
	if (isPrincipal(principal)) return { principal };
	return {
		problem: {
			...problemOf(new Unauthenticated({ source: name }), {
				status: 401,
				statuses: {},
			}),
		},
	};
}

/**
 * MCP tools for the operations, one per operation, named
 * `{prefix}{command}_{operation}` in snake case (`users_register`).
 *
 * - `inputSchema` is the JSON Schema of the operation input (inline).
 * - A call runs `operation.invoke(args, { context, principal })`. The context
 *   comes from `extra.values` through the `context` option.
 * - An operation with an `access` asks who calls: `extra.principal`, else
 *   the `authenticator` hook, else the token of `auth`. The caller is checked
 *   before the tool runs (a 401 or 403 problem), and with neither such a tool
 *   always answers 401. Its description says what it requires.
 * - Success is one text content with the response as JSON (`outputValueOf`:
 *   sensitive values masked), and the same value as `structuredContent`,
 *   valid against the tool `outputSchema` (a list as `{ items }`). An error is `isError: true` with the
 *   `problemOf` JSON as text, whose `status` is the one of `statusOf`
 *   (the output `statuses` first); invalid input is a 400 with `issues`.
 * - The result has `tools`, `call(name, args, extra)`, `register(server)`
 *   (handlers on a low-level SDK `Server`) and `server()` (a ready one).
 */
export const mcpTools = sinkOf<McpTools, McpToolsOptions, McpToolsHooks>({
	name: "mcpTools",
	validate,
	build: (operations, options, { output }, hooks) => {
		let authenticator = hooks?.authenticator;
		if (!authenticator && options.auth) {
			const { header, cookie, tenants, ...jwt } = options.auth.jwt;
			authenticator = jwtOf(jwt).authenticator({
				...(header === undefined ? {} : { header }),
				...(cookie === undefined ? {} : { cookie }),
				...(tenants === undefined ? {} : { tenants }),
			});
		}
		const requiredScopes = options.requiredScopes ?? [];
		if (requiredScopes.length > 0 && !authenticator) {
			throw new InvalidOutputStage({
				source: "mcpTools",
				details: {
					reason:
						"mcpTools.requiredScopes needs an authenticator: give `auth` or the `authenticator` hook.",
				},
			});
		}
		const mapping = options.context ?? {};
		const include = options.include;
		const operationTools = operationToolsOf(operations, {
			statuses: output.statuses,
			prefix: options.prefix,
			include,
			source: "mcpTools",
		});
		const tools = operationTools.tools;
		const byId = new Map(
			operations.map((operation) => [operation.id, operation]),
		);
		const byName = new Map(
			tools.map((tool) => [tool.name, byId.get(tool.operation)]),
		);

		const call: McpTools["call"] = async (name, args, extra) => {
			// An unknown name has no operation: the tools answer it with a 404.
			const operation = byName.get(name);
			let given: unknown;
			if (operation?.context) {
				const raw: Record<string, string | undefined> = {};
				for (const key of Object.keys(operation.context.properties)) {
					const source = mapping[key];
					raw[key] = source === undefined ? undefined : extra?.values?.[source];
				}
				given = coerceTextValues(operation.context, raw);
			}
			let principal: Principal | null | undefined;
			if (operation?.access && operation.access.public !== true) {
				const values = extra?.values ?? {};
				try {
					principal =
						extra?.principal !== undefined
							? extra.principal
							: authenticator
								? await authenticator({
										header: (name) => values[name],
										cookie: () => undefined,
										operation,
										native: extra,
									})
								: null;
				} catch (error) {
					const status = statusOf(error, operation, output.statuses);
					return text(
						problemOf(error, {
							status,
							statuses: output.statuses,
							operation,
						}),
						true,
					);
				}
			}
			const result = await operationTools.call(name, args, {
				principal,
				context: given,
				...(extra?.signal === undefined ? {} : { signal: extra.signal }),
			});
			if ("problem" in result) return text(result.problem, true);
			const structuredContent = structuredOf(result.value);
			return structuredContent === undefined
				? text(result.value)
				: { ...text(result.value), structuredContent };
		};

		const context: ServeContext = {
			options,
			operations,
			authenticator,
			requiredScopes,
		};
		const result: McpTools = { tools, call, ...serveOf(context, tools, call) };
		served.set(result, context);
		return result;
	},
});

/** The runtime catalog of this module: the stage name `mcpTools` resolves to the sink. */
export const McpStages = stageCatalogOf(mcpTools);

/** The catalog entries codegen reads (`--stages @afora/mcp`). */
export const stages = [
	{
		name: "mcpTools",
		module: "@afora/mcp",
		export: "mcpTools",
		kind: "sink",
	},
] as const;
