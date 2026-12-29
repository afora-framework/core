import type { DescribedJwtOptions } from "../../auth/types/jwt.interface";
import type { Principal } from "../../use-case/types/access.interface";
import type {
	OpenAPIMethod,
	OpenAPISinkOptions,
	RouteOptions,
} from "../openapi-sink";
import type { WebhookOptions } from "../webhook";
import type { OperationDescriptor, SinkStage } from "./output.interface";
import type { SiteDocument } from "./site.interface";

/**
 * The options every sink that serves HTTP takes. JSON, so the stage can live
 * in an `afora.json`. The routing options (`basePath`, `route`, `responses`,
 * `requestId`, `security`) are those of the `openapi` sink, so the served
 * routes and the document agree.
 */
export interface HttpOptions extends RouteOptions {
	/** Serves the OpenAPI document of the same operations at `path`. */
	readonly docs?: {
		readonly path: string;
		readonly info: OpenAPISinkOptions["info"];
		readonly servers?: OpenAPISinkOptions["servers"];
	};
	/**
	 * Serves the contracts of the same operations at `path`
	 * (`/.afora/contracts` by default): an `afora.json` document with each
	 * use case, its route, input, response and errors, and the records,
	 * entities and exceptions they name, from which `afora-codegen client`
	 * writes a typed client (see `contractsDocumentOf`). Off by default.
	 *
	 * `access: "public"` (the default) lists only the operations with no
	 * `access` or `{ public: true }`; `"all"` lists the others too, with
	 * their route, input, response and errors (shapes, never data), and never
	 * their `access` rules. `include` lists only the operations it names, by
	 * operation id (`"Users.register"`) or use case name.
	 *
	 * The route checks no access and runs no authenticator: whoever reaches
	 * the server reads the document.
	 */
	readonly contracts?: {
		readonly path?: string;
		readonly access?: "public" | "all";
		readonly include?: readonly string[];
	};
	/**
	 * How an operation whose response has a localized field (`localizedOf`)
	 * picks a language. `?lang=` asks for one always; `negotiate` reads
	 * `Accept-Language` too, which browsers always send, and answers with
	 * `Vary: Accept-Language`. Experimental.
	 */
	readonly languages?: {
		/** @default false */
		readonly negotiate?: boolean;
	};
	/**
	 * Adds the `trace` to problems and the real `detail` to 5xx ones.
	 *
	 * @default false
	 */
	readonly debug?: boolean;
	/**
	 * The most parts a `multipart/form-data` body may have (files and text
	 * together); more is a 413 problem. Only routes whose input holds a file
	 * read such a body.
	 *
	 * @default 1000
	 */
	readonly maxParts?: number;
	/**
	 * The context of an operation, by context key: from request headers
	 * (`{ headers: { locale: "accept-language" } }`) and from values a
	 * middleware of the server set for the request
	 * (`{ variables: { caller: "caller" } }`).
	 */
	readonly context?: {
		readonly headers?: { readonly [contextKey: string]: string };
		readonly variables?: { readonly [contextKey: string]: string };
	};
	/**
	 * Who calls, from a JSON Web Token (see `jwtOf`; the secret is named by
	 * its environment variable, `{ env: "JWT_SECRET" }`): read from the
	 * `authorization` header (`Bearer <token>`; another header with `header`)
	 * and, with `cookie`, from that cookie when the header is absent. The
	 * document gets a matching security scheme unless `security` declares
	 * its own. An `authenticator` given in the hooks of the sink replaces it.
	 *
	 * `check` reads, on each request with a token, the entity the token was
	 * issued for from the repository it names (registered under that name in
	 * the application that serves the output, or given in the hooks of the
	 * sink as `repositories`), and answers 401 when the entity is gone or
	 * its `versionFrom` key (the `token.versionFrom` of `login`) is no longer
	 * the version the token carries: an access token stops working on the
	 * next request after a logout everywhere, a password change or a revoked
	 * role, not when it expires. It costs one read per request. Experimental.
	 *
	 * `apiKey` takes the keys `apiKeyCreate` makes, alone or beside `jwt`. A
	 * credential with the form of a key is read as one, and any other as a
	 * token. It names a repository as `check` does, with `findById` and
	 * without a `scope`. The caller is `apiKey:<Entity>:<id>`; a key that is unknown,
	 * revoked or expired is a 401. It costs one read per request.
	 * Experimental.
	 *
	 * `team` reads what the caller may do in a tenant from the members of a
	 * team (`teamOf`): `repository` names the one it takes as `members`. For an
	 * operation with `access.tenant`, the caller holds the scopes of their role
	 * in the tenant of the call, as it is stored now, and none in a tenant they
	 * are not in; `jwt.tenants` does not go with it. An API key keeps its own.
	 * A deleted
	 * team gives none. It costs two reads of one row, sent together, per call of
	 * such an operation. Experimental.
	 *
	 * `verified` reads whether the caller proved to have their email, for the
	 * operations whose `access` has `verified`: `repository` names one with
	 * `findById` of the entity the tokens are for, which has the `verifiable`
	 * plugin. Without it, or an `authenticator` in the hooks, such an operation
	 * is refused when the sink is made. An API key is never verified. It costs
	 * one read per call of such an operation. Experimental.
	 */
	readonly auth?: {
		readonly jwt?: DescribedJwtOptions & {
			readonly header?: string;
			readonly cookie?: string;
			/** The claim that holds the scopes of the caller in each tenant (`Principal.tenants`). */
			readonly tenants?: string;
		};
		readonly check?: {
			/** The name of the repository of the entity, as the application registers it. */
			readonly repository: string;
			/** The key of the entity that holds its token version: the `token.versionFrom` of `login`. */
			readonly versionFrom: string;
		};
		readonly apiKey?: {
			/** The name of the repository of the keys, as the application registers it. */
			readonly repository: string;
			/**
			 * The header that brings a key.
			 *
			 * @default "authorization" (as `Bearer <key>`)
			 */
			readonly header?: string;
			/**
			 * The key of the entity that holds the tenant of an API key, whose
			 * scopes then count in that tenant only. Required when a scoped
			 * repository makes the keys.
			 */
			readonly tenant?: string;
		};
		readonly team?: {
			/** The name of the repository of the members, as the application registers it. */
			readonly repository: string;
		};
		readonly verified?: {
			/** The name of the repository of the accounts, as the application registers it. */
			readonly repository: string;
		};
	};
	/**
	 * Operations that receive webhooks, by operation id: the signature of each
	 * request is verified over the raw body (`request.bytes()`) before
	 * anything is parsed, and a request that fails is a 401
	 * `InvalidWebhookSignature` problem (a 500 `WebhookSecretMissing` when no
	 * secret is set). Every input key comes from the signed body: a webhook
	 * route that reads one from the path, the query, a header or a cookie, or
	 * that has no body, throws `InvalidOutputStage` at build, and so does one
	 * on a sink whose requests have no `bytes`. See {@link WebhookOptions}.
	 */
	readonly webhooks?: { readonly [operationId: string]: WebhookOptions };
	/**
	 * The sitemap of the site, served with the routes: the stage `sitemap({ … })`
	 * of `@afora/core/experimental`. Experimental.
	 */
	readonly sitemap?: SinkStage<SiteDocument>;
	/**
	 * A feed, or several, served with the routes: stages `feed({ … })` of
	 * `@afora/core/experimental`. Experimental.
	 */
	readonly feed?: SinkStage<SiteDocument> | readonly SinkStage<SiteDocument>[];
}

