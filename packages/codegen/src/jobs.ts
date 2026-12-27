import {
	canonicalDuration,
	canonicalQueues,
	cappedDurationProblem,
	checkQueues,
	checkSameProvider,
	declaresDelivery,
	durationProblem,
	isDateTime,
} from "./delivery";
import { enqueuesLink } from "./email-link";
import { fieldsOfDecl, flagOf } from "./graph";
import { sensitiveInputOf } from "./input-keys";
import { type Field, parseFields } from "./model";
import { everyStepOf } from "./nested-steps";
import { lockOf } from "./read-lock";
import { isOptional, unhandedContextKeys } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { JobSpec, QueueSpec, ResolvedSpec, SpecIssue } from "./spec/types";
import { enqueuesTransfer } from "./transfer";
import {
	isComputedValue,
	isContractUseCase,
	isGeneric,
	isLiteralEscape,
	parseReference,
	sensitiveKeysOf,
	walkValue,
} from "./use-case";

type Json = Readonly<Record<string, unknown>>;

/** A job of the spec, or of one it extends. */
export interface JobDecl {
	readonly name: string;
	/** As written (compared by identity to tell two apart). */
	readonly spec: unknown;
	/** The label of the spec that declares it. */
	readonly origin: string;
}

/** What a dependency on a job starts with: `"jobs.sendReceipt"`. No declaration has a dot in its name. */
const PREFIX = "jobs.";
const JOB_KEYS = ["run", "queue", "maxAttempts", "lease", "backoff", "context"];
const BACKOFF_KEYS = ["first", "factor", "max"];
/** The queues every application has. */
const OWN_QUEUES = ["default", "events"];

/** The job a dependency written as `"jobs.<name>"` names. */
export function jobNameOf(dependency: unknown): string | undefined {
	return typeof dependency === "string" && dependency.startsWith(PREFIX)
		? dependency.slice(PREFIX.length)
		: undefined;
}

/** The dependency that names the job `name`. */
export const jobDependencyOf = (name: string): string => `${PREFIX}${name}`;

/** The specs `extended` holds, at any depth, each once, the deepest first. */
export function specsOf(extended: ReadonlyMap<string, ResolvedSpec>): {
	readonly label: string;
	readonly spec: Json;
}[] {
	const found: { label: string; spec: Json }[] = [];
	const seen = new Set<ResolvedSpec>();
	const visit = (resolved: ResolvedSpec, ref: string): void => {
		if (seen.has(resolved)) return;
		seen.add(resolved);
		for (const [child, spec] of Object.entries(resolved.extends ?? {})) {
			visit(spec, child);
		}
		if (isObject(resolved.spec)) {
			found.push({ label: resolved.spec.name ?? ref, spec: resolved.spec });
		}
	};
	for (const [ref, resolved] of extended) visit(resolved, ref);
	return found;
}

/** Every job in scope, inherited ones first; a name may come twice. */
function jobDeclsOf(
	spec: Json,
	extended: ReadonlyMap<string, ResolvedSpec>,
): JobDecl[] {
	const own = typeof spec.name === "string" ? spec.name : "this spec";
	return [...specsOf(extended), { label: own, spec }].flatMap(
		({ label, spec: { jobs } }) =>
			isObject(jobs)
				? Object.entries(jobs).map(([name, job]) => ({
						name,
						spec: job,
						origin: label,
					}))
				: [],
	);
}

/** The jobs in scope by name, for `scopeOf`. */
export function jobsInScope(
	spec: Json,
	extended: ReadonlyMap<string, ResolvedSpec>,
): Map<string, JobDecl> {
	return new Map(jobDeclsOf(spec, extended).map((job) => [job.name, job]));
}

/** What `run` names: a use case, or the one of an operation with its command. */
function targetOf(
	run: unknown,
	scope: Scope,
): { readonly useCase?: Decl; readonly command?: Decl } {
	if (typeof run !== "string") return {};
	const dot = run.indexOf(".");
	const useCaseOf = (name: unknown): Decl | undefined => {
		const decl = typeof name === "string" ? scope.decls.get(name) : undefined;
		return decl?.kind === "useCase" ? decl : undefined;
	};
	if (dot < 0) {
		const useCase = useCaseOf(run);
		return useCase === undefined ? {} : { useCase };
	}
	const command = scope.decls.get(run.slice(0, dot));
	if (command?.kind !== "command") return {};
	const { useCases } = command.spec;
	const operation = run.slice(dot + 1);
	const useCase =
		isObject(useCases) && Object.hasOwn(useCases, operation)
			? useCaseOf(useCases[operation])
			: undefined;
	return useCase === undefined ? { command } : { command, useCase };
}

