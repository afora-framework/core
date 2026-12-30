# Known limits

What afora does not do, or does not guarantee, and what to do instead. Each entry links to the page that documents the behavior. For what does hold, on which provider, see [Guarantees](guarantees.md).

## Entities and records

- **`clear: "empty"` of the standard `update` does not reach a localized key,** nor one that holds a list or an object: `null` clears those. The OpenAPI document describes the input as the value or `null`, not the empty text it also takes. It clears no blank text, and has no `trim`. See [the standard use cases](std-use-cases.md).
- **A record is not spreadable.** `{ ...user }` is `{}` and `Object.keys(user)` is `[]`. Use `toJSON()` or read the keys. See [Records](records.md).
- **A record plugin's class cannot use private (`#`) members.** Its constructor does not run for the record either. See [Records](records.md#plugins).

- **`presentation` is data, not access,** and its default labels and plurals are English. A standard use case takes its `label` alone in `afora.json`, records take none, and a filter is checked one key at a time. See [Presentation](presentation.md).

## Localized fields

See [Localized fields](localized.md).

- **Without `versioned`, two updates of different languages of one value at once may lose one:** the standard update reads the value, merges and stores it whole. Declare the entity `versioned`. See [Localized fields](localized.md).
- **Code of your own and the steps `update` and `patch` replace the value,** every language included. Only the standard `update` merges. See [Localized fields](localized.md).
- **Only `?lang=`, `Accept-Language` and `clientOf` give one language.** Server-sent streams, answers in parts sent as a stream, WebSocket and MCP give every language. See [Localized fields](localized.md).
- **A query reads one language by a path only in `where`, `orderBy` and `indexes`,** with no fallback. The `where` and `orderBy` of a standard use case and of a step, `findManyBy<Key>`, the keys of `aggregate` and full-text search take keys. See [Localized fields](localized.md).
- **`startsWith` and `contains` on a path take `exact: true`.** See [Localized fields](localized.md#query).
- **`app.migrate` adds no index on a language to a table that exists,** as it adds no other index there. See [Localized fields](localized.md#query).
- **On MySQL and MariaDB a language of a localized field has no index,** and on MariaDB an order or a group by it needs a `maxLength` of 255 at most. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).

## Queries and repositories

- **`where` has no condition for "has no value".** A missing value matches nothing, under `not` too. Filter for it in your code. See [Or and not](repositories.md#or-and-not).
- **A `where` searches a text by `startsWith` or `contains` only.** Nothing serves `contains`, so it reads all that the other conditions leave: narrow it with them. See [Text](repositories.md#text).
- **Full-text search finds whole words.** It takes no typo, synonym, phrase or start of a word, and finds a word by its stem only on Postgres with a `language`. A language written without spaces is not split into words. See [Full-text search](repositories.md#full-text-search).
- **Full-text search keeps about 160,000 characters of words of each row,** shared evenly by its keys, and the first 64 of a word. What comes after is not found. See [Full-text search](../packages/drizzle/README.md#full-text-search).
- **A search ranks every row that matches before it gives a page,** so a word most rows hold costs as much as they are. Narrow it with `where`, and limit the calls. See [Full-text search](repositories.md#full-text-search).
- **Text written outside afora keeps its old folded form,** and its old words. After SQL of your own, or a deploy where an instance of the previous version still wrote, run `app.migrate` again. See [Text](repositories.md#text).
- **Expired and soft-deleted rows keep their unique values.** Remove the row to free the value. See [Records that expire](repositories.md#records-that-expire).
- **An encrypted key is not searched, ordered, indexed, added up or unique.** Keep a digest made with a secret beside it to find a row. See [To find a row by an encrypted value](entities.md#to-find-a-row-by-an-encrypted-value).
- **The keys that a standard use case, a formula or a team finds a row by cannot be encrypted:** the `subject` of a session, the `createdBy` of an API key, the `email` and `teamId` of an invitation, the `stock` of a product. Each refuses it when it is declared, and so does `validateSpec`. See [Encrypted keys](entities.md#encrypted-keys).
- **A text in the form of an encrypted value, written before its key was encrypted, is refused** until the value is stored again: nothing tells it from a damaged one. See [A table that already has the values in clear](entities.md#a-table-that-already-has-the-values-in-clear).
- **An encrypted value is not bound to its row,** so who can write to the table can move it to another row of the same column. It shows whether there is a value and about how long it is, and a `patchMany` stores the same text in every row it writes. See [Encrypted keys](entities.md#encrypted-keys).
- **The schema lock does not record `encrypted`.** A row in clear is refused when it is read, not at `start({ lock })`. See [A table that already has the values in clear](entities.md#a-table-that-already-has-the-values-in-clear).
- **The types know the keys of the plugins of the `ctx`, not of a plugin class given by itself,** in `encrypted`. See [Encrypted keys](entities.md#encrypted-keys).
- **A row lock does not hold across processes on SQLite,** nor on libsql. Use a unique key, a counter or Postgres. See [Lock a row](repositories.md#lock-a-row).
- **`aggregate` reads rows as they are stored,** so a row not yet brought to the current shape has no value for a renamed or filled key. Run `app.migrate` before you rely on the numbers. See [Aggregate](repositories.md#aggregate).
- **`min`, `max` and plain groups compare a date-time as its stored text,** so two spellings of one instant are two values. Store date-times in UTC, as afora does. See [Aggregate](repositories.md#aggregate).
- **`maxGroups` limits the answer, not what is read.** Narrow the `where` for that. See [Aggregate](repositories.md#aggregate).
- **A group has no minimum size.** A group of one row gives the values of that row, and comparing two reports of different filters can give one too. Whoever publishes a report to callers who may not read the rows chooses `by`, `give`, `where`, `filter` and `access` with that in mind: afora does not anonymize. See [Report](std-use-cases.md#report).
- **`give` of an include has no `by` and no nesting,** and one parent with two currencies fails the whole read. A view over it is written over a blueprint, so `describe` does not say its fields are aggregates. `resourceOf` does not serve `report`. See [Include](repositories.md#include).
- **The length of an `in` and of an `or` is not limited by afora,** and a database refuses a statement with too many values or branches, as a 500. When the list comes from the caller, give its input a `max`, and give a `limit` that comes from the caller a `min` of 1. See [Repositories](repositories.md).
- **A write over many rows needs a `limit`, 10,000 at most,** and past it nothing is written: it is not a page. See [Writes over many rows](repositories.md#writes-over-many-rows).
- **A write over many rows makes no event and runs no `onDestroy`,** so an entity that has them is refused; write `onDestroy` as a method, since one given as a class field is not seen. Read with `findMany` and write each in a transaction. See [Writes over many rows](repositories.md#writes-over-many-rows).

## `@afora/dynamodb`

- **No transactions.** A command with `transaction: true` is refused, and so are the outbox, subscriptions and webhooks sent through them. Use Drizzle for what has to be all or nothing. See [Capabilities](../packages/dynamodb/README.md#capabilities).
- **No `include`.** Read the children with a query of their own, over an index that starts with the key of the parent. See [Include](repositories.md#include).
- **No full-text search, no `aggregate` and no writes over many rows.** Search in a service of its own. Keep a number in an entity that `increment` changes, and write rows one by one, which is not atomic as a whole. See [the package](../packages/dynamodb/README.md#capabilities).
- **No `Serial` ids,** and the numbers of a sequence can have gaps. See [Capabilities](../packages/dynamodb/README.md#capabilities) and [Sequences](../packages/dynamodb/README.md#sequences).
- **`or`, `not` and `startsWith` need `id`, a unique key or a declared index,** and `contains` is refused. Declare the index the query needs. See [Or and not](repositories.md#or-and-not) and [Text](repositories.md#text).
- **A `patch` cannot change a unique key.** Give the repository `update` too. See [Capabilities](../packages/dynamodb/README.md#capabilities).
- **An `increment` whose response was lost can be applied twice** when the SDK sends it again. Where that matters, store a row with an id of its own and count the rows. See [Capabilities](../packages/dynamodb/README.md#capabilities).
- **Sizes are DynamoDB's:** 400 KB for an item, 99 unique values for an entity, 1024 bytes for a sort key, five indexes by default. See [Limits](../packages/dynamodb/README.md#limits).

## Deliveries and jobs

Experimental. See [Deliveries](deliveries.md).

- **`Delivery` and `IdempotencyKey` are reserved names.** An entity of your own with one of them is refused beside afora's: name it otherwise. See [What is stored](deliveries.md#what-is-stored).
- **A dead delivery is never removed by afora,** and its payload is stored in clear. `delivery.retention` is for delivered ones: `discard` the dead ones yourself. See [Keys and retention](deliveries.md#keys-and-retention).
- **A row carries no schema version,** so a change to the input of a job is not upgraded on read. Add keys as optional, and rename or remove none while jobs wait. See [What is stored](deliveries.md#what-is-stored).
- **`app.migrate` adds the column `trace` only through `@afora/drizzle` with `migrations`.** A table written by hand or by drizzle-kit needs your own migration before the new version runs. See [Across a queue](tracing.md#across-a-queue).

## Two versions at once

- **One minor beside the next, no further.** See [While two versions of afora run](schema-evolution.md#while-two-versions-of-afora-run). The betas of a minor are not run beside each other.
- **A new key on DynamoDB is not rolling,** nor is a new enum value, a wider type, a `scope` added there or a renamed column: see [what can roll](schema-evolution.md#while-two-versions-of-afora-run).
- **Some of what afora stores is not read back from an earlier version by any test:** the rows of `@afora/store`, `content` and `notifications`, `@afora/payments` and the threads of `@afora/ai`, the vector tables and rag index files, the files of exports and imports, the names on disk of `@afora/storage`, preview tokens, the OAuth flow token, webhook requests in transit, the `trace` of a `Delivery`, sealed push, and SQS, Redis and cache messages. Feature flag buckets and limit keys are held to a snapshot of what they are computed from, with no recorded row. See [Releases](../CONTRIBUTING.md#releases).

## `@afora/drizzle`

- **MySQL and MariaDB are experimental,** from 8.0.21 and 11.4.5, over a `mysql2` pool only: no single connection, PlanetScale or TiDB. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **No full-text search and no index on a localized language** on MySQL and MariaDB. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **A text in an index or a unique key takes 768 characters at most,** 255 without a `maxLength`, and the keys of one index share 3072 bytes. A row takes 65,535 bytes. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **On MariaDB, no order, group or cursor over a text that may have more than 256 characters,** since it sorts only the first 1024 bytes. That includes the walk of `app.migrate` by `id`: an entity whose `id` is longer is refused there. A server with `max_sort_length` under 1024 is refused. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **On MySQL a sorted read over very large JSON can fail** (error 1038) when no index serves the order. Declare the index. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **A sum of numbers that are not integers takes values from 1e-13 to under 1e34** in size, and zero, on MySQL and MariaDB. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **`app.migrate` is not atomic on MySQL and MariaDB,** which commit each statement of DDL by itself. It goes on where it stopped, under a lock another process waits for up to 3600 seconds. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **A lock or a claim is `for update` on MySQL and MariaDB,** so an insert that refers to the row by a foreign key waits. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **`increment` with `create` inside the caller's own `tx` can end in `RepositoryDeadlock`** under contention on MySQL and MariaDB. Run it again, or call it outside one. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **A migration of drizzle-kit that renames a key with a copy of its text fails half way on MySQL,** which does not rename a column a generated one reads. Edit it first, or use `app.migrate`. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **On MySQL and MariaDB a date and time is `datetime(3)` or finer:** `timestamp` and coarser columns are refused. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **The MySQL dialect weighs on every user of `@afora/drizzle`,** since `drizzleProvider` is made synchronously and loads it: minified, the package goes from about 152 to 190 KB, and with its dependencies from 322 to 418 KB, also for SQLite and Postgres. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **On MySQL and MariaDB, a text column written by hand with a collation that is not binary uses its index for `=` and `in` alone.** It is compared byte for byte all the same, so a range, an order or a group over it reads without an index; declare it `utf8mb4_0900_bin`. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **The session of a MySQL or MariaDB pool is checked once,** on one connection: set `sql_mode`, `utf8mb4` and `autocommit` for all of them. See [MySQL and MariaDB](../packages/drizzle/README.md#mysql-and-mariadb).
- **`app.migrate` does not add the column of a record plugin,** nor `version` or `expiresAt` of an entity that starts to use them: the schema lock has the keys of the blueprint alone. Add the column with a migration of your own, and fill it, before the version that needs it runs. See [The first run of a project](../packages/drizzle/README.md#the-first-run-of-a-project).
- **`createTables` leaves a table that exists as it is,** and does not create on it an index added later. Use drizzle-kit or a migration of your own. See [The first run of a project](../packages/drizzle/README.md#the-first-run-of-a-project).
- **A cursor far into a long list reads the rows before it** on Postgres and leaves them out, though it sorts nothing. Give the query a range of the key it is ordered by. See [what an index serves](../packages/drizzle/README.md#an-index-with-an-orderby-on-postgres).
- **No writes over many rows on D1 and `neon-http`,** which cannot undo a statement. See [the package](../packages/drizzle/README.md).
- **A call that waits for its own transaction, on SQLite or `inMemoryProvider`, is refused after 5 seconds, not at once,** and on a runtime without `AsyncLocalStorage` it still waits. In a use case, use `this.dependencies`, not `app.repositories`. See [Transactions](../packages/drizzle/README.md#transactions).

## `@afora/rag`

- **The local adapters are two:** `localEmbedder` takes mean pooling only, runs one text at a time and cuts a text past 512 tokens. `ollamaEmbedder` was tested against a fake server, not against Ollama, and with `HTTP_PROXY` set Bun sends it, texts included, through the proxy even to `127.0.0.1`: set `NO_PROXY`. See [`@afora/embed-local`](../packages/embed-local/README.md).
- **`sqliteVectorStore` searches every row that passes the filter,** with no approximate index: 40 to 60 ms at 50,000 rows of 384 numbers, and about a tenth of a second at 100,000. Its calls hold the thread, the file must be on a local disk, and Bun on macOS needs a SQLite that loads extensions. Windows was not run. See [`@afora/vector-sqlite`](../packages/vector-sqlite/README.md).
- **The contract kits check the port, not the service:** nothing of speed, of what is kept after a restart, of calls at once or of the meaning a model finds. See [Checking your own store or embedder](rag.md#checking-your-own-store-or-embedder).
- **No model ships with it.** Give your own `Embedder`; `fakeEmbedder` is for tests and knows nothing of meaning. See [Retrieval](rag.md).
- **The retriever does not read the index.** `afora rag index` writes it; give its chunks and vectors to a store and a retriever yourself, and make a new retriever for new chunks. See [The index](rag.md#the-index).
- **The index is one JSON file** read and written whole, the file again after each batch of 64. **Rows removed from a store are not noticed** unless it is empty; `--force` fills it again. Ids of another's are looked for among 1,000 rows only. See [The index](rag.md#the-index).
- **`inMemoryVectorStore` compares every item and keeps nothing** when the process stops. See [Retrieval](rag.md).
- **Chunks hold what is written as prose or as a name:** descriptions, messages of exceptions, tags, route paths, roles, scopes, names and enum members that are not sensitive. Records and environments have no chunk, and from a spec a standard use case or a view says less than from the code. See [Chunks of a project](rag.md#chunks-of-a-project).
- **The lexical index is large in memory:** 50,000 chunks of 100 words take about 500 MB and a couple of seconds to index. Queries stay fast. See [Retrieval](rag.md).
- **The vector ranking has no threshold,** so it gives the nearest chunks even when none answers the query. See [Retrieval](rag.md).
- **A filter is equality only.** See [Filters](rag.md#filters).
- **`Reranker` is a port with no implementation and no kit,** and the chunks `retrievable` writes to a vector store carry no version marker. See [Retrieval over entities](rag.md#retrieval-over-entities).
- **A store is asked for 1,000 hits at most,** so past a `limit` of 200 the vector ranking is shorter than the lexical one. Only the 1,000 nearest rows count: rows with no chunk, old metadata or a filter on a key the store lacks can leave a chunk out. See [The hybrid retriever](rag.md#the-hybrid-retriever).
- **Words are matched whole,** with no stemming and no typos, and a language written without spaces is not split into words. See [The hybrid retriever](rag.md#the-hybrid-retriever).
- **Ranking by meaning was not shown to help.** Over 40 questions about the documentation, `afora_search` with the local model found the answering page among the first five for 29, against 33 by words alone, so by words is the default. Vectors alone found 23. A small set, in English, over the docs only, with one small local model, and waiting for the maintainer's review. See [Search from an agent](rag.md#search-from-an-agent).
- **The `search` of `afora_docs` looks for its term as written,** so give it a word: it matches a whole question as literal text, so none of those 40, sent whole, found a page, which says little of a search by a word. See [`afora_search`](../packages/mcp/README.md#search-by-meaning).
- **The index of `retrievable` follows the events of the entity** (`create`, `update`, `patch`, `increment`, `delete`, `restore`). `patchMany`, `incrementMany` and `deleteMany` are refused for such an entity; a row written outside the repositories is not seen. See [Retrieval](rag.md).
- **The retriever looks at the 1,000 best hits of the store:** when rows of many chunks, or hits dropped on reading, fill them, it gives fewer than `limit` even if more rows could be read. See [Retrieval](rag.md).
- **Of a row, 64 chunks of 2,000 characters** are indexed. With a store that has no `ids`, `rebuild` finds the chunks of rows that are gone among 1,000 only. See [Retrieval](rag.md).
- **The index is embedded while its command waits:** a delivery holds the writes of its command open for as long as the model takes. A use case that depends on `retrieverOf` of a repository that writes may raise the events of the entity, so give it one that only has `findById`. See [Retrieval](rag.md).

## Commands, events and delivery

- **The answer of a job is not kept.** A scheduled run logs only the finite numbers at the top of it, and none when its queue has a backend. See [Schedules](schedules.md#what-you-can-see).
- **`transaction` applies to a whole command,** reads included, and every repository it reaches must share one provider. Put the use cases that write to several aggregates in a command of their own. See [Commands](commands.md).
- **On Postgres a transaction runs at read committed,** so two calls can read the same count. Lock the row the limit belongs to, or use a unique key. See [Commands](commands.md).
- **By default an event is handled after the commit, so a process that stops in between loses it.** Where an event must not be lost, use [`outboxEvents`](recipes/outbox.md) (experimental).
- **What is delivered later runs at least once,** jobs and subscriptions included. Make it safe to repeat, with the id of the delivery. See [At least once](deliveries.md#at-least-once).
- **A [queue with a backend](jobs.md#a-queue-outside-the-database) holds jobs only,** and `app.deliveries` has to run too, to send those of a transaction. `sqsQueue` has no `key`, no `delay` beyond 15 minutes, no order and no FIFO queue, and does not look up the role of a machine by itself: give it a `credentials` function.
- **Access to the audit log is access to the values,** those that are not sensitive: afora does not hide from its reader a key that an operation hides. See [Reading it](audit.md#reading-it).
- **On `@afora/dynamodb`, and on the drivers of `@afora/drizzle` without transactions (D1 among them), an audit entry is stored after the change,** so a process that stops between the two loses the entry. See [With the change, or not at all](audit.md#with-the-change-or-not-at-all).
- **The audit log does not see SQL of your own,** nor `app.migrate`, nor rows that expire. See [Which writes leave one](audit.md#which-writes-leave-one).
- **An audited write reaches 1,000 rows at most,** and one entry does not know the value before an `increment`. See [Audit log](audit.md).
- **An audit entry holds up to 128 KB of values,** nested up to 24 levels. Past it, a key is told as changed with `tooLarge` and no value. See [Large values](audit.md#large-values).
- **A key made sensitive later stays in the table of the audit log.** afora hides it when the entries are read, and does not rewrite them. See [What is sensitive](audit.md#what-is-sensitive).
- **An audited repository keeps tenants apart by a text,** never by a number. See [Declaring it](audit.md#declaring-it).
- **The audit log is not sealed.** afora has no method that changes an entry, but who can write to the database can. See [Reading it](audit.md#reading-it).
- **[Messages of another system](queue-messages.md) are JSON,** and a queue of them runs one operation. The same thing sent twice makes two messages with two ids, so tell them by a key of the business. Whoever may write to the queue chooses a `context` taken from the message.
- **An idempotent call without a transaction can make its change twice,** if the process stops between the change and its answer. Anything outside the database is in the same case: give the other service a key of its own. See [Exactly once, or almost](idempotency.md#exactly-once-or-almost).
- **`wsHub()` reaches the sockets of one process.** For several, use `redisHub` of `@afora/ws/redis` (experimental). See [More than one process](real-time.md#6-more-than-one-process).
- **What a process misses while Redis is away is not sent to it later,** and events of two processes have no order between them. Send what must arrive through the [outbox](recipes/outbox.md). See [More than one process](real-time.md#6-more-than-one-process).
- **A stream of `sse` resumes only from an outbox,** and may repeat an event; without one, it starts with `reset` and the client reads the state again. It counts its limits in each process, opens no span, is not in the document of `contracts`, and does not run on `@afora/lambda`. See [Server-sent events](real-time.md#7-without-a-websocket-server-sent-events).
- **A live query is read again for each client that follows it,** at most once a second each and 10 at once in a process, and the client then reads the answer whole: no part of it is sent. A `list` does not follow a topic with `{id}`. See [Live queries](real-time.md#8-live-queries).
- **A room keeps who is there and their last state, nothing else:** no history, no store and no merge of what two people edit. It is joined over a WebSocket, not over `sse`; it is declared in TypeScript, not in `afora.json`, and `@afora/ws/client` has no function for it yet. Two tabs of one person are two members, and one who lost access is out at the next check, within a minute by default. See [Rooms and presence](real-time.md#9-rooms-and-presence).

## Access and accounts

- **An operation that declares no `access` is open.** Set `access: { required: true }` on the output to refuse it. See [Refusing an operation with no access](auth.md#refusing-an-operation-with-no-access).
- **An access token lives until it expires,** whatever ended its session. Keep it short, or give the sink `auth.check`, which reads the token version on each request and not the sessions. See [Checking the token on each request](auth.md#checking-the-token-on-each-request).
- **Attempts are counted in the memory of each process** by default. With several instances, give a counter they share. See [Limiting attempts](auth.md#limiting-attempts).
- **A verified email says who reads the mailbox, not who made the account.** Say in the message what to do about an account the reader did not make. See [A verified email](auth.md#a-verified-email).
- **A sign-in with an identity provider never joins an account by its email.** Whoever has an account links the provider while signed in. See [An identity provider](auth.md#an-identity-provider).
- **No standard use case unlinks an identity provider.** The application deletes the row, and keeps the last way in. See [An identity provider](auth.md#an-identity-provider).
- **afora keeps no token of an identity provider,** so it calls none of its APIs for the person, and a sign-out there does not end the session here. An ID token has to be signed with RS256 or ES256. See [An identity provider](auth.md#an-identity-provider).
- **The TOTP secret is encrypted only when you ask for it,** with `encrypted: ["secret", "pending"]` in the entity of the factors. See [A second factor](auth.md#a-second-factor).
- **The signing secret of a stored webhook endpoint is not encrypted.** `WebhookEndpoint` is an entity of afora and takes no `encrypted` yet. Protect that table and its backups as you do other secrets. See [Outgoing webhooks](recipes/outgoing-webhooks.md).
- **`access.secondFactor` says how the session was signed in, and there are no passkeys.** A session keeps the mark after the factor is turned off or replaced, until it ends; without `sessions` or `token.versionFrom`, nothing ends it before it expires. Jobs, schedules and dependencies check no `access`. See [Asking for it on an operation](auth.md#asking-for-it-on-an-operation).
- **`mcpTools` has no `auth.check`, `auth.team` or idempotency key.** Check the token and give the `tenants` in an `authenticator`. See [Checking the token on each request](auth.md#checking-the-token-on-each-request) and [Teams](teams.md).

## Answers in parts

- **AWS Lambda gives the whole answer.** `@afora/lambda` sends no part: the client gets the response once the use case returns. See [Answers in parts](parts.md).
- **An abandoned generator runs to its next yield.** After an abort the call rejects at once, but what is being awaited is not cut: pass `this.signal` to it. See [Stop a call](parts.md#stop-a-call).
- **The events of an aborted call wait for its generator.** They are delivered once it settles, so one that never settles never delivers them, and a process that ends before loses them. A subscription to an event such a command declares it may raise is refused. See [Stop a call](parts.md#stop-a-call).
- **On Workers a WebSocket has no backpressure,** since the socket does not say how much it still holds. See [`@afora/ws`](../packages/ws/README.md).
- **`new X().execute()` is typed as a generator** for a use case written as one, but resolves with the response. See [Declare it](parts.md#declare-it).
- **A stream is not resumed.** A client that loses it calls again, which runs the use case again. `parts` cannot be `idempotent`. See [Over HTTP](parts.md#over-http).

## Threads and messages

- **No formula of your own reaches a thread or a message:** one that gives a use case, job, subscription or view over either is refused. See [Threads and messages](chat.md#the-standard-operations).
- **The chat takes no soft deletion,** for threads or messages: its repositories delete for good. See [Threads and messages](chat.md#who-may-reach-a-thread).
- **The tools act on the application `chatToolsOf` names,** not on the copy `testApplicationOf` makes of it. See [Threads and messages](chat.md#tools).
- **An answer cut by a failure keeps no `usage`,** and one whose process died is not stored at all. See [Threads and messages](chat.md).
- **The history sent to the model has no tool call of earlier answers,** only their text. See [Threads and messages](chat.md).
- **A thread written to while `threadList` is paged** moves to the front, and a later page does not have it. See [Threads and messages](chat.md).
- **The standard operations of the entity of the messages go around the owner:** serve its repository with `actions: []`. See [Threads and messages](chat.md).

## Outputs, clients and tools

- **A property with code of its own has no client validator.** With a `preHandle`, `afterHandle` or `parse` written by hand, the server alone validates it. A client validator does not check `unique` either. See [Validators for a client](client-validators.md).
- **`afora diff` does not follow code.** What a hand-written `execute` or stage does, enqueues or writes, and what a delete cascades to, are not compared: review those yourself. See [afora diff](cli.md#afora-diff).
- **`afora_search` builds its index inside the searches,** about 30 seconds in each, so the first ones rank by words; `afora rag index` builds the index of the project beforehand, not that of the docs. A batch of 64 texts is not stopped halfway. See [Search by meaning](../packages/mcp/README.md#search-by-meaning).
- **It reads the whole index on each call** and ranks it in memory, and with a local model the server takes about 1 GB. See [Search by meaning](../packages/mcp/README.md#search-by-meaning).
- **The docs indexes of older versions stay** in `.afora/rag` until you delete them. See [Search by meaning](../packages/mcp/README.md#search-by-meaning).
- **The hits of the project name the file, not the line,** and a section of the docs longer than the model reads is matched by meaning from its start only. See [Search by meaning](../packages/mcp/README.md#search-by-meaning).


- **`check` knows the methods of a service only when they are listed,** in `methods` beside `import` or in the catalog entry of `use`. Without them, for a [remote](afora-json.md#deployed-applications-as-services) or for a `use` inherited through `extends`, the compiler alone checks a `service` step, and the types of its arguments are its work in every case. An argument that may be absent, given where the method requires one, passes `check` and fails to type-check in the generated file. See [Calling a service from a step](afora-json.md#calling-a-service-from-a-step).

## Sitemap and feed

Experimental. See [Sitemap and feed](feeds.md).

- **A stage catalog does not build them from JSON** in the options of an HTTP sink: `afora.json` generates the calls. See [Serve them](feeds.md#serve-them).
- **A sitemap is held in memory while it is built and kept,** about 1 kB of the process for each address, so about 200 MB for 200,000. See [Caching](feeds.md#caching).
- **A build ends at 60 seconds or 50,000 calls,** so a listing too slow or too small in its pages cannot be read whole. See [Caching](feeds.md#caching).
- **A listing is read with no context,** so one that needs a context, a tenant included, cannot be built: the answer is a `500`. See [What is shown](feeds.md#what-is-shown).
- **A document is kept in the memory of each process** for `maxAge`, so a row removed or made private may stay in it that long, and each instance builds its own. See [Caching](feeds.md#caching).
- **`Last-Modified` is the newest date of the rows listed,** which a removed row does not move forward. The `ETag` does change. See [Caching](feeds.md#caching).
- **A feed has no languages,** and its `content` is plain text, not HTML. A localized value is read by a function of your own. See [Feed](feeds.md#feed).
- **A feed reads at most 1,000 rows** to find the ones it can show. See [Feed](feeds.md#feed).
- **A function is not looked into:** one that reads a sensitive key shows its mask, not its value. See [What is shown](feeds.md#what-is-shown).

## Formulas

- **What a formula declares is checked, not what its code reads.** A `run` function, a plugin of your own or the `from` of an event may use a sensitive key: review them. See [Sensitive keys](formulas.md#sensitive-keys).
- **`list` cannot hold back what is not published, nor ask for one tag.** Write a use case of your own for the listing. See [`publishable`, `archivable` and `taggable`](formulas.md#publishable-archivable-and-taggable).
- **`create` takes `tags`** though not `publishedAt` or `archivedAt`. When tags decide who sees something, write `create` by hand with `omit: ["tags"]`. See [`publishable`, `archivable` and `taggable`](formulas.md#publishable-archivable-and-taggable).
- **`ownable` guards changes, not reads.** `get` and `list` stay open to whoever may call them: give them an access of their own when reads are private. See [`ownable`](formulas.md#ownable).
- **`ownable` takes no formula that does not carry the owner,** among them `sellable`, `stocked`, `cart` and `orderable` of `@afora/store`, `revisioned` of `@afora/content`, and `billable` and `metered` of `@afora/payments`. `carriesOwner` is the word of the formula, which afora does not check. See [`ownable`](formulas.md#ownable).
- **A formula of a package is data for an `afora.json`.** One made with `give`, or with an option that is a function, works in TypeScript only. The options of a use case plugin of a package are not checked by `afora check`, only when the application loads. What its use cases do is the word of the package: the access it tells is written in your code, and the rest is code to read. See [A package of formulas](writing-a-package.md#a-package-of-formulas).
- **Two packages cannot give a formula, or a plugin, of one name** to the same `afora.json`. See [Catalogs](cli.md#catalogs).
- **What replaces a part of a formula is compared by what it declares.** Route, access, input and answer are held to those of the part; what its code does is yours to review. The types of the operation in TypeScript stay those of the part. `afora check` does not read an imported class: the application refuses it as it loads. See [Replacing a part](formulas.md#replacing-a-part).
- **An `after` hook undoes nothing without a transaction,** and an exception a hook that is a function throws is not in the `errors` of the use case. See [Replacing a part](formulas.md#replacing-a-part).
- **A database with columns is not changed by a new version of a formula.** `afora upgrade-formula` says which keys change, and the migration of the columns is yours. See [Versions](formulas.md#versions).
- **`afora remove --drop-keys` leaves the columns of a database, with their values.** One that is `NOT NULL` refuses new rows until a migration of yours drops it. See [Taking a formula out](formulas.md#taking-a-formula-out).
- **The lock follows formulas, not the record plugins of a package that an entity lists itself,** as after `afora remove` or `afora eject`: a new version of the package can change their keys, and `check` does not tell. See [Taking a formula out](formulas.md#taking-a-formula-out).
- **`afora eject` does not write out jobs, subscriptions, events or views.** Leave those parts out with `without` first, and write them by hand; views and events are code. See [afora eject](cli.md#afora-eject).
- **Ejecting a formula goes one way:** a newer version of it no longer changes what was written out. Keep the spec under version control. See [afora eject](cli.md#afora-eject).

## Files

- **An export answers JSON, not a `text/csv` body:** the client saves `content`, or follows the `url` of a job. See [Export](std-use-cases.md#export).
- **The file of an export and of an import is held in memory** while it is made or read; `maxBytes` bounds it. Rows are read by cursor. See [Files](std-use-cases.md#files-export-and-import).
- **A large import without transactions is not atomic** in `mode: "all"`, and one with ids assigned by the database, or taken from the file, may store rows twice or tell them as refused when its job runs again. See [Import](std-use-cases.md#import).
- **A long transfer can pass the lease of its job** and run twice at once. Lower `maxRows`, or split the file. See [the lease of a job](jobs.md).
- **A job that waits more than a day in its queue is not run,** and its transfer is `expired`. See [Who reads a transfer](std-use-cases.md#who-reads-a-transfer-and-what-it-holds).
- **A done import is told as `done` once one of up to ten of its rows, spread from the first to the last, is found.** Where all of those were deleted, or expired, before the first read of the status, it stays `running` until the transfer expires. See [Import](std-use-cases.md#import).
- **Rows deleted before the first read of the status of their import can come back,** when its job is delivered again because the process stopped before it marked the delivery done. See [Import](std-use-cases.md#import).
- **Composite unique constraints of the database are not checked ahead** by an `all` import that has to check its rows first. See [Import](std-use-cases.md#import).
- **Expired files nobody asks about stay in the storage** until a lifecycle rule removes them. See [Who reads a transfer](std-use-cases.md#who-reads-a-transfer-and-what-it-holds).

Of [images](images.md):

- **A row that expires or is purged in the database leaves its objects in the storage.** The core raises nothing then. A soft-deleted row keeps them on purpose. See [Removal](images.md#removal).
- **The job holds a connection of the database while it processes,** about 1.5 s for a 12 MP JPEG in WebP and JPEG and 11 s with AVIF, with three variants. See [The job](images.md#the-job-and-the-states).
- **GIF and SVG are refused,** and of an animated WebP or AVIF only the first frame is kept. See [Images](images.md).
- **The check before storing reads the header alone:** the first 1 MiB (the EXIF of a WebP apart), and of an AVIF not its tracks. What it cannot see is refused by the pixel limit of the processor, in the job. See [Images](images.md).
- **A row soft-deleted before its job ran stays `pending`** when restored more than about 85 minutes later, until its dead delivery is retried or the image is sent again. See [Removal](images.md#removal).
- **A job that stops on its last attempt leaves the image `pending`,** and a write undone after the upload was stored leaves an object under `uploads/`. See [Images](images.md).
- **Writes through a repository outside a command remove nothing,** as they raise no delivery. See [Removal](images.md#removal).
- **A delete that overlaps a replace can leave the new images.** A delete that read the row, then waits while the replacement is made and finished, removes only what it read. The job cannot see a delete that is not committed. See [Removal](images.md#removal).
- **A decoded image takes memory:** up to about 1 GB of peak for one upload of 24 million pixels. See [Memory](images.md#memory).
- **New variants are not made for old images.** See [Declaring an image](images.md#declaring-an-image).
- **The job use cases of `illustrated` and `retrievable` appear as routes** (`makeImageVariants`, `discardImage` and `reindex`): they are served as any operation is, and answer 404 to every call that is not a delivery. See [Images](images.md) and [Retrieval](rag.md).
- **The formula is TypeScript only:** an `afora.json` cannot say it. See [Images](images.md).

## The store

Of [`@afora/store`](store.md):

- **It needs a provider with transactions, row locks and writes over many rows:** memory and `@afora/drizzle`, not `@afora/dynamodb`. See [A store](store.md#the-whole-of-it).
- **A product cannot have `onUpdate` events,** which no write over many rows raises. See [`stocked`](store.md#stocked).
- **Ordering needs someone signed in.** An anonymous cart is taken over first. See [`cart`](store.md#cart).
- **A customer pays an order whole, by one method,** and `orderRefund` refunds it whole. A partial refund made at the gateway does not change the order. See [`orderable`](store.md#orderable).
- **A refund the gateway has yet to complete counts as made.** If it fails later, the order stays `refunded`: follow it at the gateway. See [The status](store.md#the-status).
- **A late payment is refunded after its webhook arrives,** by a gateway with the capability `refund`. With another one, `paymentIssue` says to refund it by hand. See [The status](store.md#the-status).
- **Anonymous carts are not removed.** Limit who opens them with [`limits`](auth.md), and purge old ones with a [schedule](schedules.md) of yours.
- **A product deleted softly gets no stock back.** An order cancelled while its product is deleted leaves that stock as it was: correct it when you restore the product. See [`stocked`](store.md#stocked).
- **Deleting an order gives no stock back:** cancel it before. See [The status](store.md#the-status).
- **An update of a product sold at that moment is a 409,** since both change one row. Repeat it. See [`stocked`](store.md#stocked).

## Content

Of [`@afora/content`](content.md):

- **It needs a provider that holds rows while it writes:** memory and `@afora/drizzle`, not `@afora/dynamodb`. See [Content](content.md).
- **A plain `update` of an entry stores no revision.** Only `revise` and `revert` do. See [Revisions](content.md#revisions).
- **A revision has the keys the entry declares, not those its formulas add,** such as tags. See [Revisions](content.md#revisions).
- **A key a formula alone writes has one version,** the image of `illustrated` included: replacing it changes the published page at once. See [Revisions](content.md#revisions).
- **A tree and revisions are not of one entity.** See [A tree of pages](content.md#a-tree-of-pages).
- **Publishing an older revision answers the languages that revision was published with.** See [Languages](content.md#languages).
- **An entry that has revisions is not deleted for good,** and an `ownable` one, or one with a sensitive key or that `expires`, takes no revisions. See [Revisions](content.md#revisions).
- **A preview link cannot be taken back before it ends,** changing its secret ends all of them, and the token is in the URL. See [Preview links](content.md#preview-links).
- **A move rewrites at most 1,000 pages below the one it moves,** and a reorder places at most 1,000. See [A tree of pages](content.md#a-tree-of-pages).
- **A tree has no public reading of its own:** `children` and `byPath` answer pages as they are edited. A path is at most 1,024 characters. See [A tree of pages](content.md#a-tree-of-pages).
- **Only the resource keeps a delete from leaving pages without a parent:** `repository.delete` called by code of yours does not check it. See [A tree of pages](content.md#a-tree-of-pages).

## Plans and seats

Of [`@afora/payments/plans`](plans-and-seats.md):

- **It needs a provider with transactions, row locks and writes over many rows:** memory and `@afora/drizzle`, not `@afora/dynamodb`. See [Plans, seats and meters](plans-and-seats.md).
- **A plan has one price,** and its id is written in the declaration. A yearly price is another plan, and an account of the gateway for tests has its own ids. See [`planned`](plans-and-seats.md#planned).
- **Plans are checked when they are read or a use case is made, not by `afora check`:** a `free` that is not declared, or one price in two plans. The access and the options of `billable` too. See [`billable`](plans-and-seats.md#billable).
- **The end of a late renewal is the gateway's.** Set the account to cancel the subscription, or to mark it unpaid, after the retries: one left past due keeps its plan without end. See [What the gateway says](plans-and-seats.md#what-the-gateway-says).
- **`billingEvent` and `changePlan` hold the row of the tenant and a connection while they ask the gateway,** up to 10 seconds for each question. A gateway that is slow delays the other writes of that tenant, and many such webhooks at once can take every connection of the pool. See [What the gateway says](plans-and-seats.md#what-the-gateway-says).
- **Deleting a tenant cancels nothing at the gateway.** Cancel its subscription first, and never give its id to another tenant. See [What the gateway says](plans-and-seats.md#what-the-gateway-says).
- **The gateway does not know the seats.** A subscription is of one unit of its price, whatever the number of members. See [`seated`](plans-and-seats.md#seated).
- **A meter counts and refuses, and bills nothing.** See [`metered`](plans-and-seats.md#metered).
- **Rows of past periods stay.** Purge them with a [schedule](schedules.md) of yours.
- **An event the gateway never delivers changes nothing.** Repeat it there: it is safe to send any event again. See [What the gateway says](plans-and-seats.md#what-the-gateway-says).

## Feature flags

- **A provider that never answers is not timed out.** Give it a timeout of its own. See [Feature flags](flags.md#providers).
- **No principal, no match:** jobs, schedules and `public: true` operations over HTTP, WebSocket and MCP have none, so `subjects`, `scopes`, `claims` and `percent` rules never match them. See [A flag that opens an operation](flags.md#a-flag-that-opens-an-operation).
- **Calls in the process and subscriptions skip `access.flag`,** as they skip scopes, and a stage output that streams refuses it. See [A flag that opens an operation](flags.md#a-flag-that-opens-an-operation).
- **The values for a client take the tenant from the claims only,** and only the Hono, Express, Fastify and Elysia sinks mount their path. See [The client](flags.md#the-client).
- **An `afora.json` has no key for the provider:** give `flagProvider` in code. See [In an afora.json](flags.md#in-an-aforajson).

## Running it

- **`/ready` asks the providers of the data only,** not queues, publishers or remote services. See [Health and readiness](recipes/container.md#health-and-readiness).
- **Stopping cuts what outlasts its time,** streams included, and a handler that is cut can leave some of its writes done. Keep writes that belong together in a transaction. See [Stopping](recipes/container.md#stopping).
- **`afora env` lists what the spec declares,** not what hand-written code reads from `process.env`. See [Variables](recipes/container.md#variables).
- **An upload straight to the storage is one request of at most 5 GiB,** with no parts and no resuming, and nothing checks that the bytes are of the type announced. See [Uploads from the browser](storage.md#uploads-from-the-browser).
- **`@afora/cache` shares nothing between processes beyond the store.** Each process may call `produce` for the same miss, a `delete` in one does not stop a value another is producing, and there is no invalidation by tag or pattern and no limit on the size of a value it stores. The HTTP form of Redis is not tested against Upstash itself. See [Cache](cache.md).
- **The adapters of `@afora/ai`,** for Anthropic and OpenRouter, were tested against exchanges written from the documentation of each API and never against the service. That of Anthropic sends no `thinking`, effort, cache breakpoints, images or documents, gives no `cost`, and sends without `strict` a tool whose schema it cannot reduce. That of OpenRouter sends no sampling or `reasoning` parameters, images or documents, sends tools without `strict`, and sends the schema of an output as it is, `oneOf` aside: a provider may refuse one with optional fields or keys that are not declared. Without a stream, the `fetch` of Node and Bun gives up on an answer at about 5 minutes, whatever `timeoutMs` says. See [Anthropic](ai.md#anthropic) and [OpenRouter](ai.md#openrouter). And a step of `afora.json` cannot give a model an `output` blueprint: write that use case by hand. See [Language models](ai.md#in-aforajson).
- **`afora models check` reads only the spec.** It does not see the models of code written by hand, nor what such code asks of them, and it does not say whether a provider allowed by `dataCollection`, `zdr`, `only` or `ignore` serves a model. Its check of structured output reads the `output` of a step, which a spec cannot give a blueprint, so in practice it reports nothing. See [`afora models check`](cli.md#afora-models-check).
- **The span of a call to a model is a child of the use case that asked for the service first,** not of a use case nested in it that calls later. See [Traces and errors](ai.md#traces-and-errors).
- **A limit per caller of `@afora/ai` is held by one process** unless the instances share a `budget`, and no shared store ships: several instances each count on their own. See [Limits per caller](ai.md#limits-per-caller).
- **A limit of tokens smaller than what one request reserves,** its estimated input plus `maxTokens`, refuses every call. See [Limits per caller](ai.md#limits-per-caller).
- **`per: "subject"` alone is one count for a person in all their tenants.** Add the context key of the tenant to `per`. See [Limits per caller](ai.md#limits-per-caller).
- **`@afora/lambda` covers HTTP events and batches of SQS only,** with no response streaming. See [Not covered](recipes/lambda.md#not-covered).
- **`@afora/workers` covers HTTP requests only:** no `scheduled` or `queue` handler, so nothing there runs the jobs, schedules and deliveries of an application. See [Not covered](recipes/cloudflare-workers.md#not-covered).
- **The Elysia output runs on Workers only with `precompile: true`** and a compatibility date of `2025-06-01` or later, and then does not add its `onError`. See [With Elysia](../packages/workers/README.md#with-elysia).
- **A start of `workerOf` that never ends is not replaced.** Its isolate answers 500 until it is evicted, so give the calls of a provider their own timeout. See [When the start fails](recipes/cloudflare-workers.md#when-the-start-fails).
- **On Workers an environment and a provider are made once per isolate,** from the variables of then. String variables and secrets, and JSON variables as their JSON text, reach `process.env`; other bindings do not. Import a binding that is an object from `cloudflare:workers`. A connection that holds a socket cannot be shared between requests. See [Bindings a provider needs](recipes/cloudflare-workers.md#bindings-a-provider-needs).
- **`login` keeps one dummy hash per hasher, shared by requests.** On Workers, a hasher whose `hash` waits on I/O of a request that is cancelled can leave it pending, so give a hasher that does no I/O. See [Passwords](recipes/cloudflare-workers.md#passwords).
- **The memberships example is not deployed.** Its image, deploy script and status page are tried on a local Docker: no host, no mail service and no real payment gateway. The script refuses every schema change but an addition, rolls no schema back, and leaves a short gap while it swaps containers. The status page covers one process, as the process sees itself. MySQL is not offered. See [In a container](../examples/memberships/README.md#in-a-container).
- **The load run of the memberships example measures one process,** with its gateway, hub and mailer in memory and its database on the same machine. No number of it has been recorded on an idle machine, and its cost limit was set on a developer's machine. MySQL and more than one process are not run. See [Under load](../examples/memberships/README.md#under-load).

## The agent-built evaluation

- **Briefs 6 to 8, the variant without formulas and the second provider have not been run with a model,** so no rate or cost of them is known. The adapter of OpenRouter was tested with a fake `fetch`, never against the service. The concurrent checks are sent to one process. See [Not yet run](../examples/agent-built/README.md#not-yet-run).

## The ecosystem check

- **Only Bun, only GitHub.** A [listed package](../CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check) is in a GitHub repository and is installed and tested with Bun; a lockfile of another package manager is not read.
- **No network in the test.** A package whose tests need a server or the internet cannot be listed. The install has network, and may run code of the package even with scripts disabled; it happens in a container with no secret. See [listing a package](../CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check).
- **Two versions per run.** The control and the ref's core: the weekly run uses `dev`, a release pull request its head. Peer ranges are not judged: the built packages are forced over them ([peer ranges](../VERSIONING.md#channels)).
- **Only the packages built from this repository are replaced.** A listed package that needs another `@afora/*` package is reported as one that [cannot be tested here](../CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check) and blocks nothing.
- **Flakiness is retried once**, not detected: a test that fails twice by chance reads as a failure ([outcomes](../CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check)).
- **`examples/agent-built` is not listed.** Its `package.json` declares no `@afora/*` package, and its `tsconfig.json` and tests point at the sources of this repository, so a pinned `ref` of it would test the sources of that `ref`, not the next core. It [cannot be listed](../CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check) as it is.
- **The weekly run starts from `main`.** Until the check is there, only a pull request runs it ([releases](../CONTRIBUTING.md#releases)).

## The table of what runs where

[`docs/support.md`](support.md) and `check --target` say what a run said, no more.

- **A runtime and a provider are checked apart.** No pair of them is claimed, such as [DynamoDB](../packages/dynamodb/README.md) on [Lambda](recipes/lambda.md).
- **The runtimes have few cases.** Each row of the runtime table is one test file or one check of the smoke run; most declarations are **not run** there. See [the table](support.md#by-runtime).
- **Hubs have no row.** The [hub](real-time.md) kit takes no `expect`, so what a case asserted cannot be counted.
- **Neither Stripe nor the API Pix has a run.** Stripe in test mode and an API Pix sandbox need credentials: their columns in [payments](support.md#payments) read **not run**, and the runs over servers that imitate them are not recorded.
- **The services have few columns.** Only the implementations of this repository listed in [the table](support.md#by-service) are there; [`check --target`](afora-json.md) reads no service.
- **`check --target` reads `afora.json`.** It does not see TypeScript written by hand, the specs of `extends`, nor an operator that a use case takes from its input. See [`afora.json`](afora-json.md).
- **Lambda is run on recorded events, the browser as a bundle.** Neither is run where it would be deployed. See [Lambda](recipes/lambda.md).
- **A report of a package is its word.** `check` does not run it. See [Writing a package](writing-a-package.md#what-your-adapter-supports).

## Stability

An experimental part may change in any release, outside [the compatibility policy](../VERSIONING.md#what-is-not-the-contract). Pin the version if you depend on one. [API tiers](api-tiers.md) lists the tier of every export.

- **A quiet `check` does not mean a supported version.** It asks no registry and knows only the end dates its `@afora/codegen` was published with, so an installation is usually never told that its line ended later. It warns on a patch published after that, or when the `check` that runs is newer than the project's core allows (`npx`, a global install). See [The warning of `check`](../VERSIONING.md#the-warning-of-check).
- **`check` sees only the experimental parts a spec names.** A TypeScript export of an experimental entry used by hand is not told, nor is an application with no `afora.json`, outgoing webhooks, a repository action such as `aggregate` or `patchMany` that no step runs, or what code of your own does. A package that is not installed (or `--no-discover`) has no catalog, so its entries are not known. See [Experimental parts](afora-json.md#experimental-parts).
- **A level is of a package entry, not of each export.** `@afora/storage` and its `./testing` are stable entries with experimental exports, which their pages say. See [Maturity](../VERSIONING.md#maturity).
- **Experimental in the core:** [feature flags](flags.md), [formulas](formulas.md), [teams](teams.md), [full-text search](repositories.md#full-text-search), [`aggregate`](repositories.md#aggregate), [writes over many rows](repositories.md#writes-over-many-rows), jobs, schedules, deliveries, subscriptions and idempotency ([#670](https://github.com/afora-framework/core/issues/670), [tiers](api-tiers.md)), outgoing webhooks, the newer [accounts features](auth.md) (password reset, verified email, the sessions of a caller, the second factor, API keys, sign-in with an identity provider), [encrypted keys](entities.md#encrypted-keys), the [audit log](audit.md), [export and import](std-use-cases.md#files-export-and-import), [queues with a backend](jobs.md#a-queue-outside-the-database), [messages from another system](queue-messages.md), [presentation](presentation.md), `limits` and `attempts`, views and `include`, and the newer [forms of steps](use-cases.md).
- **Experimental in the packages:** the Stripe and API Pix adapters, neither run against its service ([#671](https://github.com/afora-framework/core/issues/671), [payments](payments.md)), `@afora/sqs` ([jobs](jobs.md#a-queue-outside-the-database)), the local disk storage backend ([storage](storage.md)), `uploadUrl` and `stat` of a storage, [`@afora/payments/plans`](plans-and-seats.md), [`@afora/store`](store.md), the `redisHub`, `sse`, live queries and rooms of [`@afora/ws`](real-time.md), the whole of [`@afora/cache`](cache.md), of [`@afora/notifications`](notifications.md#limits), of [`@afora/ai`](ai.md) and of [`@afora/rag`](rag.md), [`@afora/lambda`](recipes/lambda.md), [`@afora/workers`](recipes/cloudflare-workers.md) and [code mode](building-with-an-agent.md) of the MCP server.
