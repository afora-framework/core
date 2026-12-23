# Idempotency

A client that sends `POST /orders` and loses the answer cannot tell whether the order was placed. With `idempotent: true`, it sends the same request again with the same key, and gets the answer of the first call: the order is placed once.

It is experimental: the repository and its entity come from `@afora/core/experimental`, whose exports may change in any release (see [API tiers](api-tiers.md)).

## Declaring it

Mark the use case, and say where the application keeps the answers:

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { IdempotencyKey, idempotencyKeysOf } from "@afora/core/experimental";

class Order extends entityOf(blueprintOf((ctx) => ({ item: ctx.text }))) {}
const Orders = repositoryOf({ entity: Order, actions: ["create"] });

class PlaceOrder extends useCaseOf({
	name: "PlaceOrder",
	blueprint: blueprintOf((ctx) => ({ item: ctx.text })),
	response: blueprintOf(() => ({ order: Order })),
	dependencies: { orders: Orders },
	route: { method: "post", path: "/orders", status: 201 },
	idempotent: true,
}) {
	override async execute() {
		const order = new Order({ item: this.input.item });
		return { order: await this.dependencies.orders.create(order) };
	}
}

const Shop = commandOf({
	name: "Shop",
	useCases: { place: PlaceOrder },
	transaction: true,
});
const IdempotencyKeys = idempotencyKeysOf();

