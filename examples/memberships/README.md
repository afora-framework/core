# Memberships

A paid newsletter in one [`afora.json`](afora.json): writers publish editions, readers subscribe to a paid plan, a member gets each edition when it is sent, and a failed renewal ends the membership after 7 days. It shows [payments](../../docs/payments.md), [jobs](../../docs/jobs.md), [schedules](../../docs/schedules.md), [subscriptions](../../docs/subscriptions.md), the outbox and [mail](../../docs/mail.md) working together in one domain. Much of it is experimental ([API tiers](../../docs/api-tiers.md)). Read it; it is not a starting point to copy.

## What each part shows

| Part                             | What it shows                                                                                                                                                                                                                                                                                                                               | Where                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Accounts and plans               | Standard use cases: `register` (a reader cannot choose a role), `login` with a limit of attempts, `create` and `list` of plans, a draft owned by its writer.                                                                                                                                                                                | [`afora.json`](afora.json)                                                                 |
| Checkout                         | A payment service from [`@afora/payments`](../../packages/payments/README.md), here the memory gateway.                                                                                                                                                                                                                                     | `Subscribe`                                                                                |
| Webhook                          | The signature is checked before anything runs. Each event is kept in the transaction that queues its reading, so a 200 means kept and not applied; one not handled an hour later is queued again, for as long as it takes. The status in the body is not believed, the gateway is asked, and the plan is the one the gateway says was paid. | `ReceiveWebhook`, `RequeueEvents`, `ReadEvent`, `RecordAnswer`                             |
| No outside call in a transaction | The gateway and the mailer are called by commands without a transaction. A `revision` on the membership, compared under a lock, refuses an answer asked before the membership last changed.                                                                                                                                                 | [`membership.ts`](src/handlers/membership.ts), [`reconcile.ts`](src/handlers/reconcile.ts) |
| Subscriptions                    | `Payment.paid` and `BillingNotice.noticed` run the use case that changes the membership.                                                                                                                                                                                                                                                    | `subscriptions`                                                                            |
| Jobs and schedules               | Every minute: grace that ended and a period that passed with no renewal are asked about, and events not handled are queued again. An edition is sent at its time; mail goes on a queue of its own.                                                                                                                                          | `jobs`, `schedules`, `queues`                                                              |
| Outbox and live update           | A membership event is published only if its transaction committed, and the reader's WebSocket is told.                                                                                                                                                                                                                                      | `Lifecycle`, `Billing`, [`live.ts`](src/live.ts)                                           |
| Two stores                       | In memory, or SQLite or Postgres through [`@afora/drizzle`](../../packages/drizzle/README.md).                                                                                                                                                                                                                                              | [`database.ts`](src/database.ts)                                                           |

## From an event to a membership

`GatewayEvent.handled` says whether an event still has to be asked about.

1. `receive` keeps the event, not handled, and queues `readEvent`.
2. `readEvent` asks the gateway and queues `recordAnswer`. It marks the event handled only when the subscription is of no membership.
3. `record` makes a `Payment` or a `BillingNotice`. It marks handled an event whose membership is gone.
4. The record's event runs `activate` or `reconcile`, which apply it and mark the event handled, unless the membership changed since the gateway was asked (it is asked again) or the paid plan is not in the catalog.
5. Every minute, `requeueEvents` queues step 2 again for each event that is still not handled after an hour.

An `active` membership whose subscription the gateway reports as `past_due` or `incomplete` goes to `grace` for seven days: `incomplete` is how a [paused one is reported](../../docs/payments.md). Only an answer about the subscription the membership holds counts. `closeLapsed` ends it when the grace is over, and an `active` answer brings it back before that. A first subscription still `incomplete`, such as a checkout that was not finished, gives no grace and activates nothing.

## Run it

From the root of a fresh clone:

```bash
bun install
bun run test:memberships          # installs, type-checks and tests the example
cd examples/memberships
bun install
export JWT_SECRET=$(openssl rand -hex 32)
export PAYMENTS_WEBHOOK_SECRET=whsec_$(openssl rand -base64 32)
export MEMBERSHIPS_DB=memberships.db    # unset, data stays in memory
bun run start                     # http://localhost:3000/api, OpenAPI at /openapi.json
bun run generate                  # afora.json -> src/domain
```

No route makes a writer. With the variables above, and a database in a file, add one from `examples/memberships`:

```bash
bun -e 'import { app } from "./src/app.ts";
import { addWriter } from "./src/seed.ts";
await addWriter(app, { name: "Eve", email: "eve@example.com", password: "Change-this-passw0rd" });
await app.stop();'
```

No route simulates a payment either: the checkout address that `subscribe` answers belongs to the memory gateway and opens no page. The tests pay it.

| Variable                                           |                                                                                                                                                   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET`                                       | Required. At least 32 characters.                                                                                                                 |
| `PAYMENTS_WEBHOOK_SECRET`                          | Required. The secret of the webhook: `whsec_` and at least 32 characters of base64. Else the application does not start.                          |
| `MEMBERSHIPS_DB`                                   | A path or `:memory:` for SQLite, or a `postgres://` address, on a pool of 10. Unset, data is in memory. Any other `scheme://` address is refused. |
| `MAIL_FROM`                                        | Who editions are from.                                                                                                                            |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | With `SMTP_HOST`, mail goes over SMTP; without it, it is kept in memory and goes nowhere.                                                         |
| `PORT`                                             | 3000 by default.                                                                                                                                  |

## The files

[`src/domain`](src/domain) is generated from `afora.json`. Do not edit it: a test fails when it differs from what the spec gives.

These handlers are written by hand. No issue that would make them describable is linked yet. `ReadEvent`, `SyncMembership` and `DispatchEdition` are steps; the use cases below were not rewritten as steps to see how far they go.

