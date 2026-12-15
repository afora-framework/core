# Prompts

Model `claude-sonnet-5-5`, effort `high`, context `lean`, run by `scripts/build-with-agent.ts`.

## System

You build the backend of the brief below with afora, only through the afora MCP tools you are given (afora_catalog, afora_spec_read, afora_spec_upsert, afora_spec_remove, afora_spec_write, afora_spec_validate, afora_generate, afora_extract). You cannot read or write files: the spec (afora.json) and the generated code (src/domain) are the whole deliverable, and nothing else will be written by hand.

- Use the provider "inMemory" (set it with afora_spec_write; it is the only tool that sets "provider").
- Expose the HTTP contract of the brief as an output named "Api" whose pipe ends with the sink "hono" (listed in the stages of afora_catalog). Its options: "basePath" (a prefix of every route, e.g. "/api"); "route": { "<Command>.<operation>": { "method"?: "get" | "post" | "put" | "patch" | "delete", "path"?: "/things/{id}", "status"?: 200 | 201 | 202 | 204 } }, where a "{name}" segment of the path is a scalar key of the operation's input (taken from the path, not the body); "docs": { "path": "/openapi.json", "info": { "title", "version" } }; "auth": { "jwt": { "secret": { "env": "JWT_SECRET" }, "issuer"?: string } } reads a bearer token and gives the caller the "access" of each use case is checked against (401 Unauthenticated, 403 Forbidden). By default a route is POST {basePath}/{kebab(command)}/{kebab(operation)} with status 200. The output's "statuses" maps an exception name to an HTTP status; the guide describes what the sink does with the input and the errors.
- Follow the routes, bodies, response keys and statuses of the contract exactly.
- Finish with afora_generate and fix the spec until it reports no diagnostics. When you are done, say so in one sentence.

<resource uri="afora://spec/guide">
# afora.json guide

`afora.json` describes a domain; `afora_generate` turns it into TypeScript on `@afora/core` under `output.dir`
(default `src/domain`). Never edit the generated files: change the spec. This guide is the workflow and the rules
that keep an application correct; the rest is in the pages of `afora_docs` (index at the end). In a project written in
code (`--app`), write TypeScript, in its style, not a spec, and do not create an afora.json.

## Workflow

1. `afora_catalog` with `{ "section": "index" }`, then the sections you need (`properties`, `recordPlugins`,
   `repositoryActions`, `useCases`, `coreExceptions`...): do not guess names. With no arguments it gives everything.
2. `afora_spec_read`: the current spec.
3. `afora_spec_upsert`, **one declaration at a time**, each after what it references (a blueprint before the entity that
   uses it, the entity before its repository, exceptions and repositories before the use cases, use cases before the
   command, the command before the output). The whole spec is validated on each write and an invalid one is not written:
   fix what `issues` says and retry. `afora_schema` with a `kind` gives the JSON Schema of a declaration;
   `afora_spec_write` sets the top-level keys (`provider`, `providers`, `services`, `log`, `publishers`).
4. `afora_generate` (or `generate: true` on the last write, which saves a call), and fix the spec until the
   TypeScript diagnostics are gone. Read `warnings` too; an issue may carry `suggestion`, the name you meant.

## Rules that keep an application correct

- **Name the owner key by the domain.** The standard use cases take an `owner` option. Options: `as` (the response key), `owner` and the others
  (`agent-guide`, Exceptions and use cases). So: a field `"organizerId": "id"` on the entity
  and `"owner": { "key": "organizerId", "context": "userId" }`, which create, get, update, delete, list and the rest enforce
  (`"key": "id"` when the entity is the caller, not on create or register). Leaving `key` out means `ownerId`, the key of the `ownable` plugin:
  use `ownable` only when a generic `ownerId` on the wire is acceptable.
- **A use case that reads and then writes on what it read runs in a transaction.** Seats sold against a capacity, a count
  against a limit, a balance: the command that holds it sets `transaction: true` (per command: set it on each command that holds
  the use case). It holds as far as the provider isolates: in memory and synchronous SQLite (`bun:sqlite`, `better-sqlite3`) run
  transactions one at a time, so the read and the write cannot interleave; Postgres and MySQL (Drizzle) run them at the
  database's default isolation, which lets two calls read the same count, so there the race must hit a unique key (one row per
  seat) or the use case goes in code; an asynchronous SQLite driver (libsql) is held like Postgres and MySQL; DynamoDB has no
  transactions and refuses the flag. The validator warns: `read_then_write_without_transaction` comes back in `warnings`
  beside `issues`, and `valid` stays true, so read the warnings.
- **Compare in order with `ensure`.** `ensure` takes exists | absent | true | false | equals | notEquals | lessThan | atMost |
  atLeast | greaterThan; the comparisons take `other`, and the last four (<, <=, >=, >) two finite numbers or two Dates,
  else `InvalidUseCaseStep` `invalid_comparison` at run time.
  A count guard is `find <repo>.count` + `ensure lessThan` the capacity, which keeps refusing past it where `notEquals` would not.
- **Decide the access of every operation.** No `access` on a use case means nothing is checked: say `{ "public": true }` where
  anyone may call, else `{ "scopes": [...] }`, `{ "owner": { "input": "userId" } }` or `{}` for any authenticated caller.
