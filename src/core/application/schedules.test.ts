import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import type { IRepositoryProvider } from "../../adapters";
import { scheduleProblemOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	type ITracer,
	inMemoryProvider,
	listOf,
	memoryLogProvider,
	memoryTracer,
	propertyOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { manualClock, testApplicationOf } from "../../testing/index";

const Nothing = blueprintOf(() => ({}));
const START = "2027-03-10T12:00:00.000Z";
const NIGHTLY = { job: "clean", cron: "0 3 * * *" } as const;

/** An application whose job writes down each input it ran with. */
function cleaner(
	schedules: object = { nightly: NIGHTLY },
	{
		provider = inMemoryProvider() as IRepositoryProvider,
		clock = manualClock(START),
		ran = [] as number[],
		fails = false,
		trace = undefined as ITracer | undefined,
	} = {},
) {
	class Clean extends useCaseOf({
		name: "Clean",
		blueprint: blueprintOf((ctx) => ({ days: ctx.optionalOf(ctx.integer) })),
		response: Nothing,
	}) {
		async execute() {
			ran.push(this.input.days ?? 0);
			if (fails) throw new Error("down");
			return {};
		}
	}
	const Deliveries = deliveriesOf();
	const log = memoryLogProvider();
	const App = applicationOf({
		name: "cleaner",
		provider,
		runtime: { clock },
		log: { level: "debug", providers: [log] },
		...(trace === undefined ? {} : { trace }),
		entities: { Delivery },
		repositories: { Deliveries },
		useCases: { Clean },
		delivery: { repository: Deliveries, retention: { days: 1 } },
		jobs: { clean: { run: Clean, maxAttempts: 1 } },
		schedules: schedules as { nightly: typeof NIGHTLY },
	});
	const rows = async () =>
		(
			await Promise.all(
				(["pending", "done", "dead"] as const).map((status) =>
					App.repositories.Deliveries.findMany({
						where: { queue: "default", status },
					}),
				),
			)
		).flat();
	const keys = async () => (await rows()).map(({ key }) => key).sort();
	return { App, clock, ran, rows, keys, log };
}

describe("the ticks of a schedule", () => {
	test("a pass enqueues and runs the job of a tick, once (#198)", async () => {
		const { App, clock, ran, keys } = cleaner({
			nightly: { ...NIGHTLY, input: { days: 30 } },
		});
		expect((await App.deliveries.drain()).done).toBe(0);
		clock.set("2027-03-11T03:00:00Z");
		expect((await App.deliveries.drain()).done).toBe(1);
		clock.advance({ minutes: 10 });
		expect((await App.deliveries.drain()).done).toBe(0);
		expect(ran).toEqual([30]);
		expect(await keys()).toEqual(["schedule:nightly:2027-03-11T03:00:00.000Z"]);
		clock.set("2027-03-12T03:00:30Z");
		await App.deliveries.drain();
		expect(ran).toEqual([30, 30]);
	});

	test("every is counted from 1970, not from the start of a process (#198)", async () => {
		const clock = manualClock("2027-03-10T12:07:21.500Z");
		const { App, keys } = cleaner(
			{ poll: { job: "clean", every: { minutes: 5 } } },
			{ clock },
		);
		await App.deliveries.drain();
		clock.advance({ minutes: 2, seconds: 38 });
		await App.deliveries.drain();
		expect(await keys()).toHaveLength(1);
		clock.advance({ seconds: 1 });
		await App.deliveries.drain();
		expect(await keys()).toEqual([
			"schedule:poll:2027-03-10T12:05:00.000Z",
			"schedule:poll:2027-03-10T12:10:00.000Z",
		]);
	});

	test("any number of instances over one store run it once (#198)", async () => {
		const provider = inMemoryProvider();
		const clock = manualClock("2027-03-11T03:00:00Z");
		const ran: number[] = [];
		const instances = Array.from({ length: 4 }, () =>
			cleaner(undefined, { provider, clock, ran }),
		);
		await Promise.all(instances.map(({ App }) => App.deliveries.drain()));
		await Promise.all(instances.map(({ App }) => App.deliveries.drain()));
		expect(ran).toEqual([0]);
	});

	test("after a stop, only the last tick runs, and only within the hour (#198)", async () => {
		const poll = { job: "clean", every: { minutes: 5 } };
		const { App, clock, keys } = cleaner({ poll, nightly: NIGHTLY });
		await App.deliveries.drain();
		clock.set("2027-03-11T03:59:59.999Z");
		expect((await App.deliveries.drain()).done).toBe(2);
		expect(await keys()).toEqual([
			"schedule:nightly:2027-03-11T03:00:00.000Z",
			"schedule:poll:2027-03-10T12:00:00.000Z",
			"schedule:poll:2027-03-11T03:55:00.000Z",
		]);
		const late = cleaner(undefined, {
			clock: manualClock("2027-03-11T04:00:00Z"),
		});
		expect((await late.App.deliveries.drain()).done).toBe(0);
		// The same for an every longer than the window: the day starts at 00:00.
		const daily = cleaner(
			{ daily: { job: "clean", every: { days: 1 } } },
			{ clock: manualClock("2027-03-11T01:00:00Z") },
		);
		expect((await daily.App.deliveries.drain()).done).toBe(0);
	});

	test("a tick whose delivery was removed or discarded does not come back (#198)", async () => {
		for (const fails of [false, true]) {
			const provider = inMemoryProvider();
			const clock = manualClock("2027-03-11T03:00:00Z");
			const ran: number[] = [];
			const options = { provider, clock, ran, fails };
			const first = cleaner(undefined, options);
			await first.App.deliveries.drain();
			if (fails) {
				const [row] = await first.rows();
				await first.App.deliveries.discard(row?.id as string);
			}
			// Each time another process, which knows nothing of the tick.
			for (const time of ["03:01", "03:59", "23:59"]) {
				clock.set(`2027-03-11T${time}:00Z`);
				await cleaner(undefined, options).App.deliveries.drain();
			}
			expect(await first.keys()).toHaveLength(1);
			clock.set("2027-03-12T03:00:00Z");
			clock.advance(-1);
			const report = await cleaner(undefined, options).App.deliveries.drain();
			expect(report.removed).toBe(0);
			clock.advance(1);
			await cleaner(undefined, options).App.deliveries.drain();
			expect(await first.keys()).toEqual([
				"schedule:nightly:2027-03-12T03:00:00.000Z",
			]);
			expect(ran).toEqual([0, 0]);
		}
	});

	test("a clock that goes back, or is behind, repeats no tick (#198)", async () => {
		const provider = inMemoryProvider();
		const clock = manualClock("2027-03-11T03:00:00Z");
		const ran: number[] = [];
		const ahead = cleaner(undefined, { provider, clock, ran });
		await ahead.App.deliveries.drain();
		// Another instance, whose clock is a minute behind, gets there later.
		const behind = manualClock("2027-03-11T02:59:00Z");
		const other = cleaner(undefined, { provider, clock: behind, ran });
		await other.App.deliveries.drain();
		behind.advance({ minutes: 1 });
		await other.App.deliveries.drain();
		clock.set("2027-03-11T02:58:00Z");
		await ahead.App.deliveries.drain();
		clock.set("2027-03-11T03:00:01Z");
		await ahead.App.deliveries.drain();
		expect(ran).toEqual([0]);
	});

	test("a pass asks the store once for each tick, and one that fails does not hold the others (#198)", async () => {
		const memory = inMemoryProvider();
		let down = true;
		let reads = 0;
		const provider = Object.create(memory, {
			findOne: {
				value: async (...args: Parameters<typeof memory.findOne>) => {
					reads++;
					if (down && JSON.stringify(args).includes("schedule:a:")) {
						throw new Error("no answer");
					}
					return memory.findOne(...args);
				},
			},
		}) as IRepositoryProvider;
		const every = { hours: 1 };
		const { App, ran, log } = cleaner(
			{
				a: { job: "clean", every, input: { days: 1 } },
				b: { job: "clean", every, input: { days: 2 } },
			},
			{ provider },
		);
		await expect(App.deliveries.drain()).rejects.toThrow("no answer");
		expect(ran).toEqual([2]);
		expect(
			log.entries.some(({ event }) => event === "delivery-drain-failed"),
		).toBe(true);
		down = false;
		await App.deliveries.drain();
		expect(ran).toEqual([2, 1]);
		reads = 0;
		await App.deliveries.drain();
		expect(reads).toBe(0);
	});

	test("names every schedule whose tick was not stored (#198)", async () => {
		const memory = inMemoryProvider();
		const provider = Object.create(memory, {
			findOne: {
				value: async () => {
					throw new Error("no answer");
				},
			},
		}) as IRepositoryProvider;
		const schedule = { job: "clean", every: { hours: 1 } };
		const { App, log } = cleaner({ a: schedule, b: schedule }, { provider });
		await expect(App.deliveries.drain()).rejects.toThrow("no answer");
		expect(
			log.entries
				.filter(({ event }) => event === "delivery-drain-failed")
				.map(({ fields }) => fields.schedule),
		).toEqual(["a", "b"]);
	});

	test("the log and the span of a run name its schedule, and no other (#198)", async () => {
		for (const fails of [false, true]) {
			const trace = memoryTracer();
			const clock = manualClock("2027-03-11T03:00:00Z");
			const { App, log } = cleaner(undefined, { trace, clock, fails });
			await App.deliveries.drain();
			await App.jobs.clean.enqueue({}, { key: "x" });
			await App.deliveries.drain();
			const event = fails ? "delivery-dead" : "delivery-done";
			expect(
				log.entries
					.filter((entry) => entry.event === event)
					.map(({ fields }) => fields.schedule),
			).toEqual(["nightly", undefined]);
			expect(
				trace.spans
					.filter(({ name }) => name === "delivery job clean")
					.map(({ attributes }) => attributes["afora.delivery.schedule"]),
			).toEqual(["nightly", undefined]);
		}
	});

	test("the worker ticks, and nothing does before it starts (#198)", async () => {
		const clock = manualClock("2027-03-11T03:00:00Z");
		const { App, ran, keys } = cleaner(undefined, { clock });
		await App.start({ register: false });
		expect(await keys()).toEqual([]);
		App.deliveries.start();
		// It waits for what the first pass stores and runs.
		await App.deliveries.stop();
		expect(await keys()).toHaveLength(1);
		await App.deliveries.drain();
		expect(ran).toEqual([0]);
		await App.stop();
	});
});

describe("app.schedules", () => {
	test("run enqueues the job now, with the input of the schedule, as often as it is called (#198)", async () => {
		const { App, ran } = cleaner({
			nightly: { ...NIGHTLY, input: { days: 7 } },
		});
		const first = await App.schedules.nightly.run();
		const second = await App.schedules.nightly.run();
		expect([first.stored, second.stored]).toEqual([true, true]);
		expect((await App.deliveries.drain()).done).toBe(2);
		expect(ran).toEqual([7, 7]);
	});

	test("is empty without schedules (#198)", () => {
		expect(applicationOf({ name: "bare" }).schedules).toEqual({});
	});
});

describe("declaring schedules", () => {
	const every = { minutes: 5 };
	const table: [string, object, string][] = [
		["a job that is not there", { job: "cleam", every }, 'the job "cleam"'],
		["no job", { every }, 'the job "undefined"'],
		["no timing", { job: "clean" }, "either every or cron"],
		["two timings", { ...NIGHTLY, every }, "either every or cron"],
		[
			"a cron of six fields",
			{ job: "clean", cron: "0 0 3 * * *" },
			"five fields",
		],
		[
			"a cron that never happens",
			{ job: "clean", cron: "0 0 30 2 *" },
			'schedules.nightly: cron "0 0 30 2 *": it never happens',
		],
		[
			"an every under a minute",
			{ job: "clean", every: { seconds: 59 } },
			"from one minute",
		],
		[
			"an every over a year",
			{ job: "clean", every: { days: 366 } },
			"to 365 days",
		],
		[
			"an every with a part of a second",
			{ job: "clean", every: { seconds: 60.5 } },
			"whole seconds",
		],
		[
			"an every of another unit",
			{ job: "clean", every: { weeks: 1 } },
			"every",
		],
		[
			"an input the job does not take",
			{ ...NIGHTLY, input: { days: "x" } },
			"schedules.nightly.input",
		],
		[
			"an input that is not JSON",
			{ ...NIGHTLY, input: { days: new Date(0) } },
			"plain objects",
		],
		["another key", { ...NIGHTLY, timezone: "UTC" }, "{ job, input? }"],
	];
	for (const [name, schedule, reason] of table) {
		test(`refuses ${name} (#198)`, () => {
			expect(() => cleaner({ nightly: schedule })).toThrow(reason);
		});
	}

	test("refuses a name that is not an identifier (#198)", () => {
		expect(() => cleaner({ "each-night": NIGHTLY })).toThrow("identifier");
		expect(() => cleaner([])).toThrow("schedules by name");
	});

	test("an input with a required key has to be given (#198)", () => {
		class Report extends useCaseOf({
			name: "Report",
			blueprint: blueprintOf((ctx) => ({ month: ctx.string })),
			response: Nothing,
		}) {
			async execute() {
				return {};
			}
		}
		const Deliveries = deliveriesOf();
		expect(() =>
			applicationOf({
				name: "reports",
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { Deliveries },
				useCases: { Report },
				delivery: { repository: Deliveries },
				jobs: { report: { run: Report } },
				schedules: { monthly: { job: "report", cron: "0 0 1 * *" } },
			}),
		).toThrow("month");
	});

	test("an input has to give the context of its job too (#198)", () => {
		class Close extends useCaseOf({
			name: "Close",
			blueprint: blueprintOf((ctx) => ({ project: ctx.string })),
			context: blueprintOf((ctx) => ({ projectId: ctx.id })),
			response: Nothing,
		}) {
			async execute() {
				void this.context.projectId;
				return {};
			}
		}
		const closing = (project: string) => {
			const Deliveries = deliveriesOf();
			return applicationOf({
				name: "billing",
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { Deliveries },
				useCases: { Close },
				delivery: { repository: Deliveries },
				jobs: {
					close: { run: Close, context: { projectId: "$input.project" } },
				},
				schedules: {
					monthly: { job: "close", cron: "0 0 1 * *", input: { project } },
				},
			});
		};
		expect(() => closing("one")).toThrow("schedules.monthly.input");
		expect(() => closing("0190a0f0-0000-7000-8000-000000000001")).not.toThrow();
	});

	test("takes amounts whose sum is a whole number of seconds (#198)", () => {
		for (const amount of [
			{ minutes: 1 },
			{ minutes: 1.1 },
			{ hours: 0.1 },
			{ days: 365 },
			{ minutes: 1, seconds: 30 },
		]) {
			expect(scheduleProblemOf({ every: amount })).toBeUndefined();
		}
		expect(scheduleProblemOf({ cron: "0 3 * * *" })).toBeUndefined();
		expect(scheduleProblemOf({ cron: 5 })).toContain("five fields");
	});

	test("describe gives them as declared (#198)", () => {
		const input = { days: 30 };
		const { App } = cleaner({
			nightly: { ...NIGHTLY, input },
			poll: { job: "clean", every },
		});
		const described = App.describe();
		expect(JSON.parse(JSON.stringify(described.schedules))).toEqual({
			nightly: { from: "cleaner", ...NIGHTLY, input },
			poll: { from: "cleaner", job: "clean", every },
		});
		expect(cleaner({}).App.describe()).not.toHaveProperty("schedules");
	});
});

describe("the schedules of other applications", () => {
	test("extends inherits them, and refuses two with one name (#198)", async () => {
		const { App, clock, ran } = cleaner();
		const Site = applicationOf({
			name: "site",
			extends: [App],
			schedules: { hourly: { job: "clean", every: { hours: 1 } } },
		});
		expect(Object.keys(Site.schedules).sort()).toEqual(["hourly", "nightly"]);
		await Site.schedules.nightly.run();
		expect(Site.describe().schedules?.nightly?.from).toBe("cleaner");
		clock.set("2027-03-11T03:00:00Z");
		expect((await Site.deliveries.drain()).done).toBe(3);
		expect(ran).toHaveLength(3);
		expect(() =>
			applicationOf({
				name: "site",
				extends: [App],
				schedules: { nightly: { job: "clean", cron: "0 4 * * *" } },
			}),
		).toThrow('The schedule "nightly" is declared twice');
	});

	test("app.with and testApplicationOf keep them (#198)", async () => {
		const { App, ran, keys } = cleaner();
		const replaced: string[] = [];
		const Fake = App.with({
			useCases: {
				Clean: async () => {
					replaced.push("ran");
					return {};
				},
			},
		});
		await Fake.schedules.nightly.run();
		await Fake.deliveries.drain();
		expect([replaced, ran]).toEqual([["ran"], []]);

		const clock = manualClock("2027-03-11T03:00:00Z");
		const tested = await testApplicationOf(App, { runtime: { clock } });
		expect((await tested.deliveries.drain()).done).toBe(1);
		expect(ran).toEqual([0]);
		await tested.stop();
		expect(await keys()).toEqual([]);
	});
});

describe("the summary of a scheduled run", () => {
	class Pin extends propertyOf({
		name: "pin",
		schema: Type.Integer(),
		default: 1,
		sensitive: true,
	}) {}

	/** An application whose nightly job answers counts, a text and a secret. */
	function counting() {
		const clock = manualClock(START);
		class Clean extends useCaseOf({
			name: "Clean",
			blueprint: Nothing,
			response: blueprintOf((ctx) => ({
				handled: ctx.integer,
				failed: ctx.integer,
				note: ctx.string,
				pin: Pin,
			})),
		}) {
			async execute() {
				return { handled: 7, failed: 0, note: "ana@example.com", pin: 1234 };
			}
		}
		const Deliveries = deliveriesOf();
		const log = memoryLogProvider();
		const App = applicationOf({
			name: "counting",
			provider: inMemoryProvider(),
			runtime: { clock },
			log: { level: "debug", providers: [log] },
			entities: { Delivery },
			repositories: { Deliveries },
			useCases: { Clean },
			delivery: { repository: Deliveries, retention: { days: 1 } },
			jobs: { clean: { run: Clean } },
			schedules: { nightly: NIGHTLY },
		});
		const done = () =>
			log.entries
				.filter(({ event }) => event === "delivery-done")
				.map(({ fields }) => fields);
		return { App, clock, done };
	}

	test("its delivery-done line holds the numbers of the answer, and no text or secret (#198)", async () => {
		const { App, clock, done } = counting();
		clock.set("2027-03-11T03:00:00Z");
		await App.deliveries.drain();
		expect(done()).toMatchObject([
			{ schedule: "nightly", summary: { handled: 7, failed: 0 } },
		]);
		expect(done()[0]?.summary).toEqual({ handled: 7, failed: 0 });
		expect(JSON.stringify(done())).not.toContain("ana@");
		expect(JSON.stringify(done())).not.toContain("1234");
	});

	test("a job that no schedule stored has no summary (#198)", async () => {
		const { App, done } = counting();
		await App.jobs.clean.enqueue({});
		await App.deliveries.drain();
		expect(done()).toHaveLength(1);
		expect(done()[0]).not.toHaveProperty("summary");
	});
});

describe("the summary of an answer that is a list", () => {
	test("is left out: the numbers of a list are values, not counts (#198)", async () => {
		const clock = manualClock(START);
		class Clean extends useCaseOf({
			name: "Clean",
			blueprint: Nothing,
			response: listOf(blueprintOf((ctx) => ({ n: ctx.integer })).properties.n),
		}) {
			async execute() {
				return [52998224725, 9500];
			}
		}
		const Deliveries = deliveriesOf();
		const log = memoryLogProvider();
		const App = applicationOf({
			name: "listing",
			provider: inMemoryProvider(),
			runtime: { clock },
			log: { level: "debug", providers: [log] },
			entities: { Delivery },
			repositories: { Deliveries },
			useCases: { Clean },
			delivery: { repository: Deliveries, retention: { days: 1 } },
			jobs: { clean: { run: Clean } },
			schedules: { nightly: NIGHTLY },
		});
		clock.set("2027-03-11T03:00:00Z");
		await App.deliveries.drain();
		const done = log.entries.filter(({ event }) => event === "delivery-done");
		expect(done).toHaveLength(1);
		expect(done[0]?.fields).not.toHaveProperty("summary");
	});
});
