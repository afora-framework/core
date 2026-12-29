import { apiKeyOriginOf } from "../auth/api-key";
import { expiryOf } from "../auth/expiry";
import {
	isTenantsClaim,
	jwtOf,
	jwtOptionsIssue,
	VERSION_CLAIM,
} from "../auth/jwt";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import { stripUndeclared } from "../parse/strip";
import { inspectRepository } from "../repository/state";
import {
	endSpan,
	failSpan,
	type ITraceSpan,
	refuseSpan,
	runInSpan,
	startSpan,
} from "../tracing/tracing";
import { isPrincipal, isTenantValue } from "../use-case/access";
import { IDEMPOTENCY_HEADER } from "../use-case/idempotent";
import { respondedWith, responseJsonOf } from "../use-case/response";
import { HEADER_NAME } from "../use-case/route";
import { CallerSpanKey, TenantScopesKey } from "../use-case/scope";
import { takeStatus } from "../use-case/status";
import type { Principal } from "../use-case/types/access.interface";
import type { RouteCookie } from "../use-case/types/route.interface";
import { guardedInvoke } from "./access";
import {
	apiKeyAuthenticatorOf,
	apiKeyOptionIssue,
	namedRepository,
	schemesOfAuth,
	withAlternatives,
} from "./api-key-auth";
import { coerceTextValues } from "./coerce";
import { contractsDocumentFrom, DEFAULT_CONTRACTS_PATH } from "./contracts";
import { etagKeyOf, etagOf, ifMatchOf } from "./etag";
import {
	InvalidOutputStage,
	InvalidWebhookSignature,
	Unauthenticated,
	UndeclaredStatus,
	WebhookSecretMissing,
} from "./exceptions";
import { flagTenantOf, flagValuesFor, visibleFlagsOf } from "./flag-client";
import {
	contentMismatchOf,
	DEFAULT_MAX_PARTS,
	fileKeysOf,
	formInputOf,
	isJson,
	isMultipart,
	TooManyParts,
} from "./form";
import { inLanguagesOf, languagesOptionIssue } from "./language";
import {
	type OpenAPISinkOptions,
	type OperationRoute,
	openapi,
	openapiDocumentOf,
	operationRoutes,
	ROUTE_OPTION_KEYS,
	type RouteOptions,
	requestIdHeaderOf,
	routeOptionsIssue,
} from "./openapi-sink";
import { tracerOfOperation, uncountedCallOf } from "./output";
import { outputValueOf, PROBLEM_MEDIA_TYPE, problemOf } from "./problem";
import { stageDescriptionOf } from "./stage";
import { statusOf } from "./status";
import {
	acceptsEventStream,
	compileStreams,
	EVENT_STREAM_HEADERS,
	type KnownCaller,
	partsStreamOf,
	variesOnAccept,
	withStreams,
} from "./streams";
import { teamAuthOf, teamOptionIssue } from "./team-auth";
import type {
	Authenticator,
	CompiledRoute,
	CompileRoutesSettings,
	FormParts,
	HttpOptions,
	HttpRequest,
	HttpResult,
	RouteTable,
} from "./types/http.interface";
import type {
	OperationCallOptions,
	OperationDescriptor,
	SinkStage,
	Stage,
	StageContext,
} from "./types/output.interface";
import type { SiteDocument } from "./types/site.interface";
import {
	asksVerifiedEmail,
	verifiedAuthOf,
	verifiedOptionIssue,
} from "./verified-auth";
import {
	secretsOf,
	verifyWebhook,
	type WebhookOptions,
	webhookRouteIssue,
	webhooksIssue,
	withWebhooks,
} from "./webhook";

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

/** `serve` with `Cache-Control: no-store` on every answer. */
const notStored =
	<Args extends unknown[]>(serve: (...args: Args) => Promise<HttpResult>) =>
	async (...args: Args): Promise<HttpResult> => {
		const result = await serve(...args);
		return {
			...result,
			headers: { ...result.headers, "cache-control": "no-store" },
		};
	};

/** The option names of {@link HttpOptions}, for sinks that list their options. */
export const HTTP_OPTION_KEYS = [
	...ROUTE_OPTION_KEYS,
	"docs",
	"contracts",
	"debug",
	"maxParts",
	"context",
	"auth",
	"webhooks",
	"languages",
	"sitemap",
	"feed",
] as const;

/** The options of `auth` that say who calls, at least one of which is there. */
const AUTHENTICATES = ["jwt", "apiKey"];
/** Every option of `auth`: the others apply to who was authenticated. */
const AUTH_KEYS = [...AUTHENTICATES, "check", "team", "verified"];

/**
 * Why the {@link HttpOptions} are not valid, naming them `where.<option>`;
 * `undefined` when they are. Other keys of `options` are not looked at.
 */
