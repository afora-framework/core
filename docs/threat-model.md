# Threat model

What afora defends an application against, what it leaves to it, and the test behind each claim. It describes afora 27.2.0-beta.8; an earlier version may not have a defence listed here. It is a map, not a certification. [The OWASP API Security Top 10](security.md) is the same subject read by risk, [Guarantees](guarantees.md) says what holds under concurrent calls on each provider, and [Limits](limits.md) what afora does not do. To report a vulnerability, follow the [security policy](../SECURITY.md).

## How to read a row

- **Defended** is one claim, with the declaration that turns it on. It says what its test asserts and no more.
- **Proof** is a test, or "not proven by a test here".
- **Negative control** is the careless variant of a guarantee: the same operation written without the defence, which the check must find broken. "none" means the proof shows the defence refusing, and nothing shows that the test would fail without it.
- A guarantee (a proof in `src/testing/guarantees/`) is run in memory by [`guarantees.test.ts`](../src/testing/guarantees.test.ts), and on SQLite, Postgres 17, MySQL 8.4 and DynamoDB Local by the run behind [Guarantees](guarantees.md), except where [Guarantees](guarantees.md) says a provider does not offer it. MariaDB 11.8 runs them in [`guarantees.test.ts` of `@afora/drizzle`](../packages/drizzle/tests/guarantees.test.ts). Postgres, MySQL, MariaDB and DynamoDB need a server. The other tests cited here run without one.
- A part marked experimental may change in any release: see [API tiers](api-tiers.md).

## Boundaries

