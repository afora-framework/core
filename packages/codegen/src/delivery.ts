import { repositoriesReached } from "./derive";
import { type Decl, issue, type Scope, usableProviderKeys } from "./scope";
import { isObject } from "./spec/field";
import type {
	DeliverySpec,
	DurationSpec,
	QueueSpec,
	ResolvedSpec,
	SpecIssue,
} from "./spec/types";

/** The names the generated repository of deliveries and its entity are registered under. */
export const DELIVERIES = "Deliveries";
export const DELIVERY = "Delivery";

/** The index of `Deliveries`, for the table of a provider that makes its own. */
export const DELIVERY_INDEXES = {
	byDue: { where: ["queue", "status"], orderBy: "dueAt" },
} as const;

/** The built-in event policies that store deliveries in the transaction of the command. */
const STORING: ReadonlySet<string> = new Set(["outboxEvents"]);

/** The units of a duration, in their canonical order, in seconds. */
const UNITS = { days: 86_400, hours: 3600, minutes: 60, seconds: 1 } as const;

/** The longest retention, 100 years, as the core has it. */
const MAX_DAYS = 36_500;

const KEYS = ["provider", "retention"];

const REMOVED_QUEUES =
	"delivery.queues was removed: declare the queue in `queues`.";

/** The labels of the extended specs that declare `delivery`, at any depth, each once, those `matching` says. */
function inheritedFrom(
	scope: Scope,
	matching: (delivery: unknown) => boolean = () => true,
): string[] {
	const found = new Map<ResolvedSpec, string>();
	const seen = new Set<ResolvedSpec>();
	const visit = (resolved: ResolvedSpec, ref: string): void => {
		if (seen.has(resolved)) return;
		seen.add(resolved);
		for (const [child, spec] of Object.entries(resolved.extends ?? {})) {
			visit(spec, child);
		}
		const delivery = resolved.spec?.delivery;
		if (delivery !== undefined && matching(delivery)) {
			found.set(resolved, resolved.spec?.name ?? ref);
		}
	};
	for (const [ref, resolved] of scope.extended) visit(resolved, ref);
	return [...found.values()];
}

/** Whether the application has where to store deliveries: a `delivery` of its own, or an inherited one. */
export const declaresDelivery = (
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
): boolean => input.delivery !== undefined || inheritedFrom(scope).length > 0;

/** ISO 8601 with an offset, as the core reads the date of a job. */
const DATE_TIME =
	/^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i;

/** Whether `value` is a date and time with its offset, of a day that exists. */
export function isDateTime(value: unknown): boolean {
	const day =
		typeof value === "string" ? DATE_TIME.exec(value)?.[1] : undefined;
	if (day === undefined) return false;
	const midnight = new Date(`${day}T00:00:00Z`);
	return (
		!Number.isNaN(midnight.getTime()) &&
		!Number.isNaN(Date.parse(value as string)) &&
		midnight.toISOString().slice(0, 10) === day
	);
}

/** Why `value` is not a duration, or `undefined`. */
export function durationProblem(
	value: unknown,
	example = '{ "minutes": 5 }',
): string | undefined {
	if (!isObject(value) || Object.keys(value).length === 0) {
		return `Expected a duration, e.g. ${example}.`;
	}
	for (const [unit, amount] of Object.entries(value)) {
		if (!Object.hasOwn(UNITS, unit)) {
			return `"${unit}" is not a unit of a duration (${Object.keys(UNITS).join(", ")}).`;
		}
		if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
			return `${unit} must be a positive number.`;
		}
	}
	return undefined;
}

/**
 * Why `value` is not a duration of 100 years at most, as the core caps the
 * lease and the backoff of a job, or `undefined`.
 */
export function cappedDurationProblem(value: unknown): string | undefined {
	const problem = durationProblem(value);
	if (problem !== undefined) return problem;
	const seconds = Object.entries(value as object).reduce(
		(sum, [unit, amount]) => sum + amount * UNITS[unit as keyof typeof UNITS],
		0,
	);
	return seconds > MAX_DAYS * UNITS.days
		? `A duration is 100 years at most: { "days": ${MAX_DAYS} }.`
		: undefined;
}