export function httpOptionsIssue(
	options: HttpOptions,
	where: string,
): string | undefined {
	const given = options as unknown as Obj;
	const routing = routeOptionsIssue(options, where);
	if (routing) return routing;
	if (given.debug !== undefined && typeof given.debug !== "boolean") {
		return `Expected ${where}.debug to be a boolean.`;
	}
	if (
		given.maxParts !== undefined &&
		(typeof given.maxParts !== "number" ||
			!Number.isInteger(given.maxParts) ||
			given.maxParts < 1)
	) {
		return `Expected ${where}.maxParts to be a whole number, 1 or more.`;
	}
	const { docs, contracts, context, auth, webhooks, languages } = given;
	const documents = documentsIssue(options, where);
	if (documents) return documents;
	if (languages !== undefined) {
		const bad = languagesOptionIssue(languages, where);
		if (bad) return bad;
	}
	if (webhooks !== undefined) {
		const bad = webhooksIssue(webhooks, `${where}.webhooks`);
		if (bad) return bad;
	}
	if (contracts !== undefined) {
		if (!isObject(contracts)) {
			return `Expected ${where}.contracts to be an object: { path?, access?, include? }.`;
		}
		const contractsBad = onlyKeys(
			contracts,
			["path", "access", "include"],
			`${where}.contracts`,
		);
		if (contractsBad) return contractsBad;
		if (contracts.path !== undefined && !isServedPath(contracts.path)) {
			return `Expected ${where}.contracts.path to be a path such as "/.afora/contracts".`;
		}
		if (
			contracts.access !== undefined &&
			contracts.access !== "public" &&
			contracts.access !== "all"
		) {
			return `Expected ${where}.contracts.access to be "public" or "all".`;
		}
		const { include } = contracts;
		if (
			include !== undefined &&
			(!Array.isArray(include) ||
				include.some((name) => typeof name !== "string" || name === ""))
		) {
			return `Expected ${where}.contracts.include to be a list of operation ids or use case names.`;
		}
	}
	if (auth !== undefined) {
		if (
			!isObject(auth) ||
			// The hooks may say who calls for these two: known with the routes.
			[...AUTHENTICATES, "team", "verified"].every(
				(key) => auth[key] === undefined,
			) ||
			Object.keys(auth).some((key) => !AUTH_KEYS.includes(key))
		) {
			return `Expected ${where}.auth to be { jwt: { secret, ... }, check?: { repository, versionFrom }, apiKey?: { repository, header?, tenant? }, team?: { repository }, verified?: { repository } }, with jwt, apiKey or both.`;
		}
		if (auth.team !== undefined) {
			const bad = teamOptionIssue(auth, `${where}.auth`);
			if (bad) return bad;
		}
		if (auth.verified !== undefined) {
			const bad = verifiedOptionIssue(auth.verified, `${where}.auth`);
			if (bad) return bad;
		}
		if (auth.apiKey !== undefined) {
			const bad = apiKeyOptionIssue(auth.apiKey, `${where}.auth.apiKey`);
			if (bad) return bad;
		}
		if (auth.check !== undefined && auth.jwt === undefined) {
			return `${where}.auth.check checks the tokens of ${where}.auth.jwt, which is not there.`;
		}
		if (auth.check !== undefined) {
			const { check } = auth;
			const named = (value: unknown) =>
				typeof value === "string" && value.trim() !== "";
			if (
				!isObject(check) ||
				Object.keys(check).some(
					(key) => key !== "repository" && key !== "versionFrom",
				) ||
				!named(check.repository) ||
				!named(check.versionFrom)
			) {
				return `Expected ${where}.auth.check to be { repository, versionFrom }: the name of the repository of the entity the tokens are for, and the key of its token version.`;
			}
		}
		const bad =
			auth.jwt === undefined
				? undefined
				: jwtOptionsIssue(
						auth.jwt,
						`${where}.auth.jwt`,
						["header", "cookie", "tenants"],
						true,
					);
		if (bad) return bad;
		const { header, cookie, tenants } = (auth.jwt ?? {}) as Obj;
		if (tenants !== undefined && !isTenantsClaim(tenants)) {
			return `Expected ${where}.auth.jwt.tenants to be the name of a claim that is not registered.`;
		}
		for (const [key, value] of [
			["header", header],
			["cookie", cookie],
		] as const) {
			if (
				value !== undefined &&
				(typeof value !== "string" || !HEADER_NAME.test(value))
			) {
				return `Expected ${where}.auth.jwt.${key} to be the name of a ${key}.`;
			}
		}
	}
	if (docs !== undefined) {
		if (!isObject(docs)) return `Expected ${where}.docs to be an object.`;
		const docsBad = onlyKeys(
			docs,
			["path", "info", "servers"],
			`${where}.docs`,
		);
		if (docsBad) return docsBad;
		if (!isServedPath(docs.path)) {
			return `Expected ${where}.docs.path to be a path such as "/openapi.json".`;
		}
		// info and servers are checked by the openapi sink, with its messages.
		try {
			openapi({
				info: docs.info,
				...(docs.servers ? { servers: docs.servers } : {}),
			} as OpenAPISinkOptions);
		} catch (error) {
			const reason = (error as { details?: { reason?: string } }).details
				?.reason;
			return (reason ?? `Expected ${where}.docs to be valid.`).replaceAll(
				"openapi.",
				`${where}.docs.`,
			);
		}
	}
	if (context !== undefined) {
		if (!isObject(context)) return `Expected ${where}.context to be an object.`;
		const contextBad = onlyKeys(
			context,
			["headers", "variables"],
			`${where}.context`,
		);
		if (contextBad) return contextBad;
		const { headers, variables } = context;
		if (headers !== undefined) {
			if (!isObject(headers)) {
				return `Expected ${where}.context.headers to be an object.`;
			}
			for (const [key, name] of Object.entries(headers)) {
				if (typeof name !== "string" || !HEADER_NAME.test(name)) {
					return `Expected ${where}.context.headers["${key}"] to be a header name.`;
				}
			}
		}
		if (variables !== undefined) {
			if (!isObject(variables)) {
				return `Expected ${where}.context.variables to be an object.`;
			}
			for (const [key, name] of Object.entries(variables)) {
				if (typeof name !== "string" || name === "") {
					return `Expected ${where}.context.variables["${key}"] to be the name of a variable.`;
				}
				if (isObject(headers) && Object.hasOwn(headers, key)) {
					return `${where}.context maps "${key}" both from a header and from a variable; keep one.`;
				}
			}
		}
	}
	return undefined;
}

/** Whether `value` is the stage `name`, as its factory makes it. */
function isDocumentStage(value: unknown, name: string): boolean {
	const description = stageDescriptionOf(value as Stage);
	return description.kind === "sink" && description.name === name;
}

/** Why `sitemap` and `feed` are not the stages they take. */
function documentsIssue(
	{ sitemap, feed }: HttpOptions,
	where: string,
): string | undefined {
	if (sitemap !== undefined && !isDocumentStage(sitemap, "sitemap")) {
		return `Expected ${where}.sitemap to be sitemap({ … }), the stage of @afora/core/experimental.`;
	}
	return feed === undefined ||
		[feed].flat().every((one) => isDocumentStage(one, "feed"))
		? undefined
		: `Expected ${where}.feed to be feed({ … }) of @afora/core/experimental, or a list of them.`;
}

