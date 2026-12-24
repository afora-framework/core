import {
	readinessProbeOf,
	setAsksReadiness,
	setProbe,
} from "../../core/use-case/readiness";
import { withStatus } from "../../core/use-case/status";
import type { AccessDeclaration } from "../../core/use-case/types/access.interface";
import type { RouteDeclaration } from "../../core/use-case/types/route.interface";
import {
	InvalidUseCaseDeclaration,
	type StepsUseCaseConstructor,
	useCaseOf,
} from "../../core/use-case/use-case";
import { blueprintOf } from "../blueprint";

/** What `healthCheckOf` takes; every option has a default. */
export interface HealthCheckOptions {
	/** The name of the use case, `"HealthCheck"` by default. */
	readonly name?: string;
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly deprecated?: boolean;
	/** `GET /health` by default (`GET /ready` for readiness). */
	readonly route?: RouteDeclaration;
	/** `{ public: true }` by default: a platform has no token. */
	readonly access?: AccessDeclaration;
}

/** What `readinessCheckOf` takes. */
export interface ReadinessCheckOptions extends HealthCheckOptions {
	/** How long each provider gets to answer, in milliseconds; 2000 by default. */
	readonly timeoutMs?: number;
}

const HEALTH_KEYS = [
	"name",
	"description",
	"tags",
	"deprecated",
	"route",
	"access",
];
const Nothing = blueprintOf(() => ({}));
const Alive = blueprintOf((ctx) => ({ status: ctx.string }));
const Answered = blueprintOf((ctx) => ({
	status: ctx.string,
	failed: ctx.listOf(ctx.string),
}));

/** The class `healthCheckOf` makes. */
export type HealthCheckClass = StepsUseCaseConstructor<
	typeof Nothing.properties,
	typeof Alive.properties,
	Record<never, never>
>;

/** The class `readinessCheckOf` makes. */
export type ReadinessCheckClass = StepsUseCaseConstructor<
	typeof Nothing.properties,
	typeof Answered.properties,
	Record<never, never>
>;

function checkOptions(
	source: string,
	options: object,
	keys: readonly string[],
): void {
	const unknown = Object.keys(options).find((key) => !keys.includes(key));
	if (unknown !== undefined) {
		throw new InvalidUseCaseDeclaration({
			source,
			details: { reason: `it has no option "${unknown}"` },
		});
	}
}

const metadataOf = (options: HealthCheckOptions, path: `/${string}`) => ({
	access: options.access ?? ({ public: true } as const),
	route: options.route ?? ({ method: "get", path } as const),
	...(options.description === undefined
		? {}
		: { description: options.description }),
	...(options.tags === undefined ? {} : { tags: options.tags }),
	...(options.deprecated === undefined
		? {}
		: { deprecated: options.deprecated }),
});

/**
 * The use case that says the process is up: `GET /health` answers
 * `{ status: "ok" }` and asks nothing of anything, so a database that is away
 * does not make the platform restart the process.
 *
 * @example
 * ```ts
 * import { commandOf, healthCheckOf, readinessCheckOf } from "@afora/core";
 *
 * const Probes = commandOf({
 * 	name: "Probes",
 * 	useCases: { health: healthCheckOf(), ready: readinessCheckOf() },
 * });
 * ```
 */
export function healthCheckOf(
	options: HealthCheckOptions = {},
): HealthCheckClass {
	const name = options.name ?? "HealthCheck";
	checkOptions(name, options, HEALTH_KEYS);
	const metadata = metadataOf(options, "/health");
	const HealthCheck = class extends useCaseOf({
		...metadata,
		name,
		blueprint: Nothing,
		response: Alive,
	}) {
		override async execute() {
			return { status: "ok" };
		}
	};
	setProbe(HealthCheck, { kind: "health" });
	return HealthCheck as unknown as HealthCheckClass;
}

/**
 * The use case that says the application can take requests: `GET /ready` asks
 * each provider the application declares (its `ping`), each with a time
 * limit, and answers 200 `{ status: "ready", failed: [] }` or 503
 * `{ status: "unavailable", failed: [name, …] }`, with the name of each that
 * did not answer and never its error. It answers 503 before `app.start()` and
 * after `app.stop()`, naming `"application"`.
 */
export function readinessCheckOf(
	options: ReadinessCheckOptions = {},
): ReadinessCheckClass {
	const name = options.name ?? "ReadinessCheck";
	checkOptions(name, options, [...HEALTH_KEYS, "timeoutMs"]);
	const timeoutMs = options.timeoutMs ?? 2000;
	if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) {
		throw new InvalidUseCaseDeclaration({
			source: name,
			details: {
				reason: "timeoutMs is a whole number of milliseconds, 1 to 60000",
			},
		});
	}
	const metadata = metadataOf(options, "/ready");
	const ReadinessCheck = class extends useCaseOf({
		...metadata,
		route: { ...metadata.route, statuses: [503] },
		name,
		blueprint: Nothing,
		response: Answered,
	}) {
		override async execute() {
			const probe = readinessProbeOf(this.constructor);
			const failed = probe ? await probe(timeoutMs) : ["application"];
			const answer = {
				status: failed.length === 0 ? "ready" : "unavailable",
				failed: [...failed],
			};
			return failed.length === 0 ? answer : withStatus(503, answer);
		}
	};
	setAsksReadiness(ReadinessCheck);
	setProbe(ReadinessCheck, {
		kind: "ready",
		...(options.timeoutMs === undefined ? {} : { timeoutMs }),
	});
	return ReadinessCheck as unknown as ReadinessCheckClass;
}
