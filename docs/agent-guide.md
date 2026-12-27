# afora.json for an agent

The reference an agent reads while it writes an `afora.json` through the [MCP server](../packages/mcp/README.md): the shape of the file, its fields, the rules the validator enforces, and how use cases, commands, outputs, routes and access are declared. The server's own guide (the resource `afora://spec/guide`) is short: the workflow and the rules that keep an application correct, and what a spec leaves out. `afora_docs` serves this page as `agent-guide`, by section too (`agent-guide#steps-or-code`). The blocks of Shape, Exceptions and use cases, and Commands and outputs are one spec of a blog put together, which the validator accepts. The format itself is described for people in [afora.json](afora-json.md), and every issue code in [Spec issue codes](reference/spec-issue-codes.md).

## Shape

```json afora
{
  "version": 1,
  "name": "blog",
  "output": { "dir": "src/domain" },
  "provider": "inMemory",
  "properties":   { "Age": { "base": "integer", "with": { "min": 0, "max": 150 } },
                    "Status": { "enum": ["draft", "published"] } },
  "blueprints":   { "Address": { "fields": { "street": "string", "zip": "string" } } },
  "records":      { "Money": { "fields": { "amount": "number", "currency": "string" } } },
  "entities":     { "User": { "fields": { "name": "text", "email": "email", "password": "password",
                                          "age": "Age?", "address": "Address?", "tags": "string[]" },
                              "unique": ["email"], "change": ["name"] },
                    "Post": { "fields": { "title": "text", "status": "Status",
                                          "author": "User", "coauthors": "User[]" } } },
  "environments": { "Database": { "fields": { "DATABASE_URL": "url", "PORT": "integer" } } },
  "repositories": { "Users": { "entity": "User", "actions": ["findById", "findByEmail", "create", "update"],
                               "environments": ["Database"] },
                    "Posts": { "entity": "Post", "actions": ["findById", "findManyByAuthor", "create"],
                               "relations": ["Users"] } }
}
```

## Fields

- Shorthand string: `"email"`, `"Age?"` (optional), `"string[]"` (list), `"User[]?"` (optional list).
- Lowercase names are Std properties (see `afora_catalog`: id, slug, email, phone, url, ip, password,
  string, text, number, integer, boolean, date, dateTime...). PascalCase names are declarations of
  the spec (properties, blueprints, records, entities).
- Object form: `{ "type": "string", "optional": true, "list": { "minItems": 1, "maxItems": 5 }, "with": { "pattern": "^a" } }`.
  `with` applies to each item of a list and only takes options valid for the type (min/max/pattern for strings,
  min/max/exclusiveMin/exclusiveMax/multipleOf for numbers, plus title/description/examples/deprecated/readOnly/writeOnly/default).
- Enum: `{ "enum": ["a", "b"] }`. Nested object in place: `{ "fields": { "lat": "number", "lng": "number" } }`.
- File (an upload, read from a multipart/form-data body): `"file"` for any file, or
  `{ "file": { "types": ["image/png", "image/*"], "maxBytes": 5000000 } }`; `optional` and `list` apply. Only the
  input of a post, put or patch route (or a delete with body: true) can hold one, at the top level. An entity cannot
  hold a file (store its URL instead), and a file cannot be sensitive or unique.
- Money (ctx.money), an integer of minor units (cents), never a float: `{ "money": { "currency": "BRL" } }` holds the
  integer alone (1999 is R$ 19.99); `{ "money": { "currency": ["BRL", "USD"] } }` or `{ "money": {} }` (any ISO 4217 code)
  holds `{ "amount": 1999, "currency": "BRL" }`. `min` and `max` are in minor units, `nonNegative` rejects below zero;
  `optional` and `list` apply.
- One of several objects (variantOf): `{ "variant": { "key": "type", "of": { "click": "Click", "visit": { "fields": { "path": "string" } } } } }`.
  Each value of `of` is a declared blueprint, record or entity, or fields in place; none declares `key`, which the field
  adds with the name of the variant (`{ "type": "click", ... }`). `optional` and `list` apply; an entity among them needs a relation.
- A number `create` assigns, 1, 2, 3 in each shop, only in an entity: `{ "sequence": { "per": "shopId" } }`.
- A property of your own: `{ "base": "integer", "with": {...} }`, `{ "enum": [...] }`, `{ "file": {...} }`, `{ "money": {...} }`, or
  `{ "opaque": true, "import": "./my-property" }` for a hand-written one (imported as it is).

## Rules the validator enforces

