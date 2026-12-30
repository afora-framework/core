# Guarantees by provider

afora states that a unique key holds, that a counter loses no call, that an event sent through the outbox is not lost after a commit. This page says how each statement ends on each provider when many calls arrive at once, and when a process stops halfway. The tables are written by the run, not by hand. The column DynamoDB is DynamoDB Local, and SQLite is a database in memory with one connection. MariaDB has no column: every pull request runs the same checks on MariaDB 11.8, where each one must hold.

<!-- guarantees:start (bun run docs:guarantees writes this block) -->

| Guarantee | In memory | SQLite | Postgres 17 | MySQL 8.4 | DynamoDB |
| --- | --- | --- | --- | --- | --- |
| [The `sensitive` value of an entity is masked in the answers that have the entity, and in no error.](records.md) | holds | holds | holds | holds | holds |
| [An input with a key that is not declared is refused, and nothing is stored.](standard-schema.md) | holds | holds | holds | holds | holds |
| [An error a use case declares is answered with its status, not as a 500.](outputs.md) | holds | holds | holds | holds | holds |
| [With `owner`, a caller reads, changes and deletes only what they own.](auth.md) | holds | holds | holds | holds | holds |
| [Two stored entities never hold the same value of a unique key.](repositories.md) | holds | holds | holds | holds | holds |
| [`increment` loses none of the calls made at once.](use-cases.md#counters) | holds | holds | holds | holds | holds |
| [Of many `patch` calls that ask for the same `where`, only the first writes.](repositories.md) | holds | holds | holds | holds | holds |
| [An update of a versioned entity never overwrites a change it did not read.](repositories.md) | holds | holds | holds | holds | holds |
| [Two creates never get the same number of a sequence.](repositories.md#sequences) | holds | holds | holds | holds | [known limit](repositories.md#sequences) |
| [A call in one tenant neither reads nor changes the rows of another.](repositories.md#tenants) | holds | holds | holds | holds | holds |
| [With `transaction: true`, the writes of a call are all kept or none is.](commands.md) | holds | holds | holds | holds | [not offered](../packages/dynamodb/README.md#capabilities) |
| [A limit counted with `increment`, or read with `lock`, holds when many calls reach it at once.](use-cases.md#counters) | holds | holds | holds | holds | [known limit](repositories.md#lock-a-row) |
| [A stock with a `min` never goes below it when many take from it with `incrementMany` at once, and an order of two in a command with `transaction: true`, stopped halfway, takes neither.](repositories.md#writes-over-many-rows) | holds | holds | holds | holds | [not offered](repositories.md#writes-over-many-rows) |
| [The tenant of a call holds beside an `or`, a `not` and a range, whatever they say.](repositories.md#tenants) | holds | holds | holds | holds | holds |
| [A walk by cursor gives each row that was there once, over an `or` too, while others are added.](repositories.md) | holds | holds | holds | holds | holds |
| [A call to an `idempotent` operation repeated with its key changes the data once.](idempotency.md) | holds | holds | holds | holds | [known limit](idempotency.md#exactly-once-or-almost) |
| [With `outboxEvents`, a change and its events are stored together, so a commit never loses one.](recipes/outbox.md) | holds | holds | holds | holds | [not offered](deliveries.md#where-they-are-stored) |
| [An operation subscribed to an event runs after the commit, also when the process stops there.](subscriptions.md) | holds | holds | holds | holds | [not offered](deliveries.md#where-they-are-stored) |
| [A stored delivery runs at least once, and one worker at a time has it while its lease lasts.](deliveries.md#at-least-once) | holds | holds | holds | holds | holds |
| [A job enqueued with a `key` is stored once while it is kept.](jobs.md#enqueuing) | holds | holds | holds | holds | holds |
| [The job of a tick is stored once, however many processes run.](schedules.md#running) | holds | holds | holds | holds | holds |
| [With the outbox, each endpoint of a webhook accepts each event at least once, with one id on every attempt.](commands.md#webhooks) | holds | holds | holds | holds | [not offered](deliveries.md#where-they-are-stored) |
| [A sign-in link sent by email is used once.](auth.md#a-link-sent-by-email) | holds | holds | holds | holds | holds |
| [With `sessions`, a refresh token is accepted at most once, and using it again ends the session.](auth.md#sessions-per-device) | holds | holds | holds | holds | holds |
| [A team always has an owner.](teams.md#what-holds-when-calls-run-at-once) | holds | holds | holds | holds | [not offered](teams.md#what-holds-when-calls-run-at-once) |
| [Calls that join a team at once never take it past its seats.](teams.md#seats-and-scopes-of-the-team) | holds | holds | holds | holds | [not offered](teams.md#what-holds-when-calls-run-at-once) |
| [A link to reset a password sets one password, once, and no write in progress undoes it.](auth.md#a-forgotten-password) | holds | holds | holds | holds | holds |
| [A link that proves a new email moves the account once, no write in progress undoes it, and a new password cancels it.](auth.md#a-verified-email) | holds | holds | holds | holds | holds |
| [Once the sessions of an account end, all at once or by a new password, none of them refreshes again.](auth.md#the-sessions-of-a-caller) | holds | holds | holds | holds | holds |
| [A code of a second factor, a recovery code and the challenge of a sign-in are used once each.](auth.md#a-second-factor) | holds | holds | holds | holds | holds |

### What each check does

| Guarantee | Check | What must be stored at the end | The careless variant | Runs on |
| --- | --- | --- | --- | --- |
| `masked-values` | `race` | The value is stored in the account alone: in no answer to a create, repeated or refused, and in none kept for a repeated call. | answers the value as a text the entity does not mark | all |
| `undeclared-keys` | `race` | With a key of the entity that the input does not declare in every body, each answer is a 400 and no account is stored. | stores what the body has | all |
| `error-statuses` | `race` | Every one of many calls refused at once gets the declared status. | throws an `Error` that no use case declares | all |
| `ownership` | `race` | With every caller reading, writing and deleting every note of the others at once, each note is there with the text of its owner, and nobody else was given it. | checks who calls, and not whose note it is | all |
| `unique-keys` | `race` | Of many creates of one email at once, one is stored. | looks for the value, then creates | all |
| `unique-keys` | `changes` | Of many accounts changed to one email at once, by `update` and, where the provider takes a unique key in it, by `patch`, one has it. | looks for the value, then stores the change | all |
| `unique-keys` | `lost-answer` | A create whose answer was lost, sent again, leaves one entity. | sends it again with nothing unique in it | all |
| `atomic-counters` | `race` | The stored number is the sum of every call. | reads the number, adds to it and writes it back | all |
| `atomic-counters` | `first-use` | Counters that many calls create at once count each of them. | looks for the counter, then creates it or adds to it | all |
| `conditional-patch` | `race` | One caller took the row, and it is the one stored in it. | reads the row, compares it and writes it | all |
| `versions` | `race` | With every caller reading the same version and trying again when refused, the change of each one is stored, and an update that comes after a `patch` it did not read is refused. | stores the entity it read, without a version | all |
| `sequences` | `race` | Creates at once are numbered from 1, with none repeated. | takes the highest number stored, plus 1 | all |
| `sequences` | `undone` | A create undone before its commit leaves no gap. | takes the number outside of the transaction | all but DynamoDB |
| `tenants` | `reads` | While both tenants write, no read of one, by id, by unique key, by list, page, cursor or count, finds a row of the other. | takes the tenant from what the caller sent | all |
| `tenants` | `writes` | With both tenants writing to every row of the other at once, each row has only the changes of its own, and one unique value is in both. | takes the tenant from what the caller sent | all |
| `transactions` | `race` | With half of the calls refused after their first write, the store has the writes of the others alone. | runs the command without a transaction | all but DynamoDB |
| `transactions` | `stopped-halfway` | A process that stops between two writes leaves neither. | runs the command without a transaction | all but DynamoDB |
| `limits` | `counted` | With a counter that is added to first and compared after, the store has exactly as many tickets as the limit. | counts the tickets, then creates one | all |
| `limits` | `locked` | With the row the limit belongs to read with `lock`, the store has exactly as many tickets as the limit. | counts and creates without holding the row | all but DynamoDB |
| `limits` | `stopped-halfway` | A process that stops between the counter and the ticket does not spend a place. | adds to the counter without a transaction | all but DynamoDB |
| `stock` | `last-unit` | Callers that buy at once, more than there are units, sell each unit once. | reads the stock, then writes one less | all but DynamoDB |
| `stock` | `floor` | With a `where` that does not look at the stock, the `min` of the key refuses what would take more than there is. | writes the same over a stock with no `min` | all but DynamoDB |
| `stock` | `stopped-halfway` | An order of two stopped after the first takes neither, and succeeds when called again. One whose second is sold out takes neither. | takes the two without a transaction | all but DynamoDB |
| `tenant-conditions` | `race` | While another tenant creates rows that match, each query gives the stored rows of its own that match, in a list, a page, a cursor, a count and `exists`. | takes the tenant from what the caller sent | all |
| `cursors` | `race` | With many walks at once, each adding rows between its first pages, every row stored before them is given once to each. | pages by `offset` | all |
| `idempotent-calls` | `race` | One key sent many times at once, to two processes, places one order. | is not `idempotent` | all |
| `idempotent-calls` | `stopped-after-commit` | A process that stops once the order is stored, before it answers, leaves the answer to the call sent again. | stores the order and its answer apart, without a transaction | all but DynamoDB |
| `idempotent-calls` | `stopped-before-commit` | A process that stops before the order is stored does not keep the key: the call sent again places it. | stores that the key was used, then the order | all |
| `outbox` | `race` | With half of the calls refused after their write, there is one event for each order stored, and each is published. | stores the event first, and the order in a write of its own | all but DynamoDB |
| `outbox` | `stopped-after-commit` | A process that stops right after the commit leaves the event, and the next one publishes it. | publishes after the commit | all but DynamoDB |
| `outbox` | `stopped-before-commit` | A process that stops before the commit leaves neither. | stores the event first, and the order in a write of its own | all but DynamoDB |
| `subscriptions` | `stopped-after-commit` | A process that stops right after the commit leaves the operation to run, and the next one runs it. | calls the second operation once the first one ends | all but DynamoDB |
| `deliveries` | `race` | Workers at once, none of which stops, run each delivery once. | reads what is pending and runs it, without claiming it | all |
| `deliveries` | `stopped-before-it-ran` | A worker that stops with a delivery in hand leaves it to another one, once its lease ends. | marks the delivery done, then runs it | all |
| `deliveries` | `stopped-before-the-mark` | A worker that stops after it ran a delivery, before it marked it, has it run again: twice and not lost. | takes the delivery out of the queue, then runs it | all |
| `job-keys` | `race` | One key enqueued many times at once is one job, run once. | enqueues without a key | all |
| `job-keys` | `lost-answer` | An enqueue whose answer was lost, sent again, is one job. | enqueues without a key | all |
| `schedules` | `race` | Processes that look at the clock at once store and run one job. | has each process enqueue the job when it is time | all |
| `webhooks` | `race` | With orders placed and sent by several processes at once, an endpoint that refuses its first request of each event accepts it later with the same id, and the other one gets each once. | publishes after the commit, without the outbox | all but DynamoDB |
| `webhooks` | `stopped-before-the-mark` | A process that stops after an endpoint accepted an event, before it marked it, leaves it to be sent again with the same id, and the other endpoint gets it too. | publishes after the commit, and the process stops there | all but DynamoDB |
| `single-use-links` | `race` | One link used many times at once opens one session. | reads that the link is unused, opens the session, marks it | all |
| `single-use-links` | `stopped-halfway` | A process that stops once it used the link leaves a link that opens nothing. | opens the session, then marks the link as used | all |
| `single-use-refresh` | `race` | One refresh token used many times at once is accepted at most once, and its session is gone. | gives refresh tokens that no session holds | all |
| `team-owner` | `race` | When every owner leaves or takes another role at once, one is left. | counts the owners, then removes the one who leaves | all but DynamoDB |
| `seats` | `join` | When more are invited than there are seats and all join at once, the seats are filled and no more, and who is refused keeps the invitation. | counts the members, then adds the one who joins | all but DynamoDB |
| `seats` | `stopped-halfway` | A process that stops between the use of an invitation and the new member leaves the invitation, which then works. | deletes the invitation, then adds the member | all but DynamoDB |
| `password-reset` | `race` | Of many uses of one link at once, each with a password of its own, one is accepted, and its password alone opens the account. | reads that the link is unused, sets the password, marks it | all |
| `password-reset` | `late-write` | An update that read the account before the reset, and writes after it, is refused, and the new password stays. | stores the account it read, without a version | all |
| `password-reset` | `write-meanwhile` | When a new password or another change is stored between the read and the write of a reset, the password of the reset alone opens the account, and the other change stays. | stores the account it read, without a version | all |
| `password-reset` | `stopped-halfway` | A process that stops once it used the link leaves the old password, and a link that sets nothing. | sets the password, then marks the link as used | all |
| `email-change` | `race` | Of many uses of one link at once, one is accepted, and the account has the new email, verified. | reads that the link is unused, moves the account, marks it | all |
| `email-change` | `late-write` | An update that read the account before the change, and writes after it, is refused, and the new email stays. | stores the account it read, without a version | all |
| `email-change` | `write-meanwhile` | Between the read and the write of the change, a new password cancels it, and any other change is kept with the new email. | stores the account it read, without a version | all |
| `email-change` | `cancelled` | After a new password, set by a change or by a reset, many uses at once of a link asked for before move nothing. | keeps the pending change when the password changes | all |
| `ended-sessions` | `revoke-all` | With each session refreshing and as many logins arriving while all are ended, none that was there is stored or refreshes, and a login of that moment refreshes only if its session is stored. | gives refresh tokens that no session holds | all |
| `ended-sessions` | `new-password` | With each session refreshing and as many logins with the old password arriving while a change or a reset sets a new one, no session that was there is stored and no token of any of them refreshes afterwards. | changes the password alone | all |
| `second-factor` | `code` | Of many calls at once with one code of the app, one is accepted, the second factor changed once, and the code is refused afterwards. | reads that the code is unused, accepts it, marks it | all |
| `second-factor` | `recovery-code` | Of many calls at once with one recovery code, one is accepted, the second factor changed once, and the code is refused afterwards. | reads that the code is unused, accepts it, marks it | all |
| `second-factor` | `challenge` | Of many calls at once with one challenge, each with a code of its own, one opens a session, and the challenge opens no other afterwards. | reads that the challenge is unused, opens the session | all |
| `second-factor` | `logins` | Of twelve sign-ins at once with the right password, each gets a challenge or a conflict it may repeat, and one challenge alone, the last stored, opens a session. | keeps every challenge it gave | all |

<!-- guarantees:end -->

## How to read it

- **holds**: every check of the guarantee found in the store what it must find.
- **known limit**: the checks the provider can run hold, and it lacks a capability (transactions, row locks) for the others. The link says what is left without it.
- **not offered**: the provider lacks a capability the guarantee needs. A declaration that needs it is refused, and does not run without it.

A guarantee that does not hold is not in the table: the run fails, and so does the check of this page. What afora does not promise at all is in [Known limits](limits.md).

## How it is measured

- **Calls at once.** Eight callers start together over one store, and more where a check says so. What counts is what is stored at the end, read again from the provider. Answers count only where the guarantee is about them: a masked value, a status.
- **They have to meet.** In a store that answers at once, calls started together may still run one after another, and then nothing was raced. So each check says where its callers meet: once all of them have read and before one writes, right before the write or the transaction, or with another write between the read and the write of a call. When they did not meet, the check is `blind` and the run fails.
- **A process that stops.** The provider is wrapped by [`faultyProvider`](#a-provider-that-fails-on-purpose), which ends the process before a commit, after a commit and before the answer, or between two writes. Then another process starts over the same store, and the check reads what it finds.
- **A careless variant.** Each check runs a second time over code that does the same without the guarantee, such as one that reads, compares and then writes. The check counts only when it finds that one broken.

What it does not show:

- The failures are made at the provider, not in the network below it. What a driver or an SDK repeats by itself is in the page of its package, such as an `increment` whose answer was lost [on DynamoDB](../packages/dynamodb/README.md#capabilities).
- Postgres runs at its default isolation, read committed, MySQL with the writes of the provider at read committed, and DynamoDB as DynamoDB Local.
- No check calls `increment` with `create` inside a transaction, such as a command with `transaction: true`. On MySQL and MariaDB that can end in `RepositoryDeadlock` when many callers create the same row at once, which keeps nothing of the transaction: run all of it again. Orders that take the same items in opposite orders can end there too, with nothing oversold: take the items in one order, such as by `id`. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- SQLite is one database in memory on one connection. Two processes, or two connections, on one file take turns at the file itself, where a write can meet `database is locked`: see [Transactions](../packages/drizzle/README.md#transactions).
- The endpoints of a webhook and the mail service are stand-ins in the process, and passwords are not hashed with argon2, so that the runs take seconds.
- A race that was not lost in these runs is not a proof that it cannot be lost.

## Running it over your provider

`guaranteesContract`, from `@afora/core/testing`, registers one test for each check, with the runner you give it. It is experimental: it, and the names on this page, may change in any release, unlike the rest of that entry.

```ts
import { describe, expect, it } from "bun:test";
import { inMemoryProvider } from "@afora/core";
import { guaranteesContract } from "@afora/core/testing";

guaranteesContract({ describe, it, expect }, () => inMemoryProvider());
```

The second argument gives a fresh, empty provider, and is called for each run of a check. Run [`providerContract`](repositories.md#testing-a-provider) first: it checks each method alone, and says more about what is wrong.

- **A provider with a table for each entity** makes them from `guaranteeEntities`: the `name` and the `entity` of each one, the `scope` that holds its tenant and the `indexes` of its repository. A provider that has `migrate` is asked to create them with `app.migrate({ mode: "apply" })`.
- **A capability the provider does not have** skips the checks that need it. `runGuarantees(makeProvider)` runs the same checks without a runner and tells the difference: it gives each guarantee as `holds`, `limited`, `not-offered` or `broken`, with the reason.
- **Options.** `callers` is how many calls start at once, 8 by default and 4 at least. `only` lists the ids of the guarantees to run.
- **`guarantees`** is the list itself, as data: what each one states, the page that states it, what it needs and its checks. A check that finds something else in the store throws `GuaranteeBroken`.

## A provider that fails on purpose

`faultyProvider(provider, fault)` is `provider` until the point you choose, for a test of your own use case:

```ts
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { faultyProvider } from "@afora/core/testing";

class Note extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
const notesOver = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Note, provider, actions: ["create", "count"] });

const store = inMemoryProvider();
const { provider, happened } = faultyProvider(store, { at: "after-commit" });

void notesOver(provider).create({ title: "a" }); // the process stops: it never answers
await happened;
await notesOver(store).count(); // 1: it was stored
```

| Key   | What it is                                                                                                                                        | Default                                      |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `at`  | `"before-commit"`, `"after-commit"` or `"mid-batch"`. A commit is the end of a transaction, or a write outside of one.                            | Required                                     |
| `as`  | `"stop"`: no call answers any more, and what is not committed is undone. `"error"`: the caller gets an error, and the next calls work.                | `"stop"`                                     |
| `on`  | Which writes count, from `{ operation, entity, args }`.                                                                                           | All of them                                  |
| `nth` | Which one fails, from 1.                                                                                                                          | The first commit, or the second write of a batch |

A call of a process that stopped never settles, so do not wait for it: wait for `happened`, then go on over the provider you wrapped.

## Keeping it true

`bun run docs:guarantees` runs the checks and writes the tables. In memory and SQLite always run; Postgres runs with `AFORA_POSTGRES_URL`, MySQL with `AFORA_MYSQL_URL` and DynamoDB Local with `DYNAMODB_ENDPOINT`, and `--all` fails when one is missing. `bun run docs:guarantees:check` writes nothing, and fails when a guarantee does not hold or a table is not what the run gives. The columns of a provider that did not run come from its last result, in `tests/guarantees/results.json`. That result has a digest of the code of the checks, so the command also fails when a check changed after it: run `bun run docs:guarantees --all` with every server, and commit the result. A change in a provider is not in the digest: the weekly run tries it. CI runs it on every pull request in memory and on SQLite, and over every provider each week, on a pull request to `main`, which is how a release candidate is prepared, and by hand.

More: [Repositories](repositories.md), [Commands](commands.md), [Deliveries](deliveries.md), [Idempotency](idempotency.md), [Testing an application](testing.md).
