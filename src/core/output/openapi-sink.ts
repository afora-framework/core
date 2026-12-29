import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyRecordClass,
	BlueprintField,
	BlueprintVariants,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import { componentsOf } from "../openapi/openapi";
import type { OpenAPISchema } from "../openapi/types/openapi.interface";
import { isProperty } from "../property/is-property";
import { recordNameOf } from "../record/name";
import { limitPathsOf } from "../use-case/limits";
import { responsePropertiesOf } from "../use-case/response";
import {
	HEADER_NAME,
	isRoutePath as isPath,
	isScalarKey as isScalarInputKey,
	isScalarSchema,
	parametersOfPath,
	statusesIssue,
} from "../use-case/route";
import type { RouteCookie } from "../use-case/types/route.interface";
import { etagKeyOf } from "./etag";
import { EVENT_STREAM_MEDIA_TYPE } from "./event-stream";
import { InvalidOutputStage } from "./exceptions";
import { fileKeysOf } from "./form";
import { operationLanguagesOf } from "./openapi-language";
import { PROBLEM_MEDIA_TYPE } from "./problem";
import { sinkOf } from "./stage";
import { statusOf } from "./status";
import type {
	OperationDescriptor,
	StageContext,
} from "./types/output.interface";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
/** An HTTP method an operation can be routed to. */
export type OpenAPIMethod = (typeof METHODS)[number];

/** The status of a successful call of a route; `204` has no body. */
export type RouteStatus = 200 | 201 | 202 | 204;
const SUCCESS_STATUSES: readonly RouteStatus[] = [200, 201, 202, 204];

/** The header `requestId: true` reads and sets. */
const REQUEST_ID_HEADER = "x-request-id";

/**
 * A security scheme of the document (`components.securitySchemes`), as
 * OpenAPI 3.1 writes it.
 */
export type OpenAPISecurityScheme =
	| {
			readonly type: "http";
			/** `"bearer"`, `"basic"`... */
			readonly scheme: string;
			readonly bearerFormat?: string;
			readonly description?: string;
	  }
	| {
			readonly type: "apiKey";
			readonly name: string;
			readonly in: "header" | "query" | "cookie";
			readonly description?: string;
	  }
	| {
			readonly type: "oauth2";
			readonly flows: { readonly [flow: string]: unknown };
			readonly description?: string;
	  }
	| {
			readonly type: "openIdConnect";
			readonly openIdConnectUrl: string;
			readonly description?: string;
	  }
	| { readonly type: "mutualTLS"; readonly description?: string };

/** The scheme an operation needs, and its scopes (none by default). */
export interface SecurityRequirement {
	readonly scheme: string;
	readonly scopes?: readonly string[];
}

/**
 * The options that route operations: shared by the `openapi` sink and the
 * sinks that serve HTTP, so the served routes and the document agree.
 */
export interface RouteOptions {
	/**
	 * Prefix of every path, e.g. `"/api"`.
	 *
	 * @default ""
	 */
	readonly basePath?: string;
	/**
	 * Method, path and success status by operation id, e.g.
	 * `{ "Entries.get": { method: "get", path: "/entries/{slug}" } }`. A
	 * `{name}` segment of the path fills the scalar input key `name`.
	 */
	readonly route?: {
		readonly [operationId: string]: {
			readonly path?: string;
			/**
			 * The status of a successful response.
			 *
			 * @default 200
			 */
			readonly status?: RouteStatus;
			/**
			 * The other statuses the use case may choose with `withStatus`,
			 * over the `statuses` of its route; see `RouteFields.statuses`.
			 */
			readonly statuses?: readonly number[];
		} & (
			| {
					readonly method?: Exclude<OpenAPIMethod, "delete">;
					readonly body?: never;
			  }
			| {
					readonly method?: "delete";
					/**
					 * Only for a `delete` route: `true` reads the input keys with
					 * no other place from a JSON body instead of from the query.
					 * Over the `body` of the use case route. Without `method`, the
					 * method of the use case route must be `delete`.
					 *
					 * @default false
					 */
					readonly body?: boolean;
			  }
		);
	};
	/** Static headers of the successful responses, by operation id. */
	readonly responses?: {
		readonly [operationId: string]: {
			readonly headers?: { readonly [name: string]: string };
		};
	};
	/**
	 * Every response carries a request id: the one the request sent in this
	 * header, else a new UUID. `true` is `"x-request-id"`.
	 */
	readonly requestId?: true | string;
	/**
	 * Security schemes and the one each operation needs, for the document
	 * (`components.securitySchemes` and `security`). `default` applies to
	 * every operation not in `operations`; `false` there marks one public.
	 * Sinks that serve HTTP do not enforce it.
	 */
	readonly security?: {
		readonly schemes: { readonly [name: string]: OpenAPISecurityScheme };
		readonly operations?: {
			readonly [operationId: string]: SecurityRequirement | false;
		};
		readonly default?: SecurityRequirement;
	};
}

/** The options of the `openapi` sink. */
export interface OpenAPISinkOptions extends RouteOptions {
	readonly info: {
		readonly title: string;
		readonly version: string;
		readonly description?: string;
	};
	readonly servers?: readonly {
		readonly url: string;
		readonly description?: string;
	}[];
}

