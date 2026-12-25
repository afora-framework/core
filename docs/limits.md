# Known limits

What afora does not do, or does not guarantee, and what to do instead. Each entry links to the page that documents the behavior. For what does hold, on which provider, see [Guarantees](guarantees.md).

## Entities and records

- **A record is not spreadable.** `{ ...user }` is `{}` and `Object.keys(user)` is `[]`. Use `toJSON()` or read the keys. See [Records](records.md).
- **A record plugin's class cannot use private (`#`) members.** Its constructor does not run for the record either. See [Records](records.md#plugins).

## Queries and repositories

- **`where` has no condition for "has no value".** A missing value matches nothing, under `not` too. Filter for it in your code. See [Or and not](repositories.md#or-and-not).
- **A search by text takes `startsWith` or `contains` only.** Full-text search is not there yet ([#662](https://github.com/afora-framework/core/issues/662)). No index serves `contains`, so it reads all that the other conditions leave: narrow it with them. See [Queries](repositories.md).
- **Text stored outside afora is not searchable until it is filled in.** A write by SQL of your own, or by an instance of the previous version during a deploy, keeps the folded text of the old value until `app.migrate` runs again. See [Queries](repositories.md).
- **Expired and soft-deleted rows keep their unique values.** Remove the row to free the value. See [Records that expire](repositories.md#records-that-expire).
- **A row lock does not hold across processes on SQLite,** nor on libsql. Use a unique key, a counter or Postgres. See [Lock a row](repositories.md#lock-a-row).

## `@afora/dynamodb`

- **No transactions.** A command with `transaction: true` is refused, and so are the outbox, subscriptions and webhooks sent through them. Use Drizzle for what has to be all or nothing. See [Capabilities](../packages/dynamodb/README.md#capabilities).
- **No `include`.** Read the children with a query of their own, over an index that starts with the key of the parent. See [Include](repositories.md#include).
- **No `Serial` ids,** and the numbers of a sequence can have gaps. See [Capabilities](../packages/dynamodb/README.md#capabilities) and [Sequences](../packages/dynamodb/README.md#sequences).
- **`or` and `not` only filter beside `id`, a unique key or a declared index,** and `contains` is refused. Declare the index the query needs. See [Or and not](repositories.md#or-and-not).
- **A `patch` cannot change a unique key.** Give the repository `update` too. See [Capabilities](../packages/dynamodb/README.md#capabilities).
- **An `increment` whose response was lost can be applied twice** when the SDK sends it again. Where that matters, store a row with an id of its own and count the rows. See [Capabilities](../packages/dynamodb/README.md#capabilities).
- **Sizes are DynamoDB's:** 400 KB for an item, 99 unique values for an entity, 1024 bytes for a sort key, five indexes by default. See [Limits](../packages/dynamodb/README.md#limits).

## `@afora/drizzle`

- **MySQL is not supported** ([#681](https://github.com/afora-framework/core/issues/681)). Use Postgres or SQLite. See [the package](../packages/drizzle/README.md).
- **`app.migrate` does not add the column of a record plugin,** nor `version` or `expiresAt` of an entity that starts to use them: the schema lock has the keys of the blueprint alone. Add the column with a migration of your own, and fill it, before the version that needs it runs. See [The first run of a project](../packages/drizzle/README.md#the-first-run-of-a-project).
- **`createTables` leaves a table that exists as it is,** and does not create on it an index added later. Use drizzle-kit or a migration of your own. See [The first run of a project](../packages/drizzle/README.md#the-first-run-of-a-project).

## Commands, events and delivery

- **`transaction` applies to a whole command,** reads included, and every repository it reaches must share one provider. Put the use cases that write to several aggregates in a command of their own. See [Commands](commands.md).
- **On Postgres a transaction runs at read committed,** so two calls can read the same count. Lock the row the limit belongs to, or use a unique key. See [Commands](commands.md).
- **By default an event is handled after the commit, so a process that stops in between loses it.** Where an event must not be lost, use [`outboxEvents`](recipes/outbox.md) (experimental).
- **What is delivered later runs at least once,** jobs and subscriptions included. Make it safe to repeat, with the id of the delivery. See [At least once](deliveries.md#at-least-once).
- **An idempotent call without a transaction can make its change twice,** if the process stops between the change and its answer. Anything outside the database is in the same case: give the other service a key of its own. See [Exactly once, or almost](idempotency.md#exactly-once-or-almost).
- **`wsHub()` reaches the sockets of one process.** For several instances, implement `WsHub` over a broker. See [More than one process](real-time.md#6-more-than-one-process).

## Access and accounts

- **An operation that declares no `access` is open.** Set `access: { required: true }` on the output to refuse it. See [Refusing an operation with no access](auth.md#refusing-an-operation-with-no-access).
- **An access token lives until it expires,** whatever ended its session. Keep it short, or give the sink `auth.check`, which reads the token version on each request and not the sessions. See [Checking the token on each request](auth.md#checking-the-token-on-each-request).
- **Attempts are counted in the memory of each process** by default. With several instances, give a counter they share. See [Limiting attempts](auth.md#limiting-attempts).
- **A verified email says who reads the mailbox, not who made the account.** Say in the message what to do about an account the reader did not make. See [A verified email](auth.md#a-verified-email).
- **The TOTP secret is not encrypted in the database** ([#197](https://github.com/afora-framework/core/issues/197)). Protect that table and its backups as you do other secrets. See [A second factor](auth.md#a-second-factor).
- **No `access` asks for a second factor, and there are no passkeys.** The second factor is asked at sign-in. See [A second factor](auth.md#a-second-factor).
- **`mcpTools` has no `auth.check`, `auth.team` or idempotency key.** Check the token and give the `tenants` in an `authenticator`. See [Checking the token on each request](auth.md#checking-the-token-on-each-request) and [Teams](teams.md).

## Outputs, clients and tools

- **A property with code of its own has no client validator.** With a `preHandle`, `afterHandle` or `parse` written by hand, the server alone validates it. A client validator does not check `unique` either. See [Validators for a client](client-validators.md).
- **`afora diff` and `describe()` do not see code.** A hand-written `execute` or stage is named in a note, so review those changes yourself. See [Refuse weaker access in CI](recipes/api-diff.md).

## Formulas

- **What a formula declares is checked, not what its code reads.** A `run` function, a plugin of your own or the `from` of an event may use a sensitive key: review them. See [Sensitive keys](formulas.md#sensitive-keys).
- **`list` cannot hold back what is not published, nor ask for one tag.** Write a use case of your own for the listing. See [`publishable`, `archivable` and `taggable`](formulas.md#publishable-archivable-and-taggable).
- **`ownable` guards changes, not reads.** `get` and `list` stay open to whoever may call them: give them an access of their own when reads are private. See [`ownable`](formulas.md#ownable).
- **Ejecting a formula goes one way:** the declarations it wrote do not turn back into it, so keep the spec under version control. See [Formulas](formulas.md).

## Running it

- **`/ready` asks the providers of the data only,** not queues, publishers or remote services. See [Health and readiness](recipes/container.md#health-and-readiness).
- **Stopping cuts what outlasts its time,** streams included, and a handler that is cut can leave some of its writes done. Keep writes that belong together in a transaction. See [Stopping](recipes/container.md#stopping).
- **`afora env` lists what the spec declares,** not what hand-written code reads from `process.env`. See [Variables](recipes/container.md#variables).
- **`@afora/lambda` covers HTTP events only,** with no response streaming. See [Not covered](recipes/lambda.md#not-covered).

## Stability

An experimental part may change in any release, outside [the compatibility policy](../VERSIONING.md#what-is-not-the-contract). Pin the version if you depend on one. [API tiers](api-tiers.md) lists the tier of every export.

- **Experimental in the core:** [formulas](formulas.md), [teams](teams.md), jobs, schedules, deliveries, subscriptions and idempotency ([#670](https://github.com/afora-framework/core/issues/670), [tiers](api-tiers.md)), and the newer [forms of steps](use-cases.md).
- **Experimental in the packages:** the Stripe, API Pix and SMTP adapters ([#671](https://github.com/afora-framework/core/issues/671), [payments](payments.md), [mail](mail.md)), the storage backends ([#485](https://github.com/afora-framework/core/issues/485), [storage](storage.md)), [`@afora/lambda`](recipes/lambda.md) and [code mode](building-with-an-agent.md) of the MCP server.