/** The name of the use case the job `name` runs. */
export function useCaseOfJob(name: string, scope: Scope): string | undefined {
	const spec = scope.jobs.get(name)?.spec;
	return isObject(spec) ? targetOf(spec.run, scope).useCase?.name : undefined;
}

/**
 * The declaration a dependency needs: itself, or the use case of a job, which
 * the generated code gives to `jobOf`.
 */
export function declaredBy(dependency: string, scope: Scope): string {
	const job = jobNameOf(dependency);
	return job === undefined
		? dependency
		: (useCaseOfJob(job, scope) ?? dependency);
}

/** The use cases jobs run by name, which nobody calls from outside. */
export function useCasesOfJobs(scope: Scope): Set<string> {
	return new Set(
		[...scope.jobs.values()].flatMap(({ spec }) =>
			isObject(spec) && typeof spec.run === "string" && !spec.run.includes(".")
				? [spec.run]
				: [],
		),
	);
}

/** Whether a call of `useCases` may store a job, itself or through a use case it calls. */
export function enqueuesJobs(
	useCases: readonly string[],
	scope: Scope,
	seen = new Set<string>(),
): boolean {
	return useCases.some((name) => {
		const decl = scope.decls.get(name);
		if (decl?.kind !== "useCase" || seen.has(name)) return false;
		seen.add(name);
		const { dependencies, implementation, options } = decl.spec;
		const called = [
			...(isObject(dependencies) ? Object.values(dependencies) : []),
			...(isObject(options) && isObject(options.dependencies)
				? Object.values(options.dependencies)
				: []),
		].filter((value): value is string => typeof value === "string");
		return (
			enqueuesLink(decl.spec) ||
			enqueuesTransfer(decl.spec) ||
			called.some((value) => jobNameOf(value) !== undefined) ||
			everyStepOf(implementation).some(({ step }) =>
				Object.hasOwn(step, "enqueue"),
			) ||
			enqueuesJobs(called, scope, seen)
		);
	});
}

/** The fields of `input`, `context`...: a blueprint by name, or fields in place. */
export function fieldsOfRef(
	ref: unknown,
	scope: Scope,
): Readonly<Record<string, Field>> | undefined {
	if (typeof ref === "string") {
		const decl = scope.decls.get(ref);
		return decl === undefined ? undefined : fieldsOfDecl(decl);
	}
	return isObject(ref) ? parseFields(ref.fields, [], []) : undefined;
}

/** The path of the first sensitive value `fields` hold, at any depth. Each type is read once: `seen` is shared by the whole walk. */
export function sensitivePathIn(
	fields: Readonly<Record<string, Field>>,
	scope: Scope,
	seen: Set<string> = new Set(),
): string | undefined {
	const inType = (type: string): string | undefined => {
		const decl = scope.decls.get(type);
		if (decl === undefined || seen.has(type)) return undefined;
		seen.add(type);
		const [marked] =
			decl.kind === "record" || decl.kind === "entity"
				? sensitiveKeysOf(decl, scope)
				: [];
		if (marked !== undefined) return marked;
		const held = fieldsOfDecl(decl);
		return held && sensitivePathIn(held, scope, seen);
	};
	for (const [key, field] of Object.entries(fields)) {
		if (flagOf(field, "sensitive", scope)) return key;
		const held =
			field.kind === "inline"
				? [sensitivePathIn(field.fields, scope, seen)]
				: field.kind === "type"
					? [inType(field.type)]
					: field.kind === "variant"
						? Object.values(field.variants).map((variant) =>
								"fields" in variant
									? sensitivePathIn(variant.fields, scope, seen)
									: inType(variant.type),
							)
						: [];
		const found = held.find((path) => path !== undefined);
		if (found !== undefined) return `${key}.${found}`;
	}
	return undefined;
}

/**
 * Whether a value must be given for `field`, a key of a context or of the
 * input of a use case written in the spec. A `default` does not fill it:
 * only the input of the standard `create` and `register`, which is checked
 * with the application, takes the one of an enum.
 */