/** An OpenAPI 3.1 document. */
export interface OpenAPIDocument {
	readonly openapi: "3.1.0";
	readonly info: OpenAPISinkOptions["info"];
	readonly servers?: OpenAPISinkOptions["servers"];
	readonly security?: readonly { readonly [scheme: string]: string[] }[];
	readonly paths: { readonly [path: string]: Record<string, unknown> };
	readonly components: {
		readonly schemas: { readonly [name: string]: OpenAPISchema };
		readonly securitySchemes?: {
			readonly [name: string]: OpenAPISecurityScheme;
		};
	};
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

const COMPONENT_NAME = /^[A-Za-z0-9._-]+$/;

/** A header value: text without control characters other than tab. */
function isHeaderValue(value: unknown): value is string {
	if (typeof value !== "string") return false;
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if ((code < 0x20 && code !== 0x09) || code === 0x7f) return false;
	}
	return true;
}

function isScopes(value: unknown): boolean {
	return (
		value === undefined ||
		(Array.isArray(value) &&
			value.every((scope) => typeof scope === "string" && scope !== ""))
	);
}

const SCHEME_KEYS: Readonly<Record<string, readonly string[]>> = {
	http: ["scheme", "bearerFormat"],
	apiKey: ["name", "in"],
	oauth2: ["flows"],
	openIdConnect: ["openIdConnectUrl"],
	mutualTLS: [],
};

function schemeIssue(scheme: unknown, where: string): string | undefined {
	if (!isObject(scheme) || typeof scheme.type !== "string") {
		return `Expected ${where} to be a security scheme with a "type".`;
	}
	const keys = Object.hasOwn(SCHEME_KEYS, scheme.type)
		? SCHEME_KEYS[scheme.type]
		: undefined;
	if (!keys) {
		return `Expected ${where}.type to be one of ${Object.keys(SCHEME_KEYS).join(", ")}.`;
	}
	const bad = onlyKeys(scheme, ["type", "description", ...keys], where);
	if (bad) return bad;
	if (
		scheme.description !== undefined &&
		typeof scheme.description !== "string"
	) {
		return `Expected ${where}.description to be a string.`;
	}
	switch (scheme.type) {
		case "http":
			if (typeof scheme.scheme !== "string" || !scheme.scheme) {
				return `Expected ${where}.scheme to be a scheme such as "bearer".`;
			}
			if (
				scheme.bearerFormat !== undefined &&
				typeof scheme.bearerFormat !== "string"
			) {
				return `Expected ${where}.bearerFormat to be a string.`;
			}
			return undefined;
		case "apiKey":
			if (typeof scheme.name !== "string" || !scheme.name) {
				return `Expected ${where}.name to be a non-empty string.`;
			}
			if (!["header", "query", "cookie"].includes(scheme.in as string)) {
				return `Expected ${where}.in to be "header", "query" or "cookie".`;
			}
			return undefined;
		case "oauth2":
			return isObject(scheme.flows)
				? undefined
				: `Expected ${where}.flows to be an object.`;
		case "openIdConnect":
			return typeof scheme.openIdConnectUrl === "string" &&
				scheme.openIdConnectUrl
				? undefined
				: `Expected ${where}.openIdConnectUrl to be a URL.`;
		default:
			return undefined;
	}
}

function requirementIssue(
	requirement: unknown,
	schemes: Obj,
	where: string,
): string | undefined {
	if (
		!isObject(requirement) ||
		onlyKeys(requirement, ["scheme", "scopes"], where) ||
		typeof requirement.scheme !== "string" ||
		!isScopes(requirement.scopes)
	) {
		return `Expected ${where} to be { scheme, scopes? }.`;
	}
	if (!Object.hasOwn(schemes, requirement.scheme)) {
		return `${where}.scheme names the unknown security scheme "${requirement.scheme}".`;
	}
	return undefined;
}

function securityIssue(security: unknown, where: string): string | undefined {
	if (!isObject(security)) return `Expected ${where} to be an object.`;
	const bad = onlyKeys(security, ["schemes", "operations", "default"], where);
	if (bad) return bad;
	const { schemes, operations } = security;
	if (!isObject(schemes)) return `Expected ${where}.schemes to be an object.`;
	for (const [name, scheme] of Object.entries(schemes)) {
		if (!COMPONENT_NAME.test(name)) {
			return `Expected the security scheme "${name}" to be named with letters, digits, ".", "_" or "-".`;
		}
		const schemeBad = schemeIssue(scheme, `${where}.schemes["${name}"]`);
		if (schemeBad) return schemeBad;
	}
	if (operations !== undefined) {
		if (!isObject(operations)) {
			return `Expected ${where}.operations to be an object.`;
		}
		for (const [id, requirement] of Object.entries(operations)) {
			if (requirement === false) continue;
			const requirementBad = requirementIssue(
				requirement,
				schemes,
				`${where}.operations["${id}"]`,
			);
			if (requirementBad) return requirementBad;
		}
	}
	if (security.default !== undefined) {
		return requirementIssue(security.default, schemes, `${where}.default`);
	}
	return undefined;
}

/** Why `body` cannot be set on a route of `method`: only a `delete` takes it. */
function bodyIssue(where: string, method: unknown): string {
	return method === "get"
		? `${where} is only for a delete route: a get route never reads a body.`
		: `${where} is only for a delete route: a ${String(method)} route always reads a body.`;
}

/** The option names of {@link RouteOptions}, for sinks that list their options. */
export const ROUTE_OPTION_KEYS = [
	"basePath",
	"route",
	"responses",
	"requestId",
	"security",
] as const;

/**
 * Why the {@link RouteOptions} (`basePath`, `route`, `responses`,
 * `requestId`, `security`) are not valid, naming them `where.<option>`;
 * `undefined` when they are. Other keys of `options` are not looked at.
 */