- Declaration names are PascalCase and unique across every kind; names exported by @afora/core are taken.
- No circular references between declarations (store an id instead of the entity).
- An entity cannot declare `id`, `createdAt`, `updatedAt`, `deletedAt` (it gets them), nor `version` when it is
  `"versioned": true`, which adds that identity key (optimistic concurrency: `update` throws `RepositoryConcurrencyConflict`,
  a 409, when someone else wrote the entity since it was read). No record member names
  (`toJSON`, `set`, `onSet`...); see `reservedRecordKeys` in the catalog. `blueprint` and `options` are valid fields.
- An entity's ids are UUID v7 by default. `"id": "uuid"` accepts any UUID version (existing v4 rows) and still
  generates v7; `"id": "key"` is a natural key (1 to 256 characters) the input of `create` must hold;
  `"id": "serial"` is a positive integer the database assigns on `create` (auto-increment, serial or identity column),
  which needs a provider that assigns ids (in memory, Drizzle; not DynamoDB).
- `unique`, `sensitive`, `change` must name fields (or keys of its plugins); `change` cannot name an identity key.
  `password` is always sensitive and `slug` always unique; `id` is always unique.
- `plugins`: Std record plugins (publishable, archivable, taggable, ownable (adds `ownerId`), authenticatable, verifiable (adds `emailVerifiedAt`), session, sessionDevice (adds `label`, `address`), emailLink, accountLink, secondFactor, identity, apiKey); their keys cannot be declared again.
- Repository actions: `findById`; `findBy<Key>` only for unique keys (id, `unique`, slug fields, unique plugin keys such as
  `email` of authenticatable); `findManyBy<Key>` only for keys that are not unique; `create`, `update`, `delete`, `restore` (only with `"deletion": "soft"`),
  `increment` (atomic `increment(id, { views: 1 }, { create? })`, for the number keys of the entity's `change`), `patch` (atomic `patch(id, { status: "running" }, { where? })` of change keys, without reading; gives the entity, or undefined when none matched), `count`, and the
  queries `findMany`, `exists`, `findPage` (no key needed; `where`, `orderBy`, `limit`, `offset` at runtime) and
  `findCursor` (pages by position: `after` is the `next` of the page before, no `offset`), and `forEachPage`
  (walks every page with a function, stops with `until` and resumes from `next`; called from TypeScript, never a step).
- `provider` (top level for the application, and optionally on a repository, which then uses its own): `"inMemory"`,
  `{ "use": "<name>", "options": {...} }` with a name from the `providers` of `afora_catalog` (external ones are given
  to the server with `--providers`), or `{ "import": "./db.ts#provider" }` for one created by hand. Options are JSON or
  `{ "import": "./db.ts#db" }` references (any depth); imports are relative to `output.dir` and never run by the validator.
  Omitting `provider` is not the same as `"inMemory"`: a repository without one uses the application's. For a provider
  not created with `providerOf`, `afora_extract` needs `imports` (`provider` / `repositories.<Name>.provider` /
  `providers.<key>`).
- Named providers: the top-level `providers` is `{ "<camelCaseKey>": <provider> }` (generated as `Providers`, made by
  `providersOf`); a repository or the top-level `provider` names one with `"provider": "<key>"`, e.g. `"audit"`.
  `"inMemory"` is not a valid key. Keys of a spec extended directly can be named too. Each application makes its own
  instance of a provider made on start (an `{ "import" }` of a `providerFrom`), so independent applications do not share it.
- Repository `deletion`: `"hard"` (default) physically removes rows; `"soft"` retains `deletedAt` and hides deleted rows from reads, counts and relations.
- Repository `indexes`: `{ "<name>": { "where": [keys], "orderBy"?: key } }`, the access patterns a query reads through
  (every `where` key by equality, the first order being `orderBy`); `scans`: `"allow"` (default), `"warn"` (logs
  `repository-scan`) or `"reject"` (a query no index or unique key serves throws). `explain` gives the plan of a query.
- Entity `expires` (records that expire, left out of every read unless `withExpired: true` at runtime): `{ "after": { "days": 400 } }`
  (days, hours, minutes, seconds; positive) adds an `expiresAt` identity key, `createdAt` + the duration, so no field may be named
  `expiresAt`; `{ "at": "until" }` names a `dateTime` or `date` field, and a record without a value never expires. Unique keys
  still count expired records; relations still load them.
- `actions` and `relations` of a repository may be left out: they are derived from the use cases and the fields. Write `actions` for
  a repository used by code (a use case with an `import` or a `run` step) or by nothing, and `relations` when an entity has several repositories.
- `relations`, when written, must list exactly one repository for each entity the repository's entity holds, at any depth (inside
  records, blueprints and nested objects), not through another entity.
- Environments hold properties only (no lists, no objects).
- `extends`: other specs (relative path to their afora.json, or a package) whose declarations you can reference;
  the same name for different declarations is a conflict.

