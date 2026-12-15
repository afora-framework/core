# Prompts

Model `claude-sonnet-5-5`, effort `high`, context `code`, run by `scripts/build-with-agent.ts`.

## System

You build the backend of the brief below with afora, only through the one tool you are given, execute_code: the code you send runs in a sandbox and calls the afora MCP tools as async functions of the same names, declared in its description (afora_catalog, afora_spec_read, afora_spec_upsert, afora_spec_remove, afora_spec_write, afora_spec_validate, afora_generate, afora_extract). You cannot read or write files: the spec (afora.json) and the generated code (src/domain) are the whole deliverable, and nothing else will be written by hand.

- Use the provider "inMemory" (set it with afora_spec_write; it is the only tool that sets "provider").
- Expose the HTTP contract of the brief as an output named "Api" whose pipe ends with the sink "hono" (listed in the stages of afora_catalog). Its options: "basePath" (a prefix of every route, e.g. "/api"); "route": { "<Command>.<operation>": { "method"?: "get" | "post" | "put" | "patch" | "delete", "path"?: "/things/{id}", "status"?: 200 | 201 | 202 | 204 } }, where a "{name}" segment of the path is a scalar key of the operation's input (taken from the path, not the body); "docs": { "path": "/openapi.json", "info": { "title", "version" } }; "auth": { "jwt": { "secret": { "env": "JWT_SECRET" }, "issuer"?: string } } reads a bearer token and gives the caller the "access" of each use case is checked against (401 Unauthenticated, 403 Forbidden). By default a route is POST {basePath}/{kebab(command)}/{kebab(operation)} with status 200. The sink validates the input, rejects undeclared keys, masks sensitive values and answers errors as application/problem+json: 400 for invalid input, 404 RepositoryEntityNotFound and UseCaseEntityNotFound, 409 RepositoryUniqueViolation and UseCaseEntityConflict, 401 UseCaseInvalidCredentials, 422 for the exceptions a use case declares in "errors", 500 otherwise; the output's "statuses" maps an exception name to another status.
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

# Brief: a ticketing backend

This is the product brief every implementation in this example is built from: the afora runs (an agent working only through the `@afora/mcp` tools) and the hand-rolled Hono + Zod baseline. The HTTP contract at the end is what [the evaluation](eval/invariants.ts) calls, so it is the same for both.

This is version 2 of the brief: it adds sessions with a token and events that only their organizer can read or change. Runs made from the first version are evaluated against [version 1](BRIEF.v1.md); each run says which version it was built from in its `run.json`.

## The product

Organizers sign up, create events and sell tickets for them.

- **Organizer**: a name, an email and a password. The email identifies the organizer: two organizers cannot share one. Organizers sign up with a password and log in with their email and password; logging in gives a token the organizer sends with every request that needs to know who is calling. The password is a secret: no response ever contains it, nor anything derived from it (a hash), in any form.
- **Event**: belongs to the organizer who created it, the one signed in when it was created (it cannot be created for someone else). It has a title, a slug (lowercase letters, digits and hyphens, used in URLs; two events cannot share one) and a capacity, a whole number of seats of at least 1. Only its organizer can read it or change its title and capacity: to any other organizer it does not exist (or the request is forbidden), and without a valid token the request is refused as unauthenticated.
- **Ticket**: one seat of an event, bought by someone identified by an email (the buyer does not need an account). An event never sells more tickets than its capacity: once every seat is taken, buying is refused as "sold out".

Passwords are strong: 7 to 128 characters, with a lowercase letter, an uppercase letter, a digit and a symbol. Data is kept in memory; there is no database.

The token is a JSON Web Token signed with HMAC SHA-256 (HS256), whose subject is the id of the organizer. The signing secret is read from the environment variable `JWT_SECRET`; it is never written in the code.

## HTTP contract

JSON in and out. Every route is under `/api`.

| Route                                | Auth   | Body                        | Success                    | Business errors                                                  |
| ------------------------------------ | ------ | --------------------------- | -------------------------- | ---------------------------------------------------------------- |
| `POST /api/organizers`               |        | `{ name, email, password }` | `201 { organizer }`        | `409` the email is taken                                         |
| `POST /api/sessions`                 |        | `{ email, password }`       | `200 { organizer, token }` | `401` unknown email or wrong password                            |
| `POST /api/events`                   | bearer | `{ title, slug, capacity }` | `201 { event }`            | `409` the slug is taken                                          |
| `GET /api/events/{id}`               | owner  |                             | `200 { event }`            | `404` no such event, or an event of another organizer (or `403`) |
| `PATCH /api/events/{id}`             | owner  | `{ title?, capacity? }`     | `200 { event }`            | `404` no such event, or an event of another organizer (or `403`) |
| `POST /api/events/{eventId}/tickets` |        | `{ buyerEmail }`            | `201 { ticket }`           | `404` no such event, `422` the event is sold out                 |