export const isRequired = (field: Field, scope: Scope): boolean =>
	!isOptional(field, scope);

/**
 * Checks the top-level `queues` and `jobs`, and that every command that
 * stores a job in its transaction reaches repositories of the provider of
 * `delivery`. What the spec does not tell (the input of a standard use case,
 * whether a value fits its context) is checked when the application is
 * declared.
 */
export function checkJobs(
	input: Json,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { jobs, queues, delivery } = input;
	const inherited = specsOf(scope.extended);
	const stored = declaresDelivery(input, scope);
	const needsDelivery = (key: string) => {
		if (stored) return;
		issues.push(
			issue(
				[key],
				"missing_delivery",
				`"${key}" ${key === "jobs" ? "are stored deliveries" : "hold stored deliveries"}: declare where at the top level, "delivery": {} (the provider of the application) or "delivery": { "provider": "<key of providers>" }.`,
			),
		);
	};
	const beside = isObject(delivery) ? delivery.queues : undefined;

	if (queues !== undefined) {
		checkQueues(queues, ["queues"], "invalid_queue", issues, ["backend"]);
		// One with a backend is stored nowhere: an output may only read it.
		const stores =
			!isObject(queues) ||
			!Object.values(queues).every(
				(queue) => isObject(queue) && queue.backend !== undefined,
			);
		if (stores) needsDelivery("queues");
		for (const [name, queue] of Object.entries(
			isObject(queues) ? queues : {},
		)) {
			const other =
				isObject(beside) && Object.hasOwn(beside, name)
					? beside[name]
					: undefined;
			if (
				isObject(queue) &&
				isObject(other) &&
				queue.concurrency !== other.concurrency
			) {
				issues.push(
					issue(
						["queues", name],
						"queue_conflict",
						`"${name}" is in "queues" and in "delivery.queues" with another concurrency: keep one.`,
					),
				);
			}
		}
	}

	const seen = new Map<string, JobDecl>();
	for (const job of jobDeclsOf(input, scope.extended)) {
		const same = seen.get(job.name);
		if (same !== undefined && same.spec !== job.spec) {
			issues.push(
				issue(
					isObject(jobs) && Object.hasOwn(jobs, job.name)
						? ["jobs", job.name]
						: ["extends"],
					"job_conflict",
					`The job "${job.name}" is declared by "${same.origin}" and by "${job.origin}": rename one of them.`,
				),
			);
		}
		seen.set(job.name, job);
	}

	if (jobs !== undefined) {
		if (!isObject(jobs)) {
			issues.push(
				issue(
					["jobs"],
					"invalid_job",
					'"jobs" is jobs by name: { "sendReceipt": { "run": "SendReceipt" } }.',
				),
			);
		} else {
			if (Object.keys(jobs).length > 0) needsDelivery("jobs");
			const names = new Set(OWN_QUEUES);
			for (const { spec } of [...inherited, { spec: input }]) {
				const { delivery: given } = spec;
				for (const declared of [
					spec.queues,
					isObject(given) ? given.queues : undefined,
				]) {
					for (const name of Object.keys(isObject(declared) ? declared : {})) {
						names.add(name);
					}
				}
			}
			for (const [name, job] of Object.entries(jobs)) {
				checkJob(name, job, names, scope, issues);
			}
		}
	}

	for (const decl of scope.decls.values()) {
		if (decl.kind !== "command" || decl.via !== undefined) continue;
		const { transaction, useCases, events } = decl.spec;
		if (transaction !== true || !isObject(useCases)) continue;
		// A policy that stores events is checked with `delivery`.
		if (isObject(events) && events.policy === "outboxEvents") continue;
		const called = Object.values(useCases).filter(
			(name): name is string => typeof name === "string",
		);
		if (enqueuesJobs(called, scope)) {
			checkSameProvider(decl, input, scope, issues);
		}
	}
}