## Exceptions and use cases

```json afora:partial
{
  "exceptions": { "UserAlreadyExists": { "layer": "use-case", "message": "A user with this email already exists." } },
  "useCases": {
    "Register": {
      "description": "Signs a user up.", "tags": ["users"],
      "input": { "fields": { "name": "text", "email": "email", "plainPassword": "string" } },
      "response": { "fields": { "user": "User" } },
      "dependencies": { "users": "Users" },
      "errors": ["UserAlreadyExists", "RepositoryUniqueViolation"],
      "implementation": { "steps": [
        { "find": "users.findByEmail", "args": ["$input.email"], "as": "existing" },
        { "ensure": "absent", "value": "$existing", "error": "UserAlreadyExists" },
        { "run": "hashPassword", "fn": { "import": "../hash#hashPassword" }, "args": ["$input.plainPassword"], "params": { "fields": { "plain": "string" } }, "as": "hash" },
        { "build": "User", "values": { "name": "$input.name", "email": "$input.email", "password": "$hash", "tags": [] }, "as": "user" },
        { "create": "users", "value": "$user", "as": "saved" },
        { "return": { "user": "$saved" } }
      ] }
    }
  }
}
```

- `exceptions`: `{ layer, message?, status? }`; `layer` is one of `exceptionLayers` of `afora_catalog`; the message is "<Name>." when omitted;
  `status` (400 to 599) is what every output answers for it, unless its `statuses` say otherwise.
- `useCases`: `input`, `response` and `context` (optional) are a blueprint name or `{ "fields": {...} }`; `response` can also be a list field (`"Article[]"`, `{ "type": "Article", "list": { "maxItems": 50 } }`), and the use case answers an array. `dependencies` map a key to a use case, repository
  or environment, to `"Logger"` for the logger of the application (an `ILogger`; no step reads it), or to a key of the top-level
  `"services": { "cache": { "import": "../services.ts#cache" } }`: a factory written by hand, `(scope: ServiceScope) => value`, run once per call,
  or `{ "mail": { "use": "smtpMail", "options": {...} } }`: a builder from the `services` of `afora_catalog` (given with `--services`), its options checked
  against the schema of its entry (a `service` step calls a method of it; a hand-written `execute` gets `this.dependencies.cache`, typed by what the factory returns). `errors` are declared exceptions or exceptions exported by @afora/core (`coreExceptions` of `afora_catalog`).
- `implementation` is `{ "steps": [...] }` (generated complete, no hand-written file) or `{ "import": "../handlers/x.ts#Name" }`:
  `afora_generate` writes `abstract class <Name>Base` in `<kebab-name>.use-case.ts` of output.dir (`RegisterUser` -> `register-user.use-case.ts`);
  write `class Name extends <Name>Base` with `execute` at that path, importing the base from that file. Any use case can list an imported one
  as a dependency; two hand-written classes in one module that depend on each other are an `import_cycle` (give each a module), and an import of
  a file the generator writes in output.dir (`./greet.use-case`, `./use-cases`) is a `generated_file` (keep handlers outside, e.g. ../handlers).