/**
 * What the route table reads of a `FormData`: its parts, in order, each a
 * name and a value (text or a `File`). A `FormData` of any runtime is one.
 */
export interface FormParts {
	entries(): Iterable<readonly [string, unknown]>;
}

/** A request, as the server of a sink gives it to the route table. */
export interface HttpRequest {
	/** The value of the `{name}` segment of the path, decoded. */
	param(name: string): string | undefined;
	/** The query string, the first value of each name. */
	query(): Readonly<Record<string, string | undefined>>;
	/** Every value of `name` in the query string, in order: a stream reads a repeated name. */
	queryAll?(name: string): readonly string[];
	/** The method the request was sent with, for a stream, which a `HEAD` does not start. */
	readonly method?: string;
	/** The value of a header, by its name in lower case. */
	header(name: string): string | undefined;
	/** The body, as text. Called at most once, and only by routes with a body. */
	text(): string | Promise<string>;
	/**
	 * The `multipart/form-data` body, as `FormData`. Called at most once, in
	 * place of `text`, by a route whose input holds a file when the request
	 * says it sends one; a server without it answers such a request with 415.
	 */
	form?(): Promise<FormParts>;
	/**
	 * The body, byte for byte as it was received. Called at most once, in
	 * place of `text`, by a route of the `webhooks` option, whose signature
	 * covers those bytes: a sink whose requests lack it cannot serve one
	 * (`InvalidOutputStage` at build), since a body re-encoded from parsed
	 * text would not be the bytes that were signed.
	 */
	bytes?(): Uint8Array | Promise<Uint8Array>;
	/** A value a middleware of the server set for this request, by name. */
	variable?(name: string): unknown;
	/**
	 * Whether the sink sends the `stream` of a result of an ordinary route, as
	 * it comes, and cancels it when the client goes away: an operation with
	 * `parts` then answers a request that accepts `text/event-stream` with
	 * one. Without it, the answer is the final value. Experimental.
	 */
	readonly takesStream?: true;
	/**
	 * Aborted when the client goes away, for a stream that is not open yet: a
	 * sink without it opens the stream, and then finds nobody to read it. It
	 * aborts a call that answers in parts.
	 */
	readonly signal?: AbortSignal | undefined;
	/** The request of the server itself, for an authenticator that needs it. */
	readonly native?: unknown;
}