/** Checks one job. */
function checkJob(
	name: string,
	job: unknown,
	queues: ReadonlySet<string>,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const path = ["jobs", name];
	const report = (
		at: readonly string[],
		code: string,
		message: string,
		meant?: Parameters<typeof issue>[3],
	) => issues.push(issue([...path, ...at], code, message, meant));
	if (!isIdentifier(name) || name === "schedule") {
		report(
			[],
			"invalid_name",
			name === "schedule"
				? 'A job cannot be named "schedule": rename it.'
				: `"${name}" is not a valid job name: use an identifier.`,
		);
		return;
	}
	if (!isObject(job)) {
		report(
			[],
			"invalid_job",
			'A job is { "run", "queue"?, "maxAttempts"?, "lease"?, "backoff"?, "context"? }.',
		);
		return;
	}
	for (const key of Object.keys(job)) {
		if (JOB_KEYS.includes(key)) continue;
		report(
			[key],
			"unknown_key",
			`"${key}" is not valid here. Valid keys: ${JOB_KEYS.join(", ")}.`,
			{ name: key, among: JOB_KEYS },
		);
	}
	const { run, queue, maxAttempts, lease, backoff } = job;
	if (
		queue !== undefined &&
		!(typeof queue === "string" && queues.has(queue))
	) {
		report(
			["queue"],
			"unknown_queue",
			`"${String(queue)}" is not a queue: declare it in "queues", { "${String(queue)}": {} }.`,
			{ name: queue, among: [...queues] },
		);
	}
	if (
		maxAttempts !== undefined &&
		!(Number.isSafeInteger(maxAttempts) && (maxAttempts as number) > 0)
	) {
		report(
			["maxAttempts"],
			"invalid_job",
			"maxAttempts must be a whole number of at least 1.",
		);
	}
	const duration = (at: readonly string[], value: unknown) => {
		const problem =
			value === undefined ? undefined : cappedDurationProblem(value);
		if (problem !== undefined) report(at, "invalid_job", problem);
	};
	duration(["lease"], lease);
	if (backoff !== undefined) {
		if (
			!isObject(backoff) ||
			Object.keys(backoff).some((key) => !BACKOFF_KEYS.includes(key))
		) {
			report(
				["backoff"],
				"invalid_job",
				'"backoff" is { "first"?, "factor"?, "max"? }, first and max being durations.',
			);
		} else {
			duration(["backoff", "first"], backoff.first);
			duration(["backoff", "max"], backoff.max);
			const { factor } = backoff;
			if (
				factor !== undefined &&
				!(typeof factor === "number" && Number.isFinite(factor) && factor >= 1)
			) {
				report(
					["backoff", "factor"],
					"invalid_job",
					"factor must be a number of at least 1.",
				);
			}
		}
	}

	const { useCase, command } = targetOf(run, scope);
	if (useCase === undefined) {
		const own = [...scope.decls.values()];
		report(
			["run"],
			"unknown_use_case",
			`"run" names a declared use case, or "<Command>.<operation>"${typeof run === "string" ? ` ("${run}" is neither)` : ""}.`,
			{
				name: run,
				among: own.flatMap((decl) =>
					decl.kind === "useCase"
						? [decl.name]
						: decl.kind === "command" && isObject(decl.spec.useCases)
							? Object.keys(decl.spec.useCases).map(
									(operation) => `${decl.name}.${operation}`,
								)
							: [],
				),
			},
		);
		return;
	}
	if (isContractUseCase(useCase)) {
		report(
			["run"],
			"contract_only",
			`"${useCase.name}" has no "implementation": it is a contract, which no job can run.`,
		);
		return;
	}
	const lock = command === undefined ? lockOf(run, scope) : undefined;
	if (lock !== undefined) {
		report(
			["run"],
			"lock_without_transaction",
			`The lock of "${lock.find}" in "${lock.useCase}" holds a row until the transaction ends, and a job that runs a use case has none: run "<Command>.<operation>", of a command with "transaction": true.`,
		);
	}
	const fields = isGeneric(useCase.spec)
		? undefined
		: fieldsOfRef(useCase.spec.input, scope);
	const secret =
		fields === undefined
			? [...sensitiveInputOf(useCase.spec, scope).values()][0]
			: sensitivePathIn(fields, scope);
	if (secret !== undefined) {
		report(
			["run"],
			"sensitive_job_input",
			`"${useCase.name}" takes the sensitive key "${secret}", and the input of a job is stored in clear: give it the id of what holds the value.`,
		);
	}
	checkContext(job.context, useCase, command, fields, scope, report);
}

