import { describe, expect, test } from "bun:test";
import { type Cron, cronOf, lastTimeOf } from "./cron";

const DAY = 86_400_000;
const YEAR = 366 * DAY;

function read(expression: string): Cron {
	const cron = cronOf(expression);
	if ("problem" in cron) throw new Error(cron.problem);
	return cron;
}
/** The last time of `expression` up to `now`, looked for in the years before it. */
const last = (expression: string, now: string, window = YEAR) => {
	const time = lastTimeOf(read(expression), Date.parse(now), window);
	return time === undefined ? undefined : new Date(time).toISOString();
};

describe("the last time of a cron expression", () => {
	// 2026-12-20 is a Sunday; 2028 is a leap year and 2100 is not.
	const table: [string, string, string][] = [
		["* * * * *", "2026-12-20T10:07:59.999Z", "2026-12-20T10:07"],
		["0 3 * * *", "2026-12-20T03:00:00.000Z", "2026-12-20T03:00"],
		["0 3 * * *", "2026-12-20T02:59:59.999Z", "2026-12-19T03:00"],
		["*/15 * * * *", "2026-12-20T10:07:00Z", "2026-12-20T10:00"],
		["5-59/15 * * * *", "2026-12-20T10:04:00Z", "2026-12-20T09:50"],
		["0 9-17 * * 1-5", "2026-12-20T10:00:00Z", "2026-12-18T17:00"],
		["0 9-17 * * MON-FRI", "2026-12-20T10:00:00Z", "2026-12-18T17:00"],
		["30 4 1,15 * *", "2026-12-20T10:00:00Z", "2026-12-15T04:30"],
		["0 0 1 JAN *", "2026-12-20T10:00:00Z", "2026-01-01T00:00"],
		["0 0 1 */3 *", "2026-12-20T10:00:00Z", "2026-10-01T00:00"],
		["0 0 31 * *", "2026-12-20T10:00:00Z", "2026-10-31T00:00"],
		["0 0 30 * *", "2027-03-10T00:00:00Z", "2027-01-30T00:00"],
		["0 0 29 2 *", "2028-03-01T00:00:00Z", "2028-02-29T00:00"],
		["0 0 28-31 2 *", "2027-03-05T00:00:00Z", "2027-02-28T00:00"],
		["59 23 31 12 *", "2027-01-01T00:00:00Z", "2026-12-31T23:59"],
		// Sunday is 0 and 7, and ends a week that starts on another day.
		["0 12 * * 0", "2026-12-20T13:00:00Z", "2026-12-20T12:00"],
		["0 12 * * 7", "2026-12-20T13:00:00Z", "2026-12-20T12:00"],
		["0 12 * * sun", "2026-12-20T13:00:00Z", "2026-12-20T12:00"],
		["0 12 * * 5-7", "2026-12-20T13:00:00Z", "2026-12-20T12:00"],
		["0 12 * * FRI-SUN", "2026-12-20T11:00:00Z", "2026-12-19T12:00"],
		["0 12 * * 0-5", "2026-12-20T11:00:00Z", "2026-12-18T12:00"],
		// The 13th, or a Friday: both are given, so either does.
		["0 0 13 * FRI", "2026-12-17T00:00:00Z", "2026-12-13T00:00"],
		["0 0 13 * FRI", "2026-12-20T00:00:00Z", "2026-12-18T00:00"],
		// A field that starts with * restricts the other: days 1, 8, 15... that are Mondays.
		["0 0 */7 * MON", "2026-12-20T00:00:00Z", "2026-06-29T00:00"],
		// One whose day never comes still has its Mondays.
		["0 0 30 2 MON", "2026-12-20T00:00:00Z", "2026-02-23T00:00"],
		["  0   3 *  * * ", "2026-12-20T10:00:00Z", "2026-12-20T03:00"],
	];
	for (const [expression, now, time] of table) {
		test(`${expression} at ${now} (#198)`, () => {
			expect(last(expression, now)).toBe(`${time}:00.000Z`);
		});
	}

	test("looks no further back than it is told (#198)", () => {
		const hour = 3_600_000;
		expect(last("0 3 * * *", "2026-12-20T03:59:59.999Z", hour)).toBe(
			"2026-12-20T03:00:00.000Z",
		);
		expect(last("0 3 * * *", "2026-12-20T04:00:00Z", hour)).toBeUndefined();
		// The February 29 of 2100 is not there.
		expect(last("0 0 29 2 *", "2100-12-31T00:00:00Z")).toBeUndefined();
	});

	test("is what a search of every minute finds (#198)", () => {
		// A small generator with a seed, so that a failure comes again.
		let seed = 198;
		const below = (count: number) => {
			seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
			return Math.floor((seed / 2_147_483_648) * count);
		};
		/** A field as text, and whether it takes a value, written another way. */
		const field = (from: number, to: number) => {
			const parts = Array.from({ length: 1 + below(3) }, () => {
				const a = from + below(to - from + 1);
				const b = a + below(to - a + 1);
				const step = 1 + below(Math.max(1, b - a));
				return [
					{ text: `${a}`, takes: (v: number) => v === a },
					{ text: `${a}-${b}`, takes: (v: number) => v >= a && v <= b },
					{
						text: `${a}-${b}/${step}`,
						takes: (v: number) => v >= a && v <= b && (v - a) % step === 0,
					},
				][below(3)] as { text: string; takes: (value: number) => boolean };
			});
			const kind = below(4);
			if (kind === 0) return { text: "*", star: true, takes: () => true };
			if (kind === 1) {
				const step = 2 + below(3);
				return {
					text: `*/${step}`,
					star: true,
					takes: (value: number) => (value - from) % step === 0,
				};
			}
			return {
				text: parts.map(({ text }) => text).join(","),
				star: false,
				takes: (value: number) => parts.some((part) => part.takes(value)),
			};
		};
		let found = 0;
		for (let round = 0; round < 400; round++) {
			const [minute, hour, day, month, weekday] = [
				field(0, 59),
				field(0, 23),
				field(1, 31),
				field(1, 12),
				field(0, 6),
			] as const;
			const expression = [minute, hour, day, month, weekday]
				.map(({ text }) => text)
				.join(" ");
			const cron = cronOf(expression);
			const now = Date.UTC(2024 + below(8), below(12), 1 + below(31), 0, 0, 0);
			const at = now + below(DAY);
			const window = DAY * 2;
			let expected: number | undefined;
			// 2024-01-01 was a Monday.
			const monday = Date.UTC(2024, 0, 1);
			for (let time = at - (at % 60_000); at - time < window; time -= 60_000) {
				const [, m, d, h, min] = new Date(time)
					.toISOString()
					.split(/[-T:]/)
					.map(Number) as [number, number, number, number, number];
				const week = (Math.floor((time - monday) / DAY) + 1) % 7;
				const days = [day.takes(d), weekday.takes(week)];
				if (
					minute.takes(min) &&
					hour.takes(h) &&
					month.takes(m) &&
					(day.star || weekday.star ? days.every(Boolean) : days.some(Boolean))
				) {
					expected = time;
					break;
				}
			}
			if ("problem" in cron) {
				expect([expression, cron.problem, expected]).toEqual([
					expression,
					expect.stringContaining("never happens"),
					undefined,
				]);
				continue;
			}
			if (expected !== undefined) found++;
			expect([expression, at, lastTimeOf(cron, at, window)]).toEqual([
				expression,
				at,
				expected,
			]);
		}
		expect(found).toBeGreaterThan(50);
	});
});

