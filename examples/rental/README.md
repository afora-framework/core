# Rental

An equipment rental shop in which every use case is a list of [steps](../../docs/use-cases.md#steps), declared in one [`afora.json`](afora.json). Read it to see how far steps go: customers, items with units in stock, reservations, payments through a service and notices sent by a job, with no `execute` written by hand. Many of these steps, the jobs and the limits are experimental, and may change in any release. For the format of the spec, see [afora.json](../../docs/afora-json.md).

## What it does

- **Customers** register and keep a profile. Who they are comes from a token signed by your identity provider: its subject is the `account` of the customer. The shop holds no passwords.
- **The staff** (scope `shop:manage`) adds items and their units, sends a unit to maintenance, hands a paid reservation over and takes it back.
- **A customer reserves** units of an item. No unit is held twice, and one customer has at most three open reservations.
- **A payment** goes through the `payments` service. One that is refused leaves the reservation as it was: nothing is marked as paid, and the customer is told.
- **Jobs** cancel a reservation that is still unpaid after 30 minutes, give back what was charged for a cancelled one, and send the notices.

## The files

Written by hand:

| File                                 | What it is                                                                                  |
| ------------------------------------ | ------------------------------------------------------------------------------------------- |
| [`afora.json`](afora.json)           | The whole application: entities, views, repositories, use cases, jobs, commands and output. |
| [`src/services.ts`](src/services.ts) | The two services, `payments` and `notices`, standing in memory for real ones.               |
| [`src/server.ts`](src/server.ts)     | `App.start()`, the deliveries and `Bun.serve`.                                              |
| [`catalogs.ts`](catalogs.ts)         | Tells codegen where the `hono` sink comes from.                                             |

[`src/domain`](src/domain) is generated from `afora.json`. Do not edit it: the tests fail when it differs from what the spec gives.

## The use cases

| Use case            | Who                | What its steps show                                                                                        |
| ------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------- |
| `RegisterCustomer`  | any signed-in user | `find`, `ensure`, `build`, `create` with `catch`, a view as the response, `hosts: "public"`                |
| `UpdateProfile`     | the customer       | `lock`, `change` with `keys` and `clear`                                                                   |
| `MyAccount`         | the customer       | a `find` with `include`, a view over it                                                                    |
| `AddItem`           | staff              | a derived key (`slug` from `name`), `catch`                                                                |
| `UpdateItem`        | staff              | `lock`, `change` with `keys` and `clear`                                                                   |
| `AddUnits`          | staff              | `each` with `collect` and `limit`, `catch`                                                                 |
| `SetMaintenance`    | staff              | `patch` with `where`, to the status asked for                                                              |
| `ListItems`         | anyone             | `findPage` with a count by `include`                                                                       |
| `GetItem`           | anyone             | `include` with `count`                                                                                     |
| `Reserve`           | the customer       | `limits`, `lock`, `increment` checked against a limit, `each`, `patch` with `where`, `$now`, a delayed job |
| `Pay`               | the customer       | `try` with `on`, `service`, `expr` and `concat`, `enqueue`                                                 |
| `Cancel`            | the customer       | a condition, `enqueue`, `call`                                                                             |
| `HandOver`          | staff              | a condition made of several, `each`                                                                        |
| `Return`            | staff              | `call`                                                                                                     |
| `ReleaseUnits`      | other use cases    | `each`, `increment`, a `null` that clears a key, `patch` with `where`                                      |
| `ExpireReservation` | a job              | `cases`, `call`, `enqueue`                                                                                 |
| `RefundPayment`     | a job              | `service`                                                                                                  |
| `SendNotice`        | a job              | `service`, `$delivery`                                                                                     |

## What makes it correct

- **Ownership and access.** Every served operation declares an `access` (`access.required`). A use case of a customer finds the customer by the subject of the token, never by an id the request sends, and answers 404 for a reservation of someone else.
- **No unit held twice.** Each command that writes has `transaction: true`, so `inMemory` runs those calls one at a time. `Reserve` also locks the item (`"lock": true`, which holds the row on Postgres), and takes each unit with a `patch` that only matches while it is `available`.
- **A refused payment.** The steps that mark the reservation as paid and call the gateway are in a `try`. When the gateway refuses, what they wrote is undone before the `catch` runs.
- **What a transaction does not undo.** A charge stays when the call fails after it, such as when the answer of the gateway is lost. `Pay` can be sent again: the gateway here takes the reference of the reservation as the identity of the charge, so it charges once. A reservation that is cancelled, by the customer or by expiry, enqueues `refundPayment`, stored with the commit, which refunds by that reference and does nothing when there was no charge. No refund is asked for inside a transaction.
- **A real gateway.** One that replays the first answer of a repeated key would answer a second attempt with the first refusal: give each attempt its own key there, and keep the reference to find the charges. Its calls also take time, and the charge happens inside the transaction: on Postgres, the row of the reservation is held until it ends.

`check` reports no error and no warning.

## Run it

From the root of the repository:

```bash
bun install
bun run test:rental               # the tests below
cd examples/rental
bun install
JWT_SECRET=a-secret-of-at-least-32-characters bun run start   # http://localhost:3000, OpenAPI at /openapi.json
bun run generate                  # afora.json -> src/domain
```

The data is kept in memory. To sign a token for a request:

```ts
import { jwtOf } from "@afora/core/adapters";

const jwt = jwtOf({ secret: process.env.JWT_SECRET as string });
await jwt.sign({ subject: "ana" }); // a customer
await jwt.sign({ subject: "clerk", scopes: ["shop:manage"] }); // the staff
```

## What the tests check

[`rental.test.ts`](rental.test.ts) calls the API over HTTP: access and ownership, stock under calls made at the same time, the limits, a refused payment, a repeated one, the life of a reservation and its expiry. It also checks that `src/domain` is what `afora.json` generates and that every use case is steps. `bun run test:roundtrip` checks the spec (no error, no warning), type checks the example and gets the same spec back from the application.
