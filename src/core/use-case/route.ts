import { isBlueprintList } from "../blueprint/list";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import type { OpenAPISchema } from "../openapi/types/openapi.interface";
import { isProperty } from "../property/is-property";
import { rawTypeOf } from "../schema/schema";
import type { AnyUseCaseResponse } from "./response";
import type {
	RouteCookie,
	RouteDeclaration,
	RouteMethod,
	RouteSuccessStatus,
} from "./types/route.interface";

const ROUTE_METHODS: readonly RouteMethod[] = [
	"get",
	"post",
	"put",
	"patch",
	"delete",
];
const ROUTE_SUCCESS_STATUSES: readonly RouteSuccessStatus[] = [
	200, 201, 202, 204,
];

const PARAMETER = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
/** A header name (an HTTP token), which a cookie name is too. */
export const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;

/** A path such as `/entries/{slug}`: `{name}` only as a whole segment, no `:`, `*`, query or spaces. */
export function isRoutePath(
	value: unknown,
	parameters = true,
): value is string {
	if (typeof value !== "string" || !value.startsWith("/")) return false;
	return value
		.split("/")
		.every(
			(segment) =>
				(parameters && PARAMETER.test(segment)) || !/[{}?#\s:*]/.test(segment),
		);
}

/** The names of the `{name}` segments of `path`, in order. */
export function parametersOfPath(path: string): string[] {
	const names: string[] = [];
	for (const segment of path.split("/")) {
		const name = PARAMETER.exec(segment)?.[1];
		if (name) names.push(name);
	}
	return names;
}

/**
 * Whether a JSON Schema describes a value that is neither an object nor a
 * list, nor a file (`format: "binary"`), which only a multipart body sends.
 */
export function isScalarSchema(schema: OpenAPISchema): boolean {
	if (schema.format === "binary") return false;
	const types = [schema.type ?? []].flat();
	return !types.some((type) => type === "object" || type === "array");
}

/**
 * Whether `name` is a key of `blueprint` that is a scalar property (no object,
 * no list). Read from the TypeBox schema of the property, whose `type` and
 * `format` are those of its OpenAPI schema, so that a client declaring a
 * contract does not load the OpenAPI walker.
 */
export function isScalarKey(blueprint: AnyBlueprint, name: string): boolean {
	if (!Object.hasOwn(blueprint.properties, name)) return false;
	const field = blueprint.properties[name] as BlueprintField;
	return (
		isProperty(field) &&
		isScalarSchema(rawTypeOf(field.type.schema) as OpenAPISchema)
	);
}

/**
 * Whether `status` can be one of the other statuses of a route: a 2xx with
 * a body (not 204 or 205), a 4xx or a 5xx, except 400 and 500, which every
 * operation has for its problems.
 */
function isChosenStatus(status: unknown): boolean {
	return (
		Number.isInteger(status) &&
		(((status as number) >= 200 &&
			(status as number) <= 299 &&
			status !== 204 &&
			status !== 205) ||
			((status as number) >= 400 &&
				(status as number) <= 599 &&
				status !== 400 &&
				status !== 500))
	);
}

/** Why a status of `statuses` is refused: the message of {@link statusesIssue}. */
const CHOSEN_STATUSES =
	"a 2xx with a body (not 204 or 205), a 4xx or a 5xx; not 1xx or 3xx, and not 400 or 500, which every operation keeps for its problems";

/**
 * Why `statuses` cannot be the other statuses of a route whose status is
 * `status` (named `where`), or `undefined`: distinct statuses that pass
 * {@link isChosenStatus}, without `status`.
 */
export function statusesIssue(
	statuses: unknown,
	status: number,
	where: string,
): string | undefined {
	if (!Array.isArray(statuses) || !statuses.every(isChosenStatus)) {
		return `Expected ${where} to be a list of statuses, each ${CHOSEN_STATUSES}.`;
	}
	if (new Set(statuses).size !== statuses.length) {
		return `${where} names a status twice.`;
	}
	if (statuses.includes(status)) {
		return `${where} names ${status}, the status of the route: list only the others.`;
	}
	return undefined;
}

type Obj = Record<string, unknown>;
function isObject(value: unknown): value is Obj {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ROUTE_KEYS = [
	"method",
	"path",
	"status",
	"statuses",
	"query",
	"headers",
	"cookie",
	"setCookie",
	"body",
	"cache",
];
const COOKIE_KEYS = [
	"name",
	"httpOnly",
	"secure",
	"sameSite",
	"path",
	"domain",
	"maxAge",
];

/** Why `cookie` cannot be the settings of a cookie, or `undefined`. */
function cookieIssue(cookie: unknown, where: string): string | undefined {
	if (!isObject(cookie) || typeof cookie.name !== "string") {
		return `Expected ${where} to be { name, httpOnly?, secure?, sameSite?, path?, domain?, maxAge? }.`;
	}
	for (const key of Object.keys(cookie)) {
		if (!COOKIE_KEYS.includes(key)) return `${where} has no option "${key}".`;
	}
	if (!HEADER_NAME.test(cookie.name)) {
		return `Expected ${where}.name to be the name of a cookie.`;
	}
	for (const key of ["httpOnly", "secure"]) {
		if (cookie[key] !== undefined && typeof cookie[key] !== "boolean") {
			return `Expected ${where}.${key} to be a boolean.`;
		}
	}
	if (
		cookie.sameSite !== undefined &&
		!["strict", "lax", "none"].includes(cookie.sameSite as string)
	) {
		return `Expected ${where}.sameSite to be "strict", "lax" or "none".`;
	}
	if (cookie.sameSite === "none" && cookie.secure === false) {
		return `${where}.sameSite "none" needs a secure cookie.`;
	}
	for (const key of ["path", "domain"]) {
		const value = cookie[key];
		if (
			value !== undefined &&
			(typeof value !== "string" || value === "" || /[;\s]/.test(value))
		) {
			return `Expected ${where}.${key} to be text without ";" or spaces.`;
		}
	}
	if (
		cookie.maxAge !== undefined &&
		(!Number.isInteger(cookie.maxAge) || (cookie.maxAge as number) < 0)
	) {
		return `Expected ${where}.maxAge to be a whole number of seconds, 0 or more.`;
	}
	return undefined;
}

/**
 * The frozen, normalized declaration of `route` for a use case whose input is
 * `blueprint` (the method in lower case), or the reason it is not valid.
 */
export function routeDeclarationOf(
	route: unknown,
	blueprint: AnyBlueprint,
	response: AnyUseCaseResponse,
): RouteDeclaration | string {
	if (!isObject(route)) {
		return "Expected route to be { method, path?, status?, statuses?, query?, headers?, cookie?, setCookie?, body?, cache? }.";
	}
	for (const key of Object.keys(route)) {
		if (!ROUTE_KEYS.includes(key)) return `route has no option "${key}".`;
	}
	const method =
		typeof route.method === "string" ? route.method.toLowerCase() : undefined;
	if (!(ROUTE_METHODS as readonly unknown[]).includes(method)) {
		return `Expected route.method to be one of ${ROUTE_METHODS.join(", ")}.`;
	}
	const {
		path,
		status,
		statuses,
		query,
		headers,
		cookie,
		setCookie,
		body,
		cache,
	} = route;
	if (cache !== undefined && cache !== "no-store") {
		return 'Expected route.cache to be "no-store".';
	}
	if (body !== undefined) {
		if (typeof body !== "boolean") {
			return "Expected route.body to be a boolean.";
		}
		if (method !== "delete") {
			return method === "get"
				? "route.body is only for a delete route: a get route never reads a body."
				: `route.body is only for a delete route: a ${method} route always reads a body.`;
		}
	}
	/** Each input key and the place it is read from. */
	const places = new Map<string, string>();
	const place = (key: string, where: string): string | undefined => {
		const taken = places.get(key);
		if (taken !== undefined) {
			return `route reads the input key "${key}" from two places: ${taken} and ${where}.`;
		}
		if (!isScalarKey(blueprint, key)) {
			return `route reads "${key}" from ${where}, but it is not a scalar key of the input.`;
		}
		places.set(key, where);
		return undefined;
	};
	if (path !== undefined) {
		if (!isRoutePath(path)) {
			return 'Expected route.path to start with "/", with parameters only as whole "{name}" segments and no query.';
		}
		for (const name of parametersOfPath(path)) {
			const bad = place(name, "the path");
			if (bad) return bad;
		}
	}
	if (
		status !== undefined &&
		!(ROUTE_SUCCESS_STATUSES as readonly unknown[]).includes(status)
	) {
		return `Expected route.status to be one of ${ROUTE_SUCCESS_STATUSES.join(", ")}.`;
	}
	if (statuses !== undefined) {
		const bad = statusesIssue(
			statuses,
			(status as number | undefined) ?? 200,
			"route.statuses",
		);
		if (bad) return bad;
	}
	if (query !== undefined) {
		if (!Array.isArray(query) || query.some((key) => typeof key !== "string")) {
			return "Expected route.query to be a list of input keys.";
		}
		for (const key of query as string[]) {
			const bad = place(key, "the query");
			if (bad) return bad;
		}
	}
	for (const [option, value, where] of [
		["headers", headers, "a header"],
		["cookie", cookie, "a cookie"],
	] as const) {
		if (value === undefined) continue;
		if (!isObject(value)) {
			return `Expected route.${option} to map input keys to names.`;
		}
		const names = new Set<string>();
		for (const [key, name] of Object.entries(value)) {
			if (typeof name !== "string" || !HEADER_NAME.test(name)) {
				return `Expected route.${option}["${key}"] to be the name of ${where}.`;
			}
			const bad = place(key, where);
			if (bad) return bad;
			const folded = option === "headers" ? name.toLowerCase() : name;
			if (names.has(folded)) {
				return `route.${option} reads "${name}" into two input keys.`;
			}
			names.add(folded);
		}
	}
	if (setCookie !== undefined) {
		if (isBlueprintList(response)) {
			return "route.setCookie sends response keys, and a list response has none: respond with a blueprint to set cookies.";
		}
		if (!isObject(setCookie)) {
			return "Expected route.setCookie to map response keys to cookies.";
		}
		const names = new Set<string>();
		for (const [key, settings] of Object.entries(setCookie)) {
			if (!isScalarKey(response, key)) {
				return `route.setCookie sends "${key}", which is not a scalar key of the response.`;
			}
			const bad = cookieIssue(settings, `route.setCookie["${key}"]`);
			if (bad) return bad;
			const { name } = settings as RouteCookie;
			if (names.has(name)) {
				return `route.setCookie sets the cookie "${name}" from two response keys.`;
			}
			names.add(name);
		}
	}
	return Object.freeze({
		method: method as RouteMethod,
		...(path === undefined ? {} : { path: path as string }),
		...(status === undefined ? {} : { status: status as RouteSuccessStatus }),
		...(statuses === undefined
			? {}
			: { statuses: Object.freeze([...(statuses as number[])]) }),
		...(body === undefined ? {} : { body: body as boolean }),
		...(cache === undefined ? {} : { cache: "no-store" as const }),
		...(query === undefined
			? {}
			: { query: Object.freeze([...(query as string[])]) }),
		...(headers === undefined
			? {}
			: {
					headers: Object.freeze(
						Object.fromEntries(
							Object.entries(headers as Record<string, string>).map(
								([key, name]) => [key, name.toLowerCase()],
							),
						),
					),
				}),
		...(cookie === undefined
			? {}
			: { cookie: Object.freeze({ ...(cookie as Record<string, string>) }) }),
		...(setCookie === undefined
			? {}
			: {
					setCookie: Object.freeze(
						Object.fromEntries(
							Object.entries(setCookie as Record<string, RouteCookie>).map(
								([key, settings]) => [key, Object.freeze({ ...settings })],
							),
						),
					),
				}),
	}) as RouteDeclaration;
}
