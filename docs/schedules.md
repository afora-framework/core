# Schedules

A schedule enqueues a [job](jobs.md) by itself: every five minutes, every night at 03:00, on the first of the month. It has no process of its own. Each pass of the [deliveries](deliveries.md) looks at the clock, stores the job of each tick that came, once however many processes run, and runs it with the others.

It is experimental: import from `@afora/core/experimental`, whose exports may change in any release (see [API tiers](api-tiers.md)).

## Declaring one

`schedules` names each one, with the job it enqueues and when:

```ts
import {
	applicationOf,
	blueprintOf,
	inMemoryProvider,
	useCaseOf,
} from "@afora/core";
import { deliveriesOf, Delivery } from "@afora/core/experimental";

export class Cleanup extends useCaseOf({
	name: "Cleanup",
	blueprint: blueprintOf((ctx) => ({ days: ctx.integer })),
	response: blueprintOf(() => ({})),
}) {
	async execute() {
		console.log(`removing what is older than ${this.input.days} days`);
		return {};
	}
}

const Deliveries = deliveriesOf();

export const App = applicationOf({
	name: "site",
	provider: inMemoryProvider(),
	entities: { Delivery },
	repositories: { Deliveries },
	useCases: { Cleanup },
	delivery: { repository: Deliveries },
	jobs: { cleanup: { run: Cleanup } },
	schedules: {
		nightly: { job: "cleanup", cron: "0 3 * * *", input: { days: 30 } },
		poll: { job: "cleanup", every: { minutes: 5 }, input: { days: 365 } },
	},
});
```