/** The answer to a request: what the server of a sink has to send, as is. */
export interface HttpResult {
	readonly status: number;
	/** `content-type` included, when there is a body. */
	readonly headers: Readonly<Record<string, string>>;
	/** One `set-cookie` header each. */
	readonly cookies: readonly string[];
	/** The body, already serialized (sensitive values masked), or `null` for none. */
	readonly body: string | null;
	/**
	 * The body of a route of `RouteTable.streams`, or of an operation that
	 * answers in parts to a request that `takesStream`, in place of `body`:
	 * sent as it comes, and cancelled when the client goes away. Experimental.
	 */
	readonly stream?: ReadableStream<Uint8Array>;
}

/** What an authenticator reads of a request. */
export interface AuthRequest {
	/** The value of a header, by its name in lower case. */
	header(name: string): string | undefined;
	/** The value of a cookie of the request. */
	cookie(name: string): string | undefined;
	/** The operation being called. */
	readonly operation: OperationDescriptor;
	/** The request of the server itself. */
	readonly native?: unknown;
}

/**
 * Who is calling, from the credentials of a request: a `Principal`, or
 * `null` for an anonymous caller. Called for each request to an operation
 * with an `access` other than `public`. It may throw `Unauthenticated` to
 * refuse credentials it does not accept.
 */
export type Authenticator = (
	request: AuthRequest,
) => Principal | null | Promise<Principal | null>;

/** One operation, ready to serve: the server routes `method` and `path` to `handle`. */
export interface CompiledRoute {
	readonly operation: OperationDescriptor;
	readonly method: OpenAPIMethod;
	/** `basePath` included, parameters as `{name}`. */
	readonly path: string;
	/** The names of the `{name}` segments of `path`, in order. */
	readonly parameters: readonly string[];
	/** Never rejects: an error is a problem result. */
	handle(request: HttpRequest): Promise<HttpResult>;
}

/** The routes of an output, compiled once (see `compileRoutes`). */
export interface RouteTable {
	readonly routes: readonly CompiledRoute[];
	/** The route that serves the OpenAPI document, with `docs`. */
	readonly docs?: {
		readonly path: string;
		handle(request?: Pick<HttpRequest, "header">): HttpResult;
	};
	/** The route that serves the contracts of the operations, with `contracts`. */
	readonly contracts?: {
		readonly path: string;
		handle(request?: Pick<HttpRequest, "header">): HttpResult;
	};
	/**
	 * The route of the values of the visible flags for who asks, a `GET` of
	 * `<contracts path>/flags`, when `contracts` is set and the application
	 * declares a visible flag. Experimental.
	 */
	readonly flags?: {
		readonly path: string;
		/** Never rejects: an error is a problem result. */
		handle(request: HttpRequest): Promise<HttpResult>;
	};
	/**
	 * The streams of the stages of the output, each a `GET` of `path`, for a
	 * sink that gives `streams` to `compileRoutes`. Experimental.
	 */
	readonly streams?: readonly {
		readonly path: string;
		/** Never rejects: an error is a problem result. */
		handle(request: HttpRequest): Promise<HttpResult>;
	}[];
	/**
	 * The documents of `sitemap` and `feed`, one entry for each path, routed
	 * as a `get`. Absent without them. Experimental.
	 */
	readonly documents?: readonly {
		readonly path: string;
		handle(request: HttpRequest): Promise<HttpResult>;
	}[];
	/** The 404 problem for a request no route serves. */
	notFound(request?: Pick<HttpRequest, "header">): HttpResult;
	/**
	 * The problem for an error raised outside `handle`: its status is the one
	 * the output `statuses` give its name, else `status`, else `statusOf`.
	 */
	failure(
		error: unknown,
		options?: {
			readonly operation?: OperationDescriptor;
			readonly status?: number;
			readonly request?: Pick<HttpRequest, "header">;
		},
	): HttpResult;
}

/** What `compileRoutes` takes besides the operations and the options. */
export interface CompileRoutesSettings {
	/** The name of the sink, for the messages of `InvalidOutputStage`. */
	readonly source: string;
	readonly authenticator?: Authenticator;
	/**
	 * Repositories by name, for `auth.check` to read; they come before the
	 * repositories of the application that serves the output.
	 */
	readonly repositories?: Readonly<Record<string, unknown>>;
	/** Changes the OpenAPI document before it is served (a sink with routes of its own kind). */
	readonly document?: (document: unknown) => unknown;
	/**
	 * Whether the requests of the sink have `bytes`. A route of the
	 * `webhooks` option needs the raw body: without it, one throws
	 * `InvalidOutputStage` at build.
	 */
	readonly bytes?: boolean;
	/**
	 * Whether the sink serves `RouteTable.streams` and sends the `stream` of a
	 * result. Without it, an output with a stage that adds one is refused when
	 * it is built. Experimental.
	 */
	readonly streams?: boolean;
	/**
	 * The bindings of a request, where the secrets of the `webhooks` option
	 * are looked up first (the `env` of a Workers request); then
	 * `process.env`, when the runtime has one.
	 */
	readonly bindings?: (
		request: HttpRequest,
	) => Readonly<Record<string, unknown>> | undefined;
}
