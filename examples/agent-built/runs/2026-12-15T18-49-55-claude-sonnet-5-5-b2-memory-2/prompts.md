# Prompts

Model `claude-sonnet-5-5`, effort `high`, context `full`, run by `scripts/build-with-agent.ts`.

## System

You build the backend of the brief below with afora, only through the afora MCP tools you are given (afora_catalog, afora_spec_read, afora_spec_upsert, afora_spec_remove, afora_spec_write, afora_spec_validate, afora_generate, afora_extract). You cannot read or write files: the spec (afora.json) and the generated code (src/domain) are the whole deliverable, and nothing else will be written by hand.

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

<resource uri="afora://catalog">
{
  "properties": [
    {
      "name": "id",
      "export": "Id",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "slug",
      "export": "Slug",
      "schemaType": "string",
      "sensitive": false,
      "unique": true,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "email",
      "export": "Email",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "phone",
      "export": "Phone",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "url",
      "export": "Url",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "ip",
      "export": "Ip",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "password",
      "export": "Password",
      "schemaType": "string",
      "sensitive": true,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "string",
      "export": "StringProperty",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "text",
      "export": "Text",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "number",
      "export": "NumberProperty",
      "schemaType": "number",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "exclusiveMin",
        "exclusiveMax",
        "multipleOf"
      ],
      "usable": true
    },
    {
      "name": "integer",
      "export": "Integer",
      "schemaType": "integer",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "exclusiveMin",
        "exclusiveMax",
        "multipleOf"
      ],
      "usable": true
    },
    {
      "name": "boolean",
      "export": "BooleanProperty",
      "schemaType": "boolean",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default"
      ],
      "usable": true
    },
    {
      "name": "date",
      "export": "DateProperty",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "dateTime",
      "export": "DateTime",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "createdAt",
      "export": "CreatedAt",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "updatedAt",
      "export": "UpdatedAt",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": true,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "deletedAt",
      "export": "DeletedAt",
      "schemaType": "string",
      "sensitive": false,
      "unique": false,
      "optional": true,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default",
        "min",
        "max",
        "pattern"
      ],
      "usable": true
    },
    {
      "name": "schema",
      "export": "SchemaProperty",
      "schemaType": "other",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default"
      ],
      "usable": false
    },
    {
      "name": "json",
      "export": "JsonProperty",
      "schemaType": "other",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default"
      ],
      "usable": true
    },
    {
      "name": "file",
      "export": "FileProperty",
      "schemaType": "other",
      "sensitive": false,
      "unique": false,
      "optional": false,
      "options": [
        "title",
        "description",
        "examples",
        "deprecated",
        "readOnly",
        "writeOnly",
        "default"
      ],
      "usable": true
    }
  ],
  "factories": [
    {
      "name": "enumOf",
      "spec": "{ \"enum\": [\"draft\", \"published\"] } (a field or a property declaration)"
    },
    {
      "name": "jsonOf",
      "spec": "\"json\" for any JSON value; a property made by jsonOf({ schema }) is imported ({ \"import\": \"./file.ts#Property\" })"
    },
    {
      "name": "fileOf",
      "spec": "{ \"file\": { \"types\": [\"image/png\", \"image/*\"], \"maxBytes\": 5000000 } } (a field or a property declaration), read from a multipart/form-data body; \"file\" for any file"
    },
    {
      "name": "money",
      "spec": "{ \"money\": { \"currency\": \"BRL\", \"min\": 0 } } (a field or a property declaration): an integer of minor units for one currency; with a list of currencies, or none, { amount, currency }"
    }
  ],
  "recordPlugins": [
    {
      "name": "publishable",
      "version": "1.0.0",
      "description": "A publication date, with publish, unpublish and isPublished.",
      "keys": [
        "publishedAt"
      ],
      "sensitive": [],
      "unique": [],
      "change": [],
      "members": [
        "isPublished",
        "publish",
        "unpublish"
      ]
    },
    {
      "name": "archivable",
      "version": "1.0.0",
      "description": "An archive date, with archive, restore and isArchived.",
      "keys": [
        "archivedAt"
      ],
      "sensitive": [],
      "unique": [],
      "change": [],
      "members": [
        "isArchived",
        "archive",
        "restore"
      ]
    },
    {
      "name": "taggable",
      "version": "1.0.0",
      "description": "A list of tags, with tag, untag and hasTag.",
      "keys": [
        "tags"
      ],
      "sensitive": [],
      "unique": [],
      "change": [],
      "members": [
        "hasTag",
        "tag",
        "untag"
      ]
    },
    {
      "name": "ownable",
      "version": "1.0.0",
      "description": "The id of the owner, with isOwnedBy and transferTo.",
      "keys": [
        "ownerId"
      ],
      "sensitive": [],
      "unique": [],
      "change": [],
      "members": [
        "isOwnedBy",
        "transferTo"
      ]
    },
    {
      "name": "authenticatable",
      "version": "1.0.0",
      "description": "A unique email and a sensitive password hash, with change.password and verifyPassword.",
      "keys": [
        "email",
        "password"
      ],
      "sensitive": [
        "password"
      ],
      "unique": [
        "email"
      ],
      "change": [
        "password"
      ],
      "members": [
        "verifyPassword"
      ]
    },
    {
      "name": "session",
      "version": "1.0.0",
      "description": "The session of one device: the id of the entity that logged in (subject) and how many times its refresh token was exchanged (generation).",
      "keys": [
        "subject",
        "generation"
      ],
      "sensitive": [],
      "unique": [],
      "change": [
        "generation"
      ],
      "members": []
    }
  ],
  "reservedRecordKeys": [
    "onSet",
    "onSetAll",
    "set",
    "toJSON",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "propertyIsEnumerable",
    "isPrototypeOf",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
    "__proto__",
    "constructor"
  ],
  "reservedEntityKeys": [
    "id",
    "createdAt",
    "updatedAt",
    "deletedAt",
    "destroy",
    "isDeleted",
    "equals",
    "onDestroy",
    "emit",
    "pullEvents"
  ],
  "identityKeys": [
    "id",
    "createdAt",
    "updatedAt",
    "deletedAt"
  ],
  "idStrategies": [
    {
      "name": "uuid7",
      "wire": "string"
    },
    {
      "name": "uuid",
      "wire": "string",
      "export": "Uuid"
    },
    {
      "name": "key",
      "wire": "string",
      "export": "Key"
    },
    {
      "name": "serial",
      "wire": "integer",
      "export": "Serial"
    }
  ],
  "repositoryActions": [
    {
      "action": "findById",
      "rule": "Always available: `id` is unique."
    },
    {
      "action": "findBy<Key>",
      "rule": "Only for a unique key: `id`, a key in the entity's `unique`, a field of a unique property (`slug`) or a unique key of a plugin (`email` of `authenticatable`). Gives the entity or undefined."
    },
    {
      "action": "findManyBy<Key>",
      "rule": "Only for a key that is not unique. Gives a list. For a key holding an entity, takes the entity or its id."
    },
    {
      "action": "create",
      "rule": "Takes an entity or the input that builds one."
    },
    {
      "action": "update",
      "rule": "Saves a changed entity. For a \"versioned\" entity, only when the stored version is still the one it read (else RepositoryConcurrencyConflict, 409), and the version goes up by one."
    },
    {
      "action": "delete",
      "rule": "Destroys an entity (soft delete)."
    },
    {
      "action": "restore",
      "rule": "Brings back a soft-deleted entity, by entity or id. Needs deletion \"soft\"."
    },
    {
      "action": "increment",
      "rule": "Adds numbers to keys of the entity in one atomic write: increment(id, { views: 1 }, { create? }). Only number keys in its \"change\"; create gives the input of the entity to create when the id holds none. Bumps the version of a versioned entity. Needs a provider with atomic increment (inMemory and drizzle)."
    },
    {
      "action": "count",
      "rule": "Counts the entities; takes an optional query to count only the matching ones."
    },
    {
      "action": "findMany",
      "rule": "Queries with { where?, orderBy?, limit?, offset? }. Needs no key."
    },
    {
      "action": "exists",
      "rule": "Tells whether some entity matches a query (true or false). Needs no key."
    },
    {
      "action": "findPage",
      "rule": "Gives { items, total, limit, offset } for a query (limit 20 by default). Needs no key."
    },
    {
      "action": "findCursor",
      "rule": "Gives { items, limit, next } for { where?, orderBy?, limit?, after? }: pages by position, `after` being the `next` of the page before. No offset and no total. Needs no key, and a provider that reads by cursor (inMemory and drizzle do)."
    },
    {
      "action": "explain",
      "rule": "Gives how a query would be read, { access: \"id\" | \"unique\" | \"index\" | \"scan\", index? }, without reading. Needs no key."
    },
    {
      "action": "forEachPage",
      "rule": "forEachPage(query, fn, { until? }) runs fn on each page of a findCursor query and gives { done, next?, pages, items }; until (a Date, epoch ms or a function) is checked between pages, and next is the after to resume from. Called from TypeScript, not a step. Needs no key, and a provider that reads by cursor."
    }
  ],
  "ensureKinds": [
    {
      "kind": "exists",
      "other": false,
      "rule": "Passes when value is neither undefined nor null."
    },
    {
      "kind": "absent",
      "other": false,
      "rule": "Passes when value is undefined or null."
    },
    {
      "kind": "true",
      "other": false,
      "rule": "Passes when value is exactly true."
    },
    {
      "kind": "false",
      "other": false,
      "rule": "Passes when value is exactly false."
    },
    {
      "kind": "equals",
      "other": true,
      "rule": "Passes when value equals other, structurally as in queries."
    },
    {
      "kind": "notEquals",
      "other": true,
      "rule": "Passes when value does not equal other, structurally as in queries."
    },
    {
      "kind": "lessThan",
      "other": true,
      "rule": "Passes when value < other. Both sides are finite numbers or both are Dates (compared by time); anything else throws InvalidUseCaseStep with invalid_comparison. A count guard is find <repo>.count + ensure lessThan the capacity."
    },
    {
      "kind": "atMost",
      "other": true,
      "rule": "Passes when value <= other. Both sides are finite numbers or both are Dates (compared by time); anything else throws InvalidUseCaseStep with invalid_comparison."
    },
    {
      "kind": "atLeast",
      "other": true,
      "rule": "Passes when value >= other. Both sides are finite numbers or both are Dates (compared by time); anything else throws InvalidUseCaseStep with invalid_comparison."
    },
    {
      "kind": "greaterThan",
      "other": true,
      "rule": "Passes when value > other. Both sides are finite numbers or both are Dates (compared by time); anything else throws InvalidUseCaseStep with invalid_comparison."
    }
  ],
  "exceptionLayers": [
    "schema",
    "property",
    "blueprint",
    "record",
    "entity",
    "use-case",
    "repository",
    "environment",
    "event",
    "command",
    "application",
    "output",
    "interface",
    "service"
  ],
  "coreExceptions": [
    "ApplicationAlreadyStarted",
    "ApplicationConflict",
    "ApplicationNotStarted",
    "CommandEventFailed",
    "ContractCallFailed",
    "DeletedEntity",
    "DuplicateApplicationDeclaration",
    "DuplicateOperation",
    "EntityHoldsFile",
    "Forbidden",
    "ImmutableEntityKey",
    "IncompatibleRecordPlugin",
    "IncompatibleUseCasePlugin",
    "InvalidApplicationDeclaration",
    "InvalidApplicationEnvironment",
    "InvalidBlueprintValue",
    "InvalidBlueprintVariant",
    "InvalidClientDeclaration",
    "InvalidCommandContext",
    "InvalidCommandDeclaration",
    "InvalidCommandEnvironment",
    "InvalidContractDeclaration",
    "InvalidEntityExpiry",
    "InvalidEntitySchemaVersion",
    "InvalidEnvironment",
    "InvalidEventPolicy",
    "InvalidFile",
    "InvalidFileOptions",
    "InvalidIdStrategy",
    "InvalidJsonData",
    "InvalidJsonSchema",
    "InvalidLogDeclaration",
    "InvalidMoneyAmount",
    "InvalidMoneyOptions",
    "InvalidOpenAPIModel",
    "InvalidOutputStage",
    "InvalidPropertyValue",
    "InvalidRecordDeclaration",
    "InvalidRecordJson",
    "InvalidRecordPlugin",
    "InvalidRecordValue",
    "InvalidRepositoryCursor",
    "InvalidRepositoryData",
    "InvalidRepositoryDeclaration",
    "InvalidRepositoryEntity",
    "InvalidRepositoryIncrement",
    "InvalidRepositoryQuery",
    "InvalidSchemaMigration",
    "InvalidStoredSchemaVersion",
    "InvalidTraceDeclaration",
    "InvalidUrlOptions",
    "InvalidUseCaseDeclaration",
    "InvalidUseCaseDependencies",
    "InvalidUseCasePlugin",
    "InvalidUseCaseStep",
    "InvalidWebhookSignature",
    "PasswordHasherRequired",
    "PropertyRequired",
    "ProviderNotBound",
    "PublisherNotBound",
    "RandomSourceRequired",
    "RecordPluginConflict",
    "RepositoryConcurrencyConflict",
    "RepositoryDeleteRestricted",
    "RepositoryEntityNotFound",
    "RepositoryIsFrozen",
    "RepositoryUniqueViolation",
    "RepositoryUsedOutsideApplication",
    "RepositoryWrittenOutsideApplication",
    "ReservedBlueprintKey",
    "ReservedEntityKey",
    "ReservedRecordKey",
    "SchemaLockMismatch",
    "ServiceNotBound",
    "ServiceOutsideExecution",
    "SyncVerifyUnsupported",
    "Unauthenticated",
    "UndeclaredBlueprintProperty",
    "UndeclaredRecordProperty",
    "UndeclaredStatus",
    "UnknownCommandOperation",
    "UnknownRecordPlugin",
    "UnknownUseCasePlugin",
    "UnregisteredApplicationReference",
    "UnregisteredRepositoryDependency",
    "UnregisteredUseCaseDependency",
    "UnstoredEntity",
    "UnsupportedIdentity",
    "UnusedUseCaseReplacement",
    "UseCaseAlreadyExecuted",
    "UseCaseEntityConflict",
    "UseCaseEntityNotFound",
    "UseCaseInvalidCredentials",
    "UseCaseUnavailable",
    "WebhookSecretMissing"
  ],
  "stages": [
    {
      "name": "openapi",
      "kind": "sink",
      "builtin": true
    },
    {
      "name": "select",
      "kind": "transform",
      "builtin": true
    }
  ],
  "policies": [
    {
      "name": "publishEvents",
      "builtin": true
    }
  ],
  "reservedDeclarationNames": [
    "Access",
    "App",
    "ApplicationAlreadyStarted",
    "ApplicationConflict",
    "ApplicationNotStarted",
    "Archivable",
    "Authenticatable",
    "BooleanProperty",
    "CommandEventFailed",
    "ContractCallFailed",
    "CreatedAt",
    "DateProperty",
    "DateTime",
    "DeletedAt",
    "DeletedEntity",
    "DuplicateApplicationDeclaration",
    "DuplicateOperation",
    "Email",
    "EntityHoldsFile",
    "EntityIdStrategy",
    "EntitySettings",
    "EntityUniqueKeys",
    "EntityVersion",
    "EventDefinition",
    "Exception",
    "ExceptionLayers",
    "ExpiresAt",
    "FileProperty",
    "Forbidden",
    "Id",
    "ImmutableEntityKey",
    "IncompatibleRecordPlugin",
    "IncompatibleUseCasePlugin",
    "Integer",
    "InvalidApplicationDeclaration",
    "InvalidApplicationEnvironment",
    "InvalidBlueprintValue",
    "InvalidBlueprintVariant",
    "InvalidClientDeclaration",
    "InvalidCommandContext",
    "InvalidCommandDeclaration",
    "InvalidCommandEnvironment",
    "InvalidContractDeclaration",
    "InvalidEntityExpiry",
    "InvalidEntitySchemaVersion",
    "InvalidEnvironment",
    "InvalidEventPolicy",
    "InvalidFile",
    "InvalidFileOptions",
    "InvalidIdStrategy",
    "InvalidJsonData",
    "InvalidJsonSchema",
    "InvalidLogDeclaration",
    "InvalidMoneyAmount",
    "InvalidMoneyOptions",
    "InvalidOpenAPIModel",
    "InvalidOutputStage",
    "InvalidPropertyValue",
    "InvalidRecordDeclaration",
    "InvalidRecordJson",
    "InvalidRecordPlugin",
    "InvalidRecordValue",
    "InvalidRepositoryCursor",
    "InvalidRepositoryData",
    "InvalidRepositoryDeclaration",
    "InvalidRepositoryEntity",
    "InvalidRepositoryIncrement",
    "InvalidRepositoryQuery",
    "InvalidSchemaMigration",
    "InvalidStoredSchemaVersion",
    "InvalidTraceDeclaration",
    "InvalidUrlOptions",
    "InvalidUseCaseDeclaration",
    "InvalidUseCaseDependencies",
    "InvalidUseCasePlugin",
    "InvalidUseCaseStep",
    "InvalidWebhookSignature",
    "Ip",
    "JsonProperty",
    "Key",
    "LogLevels",
    "Logger",
    "MASK",
    "Meta",
    "NumberProperty",
    "Ownable",
    "OwnerId",
    "Password",
    "PasswordHasherRequired",
    "Phone",
    "PlainPassword",
    "PropertyInput",
    "PropertyRequired",
    "ProviderNotBound",
    "Providers",
    "Publishable",
    "PublisherNotBound",
    "RandomSourceRequired",
    "RecordPluginConflict",
    "RepositoryConcurrencyConflict",
    "RepositoryDeleteRestricted",
    "RepositoryEntityNotFound",
    "RepositoryIsFrozen",
    "RepositoryOf",
    "RepositoryUniqueViolation",
    "RepositoryUsedOutsideApplication",
    "RepositoryWrittenOutsideApplication",
    "ReservedBlueprintKey",
    "ReservedEntityKey",
    "ReservedRecordKey",
    "Route",
    "SchemaLockMismatch",
    "SchemaProperty",
    "Serial",
    "SerialKey",
    "ServiceNotBound",
    "ServiceOf",
    "ServiceOutsideExecution",
    "Slug",
    "State",
    "Std",
    "StdEventPolicies",
    "StdRecordPlugins",
    "StdStages",
    "StdUseCases",
    "StringProperty",
    "SyncVerifyUnsupported",
    "Taggable",
    "Text",
    "TextKey",
    "Unauthenticated",
    "UndeclaredBlueprintProperty",
    "UndeclaredRecordProperty",
    "UndeclaredStatus",
    "UnknownCommandOperation",
    "UnknownRecordPlugin",
    "UnknownUseCasePlugin",
    "UnregisteredApplicationReference",
    "UnregisteredRepositoryDependency",
    "UnregisteredUseCaseDependency",
    "UnstoredEntity",
    "UnsupportedIdentity",
    "UnusedUseCaseReplacement",
    "UpdatedAt",
    "Url",
    "UseCaseAlreadyExecuted",
    "UseCaseEntityConflict",
    "UseCaseEntityNotFound",
    "UseCaseInvalidCredentials",
    "UseCaseUnavailable",
    "Uuid",
    "UuidKey",
    "WebhookSecretMissing",
    "applicationOf",
    "blueprintBuilderOf",
    "blueprintOf",
    "blueprintPluginOf",
    "checkJsonSchema",
    "clientOf",
    "commandBuilderOf",
    "commandOf",
    "configure",
    "consoleLogProvider",
    "contractOf",
    "currencyDecimals",
    "entityBuilderOf",
    "entityOf",
    "enumOf",
    "environmentOf",
    "eventOf",
    "eventPolicyOf",
    "exceptionOf",
    "fetchTransport",
    "fileOf",
    "guard",
    "handlerTransport",
    "hasPlugin",
    "idOf",
    "implementationOf",
    "inMemoryProvider",
    "isCommand",
    "isContract",
    "isEntity",
    "isEntityClass",
    "isIdStrategy",
    "isIdValue",
    "isOutput",
    "isProviderFactory",
    "isService",
    "isUseCase",
    "isUseCaseCatalog",
    "isUseCaseClass",
    "isUseCasePlugin",
    "jsonLogProvider",
    "jsonOf",
    "jsonSchemaIssues",
    "jsonSchemaOf",
    "listOf",
    "logFrom",
    "logProviderOf",
    "memoryLogProvider",
    "memoryTracer",
    "moneyFromDecimal",
    "moneyOf",
    "moneyToDecimal",
    "openapi",
    "operationOf",
    "optionalOf",
    "outputOf",
    "pluginsOf",
    "propertyInputOf",
    "propertyOf",
    "providerFrom",
    "providerOf",
    "providersOf",
    "publishEvents",
    "recordBuilderOf",
    "recordJsonOf",
    "recordNameOf",
    "recordOf",
    "recordPluginCatalogOf",
    "recordPluginOf",
    "remoteServiceOf",
    "repositoryOf",
    "resetApplication",
    "resetRuntime",
    "resourceOf",
    "select",
    "serviceOf",
    "stripUndeclared",
    "toOpenAPI",
    "transformOf",
    "useApplication",
    "useCaseCatalogOf",
    "useCaseOf",
    "useCasePluginOf",
    "variantOf",
    "withRuntime",
    "withStatus",
    "wrapProvider"
  ],
  "useCases": [
    {
      "name": "create",
      "version": "1.0.0",
      "description": "Builds an entity from the input (its keys, less the identity; an entity it holds by id) and stores it.",
      "actions": [
        "create"
      ],
      "plugins": [],
      "options": [
        "as",
        "owner",
        "omit",
        "computed",
        "values",
        "relations",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "get",
      "version": "1.0.0",
      "description": "Gives the entity of an id.",
      "actions": [
        "findById"
      ],
      "plugins": [],
      "options": [
        "as",
        "owner"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "list",
      "version": "1.0.0",
      "description": "Gives a page of entities: { items, total, limit, offset }.",
      "actions": [
        "findPage"
      ],
      "plugins": [],
      "options": [
        "owner",
        "where",
        "orderBy",
        "maxLimit"
      ],
      "ids": {
        "input": [],
        "response": [
          "items[].id"
        ]
      }
    },
    {
      "name": "update",
      "version": "1.0.0",
      "description": "Changes the change keys the input gives, leaving the others as they are, and stores the entity.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [],
      "options": [
        "as",
        "owner",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "delete",
      "version": "1.0.0",
      "description": "Deletes the entity of an id, hard or soft as the repository declares, and gives it.",
      "actions": [
        "findById",
        "delete"
      ],
      "plugins": [],
      "options": [
        "as",
        "owner",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "restore",
      "version": "1.0.0",
      "description": "Brings back the soft-deleted entity of an id; for a repository with soft deletion and the restore action.",
      "actions": [
        "restore"
      ],
      "plugins": [],
      "options": [
        "as",
        "owner",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "publish",
      "version": "1.0.0",
      "description": "Publishes the publishable entity of an id and stores it.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [
        "publishable"
      ],
      "options": [
        "as",
        "owner",
        "set",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "unpublish",
      "version": "1.0.0",
      "description": "Makes the publishable entity of an id a draft again and stores it.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [
        "publishable"
      ],
      "options": [
        "as",
        "owner",
        "set",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "archive",
      "version": "1.0.0",
      "description": "Archives the archivable entity of an id and stores it.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [
        "archivable"
      ],
      "options": [
        "as",
        "owner",
        "set",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "unarchive",
      "version": "1.0.0",
      "description": "Makes the archived entity of an id active again and stores it.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [
        "archivable"
      ],
      "options": [
        "as",
        "owner",
        "set",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "tag",
      "version": "1.0.0",
      "description": "Adds tags to the taggable entity of an id and stores it.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [
        "taggable"
      ],
      "options": [
        "as",
        "owner",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "untag",
      "version": "1.0.0",
      "description": "Removes tags from the taggable entity of an id and stores it.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [
        "taggable"
      ],
      "options": [
        "as",
        "owner",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "register",
      "version": "1.0.0",
      "description": "Stores an authenticatable entity built from the input, its password given plain and stored as a hash, unless the email is taken.",
      "actions": [
        "findByEmail",
        "create"
      ],
      "plugins": [
        "authenticatable"
      ],
      "options": [
        "as",
        "owner",
        "omit",
        "values",
        "relations",
        "takesTokenKeys",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "login",
      "version": "1.0.0",
      "description": "Gives the authenticatable entity of an email when the password matches, with a token (and a refresh token) for it when the option token is given; with the option sessions, it stores a session for the device, which the refresh token names.",
      "actions": [
        "findByEmail"
      ],
      "plugins": [
        "authenticatable"
      ],
      "options": [
        "as",
        "token",
        "sessions"
      ],
      "ids": {
        "input": [],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "changePassword",
      "version": "1.0.0",
      "description": "Changes the password of the authenticatable entity of an id, when the current password given matches, and stores it; with token.versionFrom, then adds 1 to its token version, so that no refresh token issued before refreshes.",
      "actions": [
        "findById",
        "update"
      ],
      "plugins": [
        "authenticatable"
      ],
      "options": [
        "as",
        "owner",
        "token",
        "before",
        "after",
        "dependencies",
        "throws"
      ],
      "ids": {
        "input": [
          "id"
        ],
        "response": [
          "item.id"
        ]
      }
    },
    {
      "name": "refresh",
      "version": "1.0.0",
      "description": "Exchanges a refresh token issued by login for a new token and a new refresh token, for the entity it names, if it still exists (and, with token.versionFrom, if the version it carries is the stored one; with token.rotate, it adds 1 to it, so a refresh token is used once; with sessions, it uses the session of the token once and ends it when a refresh token is used again). Experimental.",
      "actions": [
        "findById"
      ],
      "plugins": [],
      "options": [
        "token",
        "sessions"
      ],
      "ids": {
        "input": [],
        "response": []
      }
    },
    {
      "name": "logout",
      "version": "1.0.0",
      "description": "Gives an empty token and refresh token: a route whose setCookie sends them removes the cookies. With token.versionFrom, it first adds 1 to the token version of the caller, so that no refresh token issued before refreshes; an access token stays valid until it expires. With sessions, it takes the refresh token and ends its session only. Experimental.",
      "actions": [],
      "plugins": [],
      "options": [
        "owner",
        "token",
        "sessions"
      ],
      "ids": {
        "input": [],
        "response": []
      }
    }
  ]
}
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