export function routeOptionsIssue(
	options: RouteOptions,
	where: string,
): string | undefined {
	const { basePath, route, responses, requestId, security } =
		options as unknown as Obj;
	if (
		basePath !== undefined &&
		(typeof basePath !== "string" ||
			(basePath !== "" && !isPath(basePath, false)))
	) {
		return `Expected ${where}.basePath to be "" or a path such as "/api".`;
	}
	if (route !== undefined) {
		if (!isObject(route)) return `Expected ${where}.route to be an object.`;
		for (const [id, entry] of Object.entries(route)) {
			if (
				!isObject(entry) ||
				onlyKeys(
					entry,
					["method", "path", "status", "statuses", "body"],
					"route",
				)
			) {
				return `Expected ${where}.route["${id}"] to be { method?, path?, status?, statuses?, body? }.`;
			}
			if (
				entry.method !== undefined &&
				!(METHODS as readonly unknown[]).includes(entry.method)
			) {
				return `Expected ${where}.route["${id}"].method to be one of ${METHODS.join(", ")}.`;
			}
			if (entry.path !== undefined) {
				if (!isPath(entry.path)) {
					return `Expected ${where}.route["${id}"].path to start with "/", with parameters only as whole "{name}" segments and no query.`;
				}
				const names = parametersOfPath(entry.path);
				if (new Set(names).size !== names.length) {
					return `Expected ${where}.route["${id}"].path to name each parameter once.`;
				}
			}
			if (
				entry.status !== undefined &&
				!(SUCCESS_STATUSES as readonly unknown[]).includes(entry.status)
			) {
				return `Expected ${where}.route["${id}"].status to be one of ${SUCCESS_STATUSES.join(", ")}.`;
			}
			if (entry.statuses !== undefined) {
				// The status of the use case route is not known here: it is
				// checked again with the operations.
				const bad = statusesIssue(
					entry.statuses,
					(entry.status as number | undefined) ?? Number.NaN,
					`${where}.route["${id}"].statuses`,
				);
				if (bad) return bad;
			}
			if (entry.body !== undefined) {
				if (typeof entry.body !== "boolean") {
					return `Expected ${where}.route["${id}"].body to be a boolean.`;
				}
				if (entry.method !== undefined && entry.method !== "delete") {
					return bodyIssue(`${where}.route["${id}"].body`, entry.method);
				}
			}
		}
	}
	if (responses !== undefined) {
		if (!isObject(responses)) {
			return `Expected ${where}.responses to be an object.`;
		}
		for (const [id, entry] of Object.entries(responses)) {
			const at = `${where}.responses["${id}"]`;
			if (
				!isObject(entry) ||
				onlyKeys(entry, ["headers"], at) ||
				(entry.headers !== undefined && !isObject(entry.headers))
			) {
				return `Expected ${at} to be { headers?: { name: value } }.`;
			}
			for (const [name, value] of Object.entries(entry.headers ?? {})) {
				if (!HEADER_NAME.test(name)) {
					return `Expected ${at}.headers to be named by header names, not "${name}".`;
				}
				if (name.toLowerCase() === "content-type") {
					return `${at}.headers cannot set "content-type": the sink sets it.`;
				}
				if (!isHeaderValue(value)) {
					return `Expected ${at}.headers["${name}"] to be text without line breaks.`;
				}
			}
		}
	}
	if (
		requestId !== undefined &&
		requestId !== true &&
		(typeof requestId !== "string" || !HEADER_NAME.test(requestId))
	) {
		return `Expected ${where}.requestId to be true or a header name.`;
	}
	if (security !== undefined) {
		return securityIssue(security, `${where}.security`);
	}
	return undefined;
}

/**
 * The header that carries the request id with these options (`"x-request-id"`
 * for `requestId: true`), or `undefined` without `requestId`.
 */
export function requestIdHeaderOf(options: RouteOptions): string | undefined {
	return options.requestId === true
		? REQUEST_ID_HEADER
		: (options.requestId ?? undefined);
}

function validate(options: OpenAPISinkOptions): string | undefined {
	const bad = onlyKeys(
		options as unknown as Obj,
		["info", "servers", ...ROUTE_OPTION_KEYS],
		"openapi",
	);
	if (bad) return bad;
	const { info, servers } = options as unknown as Obj;
	if (!isObject(info)) return "Expected openapi.info to be an object.";
	const infoBad = onlyKeys(info, ["title", "version", "description"], "info");
	if (infoBad) return infoBad;
	for (const key of ["title", "version"]) {
		if (typeof info[key] !== "string" || !info[key]) {
			return `Expected openapi.info.${key} to be a non-empty string.`;
		}
	}
	if (info.description !== undefined && typeof info.description !== "string") {
		return "Expected openapi.info.description to be a string.";
	}
	if (servers !== undefined) {
		if (!Array.isArray(servers))
			return "Expected openapi.servers to be a list.";
		for (const server of servers) {
			if (
				!isObject(server) ||
				typeof server.url !== "string" ||
				!server.url ||
				(server.description !== undefined &&
					typeof server.description !== "string") ||
				onlyKeys(server, ["url", "description"], "server")
			) {
				return "Expected each openapi.servers entry to be { url, description? }.";
			}
		}
	}
	return routeOptionsIssue(options, "openapi");
}

function invalid(reason: string, source = "openapi"): never {
	throw new InvalidOutputStage({ source, details: { reason } });
}

const isCapital = (char: number) => char >= 65 && char <= 90;
const isSmall = (char: number) => char >= 97 && char <= 122;
const isDigit = (char: number) => char >= 48 && char <= 57;

/**
 * `text` with a `-` before each capital that starts a word: after a small
 * letter or a digit (`changePassword`), or after a capital when a small
 * letter follows (`HTMLParser`). One pass: a regular expression over a run
 * of capitals backtracks in quadratic time.
 */
