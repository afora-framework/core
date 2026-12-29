# Memberships

A paid newsletter in one [`afora.json`](afora.json): writers publish editions, readers subscribe to a paid plan, a member gets each edition when it is sent, and a failed renewal ends the membership after 7 days. It shows [payments](../../docs/payments.md), [jobs](../../docs/jobs.md), [schedules](../../docs/schedules.md), [subscriptions](../../docs/subscriptions.md), the outbox and [mail](../../docs/mail.md) working together in one domain. Much of it is experimental ([API tiers](../../docs/api-tiers.md)). Read it; it is not a starting point to copy.

## What each part shows

| Part                             | What it shows                                                                                                                                                                               | Where                                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Accounts and plans               | Standard use cases: `register` (a reader cannot choose a role), `login` with a limit of attempts, `create` and `list` of plans, a draft owned by its writer.                                | [`afora.json`](afora.json)                                                                 |
| Checkout                         | A payment service from [`@afora/payments`](../../packages/payments/README.md), here the memory gateway.                                                                                     | `Subscribe`                                                                                |
| Webhook                          | The signature is checked before anything runs; an event is recorded once; the status in the body is not believed, the gateway is asked.                                                     | `ReceiveWebhook`, `ReadEvent`, `RecordAnswer`                                              |
| No outside call in a transaction | The gateway and the mailer are called by commands without a transaction. A `revision` on the membership, compared under a lock, refuses an answer asked before the membership last changed. | [`membership.ts`](src/handlers/membership.ts), [`reconcile.ts`](src/handlers/reconcile.ts) |
| Subscriptions                    | `Payment.paid` and `BillingNotice.noticed` run the use case that changes the membership.                                                                                                    | `subscriptions`                                                                            |
| Jobs and schedules               | Grace ends by a job that runs every minute; an edition is sent at its time; mail goes on a queue of its own.                                                                                | `jobs`, `schedules`, `queues`                                                              |
| Outbox and live update           | A membership event is published only if its transaction committed, and the reader's WebSocket is told.                                                                                      | `Lifecycle`, `Billing`, [`live.ts`](src/live.ts)                                           |
| Two stores                       | In memory, or SQLite through [`@afora/drizzle`](../../packages/drizzle/README.md).                                                                                                          | [`database.ts`](src/database.ts)                                                           |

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

| Variable                                           |                                                                                              |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `JWT_SECRET`                                       | Required. At least 32 characters.                                                            |
| `PAYMENTS_WEBHOOK_SECRET`                          | Required. The secret of the webhook, `whsec_` and base64.                                    |
| `MEMBERSHIPS_DB`                                   | A path or `:memory:` for SQLite. Unset, data is in memory. A `scheme://` address is refused. |
| `MAIL_FROM`                                        | Who editions are from.                                                                       |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | With `SMTP_HOST`, mail goes over SMTP; without it, it is kept in memory and goes nowhere.    |
| `PORT`                                             | 3000 by default.                                                                             |

## The files

[`src/domain`](src/domain) is generated from `afora.json`. Do not edit it: a test fails when it differs from what the spec gives.

The handlers are written by hand, for what the spec does not say:

| File                                                                               | Why it is code                                                                                                         |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| [`membership.ts`](src/handlers/membership.ts)                                      | The state machine is a method of the entity: which answer of the gateway moves which status, and when grace has ended. |
| [`receive.ts`](src/handlers/receive.ts)                                            | Reads a list of events of unknown shape and skips what has no ids.                                                     |
| [`read-gateway.ts`](src/handlers/read-gateway.ts)                                  | Takes `PaymentNotFound` of the gateway as an answer, and turns its dates into text.                                    |
| [`record.ts`](src/handlers/record.ts), [`reconcile.ts`](src/handlers/reconcile.ts) | One rule, `apply`, shared by three use cases, with the comparison of the revision under the lock.                      |
| [`close-lapsed.ts`](src/handlers/close-lapsed.ts)                                  | Pages until there are no more, and replaces a finished job that still holds its key.                                   |
| [`mailing.ts`](src/handlers/mailing.ts)                                            | Pages until there are no more, and queues one job for each member.                                                     |
| [`deliver.ts`](src/handlers/deliver.ts)                                            | Makes the title one line: a value in a step has no text functions.                                                     |