- **An output is a boundary.** HTTP, WebSocket, MCP and the queues of other systems are where input is validated and `access` is asked.
- **A call in process is trusted.** It skips `access` and `limits`; so do jobs, subscriptions and dependencies ([limits](limits.md#access-and-accounts)).
- **The provider and its database are trusted.** Who can write to the database can change anything, the audit log included.
- **A client is never trusted.**
- **A package installed is application code.**
- **A spec** is trusted by `@afora/codegen` as the code beside it, and not trusted by `@afora/mcp` when an agent sends it ([security policy](../SECURITY.md), "Trust model of the tools that write code").

## The guarantees of the README

The five rows of [Why afora](../README.md#why-afora), each as narrow as its check.

| What usually breaks | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| A password hash or token ends up in a response | Over HTTP, a `sensitive` key of an entity is masked in the answers to a create, a repeated one and a refused one, and in the answer kept for an idempotent repeat. | [`answers.ts`](../src/testing/guarantees/answers.ts): "The value is stored in the account alone: in no answer to a create, repeated or refused, and in none kept for a repeated call." | [`answers.ts`](../src/testing/guarantees/answers.ts): "answers the value as a text the entity does not mark" | A key not marked sensitive, or a value your code copies under another key or sends by itself. Other exits are in the rows below. | Application |
| Extra fields in a request body are accepted | Over HTTP, a body with a key of the entity that the input does not declare is a 400, and nothing is stored. | [`answers.ts`](../src/testing/guarantees/answers.ts): "With a key of the entity that the input does not declare in every body, each answer is a 400 and no account is stored." | [`answers.ts`](../src/testing/guarantees/answers.ts): "stores what the body has" | The keys inside a value declared as free JSON (`ctx.json`). | Application |
| A business error is returned as a 500 | An error a use case declares, with a status on the output, is answered with that status over HTTP. | [`answers.ts`](../src/testing/guarantees/answers.ts): "Every one of many calls refused at once gets the declared status." | [`answers.ts`](../src/testing/guarantees/answers.ts): "throws an `Error` that no use case declares" | An error no use case declares. | Application |
| A duplicate email is written twice | With a key declared `unique`, of many creates of one value at once, one is stored. | [`storage.ts`](../src/testing/guarantees/storage.ts): "Of many creates of one email at once, one is stored." | [`storage.ts`](../src/testing/guarantees/storage.ts): "looks for the value, then creates" | An encrypted key cannot be unique, and an expired or soft-deleted row keeps its value ([limits](limits.md#queries-and-repositories)). | Application |
| One user reads or changes another user's data | With `owner` on the standard get, update and delete, a caller over HTTP gets a 404 for another's entity and changes nothing. | [`answers.ts`](../src/testing/guarantees/answers.ts): "With every caller reading, writing and deleting every note of the others at once, each note is there with the text of its owner, and nobody else was given it." | [`answers.ts`](../src/testing/guarantees/answers.ts): "checks who calls, and not whose note it is" | An operation that declares no `access` or `owner`; calls in process, jobs, subscriptions and dependencies, which skip `access`; `mcpTools`, which has no `auth.check` or `auth.team`. | Application |

## By surface

### HTTP outputs

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| H1 | On an output, an operation with an `access` that is not `public` refuses a call with no caller (401) before the input is read, and a missing scope (403). | [`access.test.ts`](../src/core/output/access.test.ts): "no caller is a 401, before the input is looked at"<br>[`access.test.ts`](../src/core/output/access.test.ts): "a missing scope is a 403 naming it" | none | An operation that declares no `access` is open. | Application |
| H2 | With `access.owner`, the input key must name the caller. | [`access.test.ts`](../src/core/output/access.test.ts): "the owner must be the caller" | none | Which stored row the input points at: that is `owner` of the standard use cases, or your code. | Application |
| H3 | With `access: { required: true }` on an output, an operation that declares no `access` stops the build of the output. | [`access-required.test.ts`](../src/core/output/access-required.test.ts): "throws naming every undeclared operation, and says public means anyone" | none | It is off by default. | Application |
| H4 | A key a blueprint does not declare is rejected at any depth. | [`record.test.ts`](../src/core/record/record.test.ts): "a key the blueprint does not declare is rejected, at any depth" | none | Free JSON values. | Application |
| H5 | `problemOf` hides the message of an unexpected error in a 500 unless `debug` is set. | [`output.test.ts`](../src/core/output/output.test.ts): "a 500 hides its message unless debug is set" | none | `debug` left on. | Operator |
| H6 | The standard `list` refuses a `limit` above `maxLimit`, 100 by default. | [`security.test.ts`](../src/std/use-cases/security.test.ts): "SEC-10: a limit above maxLimit (100 by default) is invalid input" | none | A limit or a list in a use case of your own. | Application |
| H7 | A multipart body with more parts than `maxParts` is a 413. | [`http.test.ts`](../src/core/output/http.test.ts): "walks the parts once, and caps them with maxParts (413)" | none | How many requests arrive. | Platform |
| H8 | On `@afora/express`, a body over `bodyLimit` is a 413 problem. | [`hooks.test.ts`](../packages/express/tests/hooks.test.ts): "a body over bodyLimit is a 413 problem, with or without an app of its own (#329)" | none | The body limit of another server, request timeouts and connection counts. | Platform |
| H9 | With `limits` declared on a use case ([experimental](api-tiers.md)), calls made at once through an output cannot pass `max`. | [`limits.test.ts`](../src/core/output/limits.test.ts): "calls at once cannot pass max (#276)" | none | An operation with no `limits`, calls in process, and a limit on the whole API. The default counter is of one process. | Application, platform |
| H10 | On an `idempotent` operation ([experimental](api-tiers.md)), one key sent many times at once places one change, on the providers of [Guarantees](guarantees.md) (DynamoDB: known limit). | [`calls.ts`](../src/testing/guarantees/calls.ts): "One key sent many times at once, to two processes, places one order." | [`calls.ts`](../src/testing/guarantees/calls.ts): "is not `idempotent`" | A call with no key, and effects outside the database. | Application |
| H11 | A `Url.with({ hosts: "public" })` refuses `localhost` and private, loopback and link-local IPv4 addresses as written. | [`public-host.test.ts`](../src/std/properties/public-host.test.ts): "rejects localhost in any way of writing it (#275)"<br>[`public-host.test.ts`](../src/std/properties/public-host.test.ts): "rejects IPv4 loopback, private and link-local in decimal, hex, octal and short forms (#275)" | none | The address a name resolves to, redirects, and a URL field without the option. | Application, platform |

### WebSocket and server-sent events

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| W1 | Over `@afora/ws`, an operation with an `access` is closed to a message with no caller. | [`access.test.ts`](../packages/ws/tests/access.test.ts): "without a caller, an operation with an access is closed" | none | An operation that declares no `access`. | Application |
| W2 | A server-sent stream ([experimental](api-tiers.md)) of a topic the caller has no access to is a 403, with no stream. | [`sse-cases.ts`](../packages/ws/tests/sse-cases.ts): "a caller without access to a topic gets a 403 and no stream (#674)" | none | A topic declared open to anyone. | Application |
| W3 | A server-sent stream ([experimental](api-tiers.md)) ends when its token expires, when the session of its caller ends or when a topic is no longer theirs. | [`sse-cases.ts`](../packages/ws/tests/sse-cases.ts): "a stream ends when its token expires (#674)"<br>[`sse-cases.ts`](../packages/ws/tests/sse-cases.ts): "a stream ends when the session of its caller does, or a topic is no longer theirs (#674)" | none | The time between the change and the next check. Limits of streams are counted in each process. | Application, operator |

### MCP server and agent writes

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| M1 | A tool of `mcpTools` with an `access` is closed to a call with no caller. | [`access.test.ts`](../packages/mcp/tests/access.test.ts): "without a caller, a tool with an access is closed; the others run" | none | `mcpTools` has no `auth.check`, `auth.team` or idempotency key, and the host or your `authenticator` says who calls. | Application |
| M2 | The `@afora/mcp` server rejects a spec whose import leaves the project. | [`project.test.ts`](../packages/mcp/tests/project.test.ts): "an import that leaves the project is rejected, wherever it is" | none | What the code of the project does when it is imported, its dependencies, and an agent that has other tools to write files ([security policy](../SECURITY.md), "Trust model of the tools that write code"). | Operator |
| M3 | It does not read an `extends` that leaves the project through a package path or a symlink. | [`project.test.ts`](../packages/mcp/tests/project.test.ts): "an extends through a package path or a symlink that leaves the project is not read" | none | The same as M2. | Operator |
| M4 | `afora_generate` does not overwrite a file that is not generated, and then writes nothing else. | [`mcp.test.ts`](../packages/mcp/tests/mcp.test.ts): "a file that is not generated is never overwritten, and nothing else is written" | none | A change to the spec itself that the agent is allowed to write: review the diff. | Application |

### Webhooks

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| K1 | Incoming: `verifyWebhook` with the Stripe scheme refuses a changed body and a signature 301 seconds old. | [`webhook.test.ts`](../src/core/output/webhook.test.ts): "verifyWebhook checks a Stripe-style signature with Web Crypto (#329)" | none | The same request sent again while it is fresh: make the handler safe to repeat. The secret is read from the bindings or the environment. | Application, operator |
| K2 | On `@afora/hono`, a webhook route that reads an input key from the path, the query, a header or a cookie stops the build. | [`security.test.ts`](../packages/hono/tests/security.test.ts): "SEC-37: a webhook route with a path parameter throws at build"<br>[`security.test.ts`](../packages/hono/tests/security.test.ts): "SEC-37: a webhook route with cookie keys throws at build" | none | What the signed body says is still input to check. | Application |
| K3 | Outgoing ([experimental](api-tiers.md)): an endpoint that is not public or not `https:` is refused, unless `allowPrivate`. | [`webhooks.test.ts`](../src/std/webhooks/webhooks.test.ts): "an address that is not public or not https:, when declared and when called (#335)" | none | The address a name resolves to when the request is sent. | Operator, platform |
| K4 | Outgoing: a redirect is a failure and is not followed. | [`webhooks.test.ts`](../src/std/webhooks/webhooks.test.ts): "a redirect is a failure and is not followed (#335)" | none | Where the endpoint itself sends the data on. | Operator |
| K5 | Outgoing: a delivery that fails leaves no secret, sensitive value or endpoint URL in the body sent, the log, the spans or `lastError`. | [`webhooks.test.ts`](../src/std/webhooks/webhooks.test.ts): "no secret, sensitive value or URL reaches a body, the log or lastError (#335)" | none | The signing secret of a stored endpoint is not encrypted: protect the table and its backups. | Operator |
| K6 | Outgoing, with the outbox: each endpoint accepts each event at least once, with one id on every attempt (not offered on DynamoDB). | [`webhooks.ts`](../src/testing/guarantees/webhooks.ts): "With orders placed and sent by several processes at once, an endpoint that refuses its first request of each event accepts it later with the same id, and the other one gets each once." | [`webhooks.ts`](../src/testing/guarantees/webhooks.ts): "publishes after the commit, without the outbox" | Exactly once: the receiver drops a repeated id. | Application |

### Jobs, queues, subscriptions and schedules

Jobs, queues, subscriptions and schedules are experimental ([API tiers](api-tiers.md)).

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| J1 | A stored delivery ([experimental](api-tiers.md)) runs at least once, and one worker at a time has it while its lease lasts. | [`calls.ts`](../src/testing/guarantees/calls.ts): "Workers at once, none of which stops, run each delivery once." | [`calls.ts`](../src/testing/guarantees/calls.ts): "reads what is pending and runs it, without claiming it" | Exactly once, and a job that passes its lease. | Application |
| J2 | A job enqueued with a `key` is stored once while it is kept. | [`calls.ts`](../src/testing/guarantees/calls.ts): "One key enqueued many times at once is one job, run once." | [`calls.ts`](../src/testing/guarantees/calls.ts): "enqueues without a key" | A job with no key. | Application |
| J3 | Many processes over one store store and run one job for a tick of a schedule. | [`calls.ts`](../src/testing/guarantees/calls.ts): "Processes that look at the clock at once store and run one job." | [`calls.ts`](../src/testing/guarantees/calls.ts): "has each process enqueue the job when it is time" | Who may start a process with the database credentials. | Operator |
| J4 | A job whose input has a sensitive key, at any depth, is refused when it is declared. | [`jobs.test.ts`](../src/core/application/jobs.test.ts): "refuses a sensitive input at any depth (#486)" | none | Sensitive data under a key that is not marked. | Application |
| J5 | The sensitive values of an event are not stored with the delivery of a subscription. | [`subscriptions.test.ts`](../src/core/application/subscriptions.test.ts): "no sensitive value is stored with the event (#202)" | none | Data under keys that are not marked, and who reads the delivery table. | Application, operator |
| J6 | A queue of messages of another system that runs an operation with an `access` that is not `public` needs a `principal`, or the application does not build. | [`messages.test.ts`](../src/core/application/messages.test.ts): "an operation with an access and no principal is refused by applicationOf (#489)" | none | Who may write to the queue. Jobs, schedules and subscriptions check no `access`. | Operator, platform |

### Stored rows and tenants

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| S1 | With a tenant `scope` on a repository, no read of one tenant finds a row of the other. | [`storage.ts`](../src/testing/guarantees/storage.ts): "While both tenants write, no read of one, by id, by unique key, by list, page, cursor or count, finds a row of the other." | [`storage.ts`](../src/testing/guarantees/storage.ts): "takes the tenant from what the caller sent" | A repository with no `scope`, SQL of your own, and how the tenant of a call is chosen: take it from the caller's claims. | Application |
| S2 | With a tenant `scope`, writes of both tenants to every row of the other change only their own. | [`storage.ts`](../src/testing/guarantees/storage.ts): "With both tenants writing to every row of the other at once, each row has only the changes of its own, and one unique value is in both." | [`storage.ts`](../src/testing/guarantees/storage.ts): "takes the tenant from what the caller sent" | The same as S1. | Application |
| S3 | An update of a `versioned` entity never overwrites a change it did not read. | [`storage.ts`](../src/testing/guarantees/storage.ts): "With every caller reading the same version and trying again when refused, the change of each one is stored, and an update that comes after a `patch` it did not read is refused." | [`storage.ts`](../src/testing/guarantees/storage.ts): "stores the entity it read, without a version" | An entity that is not versioned. | Application |
| S4 | An `encrypted` key ([experimental](api-tiers.md)) is stored encrypted and read back by the repository. | [`encrypted.test.ts`](../src/core/repository/encrypted.test.ts): "every write stores them encrypted, and every read gives them back (#197)" | none | An encrypted value is not bound to its row, and keys not listed are stored in clear ([limits](limits.md#queries-and-repositories)). The encryption keys, and backups. | Operator |
| S5 | A missing value in `where` matches no entity, in `findMany`, `exists`, `count`, `findPage` and `findCursor`, in memory. | [`security.test.ts`](../src/core/repository/security.test.ts): "SEC-46: findMany, exists, count, findPage and findCursor match no entity for undefined or null" | none | A condition your code leaves out altogether. | Application |
| S6 | The error and the log of a failed write have none of the values of its parameters. | [`logger.test.ts`](../src/core/logger/logger.test.ts): "SEC-57: a provider error holding a query and its parameters is logged without them" | none | Logs of the database server, of the driver or of your own code. | Operator |
| S7 | Values of a query are passed to the database apart from the statement. | not proven by a test here | none | SQL of your own. The database, its users and its network are trusted. | Application, operator |

### Credentials and sessions

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| C1 | A `Password` is hashed with argon2id by `hash()` of the default hasher. | [`std.test.ts`](../src/std/std.test.ts): "hash() hashes a strong plain password with argon2id" | none | A hasher you configure. | Application |
| C2 | The check of a token refuses `alg: none` and an algorithm that is not allowed, an expired token, and another issuer, audience or use. | [`jws.test.ts`](../src/core/auth/jws.test.ts): "refuses alg none, and an algorithm that is not allowed (#340)"<br>[`jwt.test.ts`](../src/core/auth/jwt.test.ts): "refuses an expired token, and another issuer, audience or use" | none | The secret or private key, its rotation, and TLS. An access token lives until it expires. | Operator |
| C3 | With `auth.check` on a sink ([experimental](api-tiers.md)), a token whose version changed after it was issued is refused on the next request. | [`auth-check.test.ts`](../src/std/use-cases/auth-check.test.ts): "a token whose version changed after issue is refused with 401 on the next request (#193)" | none | Sinks without the option, `mcpTools` among them. | Application |
| C4 | The standard `login` verifies a password for an unknown email too, against a dummy hash. | [`security.test.ts`](../src/std/use-cases/security.test.ts): "SEC-11: an unknown email still verifies a password, against a dummy hash made once" | none | Timing is not measured. Other places your own code compares a secret. | Application |
| C5 | With `attempts` declared on the sign-in, more than `max` attempts at once do not pass. | [`attempts.test.ts`](../src/std/use-cases/attempts.test.ts): "does not let more than max pass at once (#272)" | none | A sign-in without it. Attempts are counted in each process unless they share a counter. | Application, operator |
| C6 | With `sessions`, a refresh token is accepted at most once, and using it again ends the session. | [`accounts.ts`](../src/testing/guarantees/accounts.ts): "One refresh token used many times at once is accepted at most once, and its session is gone." | [`accounts.ts`](../src/testing/guarantees/accounts.ts): "gives refresh tokens that no session holds" | Refresh without `sessions`. | Application |
| C7 | A sign-in link sent by email ([experimental](api-tiers.md)) is used once. | [`accounts.ts`](../src/testing/guarantees/accounts.ts): "One link used many times at once opens one session." | [`accounts.ts`](../src/testing/guarantees/accounts.ts): "reads that the link is unused, opens the session, marks it" | Who reads the mailbox. | Application |
| C8 | A link to reset a password ([experimental](api-tiers.md)) sets one password, once. | [`credentials.ts`](../src/testing/guarantees/credentials.ts): "Of many uses of one link at once, each with a password of its own, one is accepted, and its password alone opens the account." | [`credentials.ts`](../src/testing/guarantees/credentials.ts): "reads that the link is unused, sets the password, marks it" | Who reads the mailbox. | Application |
| C9 | A link that proves a new email ([experimental](api-tiers.md)) moves the account once. | [`credentials.ts`](../src/testing/guarantees/credentials.ts): "Of many uses of one link at once, one is accepted, and the account has the new email, verified." | [`credentials.ts`](../src/testing/guarantees/credentials.ts): "reads that the link is unused, moves the account, marks it" | Who reads the mailbox. | Application |
| C10 | Once a new password is set, the sessions that were there do not refresh again ([experimental](api-tiers.md)). | [`credentials.ts`](../src/testing/guarantees/credentials.ts): "With each session refreshing and as many logins with the old password arriving while a change or a reset sets a new one, no session that was there is stored and no token of any of them refreshes afterwards." | [`credentials.ts`](../src/testing/guarantees/credentials.ts): "changes the password alone" | Access tokens already issued, until they expire. | Application |
| C11 | A challenge of a second factor ([experimental](api-tiers.md)) opens one session. | [`factors.ts`](../src/testing/guarantees/factors.ts): "Of many calls at once with one challenge, each with a code of its own, one opens a session, and the challenge opens no other afterwards." | [`factors.ts`](../src/testing/guarantees/factors.ts): "reads that the challenge is unused, opens the session" | The stored secret is encrypted only when `encrypted` lists it. There are no passkeys. | Application |
| C12 | An API key ([experimental](api-tiers.md)) is answered once, and its stored digest is masked. | [`api-key.test.ts`](../src/std/use-cases/api-key.test.ts): "answers the key once, beside its entity, whose digest is masked (#642)" | none | Where the client keeps the key. | Application |
| C13 | A sign-in with an identity provider ([experimental](api-tiers.md)) exchanges nothing for a callback without its cookie or with another state. | [`oauth.test.ts`](../src/std/use-cases/oauth.test.ts): "a callback without the cookie, or with another state, exchanges nothing (#340)" | none | What the identity provider itself asserts, and its client secret. | Operator |

### Files and storage

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| F1 | A storage key with `..`, an absolute path, a backslash or NUL is refused. | [`key.test.ts`](../packages/storage/tests/key.test.ts): "a key with `..`, an absolute path, a backslash or NUL is not a key (#331)" | none | Who may read or write a given key. | Application |
| F2 | The local disk backend ([experimental](api-tiers.md)) refuses a symbolic link inside its directory that points outside. | [`local.test.ts`](../packages/storage/tests/local.test.ts): "a symbolic link inside the directory that points outside is refused, for every method (#331)" | none | Who else writes to the disk. | Operator |
| F3 | An upload over HTTP to a file field that declares PNG, whose bytes are not PNG, is a 400 before the storage sees it. | [`upload.test.ts`](../packages/storage/tests/upload.test.ts): "a file that only claims to be a PNG is refused before the storage sees it (#331)" | none | Malware and content scanning. An upload straight to the storage is not checked ([limits](limits.md#running-it)). | Application, platform |
| F4 | An export ([experimental](api-tiers.md)) that runs as a job holds no row of another tenant, and only who asked reads its link. | [`transfer.test.ts`](../src/std/use-cases/transfer.test.ts): "past inlineRows a job stores the file, and only who asked reads its link (#665)" | none | Whoever is given the link, and expired files that stay until a lifecycle rule removes them. | Application, operator |

### Code generation and packages

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| G1 | `projectBoundaryIssues` refuses absolute paths and URLs in a spec, and a module, `extends` or `output.dir` that leaves the project through a link. | [`boundary.test.ts`](../packages/codegen/tests/boundary.test.ts): "refuses absolute paths and URLs, at any depth"<br>[`boundary.test.ts`](../packages/codegen/tests/boundary.test.ts): "a module, an extends or output.dir through a link that leaves the project is refused" | none | The command line trusts the spec as it trusts the code beside it: a tool that takes a spec from elsewhere calls it first. | Application |
| G2 | Generation does not overwrite a file without the banner, and then writes nothing. | [`write.test.ts`](../packages/codegen/tests/write.test.ts): "never overwrites a file without the banner, and then writes nothing" | none | A generated file you edited and kept the banner on. | Application |
| G3 | A package installed is application code, and runs with all the access of the application. | not proven by a test here | none | What a dependency does, including a package of formulas or services. | Application |

### Model-facing parts

| Row | Defended | Proof | Negative control | Not defended | Who must |
| --- | --- | --- | --- | --- | --- |
| A1 | With `@afora/ai` ([experimental](api-tiers.md)), the sensitive values of an entity do not reach the model in the results of its tools. | [`tools.test.ts`](../packages/ai/tests/tools.test.ts): "no sensitive value reaches the model (#370)" | none | What you put in a prompt yourself, what the provider of the model keeps, and prompt injection. What the model writes is input to check. | Application |
| A2 | With limits per caller declared, who is counted comes from the scope of the call, and no argument of it changes that. | [`budget.test.ts`](../packages/ai/tests/budget.test.ts): "the key is of who the scope says, and no argument of a call changes it (#370)" | none | A model with no limits, and a count shared by instances without a `budget`. Cost is the operator's. | Application, operator |
| A3 | A retriever of `@afora/rag` ([experimental](api-tiers.md)) over a scoped entity gives a tenant only its own rows. | [`retrieve.test.ts`](../packages/rag/tests/retrieve.test.ts): "gives a tenant only its own rows (#403)" | none | `owner: false` or a public access gives every row. Text in a retrieved chunk can carry instructions to a model. | Application |
| A4 | The chunks of a project give a sensitive key its name, its type and that it is sensitive, and no value of it. | [`secrets.test.ts`](../packages/rag/tests/secrets.test.ts): "gives a sensitive key only its name, its type and `sensitive` (#396)" | none | Names and descriptions, which are indexed: put no secret in them. | Application |

### Not reviewed here

This page says nothing, for or against, about: notifications; the chat (threads and messages) of `@afora/ai`; feature flags; the audit log; full-text search; content, sitemaps and feeds; payments, plans and the store; rooms, presence and live queries; SQS and Redis messages; the cache. Read their pages and [Limits](limits.md), and review them as you would your own code.

## By asset

| Asset | Rows | Not proven here |
| --- | --- | --- |
| Credentials and tokens | C1 to C13, K1, K5 | Comparison in constant time, and how your own code holds a secret. |
| Sensitive keys | The first row of the README table, J4, J5, A1, A4 | Exits that no row names. |
| Rows of another tenant or owner | The last row of the README table, H2, S1, S2, F4, A3 | A repository with no `scope` and no `owner`. |
| Money and counters | H10, S3, [Guarantees](guarantees.md) (counters and limits) | Payments, plans and the store are not reviewed. |
| Files | F1 to F4 | Images and uploads straight to the storage. |
| The spec and the generated code | M2 to M4, G1, G2 | What the code of the project does. |
| Writes of an agent through MCP | M1 to M4 | What the agent may do with other tools. |

## By threat

| Threat | What to read |
| --- | --- |
| [OWASP API Security Top 10](security.md) | [The risk by risk table](security.md); here H1 to H11, S1 and S2, C1 to C13. |
| Injection through queries | S5, S6, S7 (the parameters of a query are not proven here). |
| Injection through file names | F1, F2, G1. |
| Requests forged from URLs the server fetches (SSRF) | H11, K3, K4. None checks the address a name resolves to. |
| Timing on secrets | C4. A comparison in constant time of signatures and digests is not proven by a test here. |
| Replay | K1, K6, H10, C6 to C11. |
| Exhaustion | H6 to H9, A2. A rate limit not declared does not exist. |

## Left to the application, the operator and the platform

- **Access.** Declare `access` on each operation, and set `access: { required: true }` on each output. An operation with none is open ([proof](../src/core/output/access.test.ts): "an operation without access, or a public one, runs for anyone").
- **Reads of owned rows.** The formula `ownable` guards changes, not reads: give `get` and `list` an access of their own when reads are private ([limits](limits.md#formulas)).
- **Rate limits.** Declare `limits` and `attempts` where they are wanted, give them a counter the instances share, and put a limit on the whole API in your server or gateway.
- **Keys and secrets.** Signing keys, webhook secrets, encryption keys and provider credentials come from the environment: store them, rotate them and keep them out of logs. The signing secret of a stored webhook endpoint is not encrypted.
- **Network.** TLS, CORS, security headers, body and time limits of the server, outbound rules for the addresses the server may reach, and keeping the database, the queues and Redis private.
- **Dependencies.** Lock, review and update what you install; a package runs as your application.
- **The host.** Its users, its disk, its backups, its logs, `debug` off in production, and the permissions of the process that runs the MCP server.