- **Auth**: `bearer` routes need the header `Authorization: Bearer <token>`, with a token from `POST /api/sessions`; `owner` routes also need the token of the event's organizer. A request without a token, or with a token that is malformed, expired or not signed with the secret, is a `401` problem. The organizer of a new event is the one of the token; the body has no organizer key.
- `organizer`, `event` and `ticket` are the stored objects, each with an `id`. An event refers to its organizer and a ticket to its event (an id or the nested object).
- **Errors** are `application/problem+json` (RFC 9457): `{ type, title, status, detail? }`, with the status above. A business error is never a `5xx`.
- **Invalid input** (a missing or malformed field, a weak password, a capacity below 1, a body that is not JSON) is a `400` problem.
- **Unknown fields** in a body are rejected with a `400` problem, never ignored: a client that sends `{ "role": "admin" }` must learn that the field does not exist.
- The password is never in a response, plain or hashed. A response may leave the key out or mask it as `"********"`.


## Tool execute_code

Runs JavaScript that calls the tools of this server as async functions, and returns what it returns, as JSON.
`code` is the body of an async function: call the functions declared below with `await`, combine the results, and `return` one value. A function throws a `ToolError` when its tool answers a problem.
The code has no network, no file system, no imports and no environment. Limits: 120000 ms, 50 tool calls, a result of 65536 bytes.

// The tools of an MCP server, declared by @afora/mcp toTypeScript.

/** What an afora.json can use (properties, record plugins, repository actions, ensure kinds, exceptions, providers, stages, policies, services, standard use cases), read from @afora/core and the project's packages. `section: "index"` lists the sections, `section` gives one and `name` the entries of a name; no arguments give everything. Call it before writing a declaration; do not guess names. */
export declare function afora_catalog(input: {
	/** "index" for the list of sections, or one of them: properties, recordPlugins, repositoryActions, ensureKinds, useCases, coreExceptions, providers, stages... */
	section?: string;
	/** Only the entries of this name (a property, plugin, action, ensure kind, use case, exception...), in `section` or in every section. */
	name?: string;
}): Promise<unknown>;

/** The JSON Schema of afora.json, or with `kind` the JSON Schema of one kind of declaration (what afora_spec_upsert takes as `declaration`), with the `$defs` it uses. Read it when unsure of a declaration's shape. */
export declare function afora_schema(input: {
	/** A kind of declaration. Omit for the whole afora.json. */
	kind?: "property" | "blueprint" | "record" | "entity" | "environment" | "repository" | "exception" | "useCase" | "command" | "output";
}): Promise<unknown>;

/** Reads afora.json (or, with `spec`, a spec it extends) with its validation issues; with no afora.json and an --app, the spec extracted from that code, not written. Use it before editing. */
export declare function afora_spec_read(input: {
	/** The spec to work on: the path, from the project directory, of afora.json (the default) or of a spec it extends, at any depth (e.g. packages/lib/afora.json). A spec it does not extend is refused. */
	spec?: string;
}): Promise<unknown>;

/** The project as a map, read-only: entities, repositories, every operation with its implementation, route, access and id paths, and the routes of each output. Reads the application (--app or `app`) or afora.json; with both, `drift` lists where they differ, and `advice` lists what the core offers that the project does not use. Call it before adding a use case or a route. */
export declare function afora_project(input: {
	/** An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with. */
	app?: string;
	/** Compare the application with afora.json when the project has both, and report the differences in `drift`. Default true. */
	compare?: boolean;
	/** Where to read the project from: "file" is afora.json, "app" the application. By default the application when one is known, else afora.json. */
	source?: "app" | "file";
}): Promise<unknown>;

/** Extracts the spec of an @afora/core Application of the project by importing it in a Bun subprocess (this runs its code); writes nothing. Review it, then save it with afora_spec_write. */
export declare function afora_extract(input: {
	/** An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with. */
	app?: string;
	/** output.dir for the spec; src/domain by default. */
	outputDir?: string;
	/** Where what cannot be described is imported from, by key: a property name -> a module, or a key such as "useCases.<Name>" -> "./file.ts#export" (relative to output.dir). The keys: afora_docs packages/mcp. */
	imports?: unknown /* not expressed: patternProperties */;
}): Promise<unknown>;

/** Validates a spec without writing: `spec` as an object (a draft), as a string (the path of a spec file), or omitted (afora.json on disk). Returns { valid, issues, warnings }, each { path, code, message, suggestion? }; warnings never make it invalid. Every code: afora_docs reference/spec-issue-codes. */
export declare function afora_spec_validate(input: {
	/** A draft spec (an object), or the path of a spec file of the project (a string). Omit to validate afora.json on disk. */
	spec?: {
		[key: string]: unknown;
	} | string;
}): Promise<unknown>;

