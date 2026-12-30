import { issue } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

type Path = readonly (string | number)[];

const METHODS = ["get", "post", "put", "patch", "delete"];
const STATUSES = [200, 201, 202, 204];
const PARAMETER = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/;
const TOKEN = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/;
const PRINCIPAL_VALUE = /^(subject|scopes|claims\.[^.]+)$/;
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

/** The keys a use case has, when the spec knows them. */
export interface KnownKeys {
	readonly input?: readonly string[];
	readonly response?: readonly string[];
	/** The response is a list, which has no keys. */
	readonly listResponse?: boolean;
	readonly context?: readonly string[];
}

function isPath(value: unknown): value is string {
	if (typeof value !== "string" || !value.startsWith("/")) return false;
	return value
		.split("/")
		.every((segment) => PARAMETER.test(segment) || !/[{}?#\s:*]/.test(segment));
}

/**
 * Checks the `route` of a use case as `useCaseOf` will: its shape, and that
 * each key it places is a key of the input (or of the response, for
 * `setCookie`) when `known` has them. Whether a key is a scalar is checked
 * by the generated code, when it loads.
 */
export function checkRoute(
	route: unknown,
	path: Path,
	known: KnownKeys,
	issues: SpecIssue[],
): void {
	const bad = (at: Path, message: string) =>
		issues.push(issue(at, "invalid_route", message));
	if (!isObject(route)) {
		bad(
			path,
			'"route" is { "method", "path"?, "status"?, "statuses"?, "query"?, "headers"?, "cookie"?, "setCookie"?, "body"?, "cache"? }.',
		);
		return;
	}
	for (const key of Object.keys(route)) {
		if (!ROUTE_KEYS.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid in a route. Valid keys: ${ROUTE_KEYS.join(", ")}.`,
					{ name: key, among: ROUTE_KEYS },
				),
			);
		}
	}
	if (
		typeof route.method !== "string" ||
		!METHODS.includes(route.method.toLowerCase())
	) {
		bad([...path, "method"], `"method" is one of ${METHODS.join(", ")}.`);
	}
	if (route.cache !== undefined && route.cache !== "no-store") {
		bad([...path, "cache"], '"cache" is "no-store".');
	}
	if (route.body !== undefined) {
		const method =
			typeof route.method === "string" ? route.method.toLowerCase() : "";
		if (typeof route.body !== "boolean") {
			bad([...path, "body"], '"body" must be a boolean.');
		} else if (METHODS.includes(method) && method !== "delete") {
			bad(
				[...path, "body"],
				method === "get"
					? '"body" is only for a delete route: a get route never reads a body.'
					: `"body" is only for a delete route: a ${method} route always reads a body.`,
			);
		}
	}
	const placed = new Map<string, string>();
	const place = (key: string, where: string, at: Path) => {
		const taken = placed.get(key);
		if (taken !== undefined) {
			bad(
				at,
				`The input key "${key}" is read from two places: ${taken} and ${where}.`,
			);
			return;
		}
		placed.set(key, where);
		if (known.input && !known.input.includes(key)) {
			bad(
				at,
				`"${key}" is not a key of the input. Input keys: ${known.input.join(", ") || "(none)"}.`,
			);
		}
	};
	if (route.path !== undefined) {
		if (!isPath(route.path)) {
			bad(
				[...path, "path"],
				'"path" starts with "/", with parameters only as whole "{name}" segments and no query.',
			);
		} else {
			for (const segment of route.path.split("/")) {
				const name = PARAMETER.exec(segment)?.[1];
				if (name) place(name, "the path", [...path, "path"]);
			}
		}
	}
	if (
		route.status !== undefined &&
		!STATUSES.includes(route.status as number)
	) {
		bad([...path, "status"], `"status" is one of ${STATUSES.join(", ")}.`);
	}
	if (route.statuses !== undefined) {
		const statuses = route.statuses;
		const status = (route.status as number | undefined) ?? 200;
		if (
			!Array.isArray(statuses) ||
			!statuses.every(
				(value) =>
					Number.isInteger(value) &&
					((value >= 200 && value <= 299 && value !== 204 && value !== 205) ||
						(value >= 400 && value <= 599 && value !== 400 && value !== 500)),
			)
		) {
			bad(
				[...path, "statuses"],
				'"statuses" is a list of statuses, each a 2xx with a body (not 204 or 205), a 4xx or a 5xx, but not 400 or 500 (kept for problems), e.g. [503].',
			);
		} else if (new Set(statuses).size !== statuses.length) {
			bad([...path, "statuses"], '"statuses" names a status twice.');
		} else if (statuses.includes(status)) {
			bad(
				[...path, "statuses"],
				`"statuses" names ${status}, the status of the route: list only the others.`,
			);
		}
	}
	if (route.query !== undefined) {
		if (
			!Array.isArray(route.query) ||
			route.query.some((key) => typeof key !== "string")
		) {
			bad([...path, "query"], '"query" is a list of input keys.');
		} else {
			for (const [index, key] of (route.query as string[]).entries()) {
				place(key, "the query", [...path, "query", index]);
			}
		}
	}
	for (const [option, where] of [
		["headers", "a header"],
		["cookie", "a cookie"],
	] as const) {
		const value = route[option];
		if (value === undefined) continue;
		if (!isObject(value)) {
			bad([...path, option], `"${option}" maps input keys to names.`);
			continue;
		}
		for (const [key, name] of Object.entries(value)) {
			if (typeof name !== "string" || !TOKEN.test(name)) {
				bad([...path, option, key], `"${key}" must name ${where}.`);
			}
			place(key, where, [...path, option, key]);
		}
	}
	if (route.setCookie !== undefined) {
		if (!isObject(route.setCookie)) {
			bad([...path, "setCookie"], '"setCookie" maps response keys to cookies.');
			return;
		}
		if (known.listResponse) {
			bad(
				[...path, "setCookie"],
				'"setCookie" sends response keys, and a list response has none: respond with a blueprint to set cookies.',
			);
			return;
		}
		for (const [key, cookie] of Object.entries(route.setCookie)) {
			const at = [...path, "setCookie", key];
			if (known.response && !known.response.includes(key)) {
				bad(
					at,
					`"${key}" is not a key of the response. Response keys: ${known.response.join(", ") || "(none)"}.`,
				);
			}
			if (
				!isObject(cookie) ||
				typeof cookie.name !== "string" ||
				!TOKEN.test(cookie.name)
			) {
				bad(
					at,
					'A cookie is { "name", "httpOnly"?, "secure"?, "sameSite"?, "path"?, "domain"?, "maxAge"? }.',
				);
				continue;
			}
			for (const option of Object.keys(cookie)) {
				if (!COOKIE_KEYS.includes(option)) {
					issues.push(
						issue(
							[...at, option],
							"unknown_key",
							`"${option}" is not valid in a cookie. Valid keys: ${COOKIE_KEYS.join(", ")}.`,
							{ name: option, among: COOKIE_KEYS },
						),
					);
				}
			}
			if (
				cookie.sameSite !== undefined &&
				!["strict", "lax", "none"].includes(cookie.sameSite as string)
			) {
				bad([...at, "sameSite"], '"sameSite" is "strict", "lax" or "none".');
			}
			for (const option of ["httpOnly", "secure"]) {
				if (
					cookie[option] !== undefined &&
					typeof cookie[option] !== "boolean"
				) {
					bad([...at, option], `"${option}" must be a boolean.`);
				}
			}
			if (
				cookie.maxAge !== undefined &&
				(!Number.isInteger(cookie.maxAge) || (cookie.maxAge as number) < 0)
			) {
				bad(
					[...at, "maxAge"],
					'"maxAge" is a whole number of seconds, 0 or more.',
				);
			}
		}
	}
}

const ACCESS_KEYS = [
	"public",
	"scopes",
	"owner",
	"context",
	"tenant",
	"verified",
	"secondFactor",
	"flag",
];

/**
 * Whether the entry `key: value` of the `access` of a resource is of one
 * access for all of it, not the access of an operation: an operation may be
 * named "flag", and the flag of one access is text.
 */
export const isAccessEntry = ([key, value]: [string, unknown]): boolean =>
	ACCESS_KEYS.includes(key) && (key !== "flag" || typeof value === "string");

/**
 * Checks the `access` of a use case as `useCaseOf` will: its shape, the
 * input key of `owner` and the context keys of `context` and `tenant` when `known` has
 * them.
 */
export function checkAccess(
	access: unknown,
	path: Path,
	known: KnownKeys,
	issues: SpecIssue[],
): void {
	const bad = (at: Path, message: string) =>
		issues.push(issue(at, "invalid_access", message));
	if (!isObject(access)) {
		bad(
			path,
			'"access" is { "public": true } or { "scopes"?, "owner"?, "context"?, "tenant"?, "verified"?, "secondFactor"? }, with "flag"? in either.',
		);
		return;
	}
	for (const key of Object.keys(access)) {
		if (!ACCESS_KEYS.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid in an access. Valid keys: ${ACCESS_KEYS.join(", ")}.`,
					{ name: key, among: ACCESS_KEYS },
				),
			);
		}
	}
	if (access.public !== undefined && typeof access.public !== "boolean") {
		bad([...path, "public"], '"public" must be a boolean.');
	}
	if (access.public === true) {
		if (Object.keys(access).some((key) => key !== "public" && key !== "flag")) {
			bad(
				path,
				'"public": true takes no other option but "flag": anyone may call the use case.',
			);
		}
		return;
	}
	const { scopes, owner, context, tenant, verified, secondFactor } = access;
	if (secondFactor !== undefined && secondFactor !== true) {
		bad(
			[...path, "secondFactor"],
			'"secondFactor" must be true: the caller signed in with a second factor. Leave it out otherwise.',
		);
	}
	if (verified !== undefined && verified !== true) {
		bad(
			[...path, "verified"],
			'"verified" must be true: the caller has a verified email. Leave it out otherwise.',
		);
	}
	if (
		scopes !== undefined &&
		(!Array.isArray(scopes) ||
			scopes.some((scope) => typeof scope !== "string" || scope === "") ||
			new Set(scopes).size !== scopes.length)
	) {
		bad([...path, "scopes"], '"scopes" must be distinct, non-empty strings.');
	}
	if (owner !== undefined) {
		if (
			!isObject(owner) ||
			typeof owner.input !== "string" ||
			Object.keys(owner).some((key) => key !== "input" && key !== "claim") ||
			(owner.claim !== undefined &&
				(typeof owner.claim !== "string" || owner.claim === ""))
		) {
			bad([...path, "owner"], '"owner" is { "input", "claim"? }.');
		} else if (known.input && !known.input.includes(owner.input)) {
			bad(
				[...path, "owner", "input"],
				`"${owner.input}" is not a key of the input. Input keys: ${known.input.join(", ") || "(none)"}.`,
			);
		}
	}
	if (tenant !== undefined) {
		const at = [...path, "tenant"];
		if (
			!isObject(tenant) ||
			typeof tenant.context !== "string" ||
			tenant.context === "" ||
			Object.keys(tenant).join() !== "context"
		) {
			bad(
				at,
				'"tenant" is { "context" }: the context key that gives the tenant the "scopes" are held in.',
			);
		} else if (known.context && !known.context.includes(tenant.context)) {
			bad(
				[...at, "context"],
				known.context.length > 0
					? `"${tenant.context}" is not a key of the context. Context keys: ${known.context.join(", ")}.`
					: `"${tenant.context}" needs a context: the use case declares none.`,
			);
		}
		if (scopes === undefined || (Array.isArray(scopes) && !scopes.length)) {
			bad(
				at,
				'"tenant" says where the caller holds the "scopes": list at least one scope.',
			);
		}
	}
	if (context !== undefined) {
		if (!isObject(context)) {
			bad(
				[...path, "context"],
				'"context" maps context keys to "subject", "scopes" or "claims.<name>".',
			);
			return;
		}
		for (const [key, value] of Object.entries(context)) {
			if (typeof value !== "string" || !PRINCIPAL_VALUE.test(value)) {
				bad(
					[...path, "context", key],
					`"${key}" must be "subject", "scopes" or "claims.<name>".`,
				);
			}
			if (known.context && !known.context.includes(key)) {
				bad(
					[...path, "context", key],
					known.context.length > 0
						? `"${key}" is not a key of the context. Context keys: ${known.context.join(", ")}.`
						: `"${key}" needs a context: the use case declares none.`,
				);
			}
		}
	}
}
