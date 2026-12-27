import type { AggregatePeriod, ZoneOffset } from "./types/aggregate.interface";

/** The periods a date groups by. */
export const PERIODS: readonly AggregatePeriod[] = Object.freeze([
	"hour",
	"day",
	"week",
	"month",
	"year",
]);

const DAY = 86_400;
/** The years whose changes of offset are read: before and after them, the nearest offset holds. */
const [FIRST, LAST] = [
	Date.UTC(1900, 0, 1) / 1000,
	Date.UTC(2100, 0, 1) / 1000,
];
/** Shorter than any time a zone kept an offset for, so that no change is stepped over. */
const STEP = 14 * DAY;

const UTC: readonly ZoneOffset[] = Object.freeze([
	Object.freeze({ from: FIRST, seconds: 0 }),
]);
const zones = new Map<string, readonly ZoneOffset[]>([["UTC", UTC]]);

/** The offset of the zone of `format` at `second`, in seconds east of UTC. */
function offsetAt(format: Intl.DateTimeFormat, second: number): number {
	const parts: Record<string, number> = {};
	for (const { type, value } of format.formatToParts(second * 1000)) {
		parts[type] = Number(value);
	}
	const { year, month, day, hour, minute, second: at } = parts;
	const local = Date.UTC(
		year as number,
		(month as number) - 1,
		day,
		hour,
		minute,
		at,
	);
	return local / 1000 - second;
}

/**
 * The offsets of the time zone `zone` from 1900 to 2100, each with the second
 * it holds from; `undefined` for a name that is no time zone. They come from
 * the runtime, once by zone, and every provider is given the same: two stores
 * with other tables of time zones still put a row in the same period.
 */
export function zoneOffsetsOf(zone: string): readonly ZoneOffset[] | undefined {
	const known = zones.get(zone);
	if (known !== undefined) return known;
	let format: Intl.DateTimeFormat;
	try {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone: zone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
	} catch {
		return undefined;
	}
	// A zone has many spellings and names: it is kept once.
	const { timeZone } = format.resolvedOptions();
	const same = zones.get(timeZone);
	if (same !== undefined) return same;
	let seconds = offsetAt(format, FIRST);
	const offsets: ZoneOffset[] = [Object.freeze({ from: FIRST, seconds })];
	for (let from = FIRST; from < LAST; from += STEP) {
		const next = offsetAt(format, from + STEP);
		if (next === seconds) continue;
		let [before, after] = [from, from + STEP];
		while (after - before > 1) {
			const middle = Math.floor((before + after) / 2);
			if (offsetAt(format, middle) === seconds) before = middle;
			else after = middle;
		}
		seconds = offsetAt(format, after);
		offsets.push(Object.freeze({ from: after, seconds }));
		// Two changes in one step: the second is looked for from the first.
		if (seconds !== next) from = after - STEP;
	}
	zones.set(timeZone, Object.freeze(offsets));
	return offsets;
}

const two = (value: number): string => String(value).padStart(2, "0");

/** An offset as a date and time writes it: `-03:00`, with seconds only when it has them. */
export function offsetTextOf(seconds: number): string {
	const all = Math.abs(seconds);
	const rest = all % 60;
	return `${seconds < 0 ? "-" : "+"}${two(Math.floor(all / 3600))}:${two(Math.floor(all / 60) % 60)}${rest === 0 ? "" : `:${two(rest)}`}`;
}

/** The offset `offsets` have at `second`. */
function offsetOf(offsets: readonly ZoneOffset[], second: number): number {
	let [low, high] = [0, offsets.length - 1];
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if ((offsets[middle] as ZoneOffset).from <= second) low = middle;
		else high = middle - 1;
	}
	return (offsets[low] as ZoneOffset).seconds;
}

/**
 * The period of `every` that holds `value`, a date or a date and time as it is
 * stored, in the zone of `offsets`: `2027-01-03` for a day and for a week (its
 * Monday), `2027-01`, `2027`, and `2027-01-03T10:00:00-03:00` for an hour,
 * whose offset tells apart the two of a day that repeats one. `undefined` for
 * a value that is no date.
 */
export function periodOf(
	value: unknown,
	every: AggregatePeriod,
	offsets: readonly ZoneOffset[] = UTC,
): string | undefined {
	const time =
		value instanceof Date ? value.getTime() : Date.parse(String(value));
	if (Number.isNaN(time)) return undefined;
	const second = Math.floor(time / 1000);
	const offset = offsetOf(offsets, second);
	const local = second + offset;
	const textOf = (at: number) => new Date(at * 1000).toISOString();
	switch (every) {
		case "hour":
			return `${textOf(local).slice(0, 13)}:00:00${offsetTextOf(offset)}`;
		case "day":
			return textOf(local).slice(0, 10);
		case "week": {
			// The first of January 1970 was a Thursday, 3 days after a Monday.
			const day = Math.floor(local / DAY);
			const since = (((day + 3) % 7) + 7) % 7;
			return textOf((day - since) * DAY).slice(0, 10);
		}
		case "month":
			return textOf(local).slice(0, 7);
		default:
			return textOf(local).slice(0, 4);
	}
}