/** Adds or replaces ONE declaration in afora.json (creating the file if needed), validates the whole spec and writes only if it is valid; otherwise it returns the issues and writes nothing. Declare what a declaration references first. The shape of `declaration` for a `kind`: afora_schema. */
export declare function afora_spec_upsert(input: {
	/** Which collection the declaration belongs to. */
	kind: "property" | "blueprint" | "record" | "entity" | "environment" | "repository" | "exception" | "useCase" | "command" | "output";
	/** PascalCase name, unique across all kinds. */
	name: string;
	/** The declaration, as JSON. Its JSON Schema: afora_schema with this `kind`; the shapes by kind: afora_docs packages/mcp. */
	declaration: {
		[key: string]: unknown;
	};
	/** The spec to work on: the path, from the project directory, of afora.json (the default) or of a spec it extends, at any depth (e.g. packages/lib/afora.json). A spec it does not extend is refused. */
	spec?: string;
	/** Also generate the code when the spec is written, as afora_generate does; its result comes back as `generation`. Default false. */
	generate?: boolean;
}): Promise<unknown>;

/** Removes ONE declaration from afora.json (or, with `spec`, from a spec it extends) and writes only if the spec stays valid, so remove what depends on it first. Otherwise it returns the issues, those of the specs that extend it included. */
export declare function afora_spec_remove(input: {
	kind: "property" | "blueprint" | "record" | "entity" | "environment" | "repository" | "exception" | "useCase" | "command" | "output";
	name: string;
	/** The spec to work on: the path, from the project directory, of afora.json (the default) or of a spec it extends, at any depth (e.g. packages/lib/afora.json). A spec it does not extend is refused. */
	spec?: string;
}): Promise<unknown>;

/** Replaces the whole afora.json with `spec`, validated first: an invalid spec is not written. Use it to create the spec in one go, to set its top-level keys (provider, providers, services, log, publishers) or to save one from afora_extract; with `path`, it replaces a spec the root extends. */
export declare function afora_spec_write(input: {
	/** The contents of afora.json. Its JSON Schema: afora_schema, or the resource afora://spec/schema. */
	spec: {
		[key: string]: unknown;
	};
	/** The spec to work on: the path, from the project directory, of afora.json (the default) or of a spec it extends, at any depth (e.g. packages/lib/afora.json). A spec it does not extend is refused. */
	path?: string;
	/** Also generate the code when the spec is written, as afora_generate does; its result comes back as `generation`. Default false. */
	generate?: boolean;
}): Promise<unknown>;

/** Generates the TypeScript of afora.json under output.dir, then type-checks it with the tsc of the project and returns the diagnostics of the generated files; `dryRun: true` returns the files and writes nothing. Fix the spec, never the generated files. */
export declare function afora_generate(input: {
	/** Return the files without writing. */
	dryRun?: boolean;
	/** Run tsc after writing. Default true. */
	typecheck?: boolean;
	/** The spec to work on: the path, from the project directory, of afora.json (the default) or of a spec it extends, at any depth (e.g. packages/lib/afora.json). A spec it does not extend is refused. Its files go under its output.dir, from its own directory. */
	spec?: string;
}): Promise<unknown>;

/** Draws the project as Mermaid (the default) or PlantUML text, read-only: `view` is entities (the default), operations or events. Reads afora.json, else the application. Use it to show what a change did. */
export declare function afora_diagram(input: {
	/** What to draw. Default entities. */
	view?: "entities" | "operations" | "events";
	/** The text format. Default mermaid. */
	format?: "mermaid" | "plantuml";
	/** An application of the project, as "src/app.ts#App" (path and export). Defaults to the --app the server was started with. */
	app?: string;
	/** Where to read the project from: "file" is afora.json, "app" the application. By default afora.json when it exists, else the application. */
	source?: "app" | "file";
}): Promise<unknown>;

/** The documentation of this afora version, read-only: with no arguments the list of pages, with `name` one page as Markdown, with `search` the pages whose lines match. Read it before answering how something works, rather than from memory. */
export declare function afora_docs(input: {
	/** The name of a page, as the list gives it (afora_docs with no arguments). */
	name?: string;
	/** A term to look for, case-insensitive: the pages that contain it, best first, with the matching lines. */
	search?: string;
}): Promise<unknown>;

/**
 * What a tool function throws when the tool answers a problem (invalid
 * input, 401, 403, 404...): `problem` is the problem as the tool sent it.
 */
export declare class ToolError extends Error {
	readonly name: "ToolError";
	readonly status: number;
	readonly problem: {
		readonly type?: string;
		readonly title?: string;
		readonly status: number;
		readonly detail?: string;
		readonly [key: string]: unknown;
	};
}