/** Whether `path` can be the path of a document a sink serves: no parameter, query or pattern. */
function isServedPath(path: unknown): path is string {
	return (
		typeof path === "string" && path.startsWith("/") && !/[{}?#\s:*]/.test(path)
	);
}

/** `path` without the `/` it may end with, as routers match it. */
const trimmed = (path: string): string =>
	path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

/**
 * Whether the route `pattern` (`/notes/{id}`, a `{name}` being one segment)
 * matches the served `path`, so that one of them would hide the other.
 */
function patternMatches(pattern: string, path: string): boolean {
	const want = trimmed(pattern).split("/");
	const have = trimmed(path).split("/");
	return (
		want.length === have.length &&
		want.every((segment, index) =>
			/^\{[^/{}]+\}$/.test(segment)
				? (have[index] as string).length > 0
				: segment === have[index],
		)
	);
}

/**
 * `routes` in their order, but for one another would hide, which goes before
 * it: `/posts/search` before `/posts/{id}`, as a server that takes the first
 * route that matches would never get to it.
 */
function reachable(routes: readonly CompiledRoute[]): CompiledRoute[] {
	const ordered: CompiledRoute[] = [];
	for (const route of routes) {
		const hiding = ordered.findIndex(
			({ method, path }) =>
				method === route.method &&
				patternMatches(path, route.path) &&
				!patternMatches(route.path, path),
		);
		ordered.splice(hiding === -1 ? ordered.length : hiding, 0, route);
	}
	return ordered;
}

/** A request id worth propagating: visible ASCII, at most 200 characters. */
const REQUEST_ID = /^[\x21-\x7e]{1,200}$/;
const JSON_TYPE = "application/json";
const NO_COOKIES: readonly string[] = Object.freeze([]);
/** The 415 of a body that is not JSON. */
const unsupportedBody = Object.freeze({
	type: "urn:afora:exception:UnsupportedMediaType",
	title: "UnsupportedMediaType",
	status: 415,
	detail: "The request body is read as application/json only.",
});

/** The cookies of a `cookie` header, by name; the first of each name wins. */
function cookiesOf(header: string | undefined): Map<string, string> {
	const cookies = new Map<string, string>();
	if (!header) return cookies;
	for (const pair of header.split(";")) {
		const at = pair.indexOf("=");
		if (at < 0) continue;
		const name = pair.slice(0, at).trim();
		if (name === "" || cookies.has(name)) continue;
		let value = pair.slice(at + 1).trim();
		if (value.length > 1 && value.startsWith('"') && value.endsWith('"')) {
			value = value.slice(1, -1);
		}
		if (value.includes("%")) {
			try {
				value = decodeURIComponent(value);
			} catch {
				// Not percent-encoded after all: the text as sent.
			}
		}
		cookies.set(name, value);
	}
	return cookies;
}

/** Writes the `set-cookie` header of `cookie` for a value; an empty one removes the cookie. */
function cookieWriterOf(cookie: RouteCookie): (value: string) => string {
	const sameSite = cookie.sameSite ?? "lax";
	const attributes = [
		`Path=${cookie.path ?? "/"}`,
		...(cookie.domain === undefined ? [] : [`Domain=${cookie.domain}`]),
		...(cookie.httpOnly === false ? [] : ["HttpOnly"]),
		...(cookie.secure === false ? [] : ["Secure"]),
		`SameSite=${sameSite.charAt(0).toUpperCase()}${sameSite.slice(1)}`,
	].join("; ");
	const lasting =
		cookie.maxAge === undefined ? "" : `; Max-Age=${cookie.maxAge}`;
	return (value) =>
		value === ""
			? `${cookie.name}=; ${attributes}; Max-Age=0`
			: `${cookie.name}=${encodeURIComponent(value)}; ${attributes}${lasting}`;
}

/**
 * The check of `auth.check`, run for each request whose token verified;
 * `undefined` without it. It reads the entity the token was issued for
 * from the repository `auth.check.repository` names (in
 * `settings.repositories`, else among the repositories of the application
 * that serves the output) and rejects with `Unauthenticated` when the token
 * carries no version, the entity is gone, its `versionFrom` key is not the
 * version the token carries, or the read fails: the cause is never told.
 * Throws `InvalidOutputStage` when the repository is not found.
 */
function tokenCheckOf(
	options: HttpOptions,
	context: StageContext,
	settings: CompileRoutesSettings,
): ((principal: Principal) => Promise<void>) | undefined {
	const check = options.auth?.check;
	if (check === undefined) return undefined;
	const { repository: name, versionFrom } = check;
	const repository = namedRepository(name, context, settings) as
		| { readonly findById?: (id: unknown) => Promise<unknown> }
		| undefined;
	if (typeof repository?.findById !== "function") {
		throw new InvalidOutputStage({
			source: settings.source,
			details: {
				reason: `${settings.source}.auth.check.repository "${name}" names no repository with findById: register it under that name in the application that serves the output, or give it in the repositories of the hooks of the sink.`,
			},
		});
	}
	// The subject of a token is text; the id it names may be a number.
	const entity = inspectRepository(repository)?.entity;
	const refused = () => new Unauthenticated({ source: settings.source });
	return async (principal) => {
		const claimed = principal.claims?.[VERSION_CLAIM];
		if (typeof claimed !== "number" || !Number.isInteger(claimed)) {
			throw refused();
		}
		let found: unknown;
		try {
			const id =
				entity === undefined
					? principal.subject
					: coerceTextValues(entity.blueprint, { id: principal.subject }).id;
			found = await repository.findById?.(id);
		} catch {
			// A failed read refuses the token, and says nothing of why.
			throw refused();
		}
		if (
			!isObject(found) ||
			(found as Readonly<Record<string, unknown>>)[versionFrom] !== claimed ||
			// Whatever the repository says of its deletion.
			((found as Readonly<Record<string, unknown>>).deletedAt ?? undefined) !==
				undefined
		) {
			throw refused();
		}
	};
}

/** The span of a request, and why the request failed once it did. */
interface RequestTrace {
	readonly span: ITraceSpan;
	/** What was thrown. */
	error?: { readonly thrown: unknown };
	/** The title of the problem that answered it, when nothing was thrown. */
	refused?: string;
	/** The call of a stream of parts, which ends after its request is answered. */
	streamed?: Promise<{ readonly error: unknown } | undefined>;
}

/**
 * The routes of `operations`, compiled once, for a sink that serves HTTP on
 * any server: the sink routes each `method` and `path` to `handle` and sends
 * the result as is. Everything a request needs is decided here, so a call
 * only reads, coerces and runs:
 *
 * - The input is the JSON body of a `post`, `put` or `patch` (or of a
 *   `delete` with `body: true`) and the query of a `get` or `delete`, with
 *   the keys the route reads elsewhere over it: `{name}` segments of the path, and the query keys, headers and cookies
 *   the use case route declares, which are only read from there (a key the
 *   body or the query sends for them is dropped). Text is coerced to the
 *   numbers and booleans the input takes; the operation validates it (a 400
 *   problem with `issues`).
 * - An input that holds a file (`format: "binary"`, as `fileOf`) is read
 *   from a `multipart/form-data` body when the request sends one: files as
 *   they are, text coerced, objects as JSON text, repeated keys as a list.
 *   A server whose requests have no `form` answers it with 415. A JSON body
 *   still works for its other keys.
 * - The context comes from `context.headers` (coerced) and
 *   `context.variables` (as is); a missing one leaves the key out.
 * - An operation with an `access` other than `public` asks
 *   `settings.authenticator` who calls; without one, or without credentials,
 *   it is a 401, before the body is read.
 * - The header `Idempotency-Key` of an `idempotent` operation is the key of
 *   the call: a repeat gets the stored answer.
 * - `If-Match` of a `versioned` operation is the `version` of its input, and
 *   an answer that is one versioned entity has its version as `ETag`.
 * - Success is the route status with the response as JSON (sensitive values
 *   masked by `toJSON`), or no body for `204`, plus the `responses` headers.
 *   A use case that returns `withStatus(status, body)` sends the body with
 *   that status, when the route declares it (its status or one of its
 *   `statuses`); any other is an `UndeclaredStatus`, a masked 500.
 *   Errors are `application/problem+json`, with the status of `statusOf`
 *   (the output `statuses` first), and `Retry-After` when a limit was
 *   reached. `requestId` puts the request id on every
 *   result, `notFound` and `failure` included.
 * - An operation with `parts` answers a request that `takesStream` and whose
 *   `Accept` names `text/event-stream`, with no lower q than it gives
 *   `application/json`, with a stream: a `part` event for
 *   each part, masked as a response, then one `result` or `problem` event.
 *   What fails before the first part is answered as for any request; after
 *   it, the status is 200 and a status of `withStatus` is checked and not
 *   sent. Any other request gets the final value. Both have `Vary: Accept`.
 *   A client that leaves aborts the call. Experimental.
 * - `docs.path` serves the `openapi` document of the same operations, and
 *   `contracts.path` their contracts (`contractsDocumentOf`).
 *
 * Throws `InvalidOutputStage` (source `settings.source`) as `operationRoutes`
 * does, when `docs.path` or `contracts.path` is matched by the pattern of a
 * `get` route (`/.afora/{name}`) or by each other, and as
 * `contractsDocumentOf` does (`include`, and what would make the contracts
 * an invalid spec).
 */
export function compileRoutes(
	operations: readonly OperationDescriptor[],
	options: HttpOptions,
	context: StageContext,
	settings: CompileRoutesSettings,
): RouteTable {
	const { source } = settings;
	const { output } = context;
	// The hook of the sink, else the token the options describe.
	let authenticator = settings.authenticator;
	if (!authenticator && options.auth?.jwt) {
		const { header, cookie, tenants, ...jwt } = options.auth.jwt;
		authenticator = jwtOf(jwt).authenticator({
			...(header === undefined ? {} : { header }),
			...(cookie === undefined ? {} : { cookie }),
			...(tenants === undefined ? {} : { tenants }),
		});
	}
	if (!settings.authenticator && options.auth?.apiKey) {
		authenticator = apiKeyAuthenticatorOf(
			options.auth.apiKey,
			authenticator,
			context,
			settings,
		);
	}
	const checkToken = tokenCheckOf(options, context, settings);
	// Read only for a sink that serves them: see `StageContext.streams`.
	const added = settings.streams === true ? (context.streams ?? []) : [];
	const guarding =
		added.length === 0
			? operations
			: [...operations, ...added.map(({ operation }) => operation)];
	const teamAuth = teamAuthOf(
		operations,
		options,
		context,
		settings,
		authenticator !== undefined,
	);
	const verifiedAuth = verifiedAuthOf(guarding, options, context, settings);
	const routes = operationRoutes(operations, options, source);
	const debug = options.debug === true;
	const maxParts = options.maxParts ?? DEFAULT_MAX_PARTS;
	const contextHeaders = options.context?.headers ?? {};
	const contextVariables = options.context?.variables ?? {};
	const requestIdHeader = requestIdHeaderOf(options);
	const webhooks = options.webhooks ?? {};
	for (const id of Object.keys(webhooks)) {
		const reason =
			webhookRouteIssue(id, routes.get(id), `${source}.webhooks`) ??
			(settings.bytes === true
				? undefined
				: `${source}.webhooks["${id}"] needs the body as it was received, and the requests of ${source} have no bytes(): a body re-encoded from parsed text is not what was signed.`);
		if (reason) throw new InvalidOutputStage({ source, details: { reason } });
	}
	const wrong = documentsIssue(options, source);
	if (wrong) {
		throw new InvalidOutputStage({ source, details: { reason: wrong } });
	}
	const decoder = new TextDecoder();

	const idOf = (request: Pick<HttpRequest, "header"> | undefined): string => {
		const sent = request?.header(requestIdHeader as string);
		return sent !== undefined && REQUEST_ID.test(sent)
			? sent
			: crypto.randomUUID();
	};
	/** `headers` plus the request id, when the output has one. */
	const headersOf = (
		headers: Readonly<Record<string, string>>,
		request: Pick<HttpRequest, "header"> | undefined,
	): Readonly<Record<string, string>> =>
		requestIdHeader === undefined
			? headers
			: { ...headers, [requestIdHeader]: idOf(request) };
	const problemHeaders = Object.freeze({ "content-type": PROBLEM_MEDIA_TYPE });
	const problem = (
		body: unknown,
		status: number,
		request: Pick<HttpRequest, "header"> | undefined,
	): HttpResult => {
		const { retryAfter } = body as { readonly retryAfter?: number };
		return {
			status,
			headers: headersOf(
				retryAfter === undefined
					? problemHeaders
					: { ...problemHeaders, "retry-after": String(retryAfter) },
				request,
			),
			cookies: NO_COOKIES,
			body: JSON.stringify(body),
		};
	};
	const fail = (
		error: unknown,
		operation: OperationDescriptor | undefined,
		request: Pick<HttpRequest, "header"> | undefined,
		fallback?: number,
	): HttpResult => {
		// `statusOf` looks at the output `statuses` first; a fallback only
		// replaces what it would say for a name they do not list.
		const status =
			fallback !== undefined &&
			!(
				error instanceof Exception && Object.hasOwn(output.statuses, error.name)
			)
				? fallback
				: statusOf(error, operation, output.statuses);
		return problem(
			problemOf(error, {
				status,
				debug,
				statuses: output.statuses,
				operation,
				// A route that answers nothing does not show the entity either.
				current: !(operation && routes.get(operation.id)?.status === 204),
			}),
			status,
			request,
		);
	};
	const failure: RouteTable["failure"] = (error, given) =>
		fail(error, given?.operation, given?.request, given?.status);

	/** Who sends `request`, as every route asks it: the same for a call and for a stream. */
	const callerOf = async (
		request: HttpRequest,
		operation: OperationDescriptor,
		cookie: (name: string) => string | undefined,
	): Promise<KnownCaller> => {
		let principal = await (authenticator as Authenticator)({
			header: (name) => request.header(name),
			cookie,
			operation,
			native: request.native,
		});
		if (!principal) return { principal };
		const expiresAt = expiryOf(principal);
		// auth.check: the entity of the token, read on each request. An
		// API key was read as it is now.
		if (checkToken && !apiKeyOriginOf(principal)) {
			await checkToken(principal);
		}
		// auth.team: only the store says what a caller holds in a tenant.
		if (teamAuth) principal = teamAuth.strip(principal);
		// auth.verified: only the store says whether the email is proven.
		if (verifiedAuth && asksVerifiedEmail(operation)) {
			principal = await verifiedAuth(principal);
		}
		return { principal, expiresAt };
	};

	/** Each operation as a stream calls it: the call of its route, with an input of its own. */
	const readers = new Map<
		string,
		(request: HttpRequest, input: unknown, again: boolean) => Promise<unknown>
	>();
	const compiled: CompiledRoute[] = operations.map((operation) => {
		const route = routes.get(operation.id) as OperationRoute;
		const { method, path, parameters, status, statuses, body } = route;
		const queryKeys = body ? route.query : [];
		const headerKeys = Object.entries(route.requestHeaders);
		const cookieKeys = Object.entries(route.cookies);
		// The keys the route reads from the path, the route query, headers
		// and cookies: only ever from there, never from the body or the query.
		const placedKeys = [
			...parameters,
			...queryKeys,
			...headerKeys.map(([key]) => key),
			...cookieKeys.map(([key]) => key),
		];
		const placed = placedKeys.length > 0;
		const declared = operation.context
			? Object.keys(operation.context.properties)
			: [];
		const contextHeaderKeys = declared
			.filter((key) => Object.hasOwn(contextHeaders, key))
			.map((key) => [key, (contextHeaders[key] as string).toLowerCase()]);
		const contextVariableKeys = declared
			.filter((key) => Object.hasOwn(contextVariables, key))
			.map((key) => [key, contextVariables[key] as string]);
		const guarded =
			operation.access !== undefined && operation.access.public !== true;
		const setCookies = Object.entries(route.setCookies).map(
			([key, cookie]) => [key, cookieWriterOf(cookie)] as const,
		);
		const jsonHeaders = Object.freeze({
			"content-type": JSON_TYPE,
			...route.headers,
		});
		const successHeaders =
			status === 204 ? Object.freeze({ ...route.headers }) : jsonHeaders;

		const readsCookies = cookieKeys.length > 0;
		const authenticates = guarded && authenticator !== undefined;
		// Not one whose `invoke` a transform replaced: that one decides.
		const asksCaller = guardedInvoke.has(operation.invoke);
		// A route that reads the header into a key of its own keeps it.
		const matches =
			operation.versioned === true &&
			!headerKeys.some(([, name]) => name.toLowerCase() === "if-match");
		const etagKey = Object.keys(route.headers).some(
			(name) => name.toLowerCase() === "etag",
		)
			? undefined
			: etagKeyOf(operation.response);
		const hasContext = operation.context !== undefined;
		// An input with a file is read from a multipart body when one is sent.
		const takesFiles = body && fileKeysOf(operation.input).length > 0;
		const webhook: WebhookOptions | undefined = Object.hasOwn(
			webhooks,
			operation.id,
		)
			? webhooks[operation.id]
			: undefined;

		/** What `invoke` takes for a request of `principal`. */
		const callFor = (
			request: HttpRequest,
			principal: Principal | null | undefined,
		): OperationCallOptions | undefined => {
			let call: OperationCallOptions | undefined;
			if (hasContext) {
				const raw: Record<string, string | undefined> = {};
				for (const [key, name] of contextHeaderKeys) {
					raw[key as string] = request.header(name as string);
				}
				const values = coerceTextValues(
					operation.context as NonNullable<typeof operation.context>,
					raw,
				);
				for (const [key, name] of contextVariableKeys) {
					const value = request.variable?.(name as string);
					if (value !== undefined) values[key as string] = value;
				}
				call = guarded
					? { context: values, principal: principal ?? null }
					: { context: values };
			} else if (guarded) call = { principal: principal ?? null };
			// The native request, for the factories of services.
			if (request.native !== undefined) {
				call = { ...call, native: request.native };
			}
			if (teamAuth && guarded) {
				call = { ...call, [TenantScopesKey]: teamAuth.read } as typeof call;
			}
			return call;
		};
		if (added.length > 0) {
			readers.set(operation.id, async (request, input, again) => {
				const cookies = cookiesOf(request.header("cookie"));
				const known = authenticates
					? await callerOf(request, operation, (name) => cookies.get(name))
					: undefined;
				const call = callFor(request, known?.principal);
				const { body } = takeStatus(
					respondedWith(
						operation.response,
						await operation.invoke(input, again ? uncountedCallOf(call) : call),
					),
				);
				return JSON.parse(JSON.stringify(responseJsonOf(body)) ?? "null");
			});
		}

		// The static headers of the route, under those a stream needs.
		const streamHeaders = Object.freeze({
			...Object.fromEntries(
				Object.entries(route.headers).filter(
					([name]) => !Object.hasOwn(EVENT_STREAM_HEADERS, name.toLowerCase()),
				),
			),
			...EVENT_STREAM_HEADERS,
		});

		/** The status and the response of a call, masked by what the operation declares. */
		const answerOf = async (
			input: unknown,
			call: OperationCallOptions | undefined,
		): Promise<{ readonly sent: number; readonly response: unknown }> => {
			// The status the use case chose: the route status or one it lists.
			// Masked by the response the operation declares, whatever gave it.
			const { status: chosen, body: response } = takeStatus(
				respondedWith(operation.response, await operation.invoke(input, call)),
			);
			if (chosen === undefined) return { sent: status, response };
			if (chosen !== status && !statuses.includes(chosen)) {
				throw new UndeclaredStatus({
					source: operation.id,
					details: { status: chosen, statuses: [status, ...statuses] },
				});
			}
			return { sent: chosen, response };
		};

		const respond = async (
			request: HttpRequest,
			tracing: RequestTrace | undefined,
		): Promise<HttpResult> => {
			const failed: typeof fail = (error, ...rest) => {
				if (tracing) tracing.error = { thrown: error };
				return fail(error, ...rest);
			};
			const refused: typeof problem = (body, ...rest) => {
				if (tracing) tracing.refused = String((body as Obj).title);
				return problem(body, ...rest);
			};
			try {
				// A webhook: the signature over the bytes as sent, before
				// anything else reads the request. Its text replaces `text()`.
				let signed: string | undefined;
				if (webhook) {
					const bytes = await (
						request.bytes as NonNullable<HttpRequest["bytes"]>
					).call(request);
					const secrets = secretsOf(webhook, settings.bindings?.(request));
					if (secrets.length === 0) {
						return failed(
							new WebhookSecretMissing({
								source,
								details: { variables: [webhook.secret.env].flat() },
							}),
							undefined,
							request,
						);
					}
					const reason = await verifyWebhook(webhook, secrets, {
						header: (name) => request.header(name.toLowerCase()),
						body: bytes,
					});
					if (reason) {
						// A 401, unless the output `statuses` say otherwise.
						return failed(
							new InvalidWebhookSignature({
								source,
								details: { scheme: webhook.scheme, reason },
							}),
							undefined,
							request,
							401,
						);
					}
					signed = decoder.decode(bytes);
					if (webhook.unknownKeys === "strip" && signed.trim() !== "") {
						try {
							signed = JSON.stringify(
								stripUndeclared(operation.input, JSON.parse(signed)),
							);
						} catch {
							// Not JSON: the route answers the 400 of an invalid body.
						}
					}
				}

				// Nothing is made for a request that the route does not need.
				let cookies: Map<string, string> | undefined;
				let principal: Principal | null | undefined;
				if (authenticates) {
					({ principal } = await callerOf(request, operation, (name) => {
						cookies ??= cookiesOf(request.header("cookie"));
						return cookies.get(name);
					}));
				}
				// `invoke` asks the same: here it comes before the input is read,
				// so that a caller nobody knows is told nothing about it.
				if (asksCaller && !isPrincipal(principal)) {
					throw new Unauthenticated({ source: operation.id });
				}

				let input: unknown;
				if (
					takesFiles &&
					signed === undefined &&
					isMultipart(request.header("content-type"))
				) {
					if (request.form === undefined) {
						return refused(
							{
								type: "urn:afora:exception:UnsupportedMediaType",
								title: "UnsupportedMediaType",
								status: 415,
								detail: "This server does not read multipart/form-data bodies.",
							},
							415,
							request,
						);
					}
					let form: FormParts;
					try {
						form = await request.form();
					} catch (error) {
						// The server says why it could not read the body (it was
						// already read, say): its own error, a 500 unless the
						// output maps it.
						if (error instanceof Exception) {
							return failed(error, operation, request, 500);
						}
						return refused(
							{
								type: "urn:afora:exception:InvalidRequestBody",
								title: "InvalidRequestBody",
								status: 400,
								detail: "The request body is not valid multipart/form-data.",
							},
							400,
							request,
						);
					}
					let parts: Record<string, unknown>;
					try {
						parts = formInputOf(operation.input, form, maxParts);
					} catch (error) {
						if (!(error instanceof TooManyParts)) throw error;
						return refused(
							{
								type: "urn:afora:exception:TooManyParts",
								title: "TooManyParts",
								status: 413,
								detail: error.message,
							},
							413,
							request,
						);
					}
					const mismatch = await contentMismatchOf(parts);
					if (mismatch) return refused(mismatch, 400, request);
					input = parts;
				} else if (body) {
					// A body is read only as JSON: a type a form can send without a
					// preflight (text/plain, urlencoded, multipart) never reaches
					// the operation. No content-type is no body: an empty one is {}.
					const type = request.header("content-type");
					if (type !== undefined && !isJson(type)) {
						return refused(unsupportedBody, 415, request);
					}
					const text = signed ?? (await request.text());
					if (text.trim() !== "" && type === undefined) {
						return refused(unsupportedBody, 415, request);
					}
					try {
						input = text.trim() === "" ? {} : JSON.parse(text);
					} catch {
						return refused(
							{
								type: "urn:afora:exception:InvalidRequestBody",
								title: "InvalidRequestBody",
								status: 400,
								detail: "The request body is not valid JSON.",
							},
							400,
							request,
						);
					}
				} else {
					input = coerceTextValues(operation.input, request.query());
				}
				if (placed && isObject(input)) {
					const texts: Record<string, string | undefined> = {};
					if (queryKeys.length > 0) {
						const query = request.query();
						for (const key of queryKeys) texts[key] = query[key];
					}
					for (const [key, name] of headerKeys) {
						texts[key] = request.header(name);
					}
					if (readsCookies) {
						cookies ??= cookiesOf(request.header("cookie"));
						for (const [key, name] of cookieKeys)
							texts[key] = cookies.get(name);
					}
					for (const name of parameters) texts[name] = request.param(name);
					// What the route places replaces the body or the query: a header
					// or cookie that is absent leaves its key absent, not sent by
					// the client in the body.
					const rest: Record<string, unknown> = { ...input };
					for (const key of placedKeys) delete rest[key];
					input = { ...rest, ...coerceTextValues(operation.input, texts) };
				}

				const tag = matches ? request.header("if-match") : undefined;
				if (tag !== undefined && isObject(input)) {
					const version = ifMatchOf(tag);
					const given = input.version;
					if (
						version === null ||
						(version !== undefined && given !== undefined && given !== version)
					) {
						return refused(
							{
								type: "urn:afora:exception:InvalidIfMatch",
								title: "InvalidIfMatch",
								status: 400,
								detail:
									version === null
										? 'If-Match takes one version, as ETag gives it ("3"), or *.'
										: "If-Match and the version of the input differ.",
							},
							400,
							request,
						);
					}
					if (version !== undefined) input = { ...input, version };
				}

				let call = callFor(request, principal);

				if (operation.idempotent) {
					const idempotencyKey = request.header(IDEMPOTENCY_HEADER);
					if (idempotencyKey !== undefined) call = { ...call, idempotencyKey };
				}

				if (tracing) {
					call = { ...call, [CallerSpanKey]: tracing.span } as typeof call;
				}

				const { parts } = operation;
				if (
					parts !== undefined &&
					request.takesStream === true &&
					request.method !== "HEAD" &&
					acceptsEventStream(request.header("accept"))
				) {
					const { stream, done } = await partsStreamOf({
						// Masked by the `parts` the operation declares, as a response.
						part: (part) =>
							JSON.stringify(responseJsonOf(respondedWith(parts, part))),
						signal: request.signal,
						run: async (streamed) => {
							const { sent, response } = await answerOf(input, {
								...call,
								...streamed,
							});
							// A 204 has no body, so the event has no response.
							return sent === 204
								? "null"
								: (JSON.stringify(responseJsonOf(response)) ?? "null");
						},
						// Without the request, which the server may have let go.
						problem: (error) =>
							fail(error, operation, undefined).body as string,
					});
					if (tracing) tracing.streamed = done;
					return {
						status: 200,
						headers: headersOf(streamHeaders, request),
						cookies: NO_COOKIES,
						body: null,
						stream,
					};
				}

				// A use case in parts that is asked for one answer is aborted with
				// the request too: what it has done so far is what it keeps.
				const { sent, response } = await answerOf(
					input,
					parts === undefined || request.signal === undefined
						? call
						: { ...call, signal: request.signal },
				);
				const etag =
					etagKey !== undefined && sent < 300
						? etagOf(etagKey, response)
						: undefined;
				const base = sent === status ? successHeaders : jsonHeaders;
				const headers = etag === undefined ? base : { ...base, etag };
				if (setCookies.length === 0) {
					return {
						status: sent,
						headers: headersOf(headers, request),
						cookies: NO_COOKIES,
						body:
							sent === 204
								? null
								: (JSON.stringify(responseJsonOf(response)) ?? "null"),
					};
				}
				// The keys sent as cookies leave the body. A cookie is sent as
				// the route declares it, a key masked in the body included.
				const value = outputValueOf(response);
				const unmasked = JSON.parse(JSON.stringify(response) ?? "null");
				const written: string[] = [];
				if (isObject(value) && isObject(unmasked)) {
					for (const [key, write] of setCookies) {
						const cookie = unmasked[key];
						delete value[key];
						if (cookie !== undefined && cookie !== null) {
							written.push(write(String(cookie)));
						}
					}
				}
				return {
					status: sent,
					headers: headersOf(headers, request),
					cookies: written,
					body: sent === 204 ? null : (JSON.stringify(value) ?? "null"),
				};
			} catch (error) {
				return failed(error, operation, request);
			}
		};
		const served = inLanguagesOf(respond, operation, options, problem);
		// `no-store` of the use case route holds for its problems too.
		const serve =
			operation.route?.cache === undefined ? served : notStored(served);
		const spanName = `output ${output.name} ${method.toUpperCase()} ${path}`;
		const traced = async (request: HttpRequest): Promise<HttpResult> => {
			const tracer = tracerOfOperation(output, operation);
			if (tracer === undefined) return serve(request, undefined);
			const span = startSpan(
				tracer,
				spanName,
				{
					"afora.output": output.name,
					"afora.command": operation.id,
					"afora.operation": operation.name,
					"http.request.method": method.toUpperCase(),
					"http.route": path,
				},
				undefined,
			);
			if (span === undefined) return serve(request, undefined);
			const tracing: RequestTrace = { span };
			const result = await runInSpan(tracer, span, () =>
				serve(request, tracing),
			);
			if (tracing.streamed !== undefined) {
				// The span lasts as long as the call, not as the answer to it.
				void tracing.streamed.then((failure) =>
					failure
						? failSpan(span, failure.error, ExceptionLayers.Output)
						: endSpan(span),
				);
			} else if (tracing.error) {
				failSpan(span, tracing.error.thrown, ExceptionLayers.Output);
			} else if (tracing.refused !== undefined) {
				refuseSpan(span, tracing.refused);
			} else endSpan(span);
			return result;
		};
		const handle =
			operation.parts === undefined
				? traced
				: async (request: HttpRequest): Promise<HttpResult> => {
						const result = await traced(request);
						return { ...result, headers: variesOnAccept(result.headers) };
					};
		return Object.freeze({ operation, method, path, parameters, handle });
	});

	let docs: RouteTable["docs"];
	if (options.docs) {
		const { path, info, servers } = options.docs;
		const route = compiled.find(
			(route) => route.method === "get" && patternMatches(route.path, path),
		);
		if (route) {
			throw new InvalidOutputStage({
				source,
				details: {
					reason: `${source}.docs.path "${path}" collides with the GET operation route "${route.path}".`,
				},
			});
		}
		const routing: Record<string, unknown> = {};
		for (const key of ROUTE_OPTION_KEYS) {
			if (options[key] !== undefined) routing[key] = options[key];
		}
		// What `auth` takes is in the document, unless it declares its own schemes.
		const schemes =
			options.auth && routing.security === undefined
				? schemesOfAuth(options.auth)
				: {};
		const [first] = Object.keys(schemes);
		if (first !== undefined) {
			routing.security = { schemes: { [first]: schemes[first] } };
		}
		const stage = openapi({
			info,
			...(servers ? { servers } : {}),
			...(routing as RouteOptions),
		});
		const built = openapiDocumentOf(
			operations,
			stage.options as OpenAPISinkOptions,
			context.output,
			options.languages?.negotiate === true,
		);
		const document =
			first === undefined ? built : withAlternatives(built, first, schemes);
		const streamed = withStreams(document, added, Object.keys(schemes));
		const served =
			Object.keys(webhooks).length > 0
				? withWebhooks(streamed, webhooks, routes)
				: streamed;
		const text = JSON.stringify(
			settings.document ? settings.document(served) : served,
		);
		const headers = Object.freeze({ "content-type": JSON_TYPE });
		docs = Object.freeze({
			path,
			handle: (request?: Pick<HttpRequest, "header">): HttpResult => ({
				status: 200,
				headers: headersOf(headers, request),
				cookies: NO_COOKIES,
				body: text,
			}),
		});
	}

	let contracts: RouteTable["contracts"];
	if (options.contracts) {
		const path = options.contracts.path ?? DEFAULT_CONTRACTS_PATH;
		const collides = (reason: string) =>
			new InvalidOutputStage({
				source,
				details: { reason: `${source}.contracts.path "${path}" ${reason}.` },
			});
		const route = compiled.find(
			(route) => route.method === "get" && patternMatches(route.path, path),
		);
		if (route) {
			throw collides(`collides with the GET operation route "${route.path}"`);
		}
		if (docs !== undefined && trimmed(docs.path) === trimmed(path)) {
			throw collides("is also docs.path");
		}
		const text = JSON.stringify(
			contractsDocumentFrom(operations, routes, options.contracts, source),
		);
		const headers = Object.freeze({ "content-type": JSON_TYPE });
		contracts = Object.freeze({
			path,
			handle: (request?: Pick<HttpRequest, "header">): HttpResult => ({
				status: 200,
				headers: headersOf(headers, request),
				cookies: NO_COOKIES,
				body: text,
			}),
		});
	}

	let flags: RouteTable["flags"];
	const visible = contracts ? visibleFlagsOf(operations) : [];
	if (contracts && visible.length > 0) {
		const path = `${trimmed(contracts.path)}/flags`;
		if (
			(docs && trimmed(docs.path) === path) ||
			compiled.some(
				(route) => route.method === "get" && patternMatches(route.path, path),
			)
		) {
			throw new InvalidOutputStage({
				source,
				details: {
					reason: `The path of the flags "${path}" collides with docs.path or a GET operation route: change ${source}.contracts.path.`,
				},
			});
		}
		const tenantOf = flagTenantOf(operations);
		// What an authenticator is told it is asked for: no operation.
		const operation = Object.freeze({
			kind: "operation" as const,
			version: 1 as const,
			id: "afora.flags",
			command: "afora",
			name: "flags",
			useCase: "Flags",
			tags: Object.freeze([]),
			deprecated: false,
			access: Object.freeze({}),
			errors: Object.freeze([]),
			meta: Object.freeze({}),
		}) as unknown as OperationDescriptor;
		const headers = Object.freeze({
			"content-type": JSON_TYPE,
			"cache-control": "private, no-store",
		});
		flags = Object.freeze({
			path,
			handle: async (request: HttpRequest): Promise<HttpResult> => {
				try {
					let principal: Principal | null = null;
					if (authenticator !== undefined) {
						const cookies = cookiesOf(request.header("cookie"));
						const known = await callerOf(request, operation, (name) =>
							cookies.get(name),
						);
						if (isPrincipal(known.principal)) principal = known.principal;
					}
					const tenant = principal ? tenantOf?.(principal)?.value : undefined;
					if (principal && teamAuth && isTenantValue(tenant)) {
						principal = await teamAuth.read(
							principal,
							tenant as string | number,
						);
					}
					const values = await flagValuesFor(visible, principal, tenant);
					return {
						status: 200,
						headers: headersOf(headers, request),
						cookies: NO_COOKIES,
						body: JSON.stringify(values),
					};
				} catch (error) {
					return fail(error, undefined, request);
				}
			},
		});
	}

	const documents: NonNullable<RouteTable["documents"]>[number][] = [];
	const served = new Set<string>();
	for (const stage of [options.sitemap, options.feed].flat()) {
		if (stage === undefined) continue;
		const document = (stage as SinkStage<SiteDocument>).build(
			operations,
			context,
		);
		for (const path of document.paths) {
			const route = compiled.find(
				(route) => route.method === "get" && patternMatches(route.path, path),
			);
			const at = trimmed(path);
			const other = route
				? `the GET operation route "${route.path}"`
				: docs && trimmed(docs.path) === at
					? "docs.path"
					: contracts && trimmed(contracts.path) === at
						? "contracts.path"
						: flags?.path === at
							? "the path of the flags"
							: served.has(at)
								? "the path of another document"
								: undefined;
			if (other) {
				throw new InvalidOutputStage({
					source,
					details: {
						reason: `${source}.${stage.name} path "${path}" collides with ${other}.`,
					},
				});
			}
			served.add(at);
			documents.push(
				Object.freeze({
					path,
					handle: async (request: HttpRequest): Promise<HttpResult> => {
						const result = await document.handle(request, path);
						return {
							...result,
							headers: headersOf(result.headers, request),
							cookies: NO_COOKIES,
						};
					},
				}),
			);
		}
	}

	const streams = compileStreams(added, {
		source,
		callerOf: async (request, operation) => {
			if (operation.access?.public === true || authenticator === undefined) {
				return { principal: null };
			}
			const cookies = cookiesOf(request.header("cookie"));
			return callerOf(request, operation, (name) => cookies.get(name));
		},
		fail,
		headersOf,
		operationOf: (name) => {
			const operation =
				operations.find(({ id }) => id === name) ??
				operations.find(({ useCase }) => useCase === name);
			const read = operation && readers.get(operation.id);
			return operation && read ? { operation, read } : undefined;
		},
		taken: (path) => {
			const route = compiled.find(
				(route) => route.method === "get" && patternMatches(route.path, path),
			);
			if (route) return `the GET operation route "${route.path}"`;
			if (docs && trimmed(docs.path) === path) return "docs.path";
			if (flags?.path === path) return "the path of the flags";
			if (served.has(path)) return "the path of a document";
			return contracts && trimmed(contracts.path) === path
				? "contracts.path"
				: undefined;
		},
	});

	return Object.freeze({
		routes: Object.freeze(reachable(compiled)),
		...(streams.length > 0 ? { streams: Object.freeze(streams) } : {}),
		...(docs ? { docs } : {}),
		...(contracts ? { contracts } : {}),
		...(flags ? { flags } : {}),
		...(documents.length > 0 ? { documents: Object.freeze(documents) } : {}),
		notFound: (request?: Pick<HttpRequest, "header">) =>
			problem(
				{
					type: "urn:afora:exception:NotFound",
					title: "NotFound",
					status: 404,
					detail: "No operation is served at this method and path.",
				},
				404,
				request,
			),
		failure,
	});
}