The rest is wiring: [`database.ts`](src/database.ts) and [`schema.ts`](src/schema.ts) (the store), [`services.ts`](src/services.ts) and [`gateway.ts`](src/gateway.ts) (mail and payments), [`realtime.ts`](src/realtime.ts) and [`live.ts`](src/live.ts) (who may follow which topic, which the spec cannot say), [`app.ts`](src/app.ts), [`server.ts`](src/server.ts), [`register.ts`](src/register.ts), [`seed.ts`](src/seed.ts) and [`catalogs.ts`](catalogs.ts).

## What the tests check

No test waits on real time: the clock is `manualClock`, and queued work runs when the test drains it.

- `src/domain` equals what `afora.json` generates (no drift).
- Seven invariants ([`invariants.ts`](invariants.ts)), in memory and on SQLite:

  | Invariant    | What it says                                                                        | Its careless variant                                                             |
  | ------------ | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
  | `sensitive`  | No password, hash, secret or subscription id is sent out.                           | An answer that shows the subscription.                                           |
  | `signature`  | A webhook is believed only with a valid signature.                                  | An endpoint that signs what arrives.                                             |
  | `once`       | An event is recorded once and activates once.                                       | A record that does not look for the event.                                       |
  | `ended`      | An ended membership gets no edition.                                                | A delivery that does not look at the membership.                                 |
  | `rolledBack` | A call that rolled back publishes and queues nothing.                               | A store without transactions.                                                    |
  | `problems`   | Errors are problem+json with the right status, never a 5xx for what a client sends. | A `receive` that throws on a subscription it does not know.                      |
  | `access`     | Each caller reaches only what is theirs.                                            | An answer that is another reader's; a session that lets anyone follow any topic. |

  [`variants.ts`](variants.ts) holds the careless variants, and a test asks each one to fail its invariant.
- The webhook (bad signature, stale time, changed body, the same event twice), the states of a membership, the grace job, the schedule, the mail, the outbox, the store and the server, each in a `*.test.ts` of its own.
- [`scenario.ts`](scenario.ts) fills every stored shape.

The Stripe adapter of `@afora/payments` is not used here. In the repository it is tested only over recorded fixtures, not against the service. The handler of the webhook reads the `{ events }` body of the memory gateway; another gateway is [`gateway.ts`](src/gateway.ts), the webhook `scheme` in `afora.json` and that handler.

## Limits

- **The memory gateway forgets its subscriptions on restart,** while a database in a file keeps the memberships. An unknown subscription ends a membership in grace once the grace is over.
- **`subscriptionId` sits in clear in the delivery rows** of the jobs. No response holds it.
- **A membership ended by grace is not cancelled at the gateway.** If the gateway later collects, the member is active again.
- **Subscribing twice before paying opens two checkouts.** The second subscription paid is ignored and logged, not refunded.
- **The WebSocket takes the token only in the `Authorization` header** of the upgrade, which a browser cannot set.
- **Sending over SMTP was not exercised.** The tests use the memory mailer.
- **The re-sync path is not bounded:** an answer refused by the revision queues another reading, with no limit on how many.
- **A mail may be sent twice,** if the process stops after sending; and a membership may change between the check and the send.
- **One process.** The WebSocket hub and the memory gateway live in it: more needs `redisHub` of `@afora/ws` and a real gateway.
- **One newsletter and one plan per membership.** There is no route to read editions, to reschedule one or to cancel a subscription. The title of an edition has at most 200 characters.

## Taking it out of the repository

`tsconfig.json` maps `@afora/*` to the sources, and `generate` runs the codegen from `../../packages`. The example uses what is in the repository and was not tried against published packages: read it here.