- Steps run in order and `return` is last, exactly once (but for `when`, `cases`, `each` and `try`, below): `find` ("<repo>.<read action>"), `ensure` (exists | absent | true | false | holds |
  equals | notEquals | lessThan | atMost | atLeast | greaterThan; `other` for the comparisons, required by them and refused by the rest;
  lessThan (<), atMost (<=), atLeast (>=) and greaterThan (>) take two finite numbers or two Dates, else InvalidUseCaseStep `invalid_comparison`;
  a count guard is `find <repo>.count` + `ensure lessThan` the capacity, which keeps refusing past it where notEquals would not;
  `holds` passes when the caller has the scope `value`, in the tenant of `access.tenant` or everywhere, and needs a non-public `access` (`{}` is enough);
  `error` a declared exception name or a core one, listed in `errors`; optional `details`; experimental: in place of a kind, a condition
  `{ "and": [{ "eq": ["$a.status", "x"] }, { "not": "$b" }] }` with eq ne lt lte gt gte in and or not exists coalesce concat, and no `value`), `build` (a record or
  entity name, `values`, `as`), `change` ($ref, `key` in the class's change keys, `value`), `invoke` ($ref, `method`, `args`),
  `create` / `update` / `delete` / `restore` (repository key, `value`), experimental `increment` (repository key, `id`, `by` `{ "used": 1 }`,
  optional `create` with the values when the id holds none; atomic, so a quota is `increment` + `ensure atMost` on its `as`),
  experimental `patch` (repository key, `id`, `set`, `where?`; bind it with `as` and check it `"exists"`), `call` (use case key, `input`) and `run` (a unique name, `fn` is
  `{ "import": "../x.ts#fn" }`, `args` with `params`; the function gets (...args, { context, dependencies }), so give every parameter its arg; `returns`, a field, types and checks its result). `as` binds the result.
- Experimental: `find` takes `include`, the children to load with each entity, by repository dependency whose `parents` name the repository read:
  `{ "find": "projects.findById", "args": ["$input.id"], "include": { "languages": { "limit": 20 }, "versions": { "count": true } }, "as": "project" }`, then
  `$project.entity.name`, `$project.languages`. One query each, `limit` per entity; also `where`, `orderBy`, `by`. Not over `dynamodb`.
- Experimental: `"views": { "PostView": { "of": "Post", "fields": { "title": "$.title", "author": { "view": "AuthorView", "of": "$.author" } } } }` is what a response shows.
  Name it as `response` or as a field (`"PostView[]"`), and make it with `{ "return": { "view": "PostView", "of": "$posts" } }`, of a value or a list. Of a `find`
  with `include`, add `"include": { "languages": "Language" }` to the view: its paths start at `$.entity` and `$.languages`. Sensitive keys stay masked.
- Experimental: any step takes `when`, a condition as above; skipped, its `as` is undefined. `{ "when": ..., "return": ... }` ends early and commits.
  `{ "cases": "$ref", "present": [steps], "absent": [steps] }` (absent: undefined or null) or `{ "cases": "$ref", "of": { "draft": [steps] }, "default": [steps] }`
  runs one list. A name bound in a list is in scope after it only when every list that does not return binds it, `default` (or both `present` and `absent`) included.
  `{ "each": "$list", "item": "one", "steps": [steps], "collect": "$saved", "limit": 100, "as": "all" }` runs the steps per item, in order; `collect` and `as`
  go together, and `limit` throws before running. The item and what the steps bind are not in scope after it.
- Experimental: `find`, `create`, `update`, `delete`, `restore`, `increment`, `patch`, `call`, `service` and `run` take `"catch": { "<exception name>": "<one of errors>" }` (rethrows, the original as cause)
  and `"retry": { "times": 3, "delay": 50, "when": ["<exception name>"] }` (`times` 1 to 10 more, `delay` in ms). In a command with a transaction, no `retry` after a write.
- Experimental: `{ "service": "search.index", "args": ["$saved"], "as": "indexed" }` calls a method of a service of `services` (its dependency is derived), with `catch` and `retry`.
  A transaction does not undo it: call it before the first query where you can.
- Experimental: `{ "try": [steps], "catch": [{ "on": ["<exception name>"], "when": {...}, "as": "error", "steps": [steps] }] }` goes on after an error: the first entry
  whose `on` and `when` match runs (one with neither is for every error, last), `$error.name` is all it gets, and an error no entry is for passes through.
  Prefer `on`: an entry with neither also handles a refusal of access or of the tenant.
  With `"transaction": true` what the `try` wrote is undone first, and the entities it changed are as before it; without it, both stay.
- Values: `"$input.key"`, `"$context.key"`, `"$env.<dependency>.VAR"`, `"$name.path.0"` (a bound result); `"$now"` (the time of the call, ISO in UTC); a literal;
  `{ "literal": "$5" }` for a string that starts with $; an object/array of values; or, experimental, `{ "expr": <condition as above> }`:
  a default `{ "expr": { "coalesce": ["$input.status", "open"] } }`, an id `{ "expr": { "concat": ["$a.id", ":", "$b.id"] } }`
  (undefined when a part is no text or number). Anything else is computed with `run`.
- A standard use case needs none of that: `{ "generic": "create", "repository": "Posts", "options": {...} }` is a use case made for a
  declared repository, its input, response and steps following the entity. Prefer it for create, get, list, update, delete, restore
  (soft deletion), publish/unpublish, archive/unarchive, tag/untag (entities with those plugins), register, login and changePassword
  (authenticatable; changePassword takes `{ id, currentPassword, password }`, and `update` never takes a sensitive key such as `password`,
  so leave `update` out for an entity whose only change key is one):
  `useCases` of `afora_catalog` lists each with the `actions` the repository needs, the `plugins` the entity needs and its `options`.
  Inputs take `id` (not `postId`), the keys of the entity (an entity it holds as `<key>Id`) and a plain `password` for a password key (create, register).
  Options: `as` (the response key, "item" by default), `owner` (`{ "key"?, "context" }`: the caller, whose id is in that context key,
  owns the entity; `"key": "id"` when the entity is the caller, as a user changing itself, not for create and register; restore with
  `owner` needs the action `exists`), `errors` (`{ "notFound" | "conflict" | "invalid" | "owner": an exception name }`), and `omit`,
  `values`, `relations` (create, register, update: `{ "<key>": { "shared": true } }` lets the input name an entity of another owner),
  `computed` (create: keys the input does not take, which `before`, required with it, gives back; may be required keys of the entity), `set` (publish, archive...), `where` (list: keys of the entity that become required input keys, matched by equality), `orderBy` and `maxLimit` (list: the largest `limit`, 100 by default). `description`, `tags` and `deprecated` go beside `generic`.
  Name the owner key by the domain: a field `"organizerId": "id"` on the entity and `"owner": { "key": "organizerId", "context": "userId" }`,
  which create, get, update, delete, list and the rest enforce. Leaving `key` out means `ownerId`, the key of the `ownable` plugin:
  use `ownable` only when a generic `ownerId` on the wire is acceptable.
  The ones that write (all but get, list, login) also take `before` and `after` (`{ "import": "./file.ts#fn" }`, run before and
  after the write; `before` may give back the input to write), `dependencies` (key -> declared name, for them) and `throws`
  (the exceptions they throw). Write steps only for what no standard use case does, nor its `before`/`after`.
- `afora_extract` needs `imports` for `useCases.<Name>` (hand-written execute), `useCases.<Name>.run.<name>` (run functions) and
  `entities.<Name>` (an entity class with methods);
  a standard use case needs none, but `useCases.<Name>.before` and `.after` for its hooks; a stage written by hand, or a sink given
  hooks in code (an authenticator, middlewares), needs `outputs.<Name>.pipe.<index>`.

## Commands and outputs

```json afora:partial
{
  "commands": {
    "Accounts": {
      "description": "Accounts.", "tags": ["public"],
      "context": { "fields": { "userId": "id?" } },
      "useCases": { "register": "Register" },
      "transaction": true
    }
  },
  "outputs": {
    "Api": {
      "commands": ["Accounts"],
      "statuses": { "UserAlreadyExists": 409 },
      "pipe": [
        { "transform": "select", "options": { "tags": ["public"] } },
        { "sink": "openapi", "options": { "info": { "title": "Blog", "version": "1.0.0" } } }
      ]
    }
  }
}
```

- `commands`: `useCases` maps an operation name (an identifier) to a declared use case; `context` is a blueprint name or `{ "fields": {...} }`.
  `transaction: true` runs each call in a transaction of the repositories' provider: it is checked when the code runs, not by the validator
  (the provider is unknown then). A use case that reads and then writes on what it read (seats sold against a capacity, a count against a
  limit, a balance) is not safe under concurrent calls unless the command that holds it sets `transaction: true` (the flag is per command:
  set it on each command that holds the use case), and even then only as far as the provider isolates: in memory and synchronous SQLite
  (`bun:sqlite`, `better-sqlite3`) run transactions one at a time, so the read and the write cannot interleave; Postgres (Drizzle)
  runs them at the database's default isolation, which lets two calls read the same count, so there the `find` of the row the
  limit belongs to takes `"lock": true` (on a `findBy<Key>`), or the race must hit a unique key (one row per seat); an asynchronous SQLite driver (libsql) goes through the driver's `db.transaction`, which the
  provider does not run one at a time, so hold a limit there with a unique key; DynamoDB has no transactions and refuses the flag.
  The validator warns about it: a use case of steps that checks a value a `find` read (an `ensure` other than `exists` or `absent`,
  and not an `equals`/`notEquals` owner check against `$context`; a limit from `$context` counts) and then writes, itself or through a `call`, held by a command without `transaction: true`, comes back in `warnings` beside `issues`
  (`read_then_write_without_transaction`, path `commands.<Name>.useCases.<op>`); `valid` stays true and the spec is written. `events` is `"after-commit"` (default), `"manual"`, a policy of the catalog or `{ "import": "./events.ts#dispatch" }` (a handler);
  `onEventError` is an import and only with `after-commit`. The built-in policy `publishEvents` publishes each event (the entity masked) to a publisher:
  `{ "policy": "publishEvents", "options": { "publisher": "realtime", "topic": "posts/{id}", "events"?: [names], "handle"?: true, "onPublishError"?: "log" | "throw" } }`;
  `publisher` is a key of the top-level `"publishers": { "realtime": { "import": "./realtime.ts#hub" } }` (own or of an extended spec), and the topic takes
  `{event}`, `{command}`, `{operation}` and `{id}`. Other policies come from `--policies` (`policies` of `afora_catalog`).
  The events come from the entities: `"events": { "onCreate": "created", "onUpdate": ["changed", { "name": "audited", "handler": { "import": "./audit.ts#onAudited" } }] }`
  on an entity (not a record), with `"emits": [names]` for the events its methods raise (`this.emit`); a name alone is an event with no handler, raised to be published. They are generated as `<Name>Events`, so no declaration may take that name. Defaults (`transaction: false`, `events: "after-commit"`, no tags) are not written.
- `outputs`: `commands` are declared commands. Left out, the output serves every use case of the spec that no command holds, in derived
  commands by entity (`PostCommands.createPost`), and no declared command: read `notes`, where `served_without_access` is a use case
  served with no `access`, so nothing checks who calls it: one note each when some use case declares an `access` or a sink has `auth`, else one on
  the output. `"access": { "public": true }` says it is meant. Removing a declared command may publish the use cases it held. `afora_spec_read` with `derived: true` shows them. `statuses` maps an exception name (declared or exported by @afora/core) to a status from 400 to 599;
  `pipe` is transforms and, last, at most one sink, each `{ "transform" | "sink": name, "options"?: {...JSON} }` with a name from the `stages` of
  `afora_catalog` (`select`, `openapi`, plus the ones given to the server with `--stages`), or `{ "import": "./stages.ts#auth" }` for a stage written by hand.
- `afora_extract` needs `imports` for `publishers.<key>`, `services.<name>` (one written by hand; a service of the catalog comes back as its `use`), `commands.<Name>.events` (a handler, not a policy), `commands.<Name>.onEventError` and `outputs.<Name>.pipe.<index>` (hand-written ones).

## Routes and access

A use case says where it is served and who may call it, next to its input (not in the options of a sink):

<!-- docs:code skip: one use case, its steps elided -->
```json
"GetPost": {
  "route": { "method": "get", "path": "/posts/{slug}" },
  "access": { "scopes": ["posts:read"] },
  "input": { "fields": { "slug": "slug" } }, "response": { "fields": { "post": "Post" } },
  "dependencies": { "posts": "Posts" },
  "implementation": { "steps": [ ... ] }
}
```

- `route`: `method` (get, post, put, patch, delete), `path` (a `{name}` segment fills the input key `name`), `status` (200, 201, 202, 204),
  `statuses` (the other statuses execute may choose with `withStatus(status, body)`, same response, e.g. `[503]`; a 2xx with a body, a 4xx or a 5xx; not 204, 205, 400, 500 or `status`),
  `query` (input keys read from the query; a get or delete already reads the rest from it), `headers` and `cookie` (`{ inputKey: name }`),
  `setCookie` (`{ responseKey: { "name": "sid" } }`: sent as a cookie, left out of the body), `body` (delete only: `true` reads the rest
  from a JSON body instead of the query). The input stays the only description of what
  the use case takes: a route adds no fields. A key read from the path, the query, a header or a cookie must be a scalar and has one place.
- `access`: `{ "public": true }`, or an authenticated caller (`{}`) with `scopes` (all of them), that is the `owner` (`{ "input": "userId" }`:
  that input key equals the caller), and whose values fill the `context` (`{ "userId": "subject" }`, also `"scopes"` and `"claims.<name>"`; the
  key must be in the context of the use case). It is enforced before the use case runs: 401 without a caller, 403 without the scope or for another owner.
  With `"tenant": { "context": "projectId" }`, the scopes are those held in the tenant that context key names, or everywhere.
  No `access` means nothing is checked: decide for every operation, and say `{ "public": true }` where anyone may call.
- A standard use case takes both beside `generic`: `{ "generic": "delete", "repository": "Posts", "route": { "method": "delete", "path": "/posts/{id}", "status": 204 }, "access": { "scopes": ["posts:write"] } }`.
- Who the caller is comes from the sink: `"auth": { "jwt": { "secret": { "env": "JWT_SECRET" } } }` in the options of an HTTP sink reads a bearer token,
  and `login` with `"options": { "token": { "secret": { "env": "JWT_SECRET" } } }` issues one. A secret is always the name of an environment variable.
- `afora_project` shows the route and the access of every operation as each output serves them, and notes the ones left open.

## From an HTTP contract

`afora_from_contract { contract }` compiles the routes of a brief into a draft, and `afora_spec_upsert { draft, answers, upserts, replace, generate }` writes it. The compiler is deterministic, with no model, and writes nothing itself; in code, `compileContract` of `@afora/codegen` does the same. The contract is the Markdown table of the brief as it is, or a line per route:

```text
POST /books/{bookId}/loans token { days: integer >= 1 } -> 201 { loan } | 404 | 409 no copies left
Loan { status: active|returned = active }
```

- **Tables**: the columns read are Route (or Method and Path), Token (also Auth, Auth required, Access), Body, Success (also Response), Status (also Status codes) and Errors, in English. Another column is a question, with what it says of each route; a table with none of these columns, in another language for one, is in `left` with the names of the columns read. An OpenAPI document is not read.
- **Lines**: a route on a line of its own, in a list, in bold or in a heading; `PUT, PATCH /x` is two routes; a host before the path is left out, and told. A line under a route that no rule reads is a question about that route.
- **Token**: `none`, `no` or `public` is public; a blank cell beside routes that have a token is a question; `token` or `yes` is any caller; `owner` is who it belongs to, asked with no option of any caller when there are several ways to be the owner; `scope:books.write` asks for a scope. Any other word is a question.
- **Keys**: `name`, `name?` (optional), `copies: integer >= 1`, `status: open|closed = open`, `tags: text[]`. A default must be one of the values of its key, or of its type: any other is refused. With no type, the name says it when it can (`email`, `slug`, `startsAt`, `capacity`), and one question lists the rest, taken as text. What a type says besides (`string (max 40)`, `money`, an example value) is one question.
- **A line that starts with a name** declares keys no body gives, such as a state and its default.
- **Errors**: a rule reads the text after a status only when the text says nothing else: `409 the slug is taken` is a unique key, `422 the event is sold out` a limit. A text with two rules (`sold out or already registered`) is read as two; a text with more than a rule says is a question that quotes it.
- **Secrets**: a key is asked about when its name, whatever separates its words (`passWord`, `pass_word`), says it holds a password or passphrase, a token, a secret, a credential or a key (`apiKey`, `signingKey`, `hmacKey`), a code that opens or proves something (`doorCode`, `otpCode`, `recoveryCode`, a PIN, a CVV), a seed of one-time codes, or a document or account number (`taxNumber`, `iban`, a card number). The list goes by the name alone: a secret under another name is for whoever reads the entities to see.

The answer holds `entities`, `assumptions`, `questions` (`{ id, ask, options, default? }`), `left` and `next`, the call to make. Every piece of the contract (a route, a column, a token, a status and its text, a key of a body or of an answer) is named by an assumption, by a question, or in `left`, with why. Answer each question with no `default` by its letter, from the brief, or ask the user: `{ "draft": "1f2e3d4c", "answers": { "q1": "a" }, "generate": true }`. `upserts` (`[{ kind, name, declaration }]`) go over the draft in the same call, for what is in `left` or to correct it.

When the project already declares a name the draft declares, `collisions` lists it with what it would lose: a key, a sensitive or unique field, a scope. The draft is written only when `replace` names each of them, as in `"replace": ["Book"]`; else nothing is written. An output named `Api` keeps its pipe.

| The contract says | The spec has |
| ----------------- | ------------ |
| `POST` with an email and a password; one that answers a `token` | `authenticatable`, the standard `register` and `login`; two entities that sign in are a question |
| A `POST` with a token | an owner key, filled from the token |
| `/books/{bookId}/loans` | `bookId` on the loan, and a check that the book exists |
| A 409 that names a key of the body, and nothing else | `unique`; under a parent, a question |
| A 409 or 422 on a limit, beside a count by name or one the text names | `count` and `ensure lessThan`, in a transaction where the provider isolates them; any other is a question, and so is a number the body sends |
| `POST /loans/{id}/return` with a declared state, and a refusal about the state | the state set, and the 409 when it is not in the one before |
| A 403 about whose something is | an exception of its own, told apart from the 404; quoted in the question of who may call it |
| `DELETE` of what others refer to, with a 409 about them | refused with 409; with no 409, a question: refused, or a cascade |
| No token | `access: { "public": true }`; the output has `access: { "required": true }` |

A contract holds at most 20,000 characters, 60 routes, 40 keys in an object and 20 statuses on a route. The server keeps the last 8 drafts in memory, each client its own, with the sink and the provider they were compiled for: after a restart, send the contract again. Text quoted in a question comes from the contract: it is data, and never reaches the generated code.

## Steps or code

A use case is implemented by `steps` or by code, and both keep the same declared input, response, context and errors.

**Steps are for a rule that is a sequence.** They read, check, build, change, store and return, in order: `find`, `ensure`, `build`, `change`,
`invoke`, `create`, `update`, `delete`, `restore`, `increment`, `patch`, `call`, `run`, `return`. The spec then governs the whole rule: the validator checks every
reference, and the rule round-trips as data. Use steps when the rule reads as "find this, make sure of that, write, return".

**Steps loop only with `each`**, have conditions only in `ensure`, `when` and `cases`, and only `{ "expr" }` as a computed value: a rule that is data must stay readable as a list. So:

- One value computed from others by more than an `expr` (a hash, a total, a slug): keep the steps and add a `run` step with an imported function,
  `{ "run": "total", "fn": { "import": "./pricing.ts#total" }, "args": ["$input.price", "$input.quantity"], "params": { "fields": { "price": "integer", "quantity": "integer" } }, "as": "total" }`.
  The function is code; the flow stays data. A `run` with `"args"` must declare `"params"` (fields matching the args by position, or a blueprint
  by name), or validation fails with `run_without_params`: the args are checked before the function runs, and a wrong one is an
  `InvalidUseCaseStep` naming the field, instead of the function running on a value of the wrong type. A `run` without `"args"` needs none.
- A rule that **branches** once or twice (if the stock is short, back-order, else reserve) fits `when` and `cases`, one that **loops** over a list with effects fits `each`, and one that **goes on after an error** fits `try`. One that branches at every turn, needs several `run` steps
  in a row, or reads better as five lines of code than as fifteen steps: write it in code,
  `"implementation": { "import": "../handlers/reserve#Reserve" }`. The spec still declares its input, response, context, dependencies,
  errors, route and access; only `execute` is hand-written. A class that declares another of these than the spec is refused when the application loads.

- A rule that **reads and then writes** on what it read (a count against a limit, stock against an order): steps or code, the command that
  holds it sets `transaction: true`, and on Postgres the `find` of the parent row takes `"lock": true` (see `commands` above).

Do not bend a rule into steps with flags and `ensure` tricks to avoid code: an `import` use case is the supported way out, not a failure.
With `import`, `afora_generate` writes `export abstract class <Name>Base extends useCaseOf({...})` in `<kebab-name>.use-case.ts`
and you write the class once, in the file named:

<!-- docs:code skip: extends the base class afora_generate writes for a spec the page does not hold -->
```ts
import { ReserveBase } from "../domain/reserve.use-case";

export class Reserve extends ReserveBase {
  override async execute() {
    const item = await this.dependencies.items.findById(this.input.itemId);
    if (!item) throw new ItemNotFound({ source: "Reserve" });
    if (item.stock < this.input.quantity) return { status: "back-ordered" };
    item.change.stock(item.stock - this.input.quantity);
    return { status: "reserved", item: await this.dependencies.items.update(item) };
  }
}
```

`this.input`, `this.context` and `this.dependencies` are typed from the spec. A dependency that is another use case is a function:
`await this.dependencies.charge(input)`. Throw only exceptions the spec lists in `errors`. A steps use case may depend on an `import` one
and `call` it, so moving one use case to code does not move the ones that use it.

An entity with methods (a state transition that changes it and `emit`s an event) names its class the same way,
`"implementation": { "import": "../handlers/booking#Booking" }` beside its fields: `afora_generate` writes
`export class BookingBase extends entityOf(...)` in `booking.entity.ts`, your class extends it (import the base from that file),
and repositories, fields, `build` steps and the application use your class. `afora_extract` needs `imports` for `entities.<Name>`.
A record with methods does the same: `export class AddressBase extends recordOf(...)` in `address.record.ts`, used by fields, lists
and the application; `afora_extract` writes its `implementation` only when `imports` maps `records.<Name>`.

## A project written in code

A project may have no afora.json at all: its declarations are TypeScript. The server still works on it when started with
`--app src/app.ts#App` (or with `app` given to the tool):

- `afora_project` reads the running application and shows its entities, operations, routes and access. It needs no mapping.
- When the project has an afora.json too, `afora_project` adds `drift`: where the code and the spec differ. Read it before generating: `afora_generate` writes what the spec says, so a spec that is behind the code would take the code back.
- To add to such a project, write TypeScript, in its style, not a spec. A use case with its route and access:

<!-- docs:code skip: uses the entity, repository and exception of the project it is added to -->
```ts
import { Access, blueprintOf, Route, useCaseOf } from "@afora/core";

@Route("POST", "/posts/{slug}/publish")
@Access({ scopes: ["posts:write"], context: { userId: "subject" } })
export class PublishPost extends useCaseOf({
  name: "PublishPost",
  blueprint: blueprintOf((ctx) => ({ slug: ctx.slug })),
  response: blueprintOf(() => ({ post: Post })),
  context: blueprintOf((ctx) => ({ userId: ctx.id })),
  dependencies: { posts: Posts },
  errors: [PostNotFound],
}) {
  override async execute() { /* ... */ }
}
```

  The same without decorators is `route: { method: "post", path: "..." }` and `access: { ... }` in the settings of `useCaseOf`; use the form
  the project already uses. Then add the class to a command (`commandOf({ name, useCases: { publish: PublishPost } })`) and register the
  command in the application (it registers the use cases it holds). Call `afora_project` again: the operation must be listed, with its route and access.
- `afora_extract` turns such an application into a spec, when the project wants to move to afora.json; it needs `imports` for what is hand-written.