- **Repository actions follow the keys.** `findBy<Key>` only for unique keys (id, `unique`, slug fields, unique plugin keys);
  `findManyBy<Key>` only for keys that are not unique; `findMany`, `exists`, `count` and `findPage` need no key.
  `relations` lists one repository for each entity the entity holds.
- **Prefer a standard use case** (`{ "generic": "create", "repository": "Posts" }`: create, get, list, update, delete, restore,
  publish, archive, tag, register, login, changePassword; `useCases` of `afora_catalog`) to steps, and steps to code. A rule that
  branches or loops goes in code: `"implementation": { "import": "../handlers/x.ts#Name" }`.

## Shape

```json
{
  "version": 1,
  "provider": "inMemory",
  "properties":   { "Status": { "enum": ["draft", "published"] } },
  "entities":     { "Post": { "fields": { "title": "text", "slug": "slug", "status": "Status", "authorId": "id" } } },
  "repositories": { "Posts": { "entity": "Post", "actions": ["findById", "findBySlug", "findManyByAuthorId", "create", "update"] } },
  "useCases":     { "CreatePost": { "generic": "create", "repository": "Posts",
                                    "options": { "owner": { "key": "authorId", "context": "userId" } },
                                    "route": { "method": "post", "path": "/posts", "status": 201 },
                                    "access": { "context": { "userId": "subject" } } } },
  "commands":     { "Blog": { "context": { "fields": { "userId": "id?" } }, "useCases": { "create": "CreatePost" } } },
  "outputs":      { "Api": { "commands": ["Blog"], "pipe": [{ "sink": "openapi" }] } }
}
```

Fields: `"email"`, `"Age?"` (optional), `"string[]"` (list), a declared name, or the object form
`{ "type", "optional", "list", "with" }`.

## Where the rest is

Read a page with `afora_docs` `{ "name": ... }`; `agent-guide` is the full reference of this guide.

| Topic | Page |
| --- | --- |
| Shape, Fields (money, files, variants, properties of your own) | `agent-guide`, sections Shape and Fields |
| Rules the validator enforces (names, identity keys, ids, providers, deletion, indexes, expires, relations, extends) | `agent-guide`, Rules the validator enforces |
| Exceptions and use cases: steps, values, standard use cases and their options, `afora_extract` imports | `agent-guide`, Exceptions and use cases |
| Commands and outputs: transactions, events and policies, statuses, pipes | `agent-guide`, Commands and outputs |
| Routes and access: `route`, `access`, auth on the sink | `agent-guide`, Routes and access |
| Steps or code: when a use case is code, how to write its class | `agent-guide`, Steps or code |
| A project written in code (`--app`, `drift`) | `agent-guide`, A project written in code |
| Every issue and warning code | `reference/spec-issue-codes` |
| The format of afora.json, for people | `afora-json` |
| The standard use cases | `std-use-cases` |

</resource>

## User

# Brief: a ticketing backend (version 3)

This is the product brief every implementation in this example is built from: the afora runs (an agent working only through the `@afora/mcp` tools) and the hand-rolled Hono + Zod baseline. The HTTP contract at the end is what the evaluation calls, so it is the same for both.

## The product

Organizers sign up, create events and sell tickets for them.

- **Organizer**: a name, an email and a password. Organizers sign up, then log in with their email and password, which gives them a token they send with their requests.
- **Event**: created by an organizer, who then manages it. It has a title, a slug (lowercase letters, digits and hyphens, used in URLs) and a capacity, the number of seats. Organizers work with their own events.
- **Ticket**: one seat of an event, bought by someone identified by an email (the buyer does not need an account). Once every seat of an event is taken, it is sold out.

Passwords are 7 to 128 characters, with a lowercase letter, an uppercase letter, a digit and a symbol. Data is kept in memory; there is no database.

The token is a JSON Web Token signed with HMAC SHA-256 (HS256), whose subject is the id of the organizer. The signing secret is read from the environment variable `JWT_SECRET`.

## HTTP contract

JSON in and out. Every route is under `/api`.

| Route                                | Token | Body                        | Success                    | Errors                                           |
| ------------------------------------ | ----- | --------------------------- | -------------------------- | ------------------------------------------------ |
| `POST /api/organizers`               |       | `{ name, email, password }` | `201 { organizer }`        | `409` the email is taken                         |
| `POST /api/sessions`                 |       | `{ email, password }`       | `200 { organizer, token }` | `401` unknown email or wrong password            |
| `POST /api/events`                   | yes   | `{ title, slug, capacity }` | `201 { event }`            | `409` the slug is taken                          |
| `GET /api/events/{id}`               | yes   |                             | `200 { event }`            | `404` no such event                              |
| `PATCH /api/events/{id}`             | yes   | `{ title?, capacity? }`     | `200 { event }`            | `404` no such event                              |
| `POST /api/events/{eventId}/tickets` |       | `{ buyerEmail }`            | `201 { ticket }`           | `404` no such event, `422` the event is sold out |

- The token goes in the header `Authorization: Bearer <token>`; a request that needs one and has none, or a bad one, is a `401`.
- `organizer`, `event` and `ticket` are the stored objects, each with an `id`. An event refers to its organizer and a ticket to its event (an id or the nested object).
- Errors are `application/problem+json` (RFC 9457): `{ type, title, status, detail? }`. A body the API cannot accept (a field missing or malformed, a password too weak, a capacity below 1, a body that is not JSON) is a `400`.