function wordsOf(text: string): string {
	let words = "";
	for (let index = 0; index < text.length; index++) {
		const char = text.charCodeAt(index);
		if (index > 0 && isCapital(char)) {
			const before = text.charCodeAt(index - 1);
			if (
				isSmall(before) ||
				isDigit(before) ||
				(isCapital(before) && isSmall(text.charCodeAt(index + 1)))
			) {
				words += "-";
			}
		}
		words += text[index];
	}
	return words;
}

/** `text` without the `-` at its start and end, in one pass. */
function trimDashes(text: string): string {
	let start = 0;
	let end = text.length;
	while (start < end && text.charCodeAt(start) === 45) start++;
	while (end > start && text.charCodeAt(end - 1) === 45) end--;
	return text.slice(start, end);
}

/** `changePassword` -> `change-password`. */
function kebab(text: string): string {
	return trimDashes(
		wordsOf(text)
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-"),
	);
}

/** Where an operation is served, and how it answers. */
export interface OperationRoute {
	readonly method: OpenAPIMethod;
	/** `basePath` included, parameters as `{name}`. */
	readonly path: string;
	/** The input keys the `{name}` segments of `path` fill, in order. */
	readonly parameters: readonly string[];
	/** The status of a success: `200` unless `route` says otherwise. */
	readonly status: RouteStatus;
	/**
	 * The other statuses a success may have, chosen by the use case with
	 * `withStatus`: from `route`, else from the use case route.
	 */
	readonly statuses: readonly number[];
	/** The static headers of a success, from `responses`. */
	readonly headers: { readonly [name: string]: string };
	/**
	 * Whether the input keys with no other place are a JSON body (`post`,
	 * `put`, `patch`, and a `delete` with `body: true`); otherwise they are
	 * read from the query.
	 */
	readonly body: boolean;
	/** The input keys the use case route reads from the query, whatever the method. */
	readonly query: readonly string[];
	/** The input keys read from request headers, with the header of each (lower case). */
	readonly requestHeaders: { readonly [inputKey: string]: string };
	/** The input keys read from cookies, with the cookie of each. */
	readonly cookies: { readonly [inputKey: string]: string };
	/** The response keys sent as cookies instead of in the body, with the cookie of each. */
	readonly setCookies: { readonly [responseKey: string]: RouteCookie };
}

/** The static headers of a success: a route that says `no-store` keeps it. */
function headersOf(
	given: Readonly<Record<string, string>>,
	cache: "no-store" | undefined,
): Record<string, string> {
	if (cache === undefined) return { ...given };
	const others = Object.entries(given).filter(
		([name]) => name.toLowerCase() !== "cache-control",
	);
	return { ...Object.fromEntries(others), "cache-control": cache };
}

/** Whether `name` is an input key that is a scalar property (no object, no list). */
function isScalarKey(operation: OperationDescriptor, name: string): boolean {
	return isScalarInputKey(operation.input, name);
}

/**
 * The route of every operation, by id: `POST {basePath}/{kebab(command)}/{kebab(operation)}`
 * with `200`, changed by the route the use case declares (`operation.route`)
 * and, over it, per operation id with `route` and `responses`. Throws
 * `InvalidOutputStage` (with `source`) when `route`, `responses` or
 * `security.operations` name an unknown operation, a path parameter is not a
 * scalar key of the input, or two operations share a method and path. The
 * routing of the `openapi` sink and of the sinks that serve HTTP.
 */
export function operationRoutes(
	operations: readonly OperationDescriptor[],
	options: RouteOptions,
	source = "openapi",
): ReadonlyMap<string, OperationRoute> {
	const base = options.basePath ?? "";
	const route = options.route ?? {};
	const responses = options.responses ?? {};
	const ids = new Set(operations.map(({ id }) => id));
	for (const [where, entries] of [
		["route", route],
		["responses", responses],
		["security.operations", options.security?.operations ?? {}],
	] as const) {
		for (const id of Object.keys(entries)) {
			if (!ids.has(id)) {
				invalid(
					`${source}.${where} names the unknown operation "${id}".`,
					source,
				);
			}
		}
	}
	const routes = new Map<string, OperationRoute>();
	const taken = new Map<string, string>();
	for (const operation of operations) {
		const chosen = route[operation.id] ?? {};
		const declared = operation.route;
		const method: OpenAPIMethod = chosen.method ?? declared?.method ?? "post";
		if (operation.idempotent && method === "get") {
			invalid(
				`${source}.route["${operation.id}"].method is "get", and ${operation.id} is idempotent: a get changes nothing, and takes no key.`,
				source,
			);
		}
		const path =
			base +
			(chosen.path ??
				declared?.path ??
				`/${kebab(operation.command)}/${kebab(operation.name)}`);
		const parameters = parametersOfPath(path);
		const query = declared?.query ?? [];
		if (
			operation.postOnly &&
			(method !== "post" || parameters.length > 0 || query.length > 0)
		) {
			invalid(
				`${source}.route["${operation.id}"] is ${method.toUpperCase()} ${path}, and ${operation.id} is served only by a post, with its input in the body: a URL is kept in logs, and anything may open it.`,
				source,
			);
		}
		const requestHeaders = declared?.headers ?? {};
		const cookies = declared?.cookie ?? {};
		for (const name of parameters) {
			if (!isScalarKey(operation, name)) {
				invalid(
					`${source}.route["${operation.id}"].path has the parameter "{${name}}", which is not a scalar key of the input of ${operation.id}.`,
					source,
				);
			}
			if (
				query.includes(name) ||
				Object.hasOwn(requestHeaders, name) ||
				Object.hasOwn(cookies, name)
			) {
				invalid(
					`${source}.route["${operation.id}"].path has the parameter "{${name}}", which the route of ${operation.useCase} reads from another place.`,
					source,
				);
			}
		}
		// `/a/{x}` and `/a/{y}` match the same requests. `[^{}]` keeps the scan
		// linear on a path of many `{` with no `}`.
		const key = `${method} ${path.replace(/\{[^{}]*\}/g, "{}")}`;
		const other = taken.get(key);
		if (other !== undefined) {
			invalid(
				`Two operations are routed to ${method.toUpperCase()} ${path}: ${other} and ${operation.id}. Give one another route, on its use case or in ${source}.route["${operation.id}"].`,
				source,
			);
		}
		taken.set(key, operation.id);
		if (chosen.body !== undefined && method !== "delete") {
			invalid(
				bodyIssue(`${source}.route["${operation.id}"].body`, method),
				source,
			);
		}
		// `body` of the use case route is only ever set on a delete.
		const body =
			method === "delete"
				? (chosen.body ?? declared?.body) === true
				: method !== "get";
		const files = fileKeysOf(operation.input);
		if (!body && files.length > 0) {
			invalid(
				`${operation.id} is routed to ${method.toUpperCase()} ${path}, whose input is read from the query, but "${files[0]}" is a file, which only a multipart/form-data body sends; route it with method "post"${method === "delete" ? " or give the delete route body: true" : ""}.`,
				source,
			);
		}
		const status = chosen.status ?? declared?.status ?? 200;
		const statuses = chosen.statuses ?? declared?.statuses ?? [];
		if (statuses.includes(status)) {
			invalid(
				`${source}.route["${operation.id}"] makes ${status} its status, which its statuses list too: list only the others.`,
				source,
			);
		}
		routes.set(operation.id, {
			method,
			path,
			parameters,
			status,
			statuses,
			headers: headersOf(
				responses[operation.id]?.headers ?? {},
				declared?.cache,
			),
			body,
			query,
			requestHeaders,
			cookies,
			setCookies: declared?.setCookie ?? {},
		});
	}
	return routes;
}

