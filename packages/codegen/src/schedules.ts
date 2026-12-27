import { scheduleProblemOf } from "@afora/core/experimental";
import { canonicalDuration } from "./delivery";
import { fieldsOfRef, isRequired, specsOf, useCaseOfJob } from "./jobs";
import { issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { ScheduleSpec, SpecIssue } from "./spec/types";
import { isGeneric } from "./use-case";

type Json = Readonly<Record<string, unknown>>;

const SCHEDULE_KEYS = ["job", "every", "cron", "input"];

/**
 * Checks the top-level `schedules`. Whether a value of `input` fits the use
 * case of the job is checked when the application is declared.
 */
export function checkSchedules(
	spec: Json,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { schedules } = spec;
	const declared = new Map<string, string>();
	const taken = (path: readonly string[], name: string, by: string) => {
		const other = declared.get(name);
		if (other !== undefined) {
			issues.push(
				issue(
					path,
					"schedule_conflict",
					`The schedule "${name}" is declared by "${other}" and by "${by}": rename one of them.`,
				),
			);
		}
		declared.set(name, by);
	};
	for (const { label, spec: inherited } of specsOf(scope.extended)) {
		if (!isObject(inherited.schedules)) continue;
		for (const name of Object.keys(inherited.schedules)) {
			taken(["extends"], name, label);
		}
	}
	if (schedules === undefined) return;
	if (!isObject(schedules)) {
		issues.push(
			issue(
				["schedules"],
				"invalid_schedule",
				'"schedules" is schedules by name: { "nightly": { "job": "cleanup", "cron": "0 3 * * *" } }.',
			),
		);
		return;
	}
	for (const [name, schedule] of Object.entries(schedules)) {
		checkSchedule(name, schedule, scope, issues);
		taken(["schedules", name], name, String(spec.name ?? "this spec"));
	}
}

/** Checks one schedule. */
function checkSchedule(
	name: string,
	schedule: unknown,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const report = (
		at: readonly string[],
		code: string,
		message: string,
		meant?: Parameters<typeof issue>[3],
	) => issues.push(issue(["schedules", name, ...at], code, message, meant));
	if (!isIdentifier(name)) {
		report(
			[],
			"invalid_name",
			`"${name}" is not a valid schedule name: use an identifier.`,
		);
		return;
	}
	if (!isObject(schedule)) {
		report(
			[],
			"invalid_schedule",
			'A schedule is { "job", "input"? } with either "every" or "cron".',
		);
		return;
	}
	for (const key of Object.keys(schedule)) {
		if (SCHEDULE_KEYS.includes(key)) continue;
		report(
			[key],
			"unknown_key",
			`"${key}" is not valid here. Valid keys: ${SCHEDULE_KEYS.join(", ")}.`,
			{ name: key, among: SCHEDULE_KEYS },
		);
	}
	const { job, every, cron, input } = schedule;
	const problem = scheduleProblemOf({ every, cron });
	if (problem !== undefined) {
		const at =
			(every === undefined) === (cron === undefined)
				? []
				: [cron === undefined ? "every" : "cron"];
		report(at, "invalid_schedule", problem);
	}
	if (typeof job !== "string" || !scope.jobs.has(job)) {
		report(["job"], "unknown_job", `"${String(job)}" is not a key of "jobs".`, {
			name: job,
			among: [...scope.jobs.keys()],
		});
		return;
	}
	if (input !== undefined && !isObject(input)) {
		report(
			["input"],
			"invalid_schedule",
			'"input" must be an object of values.',
		);
		return;
	}
	const useCase = scope.decls.get(useCaseOfJob(job, scope) ?? "");
	if (useCase === undefined || isGeneric(useCase.spec)) return;
	const fields = fieldsOfRef(useCase.spec.input, scope);
	if (fields === undefined) return;
	const given = input ?? {};
	for (const key of Object.keys(given)) {
		if (Object.hasOwn(fields, key)) continue;
		report(
			["input", key],
			"unknown_key",
			`"${key}" is not in the input of "${useCase.name}", which the job "${job}" runs.`,
			{ name: key, among: Object.keys(fields) },
		);
	}
	for (const [key, field] of Object.entries(fields)) {
		if (!isRequired(field, scope) || Object.hasOwn(given, key)) continue;
		report(
			["input"],
			"missing_schedule_input",
			`"${useCase.name}", which the job "${job}" runs, requires "${key}": set it in "input", the same for every run.`,
		);
	}
}

/** `schedules` in its canonical form: by name, the units of `every` in order. */
export function canonicalSchedules(spec: Json): {
	schedules?: Record<string, ScheduleSpec>;
} {
	const { schedules } = spec;
	if (!isObject(schedules) || Object.keys(schedules).length === 0) return {};
	return {
		schedules: Object.fromEntries(
			Object.keys(schedules)
				.sort()
				.map((name) => {
					const schedule = schedules[name];
					if (!isObject(schedule)) return [name, schedule as ScheduleSpec];
					const { job, every, cron, input, ...others } = schedule;
					return [
						name,
						{
							job,
							...(every === undefined
								? {}
								: { every: canonicalDuration(every) }),
							...(cron === undefined ? {} : { cron }),
							...(input === undefined ? {} : { input: structuredClone(input) }),
							...others,
						} as ScheduleSpec,
					];
				}),
		),
	};
}

/** The `schedules` the application `name` declares itself, from its description. */
export function describedSchedules(description: {
	readonly name: string;
	readonly schedules?: Readonly<Record<string, { readonly from: string }>>;
}): ReturnType<typeof canonicalSchedules> {
	return canonicalSchedules({
		schedules: Object.fromEntries(
			Object.entries(description.schedules ?? {})
				.filter(([, { from }]) => from === description.name)
				.map(([name, { from: _, ...schedule }]) => [name, schedule]),
		),
	});
}
