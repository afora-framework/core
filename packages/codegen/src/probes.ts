/**
 * `{ "generic": "health" }` and `{ "generic": "ready" }`: the standard use
 * cases a platform calls (`healthCheckOf`, `readinessCheckOf`). They are the
 * only standard ones made for no repository.
 */
import { checkAccess, checkRoute } from "./route";
import type { SpecIssue } from "./spec/types";

type Obj = Record<string, unknown>;
type Path = readonly (string | number)[];

const DEFAULT_PATHS = { health: "/health", ready: "/ready" } as const;

/** The name in the core of what makes each probe. */
export const PROBE_FACTORIES = {
	health: "healthCheckOf",
	ready: "readinessCheckOf",
} as const;

export type ProbeKind = keyof typeof PROBE_FACTORIES;

/** Whether a use case declaration is one of the probes. */
export const isProbeKind = (generic: unknown): generic is ProbeKind =>
	generic === "health" || generic === "ready";

const isObject = (value: unknown): value is Obj =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const KEYS = [
	"generic",
	"options",
	"description",
	"tags",
	"deprecated",
	"presentation",
	"route",
	"access",
];

/** What a probe declaration says that is not valid. */
export function checkProbe(spec: Obj, path: Path, issues: SpecIssue[]): void {
	const report = (at: Path, code: string, message: string) =>
		issues.push({ path: at, code, message });
	for (const key of Object.keys(spec)) {
		if (KEYS.includes(key)) continue;
		report(
			[...path, key],
			"unknown_key",
			`"${key}" is not valid in "${spec.generic}", which is made for no repository. Valid keys: ${KEYS.join(", ")}.`,
		);
	}
	const { options } = spec;
	if (options !== undefined) {
		const allowed = spec.generic === "ready" ? ["timeoutMs"] : [];
		const timeout = isObject(options) ? options.timeoutMs : undefined;
		if (
			!isObject(options) ||
			Object.keys(options).some((key) => !allowed.includes(key)) ||
			(timeout !== undefined &&
				!(
					Number.isInteger(timeout) &&
					(timeout as number) >= 1 &&
					(timeout as number) <= 60_000
				))
		) {
			report(
				[...path, "options"],
				"invalid_option",
				spec.generic === "ready"
					? '"options" of "ready" is { "timeoutMs"? }: 1 to 60000 milliseconds.'
					: '"health" has no options.',
			);
		}
	}
	if (spec.route !== undefined) {
		checkRoute(spec.route, [...path, "route"], {}, issues);
	}
	if (spec.access !== undefined) {
		checkAccess(spec.access, [...path, "access"], {}, issues);
	}
}

/**
 * The route a probe declaration gives, or `undefined` for its default,
 * `GET /health` or `GET /ready`: the statuses of readiness are its own.
 */
function declaredRoute(kind: ProbeKind, route: unknown): Obj | undefined {
	if (!isObject(route)) return undefined;
	const { statuses, ...rest } = route;
	const own =
		kind === "ready" && Array.isArray(statuses)
			? statuses.filter((status) => status !== 503)
			: statuses;
	const plain =
		String(rest.method).toLowerCase() === "get" &&
		rest.path === DEFAULT_PATHS[kind] &&
		(rest.status === undefined || rest.status === 200) &&
		(!Array.isArray(own) || own.length === 0) &&
		Object.keys(rest).every((key) =>
			["method", "path", "status"].includes(key),
		);
	return plain ? undefined : { ...route };
}

/** The canonical declaration of a probe: without what is its default. */
export function canonicalProbe(value: Obj): Obj {
	const kind = value.generic as ProbeKind;
	const route = declaredRoute(kind, value.route);
	const { access, options, tags, description, deprecated } = value;
	const open = isObject(access) && access.public === true;
	return {
		generic: kind,
		...(isObject(options) && Object.keys(options).length > 0
			? { options: { ...options } }
			: {}),
		...(typeof description === "string" ? { description } : {}),
		...(Array.isArray(tags) && tags.length > 0 ? { tags: [...tags] } : {}),
		...(deprecated === true ? { deprecated: true } : {}),
		...(route === undefined ? {} : { route }),
		...(access === undefined || open ? {} : { access }),
	};
}