/** Why `retention` is not a duration from one day to 100 years, or `undefined`. */
function retentionProblem(retention: unknown): string | undefined {
	const problem = durationProblem(retention, '{ "days": 7 }');
	if (problem !== undefined) return problem;
	const seconds = Object.entries(retention as object).reduce(
		(sum, [unit, amount]) => sum + amount * UNITS[unit as keyof typeof UNITS],
		0,
	);
	if (seconds < UNITS.days) {
		return 'Deliveries are kept for one day at least: { "days": 1 }.';
	}
	return seconds > MAX_DAYS * UNITS.days
		? `Deliveries are kept for 100 years at most: { "days": ${MAX_DAYS} }.`
		: undefined;
}

/**
 * The instance of a provider written as `given`, or by default: a key of
 * `providers` or the default of the application, which the generated code
 * makes once; anything else is made in place, for its own repository.
 */
function instanceOf(
	given: unknown,
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
): string | undefined {
	const provider = given ?? input.provider;
	if (typeof provider === "string" && scope.providerKeys.has(provider)) {
		return `"${provider}"`;
	}
	if (given !== undefined) return "a provider of its own";
	// The default may be that of an extended spec.
	return provider === undefined ? undefined : "the provider of the application";
}

/** Reports the repositories a command that stores deliveries reaches on another provider than theirs. */
export function checkSameProvider(
	command: Decl,
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (!isObject(input.delivery) || !isObject(command.spec.useCases)) return;
	const stored = instanceOf(input.delivery.provider, input, scope);
	if (stored === undefined) return;
	const useCases = Object.values(command.spec.useCases).filter(
		(name): name is string => typeof name === "string",
	);
	for (const repository of repositoriesReached(useCases, scope)) {
		if (repository.via !== undefined) continue;
		const used = instanceOf(repository.spec.provider, input, scope);
		if (used === undefined || used === stored) continue;
		issues.push(
			issue(
				["delivery"],
				"invalid_delivery",
				`The command "${command.name}" stores its deliveries in the transaction of its repositories, so both need one provider: "delivery" uses ${stored}, and "${repository.name}" ${used}.`,
			),
		);
		return;
	}
}

/**
 * Checks the top-level `delivery` (`{ "provider"?, "retention"?, "queues"? }`), which
 * generates the repository `Deliveries`, and that every command whose policy
 * stores deliveries has it, runs in a transaction and reaches repositories of
 * its provider. A provider whose instance the spec does not tell (an inherited
 * repository or `delivery`), and a policy of the catalog given to codegen, are
 * checked when the application is declared.
 */
export function checkDelivery(
	input: Readonly<Record<string, unknown>>,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { delivery } = input;
	const inherited = inheritedFrom(scope);
	if (delivery !== undefined) checkSetting(delivery, scope, issues);
	// Its application is refused on load, so this one would not start either.
	for (const name of inheritedFrom(
		scope,
		(each) => isObject(each) && each.queues !== undefined,
	)) {
		issues.push(
			issue(["extends"], "unknown_key", `"${name}": ${REMOVED_QUEUES}`),
		);
	}
	if (inherited.length + (delivery === undefined ? 0 : 1) > 1) {
		issues.push(
			issue(
				delivery === undefined ? ["extends"] : ["delivery"],
				"delivery_conflict",
				`An application has one "delivery", and ${inherited.map((name) => `"${name}"`).join(", ")} ${inherited.length > 1 ? "declare" : "declares"} it already: keep one.`,
			),
		);
	}
	if (delivery !== undefined || inherited.length > 0) {
		for (const name of [DELIVERIES, DELIVERY]) {
			const decl = scope.decls.get(name);
			if (decl === undefined) continue;
			issues.push(
				issue(
					["delivery"],
					"name_collision",
					`"delivery" generates ${DELIVERIES} and registers the entity ${DELIVERY}: rename the ${decl.kind} "${name}".`,
				),
			);
		}
	}
	for (const decl of scope.decls.values()) {
		if (decl.kind !== "command" || decl.via !== undefined) continue;
		const { events, transaction } = decl.spec;
		if (!isObject(events) || !STORING.has(events.policy as string)) continue;
		if (transaction !== true) {
			issues.push(
				issue(
					["commands", decl.name, "events"],
					"policy_requires_transaction",
					`"${events.policy}" stores the events in the transaction of the call: set "transaction": true on the command.`,
				),
			);
		}
		checkSameProvider(decl, input, scope, issues);
		if (delivery === undefined && inherited.length === 0) {
			issues.push(
				issue(
					["commands", decl.name, "events"],
					"missing_delivery",
					`"${events.policy}" stores deliveries: declare where at the top level, "delivery": {} (the provider of the application) or "delivery": { "provider": "<key of providers>" }.`,
				),
			);
		}
	}
}