/** Every record class reachable from `properties`, nested ones first-seen order. */
function collectRecords(
	properties: IBlueprintCollection,
	found: Set<AnyRecordClass>,
): void {
	const visit = (field: BlueprintField): void => {
		if (isBlueprintList(field)) {
			visit(field.item);
			return;
		}
		if (isBlueprint(field)) {
			collectRecords(field.properties, found);
			return;
		}
		if (isBlueprintVariant(field)) {
			for (const variant of Object.values(
				field.variants as BlueprintVariants,
			)) {
				visit(variant);
			}
			return;
		}
		const record = recordFieldOf(field)?.record;
		if (record && !found.has(record)) {
			found.add(record);
			collectRecords(record.blueprint.properties, found);
		}
	};
	for (const field of Object.values(properties)) visit(field);
}

/** The name of the exception of a limit, whose problem says when to call again. */
const LIMIT = "UseCaseLimitReached";

/** The problem document; `versioned` when an operation can answer the entity of a conflict, `limited` when one has a limit. */
function problemSchema(versioned: boolean, limited: boolean): OpenAPISchema {
	return {
		type: "object",
		properties: {
			type: { type: "string" },
			title: { type: "string" },
			status: { type: "integer" },
			detail: { type: "string" },
			layer: { type: "string" },
			issues: {
				type: "array",
				items: {
					type: "object",
					properties: {
						path: {
							type: "array",
							items: { type: ["string", "integer"] },
						},
						code: { type: "string" },
						message: { type: "string" },
					},
					required: ["path", "code", "message"],
				},
			},
			...(versioned
				? {
						current: {
							type: "object",
							description:
								"The entity as stored now, when the call expected another version of it.",
						},
					}
				: {}),
			...(limited
				? {
						code: {
							type: "string",
							description: "The limit that was reached.",
						},
						retryAfter: {
							type: "integer",
							description:
								"The seconds to wait before another call, when a limit was reached.",
						},
					}
				: {}),
			trace: { type: "string" },
		},
		required: ["type", "title", "status", "detail"],
	};
}

const PROBLEM_REF = "#/components/schemas/Problem";
const problemContent = {
	[PROBLEM_MEDIA_TYPE]: { schema: { $ref: PROBLEM_REF } },
};

const retryAfterHeader = {
	description: "The seconds to wait before another call.",
	schema: { type: "integer" },
};

const STATUS_TEXT: Readonly<Record<number, string>> = {
	400: "Invalid input or context.",
	401: "Authentication is required.",
	403: "The caller may not do this.",
	404: "Not found.",
	409: "Conflict.",
	422: "Declared error of the operation.",
	429: "Too many calls.",
	500: "Internal error.",
};

const SUCCESS_TEXT: Readonly<Record<number, string>> = {
	200: "Success.",
	201: "Created.",
	202: "Accepted.",
	203: "Non-authoritative information.",
	204: "No content.",
	206: "Partial content.",
	207: "Multi-status.",
	300: "Multiple choices.",
	301: "Moved permanently.",
	302: "Found.",
	303: "See other.",
	307: "Temporary redirect.",
	308: "Permanent redirect.",
	400: "Bad request.",
	401: "Unauthorized.",
	403: "Forbidden.",
	404: "Not found.",
	409: "Conflict.",
	410: "Gone.",
	422: "Unprocessable content.",
	423: "Locked.",
	429: "Too many requests.",
	500: "Internal server error.",
	501: "Not implemented.",
	502: "Bad gateway.",
	503: "Service unavailable.",
	504: "Gateway timeout.",
};

