/** The minutes a cron expression names, in UTC. */
export interface Cron {
	readonly minutes: ReadonlySet<number>;
	readonly hours: ReadonlySet<number>;
	readonly days: ReadonlySet<number>;
	readonly months: ReadonlySet<number>;
	/** 0 is Sunday. */
	readonly weekdays: ReadonlySet<number>;
	/**
	 * Whether a day has to be in `days` or in `weekdays`, and not in both: what
	 * cron does when neither field starts with `*`.
	 */
	readonly eitherDay: boolean;
}

/** A cron expression that cannot be read, or that never happens. */
export interface CronProblem {
	readonly problem: string;
}

/** What the key of a delivery stored by a schedule starts with. @internal */
export const TICK_KEY = "schedule:";

/** The key of the tick of the schedule `name` at `time`. @internal */
export const tickKeyOf = (name: string, time: number): string =>
	`${TICK_KEY}${name}:${new Date(time).toISOString()}`;

/** The schedule whose tick stored the delivery `row`, if one did. @internal */
export function scheduleOf(row: {
	readonly kind: string;
	readonly key?: string | undefined;
}): string | undefined {
	return row.kind === "job" && row.key?.startsWith(TICK_KEY)
		? row.key.slice(TICK_KEY.length).split(":", 1)[0]
		: undefined;
}

const MINUTE = 60_000;
const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ");
const WEEKDAYS = "SUN MON TUE WED THU FRI SAT".split(" ");
/** The days of each month, from January, in a leap year. */
const LONGEST = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A field of an expression: its name, its bounds, and its names by value. */
interface Field {
	readonly name: string;
	readonly from: number;
	readonly to: number;
	readonly names?: readonly string[];
}

const FIELDS = [
	{ name: "minute", from: 0, to: 59 },
	{ name: "hour", from: 0, to: 23 },
	{ name: "day of month", from: 1, to: 31 },
	{ name: "month", from: 1, to: 12, names: MONTHS },
	{ name: "day of week", from: 0, to: 7, names: WEEKDAYS },
] as const satisfies readonly Field[];

/** The value `text` writes in `field`: a number, or a name. */
function readValue(text: string, field: Field): number | undefined {
	const named = field.names?.indexOf(text.toUpperCase()) ?? -1;
	if (named >= 0) return named + field.from;
	if (!/^\d{1,2}$/.test(text)) return undefined;
	const value = Number(text);
	return value >= field.from && value <= field.to ? value : undefined;
}

/** The values of one field, or what is wrong in it. */
function valuesOf(text: string, field: Field): Set<number> | CronProblem {
	const wrong = (part: string, why: string): CronProblem => ({
		problem: `"${part}" is not valid for the ${field.name}: ${why}`,
	});
	const bounds = `from ${field.from} to ${field.to}`;
	const values = new Set<number>();
	for (const part of text.split(",")) {
		const [range = "", step, ...others] = part.split("/");
		const ends = range.split("-");
		const [first = "", last = first] = ends;
		const every = range === "*";
		const from = every ? field.from : readValue(first, field);
		let to = every ? field.to : readValue(last, field);
		if (field.names === WEEKDAYS) {
			// 0 and 7 are both Sunday: * counts it once, and FRI-SUN ends on 7.
			if (every) to = 6;
			else if (from && last.toUpperCase() === "SUN") to = 7;
		}
		if (
			from === undefined ||
			to === undefined ||
			ends.length > 2 ||
			others.length > 0
		) {
			return wrong(
				part,
				`expected *, a value ${bounds}, a range (1-5), a step (*/5) or a list (1,15).`,
			);
		}
		if (from > to) {
			return wrong(part, "a range goes up. Write the two parts in a list.");
		}
		let by = 1;
		if (step !== undefined) {
			if (!every && ends.length === 1) {
				return wrong(
					part,
					`a step needs * or a range (${from}-${field.to}/5).`,
				);
			}
			by = /^\d{1,2}$/.test(step) ? Number(step) : 0;
			// Counted again in every hour, day, month or year: */90 is not 90 minutes.
			if (by < 1 || (by > 1 && by > to - from)) {
				return wrong(
					part,
					`the step must be at least 1 and reach a second value of the ${field.name}.`,
				);
			}
		}
		for (let value = from; value <= to; value += by) {
			values.add(field.names === WEEKDAYS ? value % 7 : value);
		}
	}
	return values;
}

/**
 * Reads a cron expression of five fields (minute, hour, day of month, month,
 * day of week), or says why it cannot be: one that never happens, such as
 * February 30, is refused too. @internal
 */
export function cronOf(expression: unknown): Cron | CronProblem {
	const texts =
		typeof expression === "string" ? expression.trim().split(/\s+/) : [];
	if (texts.length !== FIELDS.length) {
		return {
			problem:
				'expected five fields, minute, hour, day of month, month and day of week, e.g. "0 3 * * *".',
		};
	}
	const fields: Set<number>[] = [];
	for (const [index, field] of FIELDS.entries()) {
		const values = valuesOf(texts[index] as string, field);
		if ("problem" in values) return values;
		fields.push(values);
	}
	const [minutes, hours, days, months, weekdays] = fields as [
		Set<number>,
		Set<number>,
		Set<number>,
		Set<number>,
		Set<number>,
	];
	const eitherDay = !texts[2]?.startsWith("*") && !texts[4]?.startsWith("*");
	// A date that exists falls on every day of the week, February 29 included,
	// so only the day and the month can leave nothing.
	const first = Math.min(...days);
	if (
		!eitherDay &&
		![...months].some((month) => first <= (LONGEST[month - 1] as number))
	) {
		return { problem: "it never happens: no month it names has that day." };
	}
	return { minutes, hours, days, months, weekdays, eitherDay };
}

/** Whether `cron` names the minute that `date` is in. */
function names(cron: Cron, date: Date): boolean {
	const day = cron.days.has(date.getUTCDate());
	const weekday = cron.weekdays.has(date.getUTCDay());
	return (
		cron.minutes.has(date.getUTCMinutes()) &&
		cron.hours.has(date.getUTCHours()) &&
		cron.months.has(date.getUTCMonth() + 1) &&
		(cron.eitherDay ? day || weekday : day && weekday)
	);
}

/**
 * The last time `cron` names, `now` at the latest and less than `window`
 * milliseconds before it; `undefined` when there is none. @internal
 */
export function lastTimeOf(
	cron: Cron,
	now: number,
	window: number,
): number | undefined {
	let time = Math.floor(now / MINUTE) * MINUTE;
	for (; now - time < window; time -= MINUTE) {
		if (names(cron, new Date(time))) return time;
	}
	return undefined;
}