describe("an expression that is refused", () => {
	const table: [unknown, string][] = [
		[undefined, "five fields"],
		["", "five fields"],
		["0 3 * *", "five fields"],
		["0 0 3 * * *", "five fields"],
		["@daily", "five fields"],
		["60 * * * *", '"60" is not valid for the minute'],
		["* 24 * * *", '"24" is not valid for the hour'],
		["* * 0 * *", '"0" is not valid for the day of month'],
		["* * 32 * *", '"32" is not valid for the day of month'],
		["* * * 13 *", '"13" is not valid for the month'],
		["* * * * 8", '"8" is not valid for the day of week'],
		["* * * FOO *", '"FOO" is not valid for the month'],
		["* * MON * *", '"MON" is not valid for the day of month'],
		["-5 * * * *", '"-5" is not valid'],
		["1.5 * * * *", '"1.5" is not valid'],
		["1-2-3 * * * *", '"1-2-3" is not valid'],
		["1, * * * *", '"" is not valid'],
		["*/5/2 * * * *", '"*/5/2" is not valid'],
		["* 22-2 * * *", "a range goes up"],
		["5/15 * * * *", "a step needs * or a range (5-59/5)"],
		["*/0 * * * *", "the step must be"],
		["*/x * * * *", "the step must be"],
		["*/90 * * * *", "the step must be"],
		["0 */24 * * *", "the step must be"],
		["0 0 30 2 *", "never happens"],
		["0 0 31 4,6,9,11 *", "never happens"],
		["0 0 30,31 2 */2", "never happens"],
	];
	for (const [expression, reason] of table) {
		test(`${JSON.stringify(expression)} (#198)`, () => {
			const read = cronOf(expression);
			expect("problem" in read && read.problem).toContain(reason);
		});
	}
});