function checkSetting(
	delivery: unknown,
	scope: Scope,
	issues: SpecIssue[],
): void {
	if (!isObject(delivery)) {
		issues.push(
			issue(
				["delivery"],
				"invalid_delivery",
				'"delivery" is { "provider"?: "<key of providers>", "retention"?: { "days": 7 } }.',
			),
		);
		return;
	}
	for (const key of Object.keys(delivery)) {
		if (KEYS.includes(key)) continue;
		if (key === "queues") {
			issues.push(issue(["delivery", key], "unknown_key", REMOVED_QUEUES));
			continue;
		}
		issues.push(
			issue(
				["delivery", key],
				"unknown_key",
				`"${key}" is not valid here. Valid keys: ${KEYS.join(", ")}.`,
				{ name: key, among: KEYS },
			),
		);
	}
	const { provider, retention } = delivery;
	const keys = usableProviderKeys(scope);
	if (provider !== undefined && !keys.includes(provider as string)) {
		issues.push(
			issue(
				["delivery", "provider"],
				"unknown_provider",
				`"delivery" names a key of "providers"${keys.length > 0 ? ` (${keys.join(", ")})` : ""}, the one of the repositories whose commands store deliveries; without "provider" it uses that of the application.`,
				{ name: provider, among: keys },
			),
		);
	}
	const problem =
		retention === undefined ? undefined : retentionProblem(retention);
	if (problem !== undefined) {
		issues.push(issue(["delivery", "retention"], "invalid_delivery", problem));
	}
}

/** Checks `queues`. A policy may name a queue that is not here: it has the defaults. */
export function checkQueues(
	queues: unknown,
	path: readonly string[],
	code: string,
	issues: SpecIssue[],
	/** The keys checked elsewhere: `backend`, which only the top level `queues` have. */
	others: readonly string[] = [],
): void {
	const valid = ["concurrency", ...others];
	const invalid = (at: readonly string[], message: string) =>
		issues.push(issue([...path, ...at], code, message));
	if (!isObject(queues)) {
		invalid(
			[],
			'Expected settings by name: { "events": { "concurrency": 2 } }.',
		);
		return;
	}
	for (const [name, settings] of Object.entries(queues)) {
		if (name === "") {
			invalid([name], "A queue needs a name.");
		} else if (!isObject(settings)) {
			invalid(
				[name],
				`Expected the settings of a queue: { ${valid.map((key) => `"${key}"?`).join(", ")} }.`,
			);
		} else {
			for (const key of Object.keys(settings)) {
				if (valid.includes(key)) continue;
				issues.push(
					issue(
						[...path, name, key],
						"unknown_key",
						`"${key}" is not valid here. Valid keys: ${valid.join(", ")}.`,
						{ name: key, among: valid },
					),
				);
			}
			const { concurrency } = settings;
			if (
				concurrency !== undefined &&
				!(Number.isSafeInteger(concurrency) && (concurrency as number) > 0)
			) {
				invalid(
					[name, "concurrency"],
					"concurrency must be a whole number of at least 1.",
				);
			}
		}
	}
}

/** A duration in its canonical form: its units in order. */
export function canonicalDuration(value: unknown): DurationSpec {
	return isObject(value)
		? Object.fromEntries(
				Object.keys(UNITS)
					.filter((unit) => value[unit] !== undefined)
					.map((unit) => [unit, value[unit]]),
			)
		: (value as DurationSpec);
}

/** Queues in their canonical form: by name, in order. */
export function canonicalQueues(
	queues: Readonly<Record<string, unknown>>,
): Record<string, QueueSpec> {
	return Object.fromEntries(
		Object.keys(queues)
			.sort()
			.map((name) => {
				const { backend, ...queue } = queues[name] as {
					readonly backend?: unknown;
				};
				if (backend === undefined) return [name, queue];
				const { options, ...named } = backend as { readonly options?: object };
				const kept = options !== undefined && Object.keys(options).length > 0;
				return [
					name,
					{
						...queue,
						backend: {
							...named,
							...(kept ? { options: structuredClone(options) } : {}),
						},
					},
				];
			}),
	);
}

/** `delivery` in its canonical form: the units of `retention` in order. */
export function canonicalDelivery(value: unknown): DeliverySpec | undefined {
	if (!isObject(value)) return undefined;
	const { provider, retention } = value;
	return {
		...(provider === undefined ? {} : { provider: provider as string }),
		...(isObject(retention) ? { retention: canonicalDuration(retention) } : {}),
	};
}