export const App = applicationOf({
	name: "shop",
	entities: { Order, IdempotencyKey },
	repositories: { Orders, IdempotencyKeys },
	useCases: { PlaceOrder },
	commands: { Shop },
	outputs: { Api: outputOf({ name: "Api", commands: [Shop] }) },
	provider: inMemoryProvider(), // any provider with versions
	idempotency: { repository: IdempotencyKeys, retention: { days: 1 } },
});
```

A [standard use case](std-use-cases.md) takes `idempotent` as an option, and [`contractOf`](use-cases.md) as a setting, which its implementation follows. An application that extends another one inherits its `idempotency`. In `afora.json`, both are keys: see [Idempotent use cases](afora-json.md#idempotent-use-cases).

`idempotent: true` without an `idempotency` in the application is refused (`InvalidCommandDeclaration`).

## Sending a key

The key is optional, and a call without one runs every time.

| Caller                         | Where the key goes                                                                                                         |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| HTTP, through any sink         | The header `Idempotency-Key`.                                                                                              |
| [`@afora/ws`](real-time.md)    | `idempotencyKey` in the message, beside `op`.                                                                              |
| `clientOf`                     | `client.PlaceOrder(input, { idempotencyKey })`. Without one, each call of an `idempotent` contract gets a new random key.  |
| `operation.invoke`             | `invoke(input, { idempotencyKey })`.                                                                                       |

Make a new key for each thing the person asks for, such as a UUID, and keep it for the retries of that one. A key is 1 to 255 visible ASCII characters, without spaces.

The [`openapi`](openapi.md) document lists the header and the `409` and `422` answers of these operations. The `mcpTools` sink and `command.run` take no key.

## What a repeated call gets

| The second call                                             | Gets                                                                             |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Same key, same input                                        | The stored answer, as it was sent: its status, and what is sensitive masked.      |
| Same key, another input or context                          | `422` `IdempotencyKeyReused`.                                                    |
| Same key, while the first still runs                        | Waits up to 10 seconds for its answer, then `409` `IdempotencyKeyInUse`.         |
| Same key, after the first failed                            | Runs: a failure is not stored, so it frees the key.                              |
| Same key, after the `retention` (1 day by default)          | Runs, as a new call.                                                             |
| A key that is too long, or not visible ASCII                | `400` `InvalidIdempotencyKey`.                                                   |

A use case that returns [a status of 500 or more](use-cases.md#a-status-chosen-at-run-time) did not throw, so it is a case of its own. In a transaction, its change is committed, and the answer is stored with it. Without one, the answer is not stored and the key is free, so a retry runs.

This holds between instances of the application that share a database: one insert wins, and the others wait for it.

The `access` of the operation is checked on every call, before the key is looked at. An input that is not valid is a `400` as usual, and takes no key.

The input is compared after it is parsed, so the order of its keys does not matter, and a value parsing makes up, such as a new id, is left out. Where parsing adds, renames or drops a key of an object, what was sent is compared too: two inputs that differ are never taken for the same. The whole context is compared too. If a key of the context changes on every request, such as a request id, a retry is a `422`: leave it out of the context of an idempotent use case.

## Whose key it is

A key belongs to the application (by its `name`), the operation, the caller and the tenant (the context keys that [scope](repositories.md#tenants) the repositories of the use case). The same key sent by another caller or in another tenant is another key, and applications with different names may share one table.

The caller is `principal.subject`, with `principal.claims.iss` when the authenticator gives one. The tokens afora reads itself (`auth.jwt`, `jwtOf`) keep the issuer out of the claims. So if an application accepts callers of several issuers, its authenticator must put `iss` in the claims, or make each subject unique among them.

Callers that nobody authenticated share one space for each operation, so there only the key tells them apart: whoever sends the same key and the same input gets the stored answer. Their key must have 16 characters at least, and should be random. If the answer is private, give the operation an [`access`](auth.md).

## Exactly once, or almost

With `transaction: true` on the command, the answer is written in the transaction of the change. Both are kept or neither is, so a call with a key changes the data once. The repository of `idempotency` must then use the provider of the other repositories, which is checked when the application is declared.

Without a transaction, the answer is written right after the change. A process that stops between the two leaves the change without its answer, and a retry makes the change again. The same is true of anything outside the database in both cases, such as an e-mail or a charge: give the other service a key of its own.

When that write fails, the change was made and the caller gets its answer. The log has a [`idempotency-not-stored`](logging.md) line, a warning with the operation and the name of the error, and the key is free once its lease ends.

A call holds its key for 60 seconds, its lease, which is not renewed. If its process stops, the key is free after that. A call in a transaction that takes longer than its lease, when another one took the key meanwhile, is rolled back with a `409`. Without a transaction both changes stay, so keep an idempotent operation well under a minute.

An [event policy](commands.md#event-policies) that runs after the commit and fails does not free the key: the change was made, and a retry gets its answer.

## In a browser, and in a transform

A browser sends `Idempotency-Key` to another origin only when the server allows it: add the header to the allowed headers of your CORS middleware, such as `cors({ allowHeaders: ["Content-Type", "Authorization", "Idempotency-Key"] })` in Hono.

A transform of the output that wraps `invoke` runs for a repeated call too, and code that calls `operation.invoke` itself gets a repeated call answered the same way. What either gets then is the stored answer: plain JSON, already masked, not the records and entities the use case returned. Read keys from it, and do not call methods of an entity or expect a sensitive value.

## What is stored

`IdempotencyKey` is an entity, and its table is created and migrated like that of any other. Its `id` is a SHA-256 digest of the application, the operation, the caller, the tenant and the key, and `fingerprint` one of the input and the context: none of them is stored as it was sent. The answer is stored as the JSON text that was sent, masked.

`IdempotencyKeys` holds the answers of every tenant and caller. It cannot have a `scope`, and `app.with` does not replace it; `testApplicationOf` gives an application a store of its own.

Old rows are free for a new call but stay in the table. Delete those whose `keptUntil` has passed from time to time, as for other [records that expire](repositories.md#records-that-expire).

## What cannot be idempotent

The answer and a digest of the input are stored, so some operations are refused when they are declared (`InvalidUseCaseDeclaration`, or `UseCaseUnavailable` for a standard use case that gives tokens):

- one whose input or context has a sensitive value, at any depth (one that a record declared later makes sensitive is refused by `applicationOf`);
- one that gives tokens: the standard `register`, `login`, `changePassword`, `refresh` and `logout`, those of the [link sent by email](auth.md#a-link-sent-by-email), and any route with `setCookie`;
- one whose route is a `get`, which can be repeated as it is (a sink whose `route` option serves it as a `get` is refused too, with `InvalidOutputStage`);
- one whose route reads the header `Idempotency-Key` for itself.

A contract is checked for its route only; its input is checked when it is implemented. afora cannot tell that a text you return is a secret. Do not mark as idempotent a use case written by hand that answers a token as a plain `ctx.string`.

## Another provider

The provider must refuse a second row with the same `id` and keep versions. `idempotencyContract`, from `@afora/core/experimental`, runs the cases over one of your own, which stores `IdempotencyKey` and `IdempotencyContractOrder`. The in-memory provider and Drizzle (SQLite and PGlite), and DynamoDB without the transaction cases, run it in their tests.