/** Checks the `context` of a job by the one its command, or its use case, declares. */
function checkContext(
	context: unknown,
	useCase: Decl,
	command: Decl | undefined,
	input: Readonly<Record<string, Field>> | undefined,
	scope: Scope,
	report: (at: readonly string[], code: string, message: string) => void,
): void {
	if (context !== undefined && !isObject(context)) {
		report(
			["context"],
			"invalid_job",
			'"context" must be an object of values.',
		);
		return;
	}
	const declared = command?.spec.context ?? useCase.spec.context;
	if (declared === undefined) {
		// The context of a standard use case follows its options.
		if (context !== undefined && !isGeneric(useCase.spec)) {
			report(
				["context"],
				"invalid_job",
				`"context" is not used: "${command?.name ?? useCase.name}" declares none.`,
			);
		}
		return;
	}
	const fields = fieldsOfRef(declared, scope);
	if (fields === undefined) return;
	const given = context ?? {};
	for (const [key, value] of Object.entries(given)) {
		const at = ["context", key];
		const misplaced = (text: string) =>
			report(
				at,
				"invalid_reference",
				`"${text}" is not a value of the input: use "$input.<key>", or { "literal": "${text}" } for the text.`,
			);
		walkValue(
			value,
			(text) => {
				const { root, path } = parseReference(text) ?? { root: "", path: [] };
				const [name] = path;
				if (root !== "input" || name === undefined || path.length > 1) {
					misplaced(text);
					return;
				}
				// The input of a standard use case is checked with the application.
				if (input === undefined) return;
				const taken = Object.hasOwn(input, name) ? input[name] : undefined;
				if (taken === undefined) {
					report(
						at,
						"unknown_key",
						`"${text}" names "${name}", which is not in the input of "${useCase.name}".`,
					);
				} else if (isOptional(taken, scope)) {
					report(
						at,
						"invalid_job",
						`"${text}" is optional in the input of "${useCase.name}": the context needs a key that is always there.`,
					);
				}
			},
			(_code, text) => misplaced(text),
		);
		const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
		if (field === undefined) {
			report(
				["context", key],
				"unknown_key",
				`"${key}" is not a key of the context.`,
			);
		} else if (sensitivePathIn({ [key]: field }, scope) !== undefined) {
			report(
				["context", key],
				"invalid_job",
				`"${key}" is sensitive, and the spec would hold its value.`,
			);
		}
	}
	for (const [key, field] of Object.entries(fields)) {
		if (!isRequired(field, scope) || Object.hasOwn(given, key)) continue;
		report(
			["context"],
			"missing_job_context",
			`A job has no user to give "${key}", which the context requires: set it in "context", to a value or to "$input.<key>".`,
		);
	}
	// The command hands its use case only the keys both declare.
	const own =
		command === undefined || isGeneric(useCase.spec)
			? undefined
			: fieldsOfRef(useCase.spec.context, scope);
	if (own === undefined) return;
	for (const key of unhandedContextKeys(own, fields, given, scope)) {
		report(
			["context"],
			"missing_job_context",
			`"${useCase.name}" requires the context key "${key}", which "${command?.name}" does not give it: declare "${key}" as a required key of the context of "${command?.name}".`,
		);
	}
}

/** Whether a reference or an expression gives a value of a step. */
export const isReference = (value: unknown): boolean =>
	(typeof value === "string" && value.startsWith("$")) ||
	isComputedValue(value);

/** The value written for a field of a step; `undefined` when it is known only when it runs. */
const writtenOf = (value: unknown): unknown =>
	isReference(value)
		? undefined
		: isLiteralEscape(value)
			? (value as Json).literal
			: value;

