# What runs where

Which capability each repository provider has, which feature was run on each runtime, and what each service of storage, mail and payments did in its kit. The tables are generated from runs: the contract kits of `@afora/core/testing` over each provider, the check each runtime has, and the kits of the services. No cell is written by hand.

| Cell | What it says |
| --- | --- |
| holds | its cases ran, asserted and passed |
| not offered | the adapter does not do it, for the reason on the page it links |
| fails | a case of it failed |
| not run | no run says anything about it. It is not a pass, and not a refusal |
| (stale) | the code changed after the run that gave the cell |
| on Node 24.21 | the run was on that version: older ones cannot run it, and a regeneration there keeps the cell |

A column says what ran where it ran: SQLite in memory, the servers of Postgres, MySQL and MariaDB in containers, DynamoDB Local rather than DynamoDB, workerd rather than the Cloudflare network, Lambda handlers over events rather than on Lambda, and for the browser a bundle that builds, not one that runs. A provider and a runtime are checked separately: a pair is not claimed.

`afora check --target` reads the same data and lists what your `afora.json` declares that a target does not offer:

```bash
bun afora check --target dynamodb,workers
```

A package outside `@afora/core` publishes its own report: see [Writing a package](./writing-a-package.md#what-your-adapter-supports).

<!-- support:start (bun run docs:support writes this block) -->

No row yet for hubs: `hubContract` takes no `expect`, so a run could not tell a case that asserted from one that returned early.

## By provider

| Capability | In memory | SQLite | Postgres | MySQL | DynamoDB |
| --- | --- | --- | --- | --- | --- |
| Row locks | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Deliveries and jobs stored in a transaction | [holds](../src/testing/delivery-contract.ts) | [holds](../src/testing/delivery-contract.ts) | [holds](../src/testing/delivery-contract.ts) | [holds](../src/testing/delivery-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Deliveries, jobs and schedules | [holds](../src/testing/delivery-contract.ts) | [holds](../src/testing/delivery-contract.ts) | [holds](../src/testing/delivery-contract.ts) | [holds](../src/testing/delivery-contract.ts) | [holds](../src/testing/delivery-contract.ts) |
| Idempotent operations in a transaction | [holds](../src/testing/idempotency-contract.ts) | [holds](../src/testing/idempotency-contract.ts) | [holds](../src/testing/idempotency-contract.ts) | [holds](../src/testing/idempotency-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Idempotent operations | [holds](../src/testing/idempotency-contract.ts) | [holds](../src/testing/idempotency-contract.ts) | [holds](../src/testing/idempotency-contract.ts) | [holds](../src/testing/idempotency-contract.ts) | [holds](../src/testing/idempotency-contract.ts) |
| Transactions | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Create, read, update and remove | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Unique keys | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| `where` by equality and `in`, and `orderBy` | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Reads with `include` | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Cursor reads | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Declared indexes | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Ranges in `where` | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) |
| `or` and `not` in `where` | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) | [holds](../src/testing/query-contract.ts) |
| `startsWith` | [holds](../src/testing/text-contract.ts) | [holds](../src/testing/text-contract.ts) | [holds](../src/testing/text-contract.ts) | [holds](../src/testing/text-contract.ts) | [holds](../src/testing/text-contract.ts) |
| `contains` | [holds](../src/testing/text-contract.ts) | [holds](../src/testing/text-contract.ts) | [holds](../src/testing/text-contract.ts) | [holds](../src/testing/text-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Aggregates | [holds](../src/testing/aggregate-contract.ts) | [holds](../src/testing/aggregate-contract.ts) | [holds](../src/testing/aggregate-contract.ts) | [holds](../src/testing/aggregate-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Full-text search | [holds](../src/testing/search-contract.ts) | [holds](../src/testing/search-contract.ts) | [holds](../src/testing/search-contract.ts) | [not offered](../packages/drizzle/README.md#mysql-and-mariadb) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Queries by language | [holds](../src/testing/localized-contract.ts) | [holds](../src/testing/localized-contract.ts) | [holds](../src/testing/localized-contract.ts) | [holds](../src/testing/localized-contract.ts) | [holds](../src/testing/localized-contract.ts) |
| Versioned updates | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| `increment` | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Expiring records | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Writes over many rows | [holds](../src/testing/many-contract.ts) | [holds](../src/testing/many-contract.ts) | [holds](../src/testing/many-contract.ts) | [holds](../src/testing/many-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| `patch` of a unique key | [holds](../src/testing/patch-contract.ts) | [holds](../src/testing/patch-contract.ts) | [holds](../src/testing/patch-contract.ts) | [holds](../src/testing/patch-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| `patch` | [holds](../src/testing/patch-contract.ts) | [holds](../src/testing/patch-contract.ts) | [holds](../src/testing/patch-contract.ts) | [holds](../src/testing/patch-contract.ts) | [holds](../src/testing/patch-contract.ts) |
| Encrypted keys | [holds](../src/testing/encryption-contract.ts) | [holds](../src/testing/encryption-contract.ts) | [holds](../src/testing/encryption-contract.ts) | [holds](../src/testing/encryption-contract.ts) | [holds](../src/testing/encryption-contract.ts) |
| Ids the database assigns | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Scoped repositories (tenants) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Sequences | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |
| Migration journal | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [not offered](../packages/dynamodb/README.md#what-it-does-not-do) |
| Schema evolution | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) | [holds](../src/testing/provider-contract.ts) |

MySQL: MariaDB ran the same cases with the same results.

Why something is not offered:

- DynamoDB, Aggregates: DynamoDB adds up no rows.
- DynamoDB, Deliveries and jobs stored in a transaction: there are no transactions.
- DynamoDB, Full-text search: DynamoDB finds no word inside a text.
- DynamoDB, Idempotent operations in a transaction: there are no transactions.
- DynamoDB, Ids the database assigns: DynamoDB has no auto-increment.
- DynamoDB, Migration journal: there is no migration journal.
- DynamoDB, Reads with `include`: there is no `include`.
- DynamoDB, Row locks: there are no transactions.
- DynamoDB, Transactions: there are no transactions.
- DynamoDB, Writes over many rows: DynamoDB writes by key.
- DynamoDB, `contains`: `contains` is not served, `startsWith` is.
- DynamoDB, `patch` of a unique key: a patch of a unique key is refused.
- MySQL, Full-text search: there is no full-text search.

## By runtime

| Feature | Bun | Node | Workers (workerd) | Lambda (on events, not on Lambda) | Browser (bundles, not run) |
| --- | --- | --- | --- | --- | --- |
| Properties, records and entities | [holds](../src/core/record/record.test.ts) | [holds](../scripts/smoke.mjs) | not run | not run | [holds](../tests/bundle-size/bundle-size.test.ts) |
| Password hashing with argon2 | [holds](../src/std/runtime.test.ts) | [holds](../scripts/smoke.mjs) on Node 24.21 | not run | not run | not run |
| Steps | [holds](../src/core/steps-engine/steps-engine.test.ts) | [holds](../scripts/smoke.mjs) | not run | not run | [holds](../tests/bundle-size/bundle-size.test.ts) |
| The client entry, `@afora/core/client` | [holds](../src/core/client/client.test.ts) | [holds](../scripts/smoke.mjs) | not run | not run | [holds](../tests/bundle-size/bundle-size.test.ts) |
| An application that answers requests | [holds](../packages/hono/tests/contract.test.ts) | [holds](../scripts/smoke.mjs) | [holds](../packages/workers/tests/workerd/worker.test.ts) | [holds](../packages/lambda/tests/handler.test.ts) | not run |
| Environment variables and bindings | [holds](../src/core/environment/environment.test.ts) | not run | [holds](../packages/workers/tests/workerd/worker.test.ts) | not run | not run |
| Queue messages | [holds](../src/core/delivery/engine.test.ts) | not run | not run | [holds](../packages/lambda/tests/queue.test.ts) | not run |
| JSON Web Tokens | [holds](../src/core/auth/jwt.test.ts) | [holds](../scripts/smoke.mjs) | not run | not run | not run |
| File uploads | [holds](../src/core/output/http.test.ts) | [holds](../scripts/smoke.mjs) | not run | [holds](../packages/lambda/tests/handler.test.ts) | not run |
| Webhooks, received and sent | [holds](../src/std/webhooks/webhooks.test.ts) | [holds](../scripts/smoke.mjs) | not run | not run | not run |
| Encrypted keys | [holds](../src/core/repository/encrypted.test.ts) | [holds](../scripts/smoke.mjs) | not run | not run | not run |
| The `afora` command | [holds](../packages/cli/tests/cli.test.ts) | [holds](../scripts/smoke.mjs) | not run | not run | not run |

## By service

### Storage

| Capability | In memory | Local disk | S3 (MinIO) |
| --- | --- | --- | --- |
| `stat` and `uploadUrl` | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) |
| An upload sent to its URL | [not offered](../packages/storage/README.md#what-it-has) | [not offered](../packages/storage/README.md#what-it-has) | [holds](../packages/storage/src/contract.ts) |
| URLs of objects | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) |
| Unsafe keys and requests are refused | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) |
| Put, get, exists and delete | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) |
| The rules of a service | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) | [holds](../packages/storage/src/contract.ts) |

- In memory, An upload sent to its URL: it gives no URL to upload to.
- Local disk, An upload sent to its URL: it gives no URL to upload to.

### Mail

| Capability | In memory | SMTP (Mailpit) |
| --- | --- | --- |
| What was delivered: no `Bcc`, ASCII, attachments | [holds](../packages/mail/src/testing.ts) | [holds](../packages/mail/src/testing.ts) |
| Injections and invalid messages are refused | [holds](../packages/mail/src/testing.ts) | [holds](../packages/mail/src/testing.ts) |
| `send` gives an id | [holds](../packages/mail/src/testing.ts) | [holds](../packages/mail/src/testing.ts) |
| The rules of a service | [holds](../packages/mail/src/testing.ts) | [holds](../packages/mail/src/testing.ts) |

### Payments

| Capability | In memory | Stripe (test mode) | API Pix (sandbox) |
| --- | --- | --- | --- |
| Webhooks and their signatures | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |
| Customer portal | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |
| Subscription checkout | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |
| Subscriptions | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |
| Refunds | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |
| Capture | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |
| Charge and find a payment | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |
| The rules of a service | [holds](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) | [not run](../packages/payments/src/contract.ts) |

Stripe in test mode and an API Pix sandbox need their credentials, which the run that records this page does not have. The kit also runs over both adapters on servers that imitate them, and those runs are not recorded here.

<!-- support:end -->

The calls at once and the processes that stop halfway have their own table, in [Guarantees](./guarantees.md). `bun run docs:support` writes this page; `bun run docs:support --all` runs every provider and runtime. The S3 and SMTP columns run only with `STORAGE_INTEGRATION=1` and `MAIL_INTEGRATION=1` and their servers: [the command that records every column](../CONTRIBUTING.md#record-what-runs-where).