In an `afora.json`, the same is [`schedules`](afora-json.md#schedules).

| Key     | What it is                                                                             |
| ------- | -------------------------------------------------------------------------------------- |
| `job`   | The job, a key of `jobs`, which says the queue, the attempts and the context.          |
| `every` | A duration from one minute to 365 days, in whole seconds: `{ minutes: 5 }`.            |
| `cron`  | Five fields, read in UTC: `"0 3 * * *"`. A schedule has `cron` or `every`, never both. |
| `input` | The input of every run, as JSON. Required when the use case of the job requires a key. |

What cannot work is refused when the application is declared: a job that is not there, an `input` the use case does not take, an expression that cannot be read or that never happens, such as February 30.

The input is the same for every run, so the use case reads the clock and the data to find what is due: the bookings to expire, the invoices to charge. A job runs [at least once](jobs.md#running), so write it to be harmless when it runs twice.

### `every`

Ticks are counted from 1970-01-01T00:00:00Z and not from the start of a process, so every process has the same ones: `{ minutes: 5 }` ticks at 12:00, 12:05 and 12:10. `{ days: 1 }` ticks at 00:00 UTC, and `{ days: 7 }` on Thursdays, the day of the week 1970 began on. For another hour or day, use `cron`.

### `cron`

| Field        | Values                                        |
| ------------ | --------------------------------------------- |
| Minute       | 0 to 59                                       |
| Hour         | 0 to 23, in UTC                               |
| Day of month | 1 to 31                                       |
| Month        | 1 to 12, or `JAN` to `DEC`                    |
| Day of week  | 0 to 7, or `SUN` to `SAT`; 0 and 7 are Sunday |

Each field is `*`, a value, a range (`1-5`), a step over `*` or over a range (`*/15`, `9-17/2`), or a list of those (`1,15`).

- **Two days.** When both the day of month and the day of week are given, either does: `0 0 13 * FRI` is the 13th and every Friday. When one of them starts with `*`, both have to match, as in cron.
- **Short months.** `0 0 31 * *` skips the months without a 31st. For the end of the month, run on the first of the next one.
- **Steps start again.** `*/40` in the minutes is 0 and 40 of each hour. One that never reaches a second value, such as `*/90`, is refused: use `every: { minutes: 90 }`.
- **No time zone.** An hour is in UTC all year, so it moves by one in a place with daylight saving time.

Seconds, `@daily`, `L`, `W` and `#` are not read.

## Running

**Nothing ticks unless the deliveries run.** `app.start()` does not run them: call `app.deliveries.start()` in a process that stays up, which looks every second, or `app.deliveries.drain()`, which looks once.

On a serverless platform there is no process to look at the clock. Have the cron of the platform call a function that drains, as often as your shortest schedule and **more than once an hour**: a tick is [late after an hour](#ticks-that-were-missed), and the call of a platform may be late too.

<!-- docs:code continue -->
```ts
// The handler the cron of your platform calls, every minute for instance.
export async function tick() {
	const { more } = await App.deliveries.drain({ until: Date.now() + 20_000 });
	return { more };
}
```

Any number of processes may do it at once. The job of a tick is stored with the key `schedule:<name>:<tick>`, which only one of them gets to store.

### Ticks that were missed

When nothing ran for a while, a pass enqueues **only the last tick** of each schedule, and only when it is **less than one hour** old. The ones before it are skipped, so a process that comes back never starts a burst:

- `every: { minutes: 5 }`, back after three hours: one run.
- `cron: "0 3 * * *"`, back at 03:40: the run of that night, 40 minutes late.
- `cron: "0 3 * * *"`, back at 04:00: no run until the next night.

The same holds for a schedule that is new: deployed at 03:40, the one above runs at once. For a job that must not miss a day, tick more often and let the use case find in the data what was left to do.

### Clocks

A process whose clock is ahead enqueues a tick that much earlier, and the others find it stored. A clock that goes back does not repeat a tick either. Right after a stop, a process that is behind may still enqueue the tick before the last one, so two may run and not one.

A tick is not enqueued again after its delivery is removed: a delivery is kept for a day at least, and no tick is enqueued after an hour. `app.deliveries.discard(id)` keeps the delivery of a tick for the `retention` too, instead of removing it in the next pass. This holds while the clocks of your processes are less than 23 hours apart.

A tick does not wait for the one before it. When a run may take longer than the time between two ticks, put the job in a [queue](jobs.md#queues) of its own with `concurrency: 1`, which holds for each process.

### What you can see

The log line and the span of each attempt name the schedule (`schedule`, `afora.delivery.schedule`), and a tick that could not be stored is logged as `delivery-drain-failed` with its schedule; the next pass tries it again. See [Logging](logging.md#what-afora-logs) and [Tracing](tracing.md#spans-and-attributes). A run asked for with `run()` is a job like any other, and names none.

**The summary of a run** is what the use case answers. The `delivery-done` line of a tick holds, as `summary`, the finite numbers at the top of that answer (`{ "handled": 7, "failed": 0 }`), but those of a sensitive key: no text, list or object, which may hold values of someone. An answer that is itself a list has no summary. A number can be private too, such as a code, a salary or a document number: declare such a key `sensitive`, and it is left out.

The line is `debug` for that reason, and nothing of the answer is stored. The default level is `info`, so to see summaries give the application `log: { level: "debug" }` (which turns on every other debug line too) and look for `delivery-done` with a `schedule`. For more than counts, the use case logs what it wants to keep itself. A tick whose job is in a queue with a backend has no summary.

## Running one now

`app.schedules.<name>.run()` enqueues the job of a schedule with its input, whatever the clock says, for a route of your staff, a script or a test. It gives `{ id, stored }`, and two calls are two runs:

<!-- docs:code continue -->
```ts
await App.schedules.nightly.run();
await App.deliveries.drain();
```

## Who it runs as

Nobody: a schedule has no user, and neither has its job. The `context` is the one [the job declares](jobs.md#who-it-runs-as). When it takes the tenant from the input, the `input` of the schedule names one tenant. For all of them, schedule a use case that enqueues the job for each.

## Several applications

`extends` inherits schedules, and two with one name throw `ApplicationConflict`. `app.with` and `testApplicationOf` keep them. `app.describe()` gives them as they are declared, and so does the `afora_project` tool of [`@afora/mcp`](../packages/mcp/README.md).

An application that extends another and has a `provider` or a `delivery` of its own stores its ticks apart, so **the inherited schedules run once in each** when both deliver. Run the deliveries of only one of them, unless they share a store.

Two applications that do not extend one another need [a deliveries table each](deliveries.md#where-they-are-stored).

Renaming a schedule changes the key of its ticks: one that ran in the last hour under the old name runs once more under the new one.

## Testing

`manualClock` moves the time, and a pass looks at it:

<!-- docs:code continue -->
```ts
import { manualClock, testApplicationOf } from "@afora/core/testing";

const clock = manualClock("2027-01-01T02:59:00Z");
const test = await testApplicationOf(App, { runtime: { clock } });

clock.set("2027-01-01T03:00:00Z");
await test.deliveries.drain(); // runs `nightly`, and the tick of `poll`
```

More: [Jobs](jobs.md), [Deliveries](deliveries.md), [Applications](applications.md).