/** Checks an `enqueue` step; `checkValue` follows the references it holds. */
export function checkEnqueue(
	step: Json,
	scope: Scope,
	fail: (
		code: string,
		message: string,
		key?: string,
		meant?: Parameters<typeof issue>[3],
	) => void,
	checkValue: (value: unknown, key: string) => void,
): void {
	const { enqueue, delay } = step;
	const input = writtenOf(step.input);
	const at = writtenOf(step.at);
	const key = writtenOf(step.key);
	const job = typeof enqueue === "string" ? scope.jobs.get(enqueue) : undefined;
	if (job === undefined) {
		fail(
			"unknown_job",
			`"${String(enqueue)}" is not a key of "jobs".`,
			"enqueue",
			{ name: enqueue, among: [...scope.jobs.keys()] },
		);
	} else if (input !== undefined && !isObject(input)) {
		fail(
			"invalid_step",
			"enqueue.input must be an object of values, or a reference to one.",
			"input",
		);
	} else if (isObject(input)) {
		const name = useCaseOfJob(job.name, scope);
		const target = name === undefined ? undefined : scope.decls.get(name);
		const fields =
			target === undefined || isGeneric(target.spec)
				? undefined
				: fieldsOfRef(target.spec.input, scope);
		for (const key of Object.keys(fields === undefined ? {} : input)) {
			if (Object.hasOwn(fields as object, key)) continue;
			fail(
				"unknown_key",
				`"${key}" is not in the input of "${name}", which the job "${job.name}" runs.`,
				"input",
			);
		}
		const missing = Object.entries(fields ?? {})
			.filter(
				([name, field]) =>
					isRequired(field, scope) && !Object.hasOwn(input, name),
			)
			.map(([name]) => `"${name}"`);
		if (missing.length > 0) {
			fail(
				"invalid_step",
				`enqueue.input misses ${missing.join(", ")}, which "${name}" requires.`,
				"input",
			);
		}
	}
	if (at !== undefined && !isDateTime(at)) {
		fail(
			"invalid_step",
			'enqueue.at must be a date and time with its offset, e.g. "2027-01-01T09:00:00Z", or a reference.',
			"at",
		);
	}
	if (key !== undefined && (typeof key !== "string" || key === "")) {
		fail(
			"invalid_step",
			"enqueue.key must be a text that is not empty, or a reference.",
			"key",
		);
	}
	if (delay !== undefined && step.at !== undefined) {
		fail("invalid_step", 'enqueue takes "delay" or "at", not both.', "at");
	}
	// The amounts may be references; the units may not.
	const problem =
		delay === undefined || isReference(delay)
			? undefined
			: durationProblem(
					isObject(delay)
						? Object.fromEntries(
								Object.entries(delay).map(([unit, amount]) => [
									unit,
									isReference(amount) ? 1 : amount,
								]),
							)
						: delay,
				);
	if (problem !== undefined) fail("invalid_step", problem, "delay");
	for (const field of ["input", "delay", "at", "key"]) {
		if (step[field] !== undefined) checkValue(step[field], field);
	}
}

/** `queues` and `jobs` in their canonical form: by name, the units of a duration in order. */
export function canonicalJobs(spec: Json): {
	queues?: Record<string, QueueSpec>;
	jobs?: Record<string, JobSpec>;
} {
	const { queues, jobs } = spec;
	const job = (value: unknown): JobSpec => {
		if (!isObject(value)) return value as unknown as JobSpec;
		const { lease, backoff, context, ...rest } = value;
		return {
			...rest,
			...(lease === undefined ? {} : { lease: canonicalDuration(lease) }),
			...(isObject(backoff)
				? {
						backoff: {
							...backoff,
							...(backoff.first === undefined
								? {}
								: { first: canonicalDuration(backoff.first) }),
							...(backoff.max === undefined
								? {}
								: { max: canonicalDuration(backoff.max) }),
						},
					}
				: {}),
			...(context === undefined ? {} : { context: structuredClone(context) }),
		} as unknown as JobSpec;
	};
	return {
		...(isObject(queues) && Object.keys(queues).length > 0
			? { queues: canonicalQueues(queues) }
			: {}),
		...(isObject(jobs) && Object.keys(jobs).length > 0
			? {
					jobs: Object.fromEntries(
						Object.keys(jobs)
							.sort()
							.map((name) => [name, job(jobs[name])]),
					),
				}
			: {}),
	};
}

/** The `queues` and `jobs` the application `name` declares itself, from its description. */
export function describedJobs(description: {
	readonly name: string;
	readonly queues?: Readonly<Record<string, { readonly from: string }>>;
	readonly jobs?: Readonly<
		Record<string, { readonly from: string; readonly origin?: unknown }>
	>;
}): ReturnType<typeof canonicalJobs> {
	// Those of a formula are of the formula.
	const own = (
		declared: Readonly<Record<string, { from: string; origin?: unknown }>> = {},
	) =>
		Object.fromEntries(
			Object.entries(declared)
				.filter(
					([, { from, origin }]) =>
						from === description.name && origin === undefined,
				)
				.map(([name, { from: _, ...settings }]) => [name, settings]),
		);
	return canonicalJobs({
		queues: own(description.queues),
		jobs: own(description.jobs),
	});
}
