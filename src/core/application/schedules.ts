import { type Cron, cronOf, lastTimeOf, TICK_KEY } from "../delivery/cron";
import { millisecondsOf } from "../delivery/duration";
import { frozenJson, type JsonValue } from "../json";
import { type RuntimeServices, withApplicationRuntime } from "../runtime-scope";
import { issuesSummaryOf } from "../use-case/use-case";
import {
	ApplicationConflict,
	InvalidApplicationDeclaration,
	UnregisteredApplicationReference,
} from "./exceptions";
import type { ApplicationJobs, JobRunner } from "./jobs";
import type {
	ScheduleDescription,
	ScheduleHandle,
	ScheduleSettings,
} from "./types/schedules.interface";

/** A schedule, checked. */
interface Schedule {
	readonly name: string;
	/** The application that declared it. */
	readonly from: string;
	readonly job: string;
	readonly input: JsonValue;
	/** The milliseconds between two ticks, or the cron expression. */
	readonly timing: number | Cron;
	/** What `describe` gives of it, but for `from`. */
	readonly settings: ScheduleSettings;
}

/** The schedules of an application, inherited ones included, by name. */
export type ApplicationSchedules = ReadonlyMap<string, Schedule>;

/** The schedules of each application, for `extends`. */
const scheduleSettings = new WeakMap<object, ApplicationSchedules>();

/** Keeps the schedules of `application` for those that extend it. */
export function setSchedules(
	application: object,
	schedules: ApplicationSchedules,
): void {
	scheduleSettings.set(application, schedules);
}

const SCHEDULE_NAME = /^[A-Za-z_$][\w$]*$/;
const SCHEDULE_KEYS = ["job", "input", "every", "cron"];
const MINUTE = 60_000;
const DAY = 86_400_000;
/**
 * How late a tick may be enqueued, in milliseconds. A delivery that is done is
 * kept for a day at least, so a tick is never enqueued again once its
 * delivery was removed, even when clocks differ by hours.
 */
const WINDOW = 3_600_000;

/** When a schedule ticks, or what is wrong in what it says of it. */
function timingOf(given: {
	readonly every?: unknown;
	readonly cron?: unknown;
}): { readonly timing: number | Cron } | { readonly problem: string } {
	const { every, cron } = given;
	if ((every === undefined) === (cron === undefined)) {
		return { problem: "expected either every or cron." };
	}
	if (cron !== undefined) {
		const timing = cronOf(cron);
		return "problem" in timing
			? { problem: `cron ${JSON.stringify(cron)}: ${timing.problem}` }
			: { timing };
	}
	const total = millisecondsOf(every);
	// { minutes: 1.1 } is 66000.00000000001.
	const ms = total === undefined ? 0 : Math.round(total);
	return ms >= MINUTE && ms <= 365 * DAY && ms % 1000 === 0
		? { timing: ms }
		: {
				problem:
					"every must be a duration from one minute to 365 days, in whole seconds, e.g. { minutes: 5 }.",
			};
}

/**
 * Why a schedule cannot tick by this `every` or `cron`; `undefined` when it
 * can. What `applicationOf` checks, for a tool that checks a declaration
 * without one.
 */