| File                                                                                   | What it does in code                                                                                                                                                                 |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`membership.ts`](src/handlers/membership.ts)                                          | The state machine, a method of the entity: which answer of the gateway moves which status, and when grace has ended.                                                                 |
| [`receive.ts`](src/handlers/receive.ts)                                                | Reads a list of events of unknown shape, skips what has no ids, and keeps the rest.                                                                                                  |
| [`requeue.ts`](src/handlers/requeue.ts), [`queue-once.ts`](src/handlers/queue-once.ts) | Pages until there are no more, which steps have [no loop](../../docs/use-cases.md#what-steps-have-and-when-to-write-code) for, and replaces a finished job that still holds its key. |
| [`record.ts`](src/handlers/record.ts), [`reconcile.ts`](src/handlers/reconcile.ts)     | One rule, `apply`, shared by three use cases, with the comparison of the revision under the lock.                                                                                    |
| [`close-lapsed.ts`](src/handlers/close-lapsed.ts)                                      | Pages until there are no more, over two filters, with a job key for each membership.                                                                                                 |
| [`deliver.ts`](src/handlers/deliver.ts)                                                | Makes runs of spaces in the title one: a value in a step has no text functions.                                                                                                      |

The rest is wiring: [`database.ts`](src/database.ts) and [`schema.ts`](src/schema.ts) (the store), [`services.ts`](src/services.ts) and [`gateway.ts`](src/gateway.ts) (mail and payments), [`realtime.ts`](src/realtime.ts) and [`live.ts`](src/live.ts) (who may follow which topic, which the spec cannot say), [`app.ts`](src/app.ts), [`server.ts`](src/server.ts), [`register.ts`](src/register.ts), [`seed.ts`](src/seed.ts) and [`catalogs.ts`](catalogs.ts).

## What the tests check

No test waits on real time: the clock is `manualClock`, and queued work runs when the test drains it.

- `src/domain` equals what `afora.json` generates (no drift).
- Twelve invariants ([`invariants.ts`](invariants.ts)), in memory and on SQLite:

  | Invariant    | What it says                                                                        | Its careless variant                                                             |
  | ------------ | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
  | `sensitive`  | No password, hash, secret or subscription id is sent out.                           | An answer that shows the subscription.                                           |
  | `signature`  | A webhook is believed only with a valid signature.                                  | An endpoint that signs what arrives.                                             |
  | `once`       | An event is recorded once and activates once.                                       | A record that does not look for the event.                                       |
  | `ended`      | An ended membership gets no edition.                                                | A delivery that does not look at the membership.                                 |
  | `rolledBack` | A call that rolled back publishes and queues nothing.                               | A store without transactions.                                                    |
  | `problems`   | Errors are problem+json with the right status, never a 5xx for what a client sends. | An endpoint that fails on a subscription it does not know.                       |
  | `access`     | Each caller reaches only what is theirs.                                            | An answer that is another reader's; a session that lets anyone follow any topic. |
  | `plan`       | A membership has the plan the gateway says was paid.                                | A lookup that answers the plan chosen last.                                      |
  | `kept`       | A paid event is applied once, after any outage or dead job.                         | A schedule that queues no event again.                                           |
  | `found`      | A cancellation that no event told is found after the period.                        | A check that asks the gateway only about memberships in grace.                   |
  | `paying`     | An answer that says `active` never ends a membership.                               | A gateway adapter that calls a plan it does not know unpaid.                     |
  | `unpaid`     | A subscription that is no longer paid ends after the grace.                         | A gateway adapter that calls a paused subscription paid.                         |

  [`variants.ts`](variants.ts) holds the careless variants, and a test asks each one to fail its invariant.
- The webhook (bad signature, stale time, changed body, the same event twice), the states of a membership, the grace job, the schedule, the mail, the outbox, the recovery from outages, dead jobs and lost events, the store and the server, each in a `*.test.ts` of its own.
- [`scenario.ts`](scenario.ts) fills every stored shape.

The Stripe adapter of `@afora/payments` is not used here. In the repository it is tested only over recorded fixtures, not against the service. The handler of the webhook reads the `{ events }` body of the memory gateway; another gateway is [`gateway.ts`](src/gateway.ts), the webhook `scheme` in `afora.json` and that handler.

## In a container

**Nothing is deployed.** Everything below runs on a local Docker; no cloud account or paid service is used.

The packages are not published, so the image is built from a context that holds their tarballs. From the root, build the packages, then:

```bash
bun run build
for p in drizzle hono ws mail payments; do bun run --cwd packages/$p build; done
cd examples/memberships
bun install
bun scripts/context.ts .context           # the build context
docker build -t afora-memberships:dev .context
cp .env.example .env                      # fill in the three secrets, as it says
docker compose up -d                      # the application and its Postgres
curl http://localhost:3000/ready
```

`GET /health` and `GET /ready` are at the root ([health and readiness](../../docs/recipes/container.md#health-and-readiness)). On SIGTERM the server takes no more requests, answers the open ones, stops the application and exits 0.

**How long a stop takes.** compose.yaml gives it `SHUTDOWN_TIMEOUT_MS=30000` and waits 35 s. The open requests get 18 s of it, after which their connections are closed; the jobs that run then have up to 25 s. A job that runs longer is left: the process exits 0 with a `delivery-stop-timeout` line. If the whole takes over 30 s, it writes `stop-timeout` and exits 1. In both cases the job left behind is run again, by any process, once its lease of 5 minutes ends ([jobs](../../docs/jobs.md)). With the 9 s of a server run without compose, a job of more than a few seconds ends that way. MySQL is not offered: the example runs on SQLite, Postgres or memory.

### A new version

```bash
bun scripts/deploy.ts <version>
```

It runs `afora check`, builds the image, compares the lock of the schema with that of the version that runs, applies the migration, and starts the new image beside the old one, with no job and no port. Only once that candidate answers `/ready` is the old container stopped and the new one started; until then every failure leaves the old version serving. If the one that takes its place is not ready after all, the old one is started again. There is a short gap while the containers are swapped.

The first deploy of a state directory compares the new version with the columns of the database instead, and refuses one the version no longer declares. If an application of that name already runs and `.deploy/current.json` is missing (it was started with `docker compose up`, or the state was lost), the deploy is refused and touches nothing: restore the file, or stop the application yourself (`docker compose stop app`; the database is kept) and deploy again. To deploy over the application started above, stop it first that way, with `DEPLOY_NAME` set to the name of its compose project (the directory, `memberships`, by default).

Only additions are applied: a new entity or a new optional key. A rename, a removal, a new required key or any other change is refused, because the version that ran before must still work on the new schema. No schema change is rolled back. Every run adds one note to `.deploy/upgrades.jsonl`: versions, paths of the spec that differ (no values), issue codes of `afora check` with counts, schema changes and the duration.

### The log

The application writes one JSON line per warning and error to standard output (`docker compose logs app`). No line holds an e-mail address, a token or a secret. A payment that was made and did not activate its membership leaves one of these:

| Line | What happened | What to do |
| --- | --- | --- |
| `membership-plan-unknown` | The gateway says a plan is paid that the catalog does not have. It is asked again every hour. | Add the plan with `POST /api/plans`, with that `gatewayPlanId`. It is applied within the hour. |
| `delivery-failed`, then `delivery-dead` | A job failed, was tried 10 times over about 85 minutes, and was given up on. The reading of an event is queued again an hour later. | Read its `error` and `target`, mend the cause, then `app.deliveries.retry(id)` with the `id` of the line. |
| `membership-event-subscription-unknown`, `membership-subscription-unknown` | The gateway does not know the subscription, as the memory gateway after a restart. An event is asked about every hour, with no end. | Find the subscription at the gateway. If it is gone, refund there what was paid. |
| `membership-other-subscription-ignored` | The gateway answered about a subscription other than the one the membership holds, as after a reader paid twice. It was not applied. | Look at both at the gateway; cancel and refund the extra one. |
| `membership-event-dropped` | The event names no membership of this application (`reason`), and is marked handled: it is not asked about again. | Find the event by `eventId` at the gateway and its payer; send it again, or refund. |
| `membership-answer-changed` | Two answers of the gateway disagreed about whose subscription it is. It is asked again in an hour. | Nothing, unless it repeats. |
| `webhook-refused` | A webhook was refused, with its status: a signature that does not match, or a body it cannot read. | Check `PAYMENTS_WEBHOOK_SECRET`; the gateway sends it again. |
| `webhook-items-skipped` | Items of a webhook had no ids, or were of a connected account. They were answered 200 and are not sent again. | Look at them at the gateway. |
| `stop-timeout`, `crash`, `delivery-stop-timeout` | The process ended with work running. | Nothing for a job: it runs again 5 minutes later. A process killed from outside writes no line. |
| `delivery-drain-failed` | The queue could not read or write the database. | Look at the database; what is queued waits. |

To retry a dead job by the `id` of its line:

```bash
docker compose exec app bun -e 'const { App } = await import("./src/domain");
const app = await App.start();
await app.deliveries.retry("<id>");
await app.stop();'
```

### The status page

With `STATUS_FILE` set (compose.yaml sets it), the application traces its requests and keeps one line per minute: for each method and route template, the number of requests, errors, unexpected errors and a latency histogram. It reads no address, header, body, id or message. Lines older than 90 days are dropped when the application starts.

```bash
docker compose cp app:/app/data/status.jsonl status.jsonl
bun scripts/status-page.ts status.jsonl --upgrades .deploy/upgrades.jsonl --out status.html
```

The page has days up, p50, p95 and p99 by operation (the upper bound of the bucket), error rate, the running version, upgrades and the reports in [`incidents/`](incidents/TEMPLATE.md). A minute with no line counts as down. Uptime is as seen by the process: a network outage in front of it is not counted.

### What is checked

```bash
bun scripts/image-test.ts                      # health, ready, SIGTERM, restart
MEMBERSHIPS_DOCKER=1 bun test tests/deploy.test.ts
bun scripts/e2e.ts                             # payments, rollback, mail over SMTP, the page
```

They need Docker and a Postgres the role of `E2E_POSTGRES_URL` may create databases in (by default `postgres://postgres:afora@127.0.0.1:15432/postgres`).

## Under load

`bun run load` starts the application as `server.ts` serves it, in a process of its own, and drives it from another: 50 readers pay at once, then 8 callers with no wait between requests for 20 s (half read their membership, a fifth the plans, 15 % write a draft, a tenth is a webhook sent again, the rest reopens a socket) while an edition is sent every 10 s; then the gateway takes 2 s while 20 more subscribe; then it gets `SIGTERM` in the middle of an edition. It exits 1 and names each budget that is broken. From the root, `bun run load:memberships`.

```bash
bun run load                                  # SQLite
MEMBERSHIPS_PG_URL=postgres://... bun run load -- --database postgres
bun run load -- --long                        # 30 minutes of traffic, and the memory budget
bun run load -- --variant leak --long --minutes 5   # a control: has to break `memory`
```

A Postgres database with tables in it is left as it is: the run makes a `load_<pid>` beside it and drops it. An empty one is used as given, and keeps the tables of the run.

What is right comes first: these fail on any machine. Times are wide, and no one of them tells a fast application from a slow one.

| Budget       | Fails when                                                                                                                                                                                                                                                                    |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `answers`    | A request gets another status than the right one, or none in 30 s.                                                                                                                                                                                                            |
| `invariants` | Something is lost or done twice (a draft, an event, its record, a mail, a delivery at the stop), a member is not active on the paid plan, someone who did not pay gets a mail, a reader is given another membership, or an answer holds a password hash or a subscription id. |
| `frames`     | A reader who paid is not told on their socket.                                                                                                                                                                                                                                |
| `jobs`       | A delivery is dead, or a mail of the steady phase is still owed 10 s after it.                                                                                                                                                                                                |
| `held`       | Postgres: a connection is idle in a transaction for over 500 ms.                                                                                                                                                                                                              |
| `waiting`    | A write takes 1 s or more while the gateway takes 2 s.                                                                                                                                                                                                                        |
| `latency`    | The p99 of an operation of the steady phase is over 2 s: a hang.                                                                                                                                                                                                              |
| `delay`      | The p95 of the time a mail leaves after its time is over 10 s.                                                                                                                                                                                                                |
| `stop`       | The process takes over 5 s to exit with work in flight, or nothing was in flight.                                                                                                                                                                                             |
| `cost`       | A route takes more CPU than the same route by hand, times its limit. SQLite, short run.                                                                                                                                                                                       |
| `memory`     | The long run: the median heap of the last third is over that of the first by 8 MB or 10 %, after the first fifth.                                                                                                                                                             |

The limits and why are in [`load/budgets.ts`](load/budgets.ts). The controls are in [`load/variants.ts`](load/variants.ts), and nothing in `src/` knows of them: `held` asks the gateway inside a transaction, `leak` keeps every request, `slow` adds 1 ms to `GET /api/plans` and `twice` sends each mail twice.

**No number of a run is published yet.** `bun run load:record` makes them on an idle machine (a long run on each database and the cost), and `bun run bench -- --render` at the root puts them in [the performance page](../../docs/performance.md#under-load). The `cost` limits are provisional until they are set from runs of the CI runner: [`load/budgets.ts`](load/budgets.ts) says which runs each one came from.

The tests that run the application under load are skipped by `bun test`; `MEMBERSHIPS_LOAD=1 bun test load/` runs them.

**By hand.** [`load/hand.ts`](load/hand.ts) is `GET /api/plans`, `GET /api/memberships/mine` and `POST /api/editions` with Hono, TypeBox and Drizzle (what they refuse is in [`load/hand-refusals.ts`](load/hand-refusals.ts)), on the same driver and on the same table objects, which `drizzleTableOf` of afora makes. A test holds it to the same status, the same body and, for the three answers, the same statements. It refuses what those routes refuse (a blank text, another content type, a page over 100) with the same status and keys, not the same words. It has no jobs, events or sockets, and it is not the application: its refusals and its input are those of these routes alone.

**Not measured.** One process, with a gateway, a WebSocket hub and a mailer in memory, and a database on the same machine: no network to speak of. MySQL, more than one process, logins (argon2 and the limit of attempts stay out), and native memory (RSS is in the report, with no budget). The other invariants of the example, such as an outage of the gateway or a commit that fails, are not provoked under load: its tests do that.

## Limits

- **Refunds and disputes are not handled.** A refund event names no subscription and is skipped, so access stays until the gateway says the subscription changed. After refunding or losing a dispute, cancel the subscription at the gateway: its event, or the check after the period, ends the membership.
- **A reader can be charged twice.** A membership ended by grace is not cancelled at the gateway: if the reader subscribes and pays again, two subscriptions can be live, one of them ignored. Subscribing twice before paying does the same, and if the one the membership holds then ends by grace, the reader is without it until an event of the other arrives. Watch the `membership-other-subscription-ignored` log, and cancel and refund the extra subscription at the gateway. If the old one is collected while the membership is `ended`, the member is active again.
- **`cancelled` ends at once,** also with a paid period ahead: the example takes it to mean the subscription is over. A grace that is over also ends on a subscription the gateway does not show.
- **An event that cannot be handled is asked about every hour, with no end:** a subscription the gateway does not show, or a paid plan the catalog does not have (`membership-plan-unknown` in the log; add the plan and it is applied). Its row in `GatewayEvent` stays `handled: false`. Handled rows are never removed. While the gateway says `active`, a member on such a plan is not ended: an `active` answer of an unknown plan during grace leaves the status `grace`, and a deadline that is over is put only a day ahead (one still to come is kept), so add the missing plan promptly.
- **A dead `recordAnswer` job stays stored** until `app.deliveries.discard(id)` lets it go. Its event, if not handled, is queued again without it.
- **A lost event is found only for an `active` or `grace` membership:** `active` ones are asked about daily from a day after `paidThrough` (when the gateway gives no end of period, `paidThrough` is when it first said `active`), those in grace when the grace ends. A first payment (`pending`) or a reactivation (`ended`) whose event never arrived is not looked for: send it again from the gateway.
- **`dispatch` reads every member in one query,** as steps do not page: a large list is all in memory at once.
- **The memory gateway forgets its subscriptions on restart,** while a database in a file keeps the memberships. An unknown subscription ends a membership in grace once the grace is over, and leaves an `active` one as it is.
- **`subscriptionId` sits in clear** in `GatewayEvent` and in the delivery rows of the jobs. No response holds it.
- **The WebSocket takes the token only in the `Authorization` header** of the upgrade, which a browser cannot set. The socket is closed (code 4001) when the token expires.
- **A request body has at most 1 MiB,** set in `server.ts`: the webhook has no limit of its own, so another host needs one.
- **Sending over SMTP is exercised only against a local sink** ([`scripts/e2e.ts`](scripts/e2e.ts)), not a mail service. The other tests use the memory mailer.
- **The re-sync path is not bounded:** an answer refused by the revision queues another reading, with no limit on how many.
- **A mail may be sent twice,** if the process stops after sending; and a membership may change between the check and the send.
- **The memory gateway is the only gateway here,** so a restart forgets its subscriptions; a real one is not part of the example.
- **The status file is one file of one process.**
- **One process.** The WebSocket hub and the memory gateway live in it: more needs `redisHub` of `@afora/ws` and a real gateway.
- **One newsletter and one plan per membership.** There is no route to read editions, to reschedule one or to cancel a subscription. A title has at most 200 characters and no control character.

## Taking it out of the repository

`tsconfig.json` maps `@afora/*` to the sources, and `generate` runs the codegen from `../../packages`. The example uses what is in the repository and was not tried against published packages: read it here.
