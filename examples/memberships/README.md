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
| Two stores                       | In memory, or SQLite through [`@afora/drizzle`](../../packages/drizzle/README.md).                                                                                                                                                                                                                                                          | [`database.ts`](src/database.ts)                                                           |

## From an event to a membership

`GatewayEvent.handled` says whether an event still has to be asked about.

1. `receive` keeps the event, not handled, and queues `readEvent`.
2. `readEvent` asks the gateway and queues `recordAnswer`. It marks the event handled only when the subscription is of no membership.
3. `record` makes a `Payment` or a `BillingNotice`. It marks handled an event whose membership is gone.
4. The record's event runs `activate` or `reconcile`, which apply it and mark the event handled, unless the membership changed since the gateway was asked (it is asked again) or the paid plan is not in the catalog.
5. Every minute, `requeueEvents` queues step 2 again for each event that is still not handled after an hour.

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

| Variable                                           |                                                                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `JWT_SECRET`                                       | Required. At least 32 characters.                                                                                        |
| `PAYMENTS_WEBHOOK_SECRET`                          | Required. The secret of the webhook: `whsec_` and at least 32 characters of base64. Else the application does not start. |
| `MEMBERSHIPS_DB`                                   | A path or `:memory:` for SQLite. Unset, data is in memory. A `scheme://` address is refused.                             |
| `MAIL_FROM`                                        | Who editions are from.                                                                                                   |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | With `SMTP_HOST`, mail goes over SMTP; without it, it is kept in memory and goes nowhere.                                |
| `PORT`                                             | 3000 by default.                                                                                                         |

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
- Eleven invariants ([`invariants.ts`](invariants.ts)), in memory and on SQLite:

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

  [`variants.ts`](variants.ts) holds the careless variants, and a test asks each one to fail its invariant.
- The webhook (bad signature, stale time, changed body, the same event twice), the states of a membership, the grace job, the schedule, the mail, the outbox, the recovery from outages, dead jobs and lost events, the store and the server, each in a `*.test.ts` of its own.
- [`scenario.ts`](scenario.ts) fills every stored shape.

The Stripe adapter of `@afora/payments` is not used here. In the repository it is tested only over recorded fixtures, not against the service. The handler of the webhook reads the `{ events }` body of the memory gateway; another gateway is [`gateway.ts`](src/gateway.ts), the webhook `scheme` in `afora.json` and that handler.

## Limits

- **Refunds and disputes are not handled.** A refund event names no subscription and is skipped, so access stays until the gateway says the subscription changed. After refunding or losing a dispute, cancel the subscription at the gateway: its event, or the check after the period, ends the membership.
- **A reader can be charged twice.** A membership ended by grace is not cancelled at the gateway: if the reader subscribes and pays again, two subscriptions can be live, one of them ignored. Subscribing twice before paying does the same, and if the one the membership holds then ends by grace, the reader is without it until an event of the other arrives. Watch the `membership-other-subscription-ignored` log, and cancel and refund the extra subscription at the gateway. If the old one is collected while the membership is `ended`, the member is active again.
- **`cancelled` ends at once,** also with a paid period ahead: the example takes it to mean the subscription is over. A grace that is over also ends on a subscription the gateway does not show.
- **An event that cannot be handled is asked about every hour, with no end:** a subscription the gateway does not show, or a paid plan the catalog does not have (`membership-plan-unknown` in the log; add the plan and it is applied). Its row in `GatewayEvent` stays `handled: false`. Handled rows are never removed. While the gateway says `active`, a member on such a plan is not ended: a grace that is over is put a day ahead.
- **A dead `recordAnswer` job stays stored** until `app.deliveries.discard(id)` lets it go. Its event, if not handled, is queued again without it.
- **A lost event is found only for an `active` or `grace` membership:** `active` ones are asked about daily from a day after `paidThrough` (when the gateway gives no end of period, `paidThrough` is when it first said `active`), those in grace when the grace ends. A first payment (`pending`) or a reactivation (`ended`) whose event never arrived is not looked for: send it again from the gateway.
- **`dispatch` reads every member in one query,** as steps do not page: a large list is all in memory at once.
- **The memory gateway forgets its subscriptions on restart,** while a database in a file keeps the memberships. An unknown subscription ends a membership in grace once the grace is over, and leaves an `active` one as it is.
- **`subscriptionId` sits in clear** in `GatewayEvent` and in the delivery rows of the jobs. No response holds it.
- **The WebSocket takes the token only in the `Authorization` header** of the upgrade, which a browser cannot set. The socket is closed (code 4001) when the token expires.
- **A request body has at most 1 MiB,** set in `server.ts`: the webhook has no limit of its own, so another host needs one.
- **Sending over SMTP was not exercised.** The tests use the memory mailer.
- **The re-sync path is not bounded:** an answer refused by the revision queues another reading, with no limit on how many.
- **A mail may be sent twice,** if the process stops after sending; and a membership may change between the check and the send.
- **One process.** The WebSocket hub and the memory gateway live in it: more needs `redisHub` of `@afora/ws` and a real gateway.
- **One newsletter and one plan per membership.** There is no route to read editions, to reschedule one or to cancel a subscription. A title has at most 200 characters and no control character.

## Taking it out of the repository

`tsconfig.json` maps `@afora/*` to the sources, and `generate` runs the codegen from `../../packages`. The example uses what is in the repository and was not tried against published packages: read it here.