export function scheduleProblemOf(timing: {
	readonly every?: unknown;
	readonly cron?: unknown;
}): string | undefined {
	const read = timingOf(timing);
	return "problem" in read ? read.problem : undefined;
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The `schedules` of an application: those of the applications it extends,
 * then its own, checked. Refused: a job that is not there, an input it does
 * not take, and an `every` or `cron` that cannot tick.
 */
export function schedulesOf(given: {
	readonly source: string;
	readonly schedules: unknown;
	readonly extended: readonly object[];
	readonly jobs: ApplicationJobs["jobs"];
}): ApplicationSchedules {
	const { source, extended, jobs } = given;
	const invalid = (reason: string): never => {
		throw new InvalidApplicationDeclaration({ source, details: { reason } });
	};
	const schedules = new Map<string, Schedule>();
	const add = (schedule: Schedule) => {
		const { name, from } = schedule;
		const other = schedules.get(name);
		if (other !== undefined && other !== schedule) {
			throw new ApplicationConflict({
				source,
				details: {
					reason: `The schedule "${name}" is declared twice, by "${other.from}" and by "${from}".`,
					origins: [other.from, from],
					declarations: [`schedule ${name}`, `schedule ${name}`],
				},
			});
		}
		schedules.set(name, schedule);
	};
	for (const application of extended) {
		for (const schedule of scheduleSettings.get(application)?.values() ?? []) {
			add(schedule);
		}
	}
	if (given.schedules === undefined) return schedules;
	if (!isObject(given.schedules)) {
		return invalid(
			'Expected `schedules` to be schedules by name, e.g. { nightly: { job: "cleanup", cron: "0 3 * * *" } }.',
		);
	}
	for (const [name, value] of Object.entries(given.schedules)) {
		const at = `schedules.${name}`;
		if (!SCHEDULE_NAME.test(name)) {
			invalid(`Expected the schedule name "${name}" to be an identifier.`);
		}
		if (
			!isObject(value) ||
			Object.keys(value).some((key) => !SCHEDULE_KEYS.includes(key))
		) {
			return invalid(
				`Expected ${at} to be { job, input? } with either every or cron.`,
			);
		}
		const read = timingOf(value);
		if ("problem" in read) return invalid(`${at}: ${read.problem}`);
		const job = jobs.get(value.job as string);
		if (job === undefined) {
			throw new UnregisteredApplicationReference({
				source,
				details: {
					holder: `schedule "${name}"`,
					reference: `the job "${String(value.job)}"`,
				},
			});
		}
		const input = frozenJson(value.input ?? {}, `${at}.input`, invalid);
		const { issues } = job.useCase.blueprint.safeParse(input as never);
		if (issues) {
			invalid(
				`${at}.input is not what the job "${job.name}" takes${issuesSummaryOf(issues)}`,
			);
		}
		add(
			Object.freeze({
				name,
				from: source,
				job: job.name,
				input,
				timing: read.timing,
				settings: Object.freeze({
					job: job.name,
					...(value.every === undefined
						? { cron: value.cron }
						: { every: { ...(value.every as object) } }),
					...(value.input === undefined ? {} : { input }),
				}) as ScheduleSettings,
			}),
		);
	}
	return schedules;
}

/** What `describe` gives of the schedules. */
export function schedulesDescriptionOf(schedules: ApplicationSchedules): {
	readonly schedules?: Readonly<Record<string, ScheduleDescription>>;
} {
	if (schedules.size === 0) return {};
	return {
		schedules: Object.fromEntries(
			[...schedules].map(([name, { from, settings }]) => [
				name,
				{ from, ...structuredClone(settings) },
			]),
		),
	};
}

/**
 * The tick `now` is in, if it is recent: the same for every process that
 * reads a clock near it, with nothing shared.
 */
function tickOf(timing: number | Cron, now: number): number | undefined {
	if (typeof timing !== "number") return lastTimeOf(timing, now, WINDOW);
	const tick = Math.floor(now / timing) * timing;
	return now - tick < WINDOW ? tick : undefined;
}

/** The schedules of an application, over the runner of its jobs. */
export interface Scheduler {
	/** `app.schedules`. */
	readonly handles: Readonly<Record<string, ScheduleHandle>>;
	/** Enqueues the last tick of each schedule, before a pass of the engine. */
	readonly beforeDrain: (now: number) => Promise<void>;
}

/** Enqueues the jobs of `schedules`. */
export function schedulerOf(
	schedules: ApplicationSchedules,
	runner: JobRunner,
	runtime: RuntimeServices | undefined,
): Scheduler {
	/** The tick of each schedule this process knows to be stored: it asks the store once. */
	const stored = new Map<string, number>();
	return {
		handles: Object.freeze(
			Object.fromEntries(
				[...schedules.values()].map(({ name, job, input }) => {
					const run = () => runner.enqueue(job, input, undefined, undefined);
					return [
						name,
						Object.freeze({
							run: async () =>
								runtime === undefined
									? run()
									: withApplicationRuntime(runtime, run),
						}),
					];
				}),
			),
		),
		async beforeDrain(now) {
			const failures: unknown[] = [];
			for (const { name, job, input, timing } of schedules.values()) {
				const tick = tickOf(timing, now);
				if (tick === undefined || stored.get(name) === tick) continue;
				try {
					await runner.enqueueOnce(
						job,
						input,
						`${TICK_KEY}${name}:${new Date(tick).toISOString()}`,
						// Due in this pass, and not before what waits already.
						new Date(now).toISOString(),
					);
					stored.set(name, tick);
				} catch (error) {
					// The others still tick, and the next pass tries this one again.
					failures.push(error);
				}
			}
			if (failures.length > 0) throw failures[0];
		},
	};
}