/**
 * Whether a limit of `operation` may refuse a call with a 403: it counts per a
 * claim, which a caller may lack, or per a key of the input or of the context,
 * whose text may be blank. A subject always has a value.
 */
const limitsForbid = ({ limits = [] }: OperationDescriptor): boolean =>
	limits.some(({ per }) =>
		limitPathsOf(per).some((path) => path !== "subject"),
	);

function responsesOf(
	operation: OperationDescriptor,
	statuses: Readonly<Record<string, number>>,
	response: OpenAPISchema,
	route: OperationRoute,
	requestIdHeader: string | undefined,
	languageHeaders: Readonly<Obj>,
): Obj {
	const names = new Map<number, string[]>([
		[400, []],
		[500, []],
	]);
	// What the check of `access` answers, before the use case runs.
	const access = operation.access;
	if (access && access.public !== true) {
		names.set(401, []);
		if ((access.scopes?.length ?? 0) > 0 || access.owner) names.set(403, []);
		const proofs = [
			...(access.secondFactor ? ["SecondFactorRequired"] : []),
			...(access.verified ? ["EmailNotVerified"] : []),
		];
		if (proofs.length > 0) names.set(403, proofs);
	}
	// The flag is never named: it may be one no client is told of.
	if (access?.flag !== undefined) {
		if (!names.has(403)) names.set(403, []);
		names.set(503, []);
	}
	if (limitsForbid(operation) && !names.has(403)) names.set(403, []);
	if (operation.versioned) names.set(409, []);
	if (operation.idempotent) {
		names.set(409, []);
		names.set(422, []);
	}
	for (const Declared of operation.errors) {
		const synthetic = new Exception({
			layer: ExceptionLayers.UseCase,
			name: Declared.name,
			source: "openapi",
			message: Declared.name,
		});
		const status = statusOf(synthetic, operation, statuses);
		const list = names.get(status) ?? [];
		if (!list.includes(Declared.name)) list.push(Declared.name);
		names.set(status, list);
	}
	const idHeaders: Obj = requestIdHeader
		? {
				[requestIdHeader]: {
					description:
						"The id of the request: the one it sent in this header, else a new one.",
					schema: { type: "string" },
				},
			}
		: {};
	const successHeaders: Obj = { ...idHeaders, ...languageHeaders };
	// A route that sends its own ETag documents that one.
	if (
		etagKeyOf(operation.response) !== undefined &&
		!Object.keys(route.headers).some((name) => name.toLowerCase() === "etag")
	) {
		successHeaders.ETag = {
			description:
				"The version of the entity, which If-Match takes to change it.",
			schema: { type: "string" },
		};
	}
	const setCookies = Object.values(route.setCookies);
	if (setCookies.length > 0) {
		successHeaders["set-cookie"] = {
			description: `Sets ${setCookies.map(({ name }) => `\`${name}\``).join(", ")}.`,
			schema: { type: "string" },
		};
	}
	for (const [name, value] of Object.entries(route.headers)) {
		successHeaders[name] = { schema: { type: "string", const: value } };
	}
	const withHeaders = (headers: Obj) =>
		Object.keys(headers).length > 0 ? { headers } : {};
	const json = { "application/json": { schema: response } };
	const responses: Obj = {
		[String(route.status)]: {
			description: SUCCESS_TEXT[route.status],
			...withHeaders(successHeaders),
			...(route.status === 204 ? {} : { content: json }),
		},
	};
	// The statuses `execute` may choose: the same body, as a success.
	for (const status of route.statuses) {
		responses[String(status)] = {
			description: `${SUCCESS_TEXT[status] ?? `Status ${status}.`} Chosen by the operation, with the response as its body.`,
			...withHeaders(successHeaders),
			content: json,
		};
	}
	for (const status of [...names.keys()].sort((a, b) => a - b)) {
		const declared = names.get(status) ?? [];
		const text = STATUS_TEXT[status] ?? `Error ${status}.`;
		const description =
			declared.length > 0 ? `${text} Declared: ${declared.join(", ")}.` : text;
		const chosen = responses[String(status)] as
			| { description: string; content: Obj }
			| undefined;
		// A status both chosen and an error: the response or a problem.
		responses[String(status)] = chosen
			? {
					...chosen,
					description: `${chosen.description} Or a problem: ${description}`,
					content: { ...chosen.content, ...problemContent },
				}
			: {
					description,
					...withHeaders(
						declared.includes(LIMIT)
							? { ...idHeaders, "Retry-After": retryAfterHeader }
							: idHeaders,
					),
					content: problemContent,
				};
	}
	return responses;
}

const PARTS_DESCRIPTION =
	"Sent to a request whose Accept names text/event-stream: a `part` event for each part (its data is JSON, as x-afora-parts says), then one `result` event (the response, as JSON) or one `problem` event (a Problem), always last. The status of this answer is 200.";

/** `responses`, with the stream of parts beside the JSON of the answer with status 200. */
function withParts(responses: Obj, part: OpenAPISchema | undefined): Obj {
	if (part === undefined) return responses;
	const given = responses["200"] as
		| { readonly content?: Obj }
		| undefined
		| { readonly description: string; readonly content?: Obj };
	return {
		...responses,
		"200": {
			description: "The parts of the answer, then the answer.",
			...given,
			content: {
				...given?.content,
				[EVENT_STREAM_MEDIA_TYPE]: {
					schema: { type: "string", description: PARTS_DESCRIPTION },
					"x-afora-parts": part,
				},
			},
		},
	};
}

/** The parameter `name` of an input key (its schema in `property`): in the path, the query, a header or a cookie. */
function parameterOf(
	name: string,
	property: OpenAPISchema,
	where: "path" | "query" | "header" | "cookie",
	required: boolean,
): Obj {
	const { description, ...rest } = property;
	return {
		name,
		in: where,
		required: where === "path" || required,
		...(typeof description === "string" ? { description } : {}),
		schema: rest,
	};
}

/** The header of an `idempotent` operation. */
const IDEMPOTENCY_PARAMETER = {
	name: "Idempotency-Key",
	in: "header",
	required: false,
	description:
		"A new key for each call, such as a UUID. A call repeated with the same key and input gets the first answer, without running again.",
	schema: { type: "string", minLength: 1, maxLength: 255 },
} as const;

/** The header of a `versioned` operation. */
const IF_MATCH_PARAMETER = {
	name: "If-Match",
	in: "header",
	required: false,
	description:
		'The version the stored entity must have, as its ETag gives it ("3"). The same as the input version: another one stored is a 409.',
	schema: { type: "string" },
} as const;

function queryParametersOf(
	operation: OperationDescriptor,
	schema: OpenAPISchema,
): Obj[] {
	const required = new Set(schema.required ?? []);
	return Object.entries(schema.properties ?? {}).map(([name, property]) => {
		if (
			!isProperty(operation.input.properties[name]) ||
			!isScalarSchema(property)
		) {
			invalid(
				`${operation.id} uses a get/delete route, whose input becomes query parameters, but "${name}" is not a scalar; route it with method "post".`,
			);
		}
		return parameterOf(name, property, "query", required.has(name));
	});
}

/** Whether a key of the object `schema` is a file, or a list of files. */
function hasFile(schema: OpenAPISchema): boolean {
	return Object.values(schema.properties ?? {}).some(
		(property) =>
			property.format === "binary" || property.items?.format === "binary",
	);
}

/** `schema` without the keys in `keys` (the path parameters). */
function withoutKeys(
	schema: OpenAPISchema,
	keys: readonly string[],
): OpenAPISchema {
	if (keys.length === 0) return schema;
	const properties = { ...(schema.properties ?? {}) };
	for (const key of keys) delete properties[key];
	const required = (schema.required ?? []).filter((key) => !keys.includes(key));
	const { required: _, ...rest } = schema;
	return {
		...rest,
		properties,
		...(required.length > 0 ? { required } : {}),
	};
}

function requirementOf(requirement: SecurityRequirement): {
	[scheme: string]: string[];
} {
	return { [requirement.scheme]: [...(requirement.scopes ?? [])] };
}

/**
 * Builds an OpenAPI 3.1 document from the operations.
 *
 * Routes: `POST {basePath}/{kebab(command)}/{kebab(operation)}`, changed per
 * operation id with `route`; two operations on one method and path throw
 * `InvalidOutputStage`. A `{name}` segment of a path is a required path
 * parameter, the input key `name` (a scalar), left out of the body or query.
 * The `operationId` is the id with its dot as an underscore (`Users.register`
 * -> `Users_register`), unique or the build throws. `get` and `delete` send
 * the input as query parameters, which needs every input field to be a
 * scalar property; a `delete` with `body: true` sends it as a JSON body,
 * required only when a field left in it is. Responses: the `route` status (`200` by default; `204`
 * without content) with the response schema and the `responses` headers,
 * the same for each of the route `statuses` (chosen with `withStatus`),
 * `400` and `500` always, and the status of each declared error (`statusOf`:
 * `statuses` of the output, else 422); `requestId` adds its header to all of
 * them. Operations carry no repository dependencies, so `404` and `409`
 * appear only when an error that maps to them is declared. Records and
 * entities reachable from inputs and responses are named by class name in
 * `components.schemas`, beside `Problem` (RFC 9457). `security` gives
 * `components.securitySchemes`, the document `security` (`default`) and the
 * `security` of each operation. The `context` of an operation is
 * transport-specific and not part of the document; sinks that serve HTTP map
 * it (headers, middleware).
 */
export const openapi = sinkOf<OpenAPIDocument, OpenAPISinkOptions>({
	name: "openapi",
	validate,
	build: (operations, options, { output }) =>
		openapiDocumentOf(operations, options, output, false),
});

/**
 * The document of the `openapi` sink; with `negotiate`, that of an HTTP output
 * with `languages.negotiate`, which the sink alone cannot know of.
 * @internal
 */
export function openapiDocumentOf(
	operations: readonly OperationDescriptor[],
	options: OpenAPISinkOptions,
	output: StageContext["output"],
	negotiate: boolean,
): OpenAPIDocument {
	const routes = operationRoutes(operations, options);
	const requestIdHeader = requestIdHeaderOf(options);
	const security = options.security;

	const records = new Set<AnyRecordClass>();
	for (const operation of operations) {
		collectRecords(operation.input.properties, records);
		if (operation.parts !== undefined) {
			collectRecords(operation.parts.properties, records);
		}
		// A list response is collected from its item.
		collectRecords(
			responsePropertiesOf(operation.response) ?? {
				"": operation.response,
			},
			records,
		);
	}
	const models: Record<string, BlueprintField> = {};
	const classes = new Map<string, AnyRecordClass>();
	for (const record of records) {
		const name = recordNameOf(record);
		if (!COMPONENT_NAME.test(name) || name === "Problem") {
			invalid(
				`The record class "${name}" cannot be a component name; give the class a name that is not "Problem".`,
			);
		}
		if (classes.has(name)) {
			invalid(`Two record classes are named "${name}"; rename one.`);
		}
		classes.set(name, record);
		models[name] = record;
	}
	const languages = new Map(
		operations.map((operation) => [
			operation.id,
			operationLanguagesOf(operation, negotiate),
		]),
	);
	for (const operation of operations) {
		models[`${operation.id}#input`] = operation.input;
		models[`${operation.id}#response`] = operation.response;
		// A part is sent masked, as a response.
		if (operation.parts !== undefined) {
			models[`${operation.id}#parts#response`] = operation.parts;
		}
	}
	// A response is sent masked (`maskValueOf`), and described so.
	const { schemas } = componentsOf(
		models,
		"#/components/schemas/",
		(name) => name.endsWith("#response"),
		(name) => name.endsWith("#input"),
		(name) =>
			name.endsWith("#response") &&
			languages.get(name.slice(0, -"#response".length))?.oneLanguage === true,
	) as {
		schemas: Record<string, OpenAPISchema>;
	};

	const paths: Record<string, Record<string, unknown>> = {};
	const operationIds = new Set<string>();
	const components: Record<string, OpenAPISchema> = {};
	for (const name of classes.keys())
		components[name] = schemas[name] as OpenAPISchema;
	components.Problem = problemSchema(
		operations.some((operation) => operation.versioned === true),
		operations.some(({ errors }) => errors.some(({ name }) => name === LIMIT)),
	);

	for (const operation of operations) {
		const route = routes.get(operation.id) as OperationRoute;
		const { method, path } = route;
		const operationId = operation.id.replaceAll(".", "_");
		if (operationIds.has(operationId)) {
			invalid(`The operationId "${operationId}" is produced twice.`);
		}
		operationIds.add(operationId);
		const slot = paths[path] ?? {};
		paths[path] = slot;

		const full = schemas[`${operation.id}#input`] as OpenAPISchema;
		const required = new Set(full.required ?? []);
		const hasBody = route.body;
		// What is left for the body, or for the query of a get or delete.
		const input = withoutKeys(full, [
			...route.parameters,
			...(hasBody ? route.query : []),
			...Object.keys(route.requestHeaders),
			...Object.keys(route.cookies),
		]);
		const response = withoutKeys(
			schemas[`${operation.id}#response`] as OpenAPISchema,
			Object.keys(route.setCookies),
		);
		const hasInput = Object.keys(input.properties ?? {}).length > 0;
		const placed = (
			keys: Readonly<Record<string, string>>,
			where: "header" | "cookie",
		) =>
			Object.entries(keys).map(([key, name]) =>
				parameterOf(
					name,
					full.properties?.[key] as OpenAPISchema,
					where,
					required.has(key),
				),
			);
		const parameters = [
			...route.parameters.map((name) =>
				parameterOf(
					name,
					full.properties?.[name] as OpenAPISchema,
					"path",
					true,
				),
			),
			...(hasBody
				? route.query.map((name) =>
						parameterOf(
							name,
							full.properties?.[name] as OpenAPISchema,
							"query",
							required.has(name),
						),
					)
				: queryParametersOf(operation, input)),
			...placed(route.requestHeaders, "header"),
			...(operation.idempotent ? [IDEMPOTENCY_PARAMETER] : []),
			// A route that reads If-Match into an input key documents it there.
			...(operation.versioned &&
			!Object.values(route.requestHeaders).some(
				(name) => name.toLowerCase() === "if-match",
			)
				? [IF_MATCH_PARAMETER]
				: []),
			...placed(route.cookies, "cookie"),
			...(languages.get(operation.id)?.parameters ?? []),
		];
		const explicit = security?.operations?.[operation.id];
		const access = operation.access;
		const guarded = access !== undefined && access.public !== true;
		if (guarded && explicit === false) {
			invalid(
				`openapi.security.operations["${operation.id}"] is false, but ${operation.useCase} declares an access that the output enforces.`,
			);
		}
		// The scheme the declared access is documented under: the default
		// one, else the only one.
		const schemeNames = Object.keys(security?.schemes ?? {});
		const scheme =
			security?.default?.scheme ??
			(schemeNames.length === 1 ? schemeNames[0] : undefined);
		const requirement =
			explicit !== undefined
				? explicit
				: guarded && scheme !== undefined
					? { scheme, scopes: access.scopes ?? [] }
					: access?.public === true && security?.default
						? false
						: undefined;
		slot[method] = {
			operationId,
			summary: operation.id,
			...(operation.description ? { description: operation.description } : {}),
			...(operation.tags.length > 0 ? { tags: [...operation.tags] } : {}),
			...(operation.deprecated ? { deprecated: true } : {}),
			...(!hasBody || parameters.length > 0 ? { parameters } : {}),
			...(hasBody && hasInput
				? {
						requestBody: {
							// A delete may send no body when nothing in it is required.
							required:
								method !== "delete" || (input.required ?? []).length > 0,
							// A file is sent in a multipart body, as its binary string.
							content: {
								[hasFile(input) ? "multipart/form-data" : "application/json"]: {
									schema: input,
								},
							},
						},
					}
				: {}),
			responses: withParts(
				responsesOf(
					operation,
					output.statuses,
					response,
					route,
					requestIdHeader,
					languages.get(operation.id)?.headers ?? {},
				),
				schemas[`${operation.id}#parts#response`],
			),
			...(requirement === false
				? { security: [] }
				: requirement
					? { security: [requirementOf(requirement)] }
					: {}),
		};
	}

	return {
		openapi: "3.1.0",
		info: options.info,
		...(options.servers ? { servers: options.servers } : {}),
		...(security?.default
			? { security: [requirementOf(security.default)] }
			: {}),
		paths,
		components: {
			schemas: components,
			...(security ? { securitySchemes: security.schemes } : {}),
		},
	};
}
