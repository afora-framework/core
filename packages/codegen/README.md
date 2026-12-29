# @afora/codegen

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

Entries: `./chunks` experimental.

<!-- maturity:end -->

Describe a domain in an `afora.json` and generate the idiomatic [`@afora/core`](../../README.md) TypeScript for it: the code someone would write by hand (`blueprintOf`, `entityOf`, `recordOf`, `repositoryOf`, `environmentOf`, `applicationOf`), committed, readable and reviewable. It is codegen, not interpretation at runtime. The inverse works too: `extractSpec(app)` gives the `afora.json` of an `Application`. The workflow, the catalogs and the limitations are collected in the [afora.json guide](../../docs/afora-json.md); the quick start of the [README](../../README.md#the-same-app-as-an-aforajson) is a complete example.

```bash
bun add @afora/core typebox
bun add -d @afora/cli               # the afora command line, which brings @afora/codegen
# or: npm install @afora/core typebox && npm install -D @afora/cli
```

`@afora/core` and TypeBox (`typebox: ^1`) are peer dependencies. Generated files use the application's dependencies; codegen does not generate a package manifest. The commands below run as `afora <command>` with [`@afora/cli`](../cli/README.md), and as `afora-codegen <command>`, the binary of this package, with the same arguments and output ([command line](../../docs/cli.md)).

```bash
afora-codegen check [afora.json] [--out dir] [--providers module] [--stages module] [--no-discover]  # validate, and the pin of the remotes (no network)
afora-codegen generate [afora.json] [--out dir] [--check] [--max-bytes n] [--timeout ms] [--providers module] [--stages module]  # write the code into output.dir and pin the remotes; --check fails on drift
afora-codegen extract src/app.ts#App [--import provider=./db.ts#provider] > afora.json
afora-codegen schema lock src/app.ts#App [--out afora.lock.json] [--force]             # write the schema lock
afora-codegen schema check src/app.ts#App [--lock afora.lock.json]                     # CI: fail on a stale lock
afora-codegen validators [afora.json | src/app.ts#App] [--out dir] [--allow-skipped]     # validators for a client
afora-codegen client --from <url | afora.json> [--out dir] [--max-bytes n] [--timeout ms] [--allow-skipped] # a typed client of the contracts
afora-codegen add <formula> --to <Entity> [--access json] [--dry] [--yes] # what a formula gives, then write it
afora-codegen eject <formula> --from <Entity> [--only part] [--dry] [--yes] # write what a formula gives as declarations
afora-codegen explain <Entity> [afora.json] # where each part of an entity comes from
afora-codegen diagram [afora.json | src/app.ts#App] [--view operations] [--format plantuml] # draw it
afora-codegen init [--agent claude|agents|cursor|codex] [--app src/app.ts#App] [--dry-run] [--force] # set up an agent
```

`extract` imports the file, so use Bun (or Node >= 22.18, type stripping on by default) for TypeScript files. The CLI runs on Node >= 22 or Bun.

## The spec

Repository `actions` also accept the queries `findMany`, `exists`, `findPage` and `findCursor` (they need no key; `count` takes an optional query at runtime), generated and extracted like the others.

**Providers.** `provider` at the top of the spec sets the provider of the application, and a repository may declare its own:

```json afora
{
	"version": 1,
	"name": "accounts",
	"provider": "inMemory",
	"repositories": {
		"Users": {
			"entity": "User",
			"actions": ["findMany", "findPage", "create"]
		},
		"Audit": {
			"entity": "Entry",
			"actions": ["create"],
			"provider": {
				"use": "drizzle",
				"options": { "db": { "import": "./db.ts#db" } }
			}
		}
	}
}
```

A provider is `"inMemory"` (`inMemoryProvider()` of `@afora/core`, built in), `{ "use": "<catalog name>", "options": {...} }` (generated as `drizzleProvider({ db })`) or `{ "import": "./db.ts#provider" }` (a provider created by hand, generated as a named import). Options recurse over JSON values and `{ "import": "./x.ts#y" }` references, which become named imports; imports are relative to the output directory (or a package), and the validator never evaluates them. Issues: `unknown_provider` (a name outside the catalog), `invalid_provider` (wrong shape or a non-JSON option), `invalid_import` (not `module#exportName`) and `invalid_provider_catalog` (a bad catalog entry).

**Named providers.** The top-level `providers` declares providers by camelCase key, and a repository (or the top-level `provider`) names one with a string:

```json afora
{
	"version": 1,
	"providers": {
		"main": "inMemory",
		"audit": { "import": "./audit.ts#audit" }
	},
	"provider": "main",
	"repositories": {
		"AuditLogs": {
			"entity": "AuditLog",
			"actions": ["create"],
			"provider": "audit"
		}
	}
}
```

It is generated as `providers.ts` (`export const Providers = providersOf({ ... })`), with `provider: Providers.audit` in `repositories.ts` and `providers: Providers, provider: Providers.main` in `application.ts`. Each value is a provider as above, never a key. A key is camelCase and not `"inMemory"` (`invalid_provider_key`); a string that is neither `"inMemory"` nor a key is `unknown_provider`, and the message lists the keys; one key declared by this spec and a spec it extends is `provider_conflict`. Keys of a spec extended directly can be named. Extraction gives the keys back, and a provider of `providers` created without `providerOf` needs the import key `providers.<key>`.

External providers are not part of `afora.json`: the catalog is a codegen option, `{ providers: [{ name: "drizzle", module: "@acme/drizzle", export: "drizzleProvider" }] }`, passed to `validateSpec(spec, extended, options)` and `generate(spec, extended, options)`. The CLI reads it from the `"afora"` field of the package.json of each package the project depends on (`discoverCatalog`, below), and from a module given with `--providers <module>` (exporting `providers`, or as the default export, an array of such entries), which adds to it. `module` is a package or a path relative to the output directory and `export` is the factory, called with the options object (omitted when there are none). An entry with `tables: { export, module?, dialect }` also makes the tables of the provider: one call of `export` per entity stored through it, `<export>(Entity, { dialect, indexes })` with the `indexes` of its repositories, in `schema.ts` for one dialect (given to the provider as `tables` when its options have none) or in `schema.<dialect>.ts` for each of several (`schema.pg.ts` for `postgres`), where the provider needs `tables` of your own. See [`@afora/drizzle`](../drizzle/README.md#codegen-and-extraction). Normalization treats `"inMemory"` as `{ "use": "inMemory", "options": {} }`, and never treats an omitted provider as a shared one: a repository without `provider` uses the application's.

Extraction reads `app.describe()`. A provider created with `providerOf({ name, options, create })` comes back as `"inMemory"` or `{ use, options }`; the options are the JSON ones given to `providerOf` (a value that was an import reference when generating is not recovered). A provider created without `providerOf` is opaque and needs `extractSpec(app, { imports: { provider: "./db.ts#provider" } })` (the application's) or `{ "repositories.Users.provider": ... }`, in the CLI `--import key=./file.ts#name`; without it extraction throws an `ExtractionError` naming the key instead of defaulting to memory.

Repositories accept `"deletion": "hard" | "soft"`. The default is `"hard"`; `"soft"` retains rows with `deletedAt` and hides them from reads, counts and relations. Extraction preserves `"soft"`; normalization omits explicit `"hard"` as the default. Invalid values produce an `invalid_deletion` issue.

Repositories accept `"indexes": { "<name>": { "where": [keys], "orderBy"?: key } }` and `"scans": "allow" | "warn" | "reject"` (default `"allow"`), and the action `explain`; see [Indexes and query cost](../../docs/afora-json.md#indexes-and-query-cost). Unknown keys produce `unknown_index_key`, other invalid indexes `invalid_index`. They also accept `"parents": { "<key>": { "repository": name, "onDelete": "cascade" | "restrict" } }`, the repositories whose `delete` deletes or is refused by their entities; see [Parents](../../docs/afora-json.md#parents). And `"scope": { "key", "context" }`, which keeps the rows of each tenant apart; see [Tenants](../../docs/afora-json.md#tenants).

`blueprint` and `options` are valid field names in records and entities. Their instance metadata lives under the core's `Meta` symbol; the JSON spec and class statics keep their existing shape.

<!-- docs:code generate: fields -->
```jsonc afora
{
	"$schema": "./node_modules/@afora/codegen/afora.schema.json",
	"version": 1,
	"name": "blog",
	"output": { "dir": "src/domain" },
	"properties": {
		"Age": {
			"base": "integer",
			"with": { "min": 0, "max": 150, "description": "In years" }
		},
		"Status": { "enum": ["draft", "published"] }
	},
	"blueprints": {
		"Address": {
			"fields": {
				"street": "string",
				"zip": { "type": "string", "with": { "pattern": "^\\d{5}-\\d{3}$" } }
			}
		}
	},
	"entities": {
		"User": {
			"fields": {
				"name": "text",
				"email": "email",
				"slug": "slug",
				"password": "password",
				"age": "Age?",
				"address": "Address",
				"tags": "string[]"
			},
			"unique": ["email"],
			"change": ["name"]
		},
		"Post": {
			"fields": {
				"title": "text",
				"status": "Status",
				"author": "User",
				"coauthors": "User[]"
			}
		}
	},
	"environments": {
		"Database": { "fields": { "DATABASE_URL": "url", "PORT": "integer" } }
	},
	"repositories": {
		"Users": {
			"entity": "User",
			"actions": ["findById", "findByEmail", "create", "update"],
			"environments": ["Database"]
		},
		"Posts": {
			"entity": "Post",
			"actions": ["findById", "findManyByAuthor", "create"],
			"relations": ["Users"]
		}
	}
}
```

Generated (`src/domain/entities.ts`):

<!-- docs:code excerpt: fields/src/domain/entities.ts -->
```ts
// Generated by @afora/codegen from afora.json. Do not edit.

import { blueprintOf, entityOf, listOf, optionalOf } from "@afora/core";
import { Address } from "./blueprints";
import { Age, Status } from "./properties";

export class User extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		email: ctx.email,
		// ...
		age: optionalOf(Age),
		address: Address,
		tags: ctx.list.string,
	})),
	{
		name: "User",
		unique: ["email"],
		change: ["name"],
	},
) {}
```

**Fields.** A string is a shorthand: `"email"`, `"Age?"` (optional), `"string[]"` (list), `"User[]?"` (optional list). The object form is `{ "type", "optional", "list": true | { "minItems", "maxItems" }, "with": {...} }`, `{ "enum": [...] }`, `{ "fields": {...} }` (a nested object) or `{ "variant": { "key", "of" } }` (one of several objects, see [Variant fields](../../docs/afora-json.md#variant-fields)). Lowercase names are Std properties (`email`, `text`, `integer`, ...), PascalCase names are declarations of the spec. `with` is `Property.with` / `ctx.<property>(options)` and only takes the options valid for the type (`pattern` is not valid for an `integer`).

**Schema evolution.** A type or enum field (not a list) takes `"fill"`, the value a repository gives the key when a stored row lacks it (unlike `with.default`, the demo value), and `"renamedFrom"`, the key that held it in older rows: `{ "enum": ["pt", "en"], "fill": "pt" }` is generated as `ctx.enumOf(["pt", "en"]).with({ fill: "pt" })`, `{ "type": "text", "renamedFrom": "name" }` as `ctx.text({ renamedFrom: "name" })`. An entity takes `"schemaVersion"` (a positive integer), `"upgrade"` (`{ "2": { "import": "./upgrades#toV2" } }`, a hand-written step per version from 2 to `schemaVersion`, generated as an imported binding) and `"previousNames"` (identifiers other than its name). Issues: `invalid_option` (`schemaVersion`, a step outside `2..schemaVersion`, a previous name), `invalid_import` (a step that is not an import), `invalid_field` (`fill`/`renamedFrom` on a list, a `renamedFrom` that is not an identifier), `invalid_enum` (a `fill` outside the enum). Extraction gives them back; an upgrade step needs the import key `entities.<Name>.upgrade.<n>`. See [Schema evolution](../../docs/schema-evolution.md).

Run the `schema` commands with `bunx --bun`: they import the application, and Node does not resolve the relative imports of the generated code. `afora-codegen schema lock` writes `afora.lock.json` (`schemaLockOf(app.describe())` of `@afora/core`), to commit. It refuses to replace a lock when a change needs a declaration the code lacks (a `fill`, `renamedFrom`, `previousNames` or `upgrade` step) or an entity needs a higher `schemaVersion`, unless `--force`. `afora-codegen schema check` is the CI check: it fails when the lock is stale (any change from `diffSchemas`, each printed), when a declared change is not satisfied, when an entity of the lock is gone without `previousNames` or its `schemaVersion` went down, and prints a stub for each missing step:

```text
Entry:
	schemaVersion: 2,
	upgrade: {
		2: (data) => ({ ...data /* locale: ... */ }),
	},
```

**Declarations.** `properties` are `{ base, with?, optional? }`, `{ enum, name?, default? }` or `{ opaque: true, ref?, import }` (a hand-written property, imported relative to the output directory instead of recreated). `blueprints` and `environments` have `fields`. `records` and `entities` have `fields`, `sensitive`, `unique`, `change`, `plugins` (`authenticatable`, `taggable`, ...) and `implementation`, and entities `events`, `versioned`, `expires`, `schemaVersion`, `upgrade`, `previousNames`. `implementation` is `{ "import": "../handlers/booking#Booking" }`, a class written by hand that extends the generated `<Name>Base` (see below). Each is generated with its key as its declared `name` (`entityOf(blueprint, { name: "User" })`), so providers that find a table by name keep working when the application is minified. `repositories` have `entity`, `actions`, `provider`, `deletion`, `relations`, `environments`, `indexes`, `scans`, `parents` and `scope`. `exceptions` are `{ layer, message?, status? }` (`layer` is one of `ExceptionLayers`; the message is `"<Name>."` when omitted; `status`, 400 to 599, is the one outputs answer it with unless their `statuses` say another). The top-level `delivery` (experimental) says where the policy `outboxEvents` stores events; see [Event policies and publishers](../../docs/afora-json.md#event-policies-and-publishers). `jobs` and `queues` (experimental) name use cases that run later; see [Jobs and queues](../../docs/afora-json.md#jobs-and-queues). `schedules` (experimental) enqueues them by `every` or `cron`; see [Schedules](../../docs/afora-json.md#schedules). `subscriptions` (experimental) runs an operation when an event is raised; see [Subscriptions](../../docs/afora-json.md#subscriptions). `useCases`, `commands` and `outputs` are described below.

**Standard use cases.** `{ generic, repository, options?, description?, tags?, deprecated? }` is a use case of `StdUseCases` made for a declared repository, generated as `export const CreatePost = StdUseCases.context.create(Posts, { ... })`: its input, response, dependencies and steps follow the repository and its entity (see `docs/std-use-cases.md` of `@afora/core`). `catalog().useCases` lists them, with the `actions` the repository must have, the `plugins` the entity must have, the `options` each takes and the `ids`, the paths of its input and response that hold the id of its entity (`id`, `item.id`, `items[].id`); `useCaseIdsOf(spec, name)` resolves the ids of any use case of a spec with their wire type, `"string"` or `"integer"` (an entity given whole as `item.author.id`, an entity a standard use case takes by its id as `authorId`; see [Ids](../../docs/afora-json.md#ids)); `options.errors` names declared exceptions or core ones. The validator reports `unknown_generic`, `unknown_repository`, `generic_requires_action`, `generic_requires_plugin`, `invalid_generic_option` (also `owner.key: "id"` on `create`/`register`, `owner` on `restore` without `exists`, a bad `maxLimit` or `relations`) and `generic_unavailable` (an `update` whose change keys an input could take are none, as when the only one is a sensitive `password`: use `changePassword`; or one holds the owner); what else an option asks of the entity beyond its keys is checked by the use case when the generated code loads (`UseCaseUnavailable`). Extraction gives the declaration back as written, with no import to map.

**Use cases.** `{ description?, tags?, deprecated?, input, response, context?, dependencies?, errors?, implementation }`. `input`, `response` and `context` are a blueprint name or `{ "fields": {...} }`; `dependencies` maps a key to a declared use case, repository or environment, to `"Logger"`, to `"CurrentDelivery"`, to a job (`"jobs.<name>"`, generated as `jobOf`), or to a service, a key of the top-level `services` (`{ "cache": { "import": "../services.ts#cache" } }`, the factory of each, generated as `applicationOf({ services })`; the use case gets `serviceOf<Awaited<ReturnType<typeof cache>>>("cache")`, see [Services](../../docs/afora-json.md#services)); `errors` lists declared exceptions or exceptions exported by `@afora/core` (`catalog().coreExceptions`). The implementation is either `{ "steps": [...] }`, the steps DSL (`find`, `ensure`, `build`, `change`, `invoke`, `create`/`update`/`delete`, `call`, `enqueue`, `run`, `cases`, `each`, `return`, each with an optional `when`; the same data as the TypeScript form, with class names for `build`/`ensure.error` and `{ "import": "./file.ts#fn" }` for `run.fn`), generated as a complete `class Register extends useCaseOf({ ..., strictSteps: true, steps: [...] }) {}` (TypeScript checks the references, args and values of the steps), or `{ "import": "../handlers/register#Register" }`, a hand-written class: the generated `register.use-case.ts` has `export abstract class RegisterBase extends useCaseOf({...}) {}` (re-exported by `use-cases.ts`), your class imports it from there, extends it and implements `execute`, and `application.ts` registers your class (`index.ts` re-exports it), refusing one that [declares another thing than the spec](../../docs/afora-json.md#a-class-is-checked-against-its-spec). Imports are relative to the output directory. Any use case can list an imported one as a dependency and `call` it: every use case a hand-written class needs (the base of each imported one, and each steps use case such a class depends on, directly or through other steps use cases) has a file of its own, `<kebab-name>.use-case.ts`, which never imports `use-cases.ts`, so `use-cases.ts` can import the hand-written classes. `ensure` and `when` take an [expression](../../docs/use-cases.md#expressions), [`when` and `cases`](../../docs/use-cases.md#conditions-and-cases) choose what runs, and [`each`](../../docs/use-cases.md#a-step-per-item) runs steps per item of a list (all experimental); a rule that needs more moves to `import` with the same declaration (see [When steps are not enough](../../docs/afora-json.md#when-steps-are-not-enough)). Step rules are validated, paths of `$input` and `$context` at any depth, with the codes the core uses in `InvalidUseCaseStep` (`unknown_step`, `invalid_reference`, `unbound_reference`, `unknown_key`, `unknown_dependency`, `unknown_action`, `write_in_find`, `undeclared_error`, `missing_return`, `misplaced_return`, `invalid_step_name`, `invalid_class`, `invalid_change_key`, `invalid_value`, `invalid_expression`, `invalid_step`) plus `unknown_exception`, `unknown_blueprint`, `invalid_import`, and `import_cycle` (a hand-written module holding several classes or functions that would import each other through the generated files) `file_collision` (two use cases with the same `<kebab-name>.use-case.ts`), and `generated_file` (an import whose module, resolved from `output.dir`, is a file the generator writes there, such as `./greet.use-case` or `./use-cases`: keep hand-written code out of those names). While the steps run, an ordering `ensure` whose operands are not two finite numbers or two `Date`s throws `InvalidUseCaseStep` with `invalid_comparison`; `catalog().ensureKinds` lists each kind of `ensure`, whether it takes `other`, and its rule.

**Commands.** `{ description?, tags?, context?, useCases, transaction?, environments?, events?, onEventError? }`, generated with `commandOf` in `commands.ts`. `useCases` maps an operation name (an identifier) to a declared use case (a hand-written one is imported from its handler); `context` is a blueprint name or `{ "fields": {...} }`. `transaction: true` runs each call in a transaction of the repositories' provider; the provider is unknown when the spec is validated, so this is checked when the code runs (`commandOf` throws `InvalidCommandDeclaration` for a provider without transactions), not by `validateSpec`; a use case of steps that reads, checks and then writes in a command without it is a warning of `specWarnings` (`read_then_write_without_transaction`). `environments` lists declared environments, generated as `environmentDependencies` (`command.env`, the event handlers and the use cases that declare them get their variables). `events` is `"after-commit"` (the default), `"manual"` or `{ "import": "./events.ts#dispatch" }` (a handler written by hand); `onEventError` is an import and only valid with `after-commit`. Normalization drops `transaction: false`, `environments: []`, `events: "after-commit"` and `tags: []`. Issues: `unknown_use_case`, `unknown_environment`, `duplicate_environment`, `invalid_use_cases`, `invalid_operation`, `wrong_kind`, `invalid_events`, `event_error_requires_after_commit`, `invalid_import`, `invalid_option`. Extraction reads `describe().commands` (`imports` keys `commands.<Name>.events` and `commands.<Name>.onEventError`, else `ExtractionError`).

**Outputs.** `{ commands, statuses?, pipe }`, generated with `outputOf` in `outputs.ts`. `commands` are declared commands; `statuses` maps an exception name (declared or exported by `@afora/core`) to a status from 400 to 599; `pipe` is a list of `{ "transform": name, "options"?: {...} }`, then at most one `{ "sink": name, "options"?: {...} }` as the last stage, or `{ "import": "./stages.ts#auth" }` for a stage written by hand. Options are JSON. Normalization drops empty `statuses` and `options`. Issues: `unknown_command`, `invalid_commands`, `duplicate_command`, `invalid_pipe`, `invalid_stage`, `unknown_stage`, `stage_kind_mismatch`, `sink_not_last`, `invalid_stage_options`, `invalid_statuses`, `invalid_status`, `unknown_exception`, `invalid_stage_catalog`. The stage catalog is a codegen option like the provider one: `{ stages: [{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" }] }` in `validateSpec(spec, extended, options)` and `generate(spec, extended, options)`, and `--stages <module>` (exporting `stages`, or a default export) in the CLI. `select` and `openapi` come from `StdStages` of `@afora/core` and are always available (`catalog().stages` lists them with their kind); `kind` is optional on an external entry and, when given, checks `transform` / `sink`. Extraction reads `describe().outputs` (`imports` key `outputs.<Name>.pipe.<index>` for a stage written by hand, or for a sink given hooks in code, such as `hono(options, { authenticator })`, which `describe()` marks `hooks: true`; without the mapping extraction throws instead of dropping the hooks).

A complete `afora.json` with exceptions, use cases with steps, a command and an output:

<!-- docs:code generate: steps -->
```json afora
{
	"version": 1,
	"name": "blog",
	"provider": "inMemory",
	"blueprints": {
		"RegisterInput": { "fields": { "name": "text", "email": "email" } }
	},
	"entities": {
		"User": {
			"fields": { "name": "text", "email": "email" },
			"unique": ["email"]
		}
	},
	"repositories": {
		"Users": { "entity": "User", "actions": ["findByEmail", "create"] }
	},
	"exceptions": {
		"UserAlreadyExists": { "layer": "use-case", "message": "Taken." }
	},
	"useCases": {
		"Register": {
			"input": "RegisterInput",
			"response": { "fields": { "user": "User" } },
			"dependencies": { "users": "Users" },
			"errors": ["UserAlreadyExists"],
			"implementation": {
				"steps": [
					{
						"find": "users.findByEmail",
						"args": ["$input.email"],
						"as": "existing"
					},
					{
						"ensure": "absent",
						"value": "$existing",
						"error": "UserAlreadyExists"
					},
					{
						"build": "User",
						"values": { "name": "$input.name", "email": "$input.email" },
						"as": "user"
					},
					{ "create": "users", "value": "$user", "as": "saved" },
					{ "return": { "user": "$saved" } }
				]
			}
		}
	},
	"commands": {
		"Accounts": {
			"tags": ["public"],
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
				{
					"sink": "openapi",
					"options": { "info": { "title": "Blog", "version": "1.0.0" } }
				}
			]
		}
	}
}
```

Generated `commands.ts` and `outputs.ts`:

<!-- docs:code excerpt: steps/src/domain/commands.ts, steps/src/domain/outputs.ts -->
```ts
export const Accounts = commandOf({
	name: "Accounts",
	tags: ["public"],
	useCases: { register: Register },
	transaction: true,
});

export const Api = outputOf({
	name: "Api",
	commands: [Accounts],
	statuses: { UserAlreadyExists: 409 },
	pipe: [
		select({ tags: ["public"] }),
		openapi({ info: { title: "Blog", version: "1.0.0" } }),
	],
});
```

`App.outputs.Api.build()` is the OpenAPI document. Names are shared by every kind of declaration, so a command cannot be called `Users` while a repository already is.

**Extending.** `"extends": ["../auth/afora.json", "@acme/auth"]` uses the declarations of other specs (a relative path to their `afora.json`, or a package that exports `./afora.json` and the generated code). With a project root (`resolveExtended(spec, file, { root })`, as `@afora/mcp` calls it), a package is looked up only in the `node_modules` of the project, never above it, in a package cache or the registry, and its spec, with what that spec extends, must really be inside `<root>/node_modules`, or inside `<root>` when the link in `node_modules` leads to a workspace member: that spec is read from its real path as one extended by a path. The same name for different declarations is a conflict; the same declaration reached twice is registered once. The generated `application.ts` extends their `App`.

**Output.** One file per kind in `output.dir` (`properties.ts`, `blueprints.ts`, `records.ts`, `entities.ts`, `environments.ts`, `repositories.ts`, `exceptions.ts`, `use-cases.ts`, `commands.ts`, `outputs.ts`), a `<kebab-name>.use-case.ts` for each use case a hand-written class needs, a `<kebab-name>.entity.ts` for each entity a hand-written class needs, a `<kebab-name>.record.ts` for each record with a hand-written class, `application.ts` with `export const App = applicationOf({...})` and `index.ts`, each starting with `// Generated by @afora/codegen from afora.json. Do not edit.`. Kinds that need each other share one file (no import cycles), and the code is formatted as Biome would.

**Entities with a class written by hand.** An entity with `implementation` is generated as `export class <Name>Base extends entityOf(...) {}` in `<kebab-name>.entity.ts`, its events bound to the base; the class it names extends the base (import it from that file) and is what repositories, fields and variants, `build` steps, `application.ts` and `index.ts` use. Every generated entity such a base needs through its fields, at any depth of blueprints and records, gets a `<kebab-name>.entity.ts` too and leaves `entities.ts`. Issues: `invalid_implementation`, `invalid_import`, `name_collision` (a declaration named `<Name>Base`), `file_collision` (two entities with one file name), `import_cycle` (a module that holds two classes where one names the other, an event handler or `upgrade` step in the module of the class, or a blueprint or record sharing its file with one the base needs while naming the entity) and `generated_file`. `describe()` marks such an entity `implementation: "class"` when its class declares members of its own; extraction then needs the import key `entities.<Name>`. A record with `implementation` is generated as `export class <Name>Base extends recordOf(...) {}` in `<kebab-name>.record.ts`, with the same issues at `records.<Name>`, and its class is what fields, lists, variants, entities, `application.ts` and `index.ts` use; extraction writes its `implementation` only when `imports` maps `records.<Name>`, and extracts it as before otherwise. See [Entities with methods](../../docs/afora-json.md#entities-with-methods).

**Validators for a client.** `afora-codegen validators` writes, in `<output.dir>/validators` or `--out`, one module per property, blueprint, record and entity (`<Name>Json` for the JSON of a record or an entity), per inline input and response of a use case (`<Name>Input`, `<Name>Response`), and a `runtime.ts` they share. They import neither `@afora/core` nor TypeBox, and give the same value or the same issues as the blueprints: 7.2 kB gzipped for the flat object of the benchmarks with its runtime, against 57.4 kB through `@afora/core/client`; the runtime is about 7 kB, and each validator adds 0.2 to 1.1 kB. They check and normalize a value; records, entities, `unique` keys and use cases stay on the server. An opaque property, a field that holds a record, a schema the runtime does not check and what uses them are reported, never left out in silence: the command exits `1` unless `--allow-skipped`. `generateValidators(spec, extended?, { dir? })` and `generateApplicationValidators(app, { dir? })` give the files and the issues without writing. See [Validators for a client](../../docs/client-validators.md).

**Notifications,** experimental. `notifications`, `notificationChannels` and `recipients` are validated, generated into `notifications.ts` (the project installs `@afora/notifications`) and extracted back. See [Notifications](../../docs/notifications.md#in-aforajson).

**A client of the contracts.** `afora-codegen client --from <url | afora.json>` writes, in `src/client` or `--out`, `contracts.ts` (a `contractOf` per use case with a route, with the blueprints, the JSON of the records and entities, and the exceptions it names) and `client.ts` (`client({ transport })`, `clientOf` of them all), importing only `@afora/core/client`. The URL is the `contracts` route an HTTP sink serves ([Outputs](../../docs/outputs.md#serving-the-contracts)); it is fetched as JSON (`https:`, or `http:` to the machine itself; a redirect only to the same origin), at most 1,000,000 bytes unless `--max-bytes` and 30 seconds unless `--timeout`, refused when it holds code (`remote_code`), and validated as any spec, with the catalog flags of `generate`; nothing is loaded or run from it, and it may not `extends` another spec. An answer that is not a 2xx, not JSON, too large, with code or invalid exits `1` and writes nothing. A use case the client cannot call (a standard one, one without a route) is reported, and the command exits `1` after writing the rest, unless `--allow-skipped`. A use case with no `implementation` is a contract: `generate` writes it as `contractOf`, and a command that names it or a use case that depends on it is a `contract_only` issue. `generateClient(spec, extended?, { dir?, providers?, stages?, policies?, services? })` gives the files and the issues without writing (a `GeneratedClient`), and throws `InvalidSpecError` for a spec that does not validate. See [Command line](../../docs/cli.md#afora-client).

**Deployed applications as services.** `"remotes": { "payments": { "spec": "https://payments.example.com/.afora/contracts", "baseUrl": "https://payments.example.com" } }` names another afora application by the URL of its contracts (or a JSON file of the project). `afora-codegen generate` is the command that reads it, through the fetch path of `client --from`: it refuses a document with code (`remote_code`), validates it, writes `remotes/<name>.contracts.ts` and a `remoteServiceOf` service in `remotes/<name>.ts`, binds it in `application.ts`, and pins the document with its sha256 in `afora.remotes.lock.json` beside the spec. `check` and `generate --check` read the pin, never the network, and print a diff for a file that differs. `generate(spec, extended, { remotes })` takes the pinned documents by remote name and reads nothing itself (`remote_unpinned` for a remote it was not given); `remoteDocumentsOfPin(remotes, text, pinName, command)` reads them from the text of a pin, `remotePinPath(specFile)` says where the pin is, `remoteDocumentIssues(document, name)` and `remoteCodeIssues(document)` check a document as data, `remoteSkippedIssues(remotes, documents)` lists the use cases a service leaves out, and `documentHash(document)` is the hash a pin holds. See [Deployed applications as services](../../docs/afora-json.md#deployed-applications-as-services).

**Experimental parts.** `check` warns once (`experimental_part`, exit code unchanged) for each experimental part or package entry a spec uses that its top-level `experimental` does not list; see [Experimental parts](../../docs/afora-json.md#experimental-parts). `generate`, `specWarnings` and the MCP server do not.

## API

<!-- docs:code context
import { App } from "./steps/src/domain/index.ts"; // the generated application

declare const projectDir: string; // your project path
-->
```ts
import {
	catalog,
	generate,
	validateSpec,
	specWarnings,
	extractSpec,
	normalizeSpec,
	loadSpec,
	writeGenerated,
	specSchema,
} from "@afora/codegen";

const { spec, extended } = await loadSpec("afora.json"); // also reads what it extends
const issues = validateSpec(spec, extended); // [{ path, code, message, suggestion?, fix? }], never throws
const warnings = specWarnings(spec, extended); // the same shape: advice, never an issue
const files = generate(spec, extended); // [{ path, contents }], deterministic
await writeGenerated(projectDir, files); // confined to the project, banner-checked
const again = extractSpec(App, { extends: { auth: "../auth/afora.json" } });
```

- `validateSpec(spec, extended?, { providers, stages, policies }?)` reports unknown references, name collisions, cycles, reserved and identity keys, `unique`/`sensitive`/`change` naming missing keys, repository action rules (`findBy<Key>` only for unique keys: `id`, `unique`, `slug` fields and unique plugin keys; `findManyBy<Key>` only for the others), `relations` that do not cover exactly the entities held at any depth, and `with` options invalid for the type. Each issue has a stable `code` ([Spec issue codes](../../docs/reference/spec-issue-codes.md)). When the name given was most likely meant to be one name (a Std property or declared type, a key, a field in `unique`, `sensitive` or `change`, the `entity` of a repository, a repository action, an exception in `errors` or `ensure.error`, a dependency, a step, an `ensure` kind, a `layer`, a stage, a provider or a service), the issue also has `suggestion`, that name, and its message ends with `Did you mean "<name>"?`. For a `$reference` whose first name binds nothing, `suggestion` is the whole reference with that name fixed (`"$input.id"` for `"$inptu.id"`). The rule is conservative: a name that differs only in case (across Std properties and declared types too, so `"Email"` gets `email`), else the only name within two edits (one edit for a name of three characters); a name of one or two characters gets a suggestion only when it differs in case; two names as close as each other give none; and a repository action is suggested only if it would pass (`findBy<Key>` for a unique key, `findManyBy<Key>` for another, nothing for a bare `findBy`), and so is an exception in `ensure.error` (only one the use case lists in `errors`).
- `repairSpec(spec, issues)` gives `{ spec, repaired }`: the spec with the `"safe"` fixes of the issues applied, and the issues they fixed. It never changes its input nor applies a fix to review; validate the result, as an issue may have hidden another. The rules are in [Fixes](../../docs/reference/spec-issue-codes.md#fixes).
- `specWarnings(spec, extended?, options?)` gives the warnings of a spec, in the shape of the issues and never throwing: what is valid, runs and type-checks, but most likely does not do what it means. A warning never makes a spec invalid: `validateSpec`, `generate` and the exit codes ignore them, and `check` and `generate` print them as `warning <path>: [code] message`. The rules: `tenant_from_header`, an operation that reaches a repository with a `scope` whose context key a sink takes from a header, and that `access.context` does not give nor `access.tenant` check ([tenants](../../docs/afora-json.md#tenants)); `holds_without_caller`, an operation of an output whose own steps ask for a scope of the caller (`ensure: "holds"`) while its `access` is absent or public, so the step always fails; `login_without_refresh_token`, a `login` whose `token` has no `refresh` while a `refresh` of the same entity exists; `previous_name_in_use`, an entity with a name another one lists in `previousNames`, both stored through the same provider; `auth_check_without_find_by_id`, an `auth.check` of a sink whose repository lists its `actions` without `findById`, or is not declared; `unknown_handled_exception`, a name in the `on` of the `catch` of a `try` that no known exception has; and `read_then_write_without_transaction`, at `commands.<Name>.useCases.<operation>`: a use case of steps that checks a value a `find` read (an `ensure` other than `exists` or `absent`, and not an `equals` or `notEquals` against `$context`, which checks the caller) and then writes (`create`, `update`, `delete`, `restore`), held by a command without `"transaction": true`, where two concurrent calls can both pass the check. `ensure absent` before a `create` is left alone, since a unique key holds it, and so is `ensure exists` before an `update`. A limit from `$context` (`ensure lessThan $used $context.quota`) is still warned about. A `call` is followed into a use case of steps or a standard one; code and a `run` function are not read. See [A count against a limit](../../docs/afora-json.md#a-count-against-a-limit).
- `checkSpec(spec, extended?, options?)` does it in one pass: `{ spec, extended, derived, notes, issues, warnings }`, `spec` and `extended` being the complete ones and the issues, warnings and notes told on the paths of the spec given.
- `loadSpec(path, options?)` reads a spec and what it extends. The root comes back as written and the extended ones complete; pass the catalogs (`{ providers, stages, policies }`) so that a provider known to isolate is known there too.
- `compileContract(contract, { answers?, sink?, isolates? })` compiles an HTTP contract (a Markdown table of routes, or a line per route) into declarations of an `afora.json`: `{ spec?, entities, assumptions, questions, unanswered, unknown, resend, left, routes }`. `spec` is absent while a question with no default has no answer. It is deterministic, and throws `InvalidContract` for a contract past its limits. See [From an HTTP contract](../../docs/agent-guide.md#from-an-http-contract).
- `specGraphOf(spec, extended?, options?)` gives the complete spec as a graph: a `Map` of `SpecNode` by id, each with its `kind`, `path`, `value`, the ids it refers to in `references`, and what it takes of the catalog in `uses` (`properties.email`). The id is the name of a declaration (`Event`), and the path of the rest (`jobs.sendReceipt`, `providers.main`, `delivery`). It never throws. `sliceOf(graph, id, { depth })` gives a node with what it refers to (`nodes`, to `depth` steps, 1 by default and `Infinity` for all it needs) and the ids one step further (`names`): it is valid on its own only when `names` is empty; `specOfNodes(nodes)` writes nodes as a part of an `afora.json`, those of an extended spec apart in `inherited`; `findNode(graph, name)` gives the ids a name may mean, or the closest names.
- `chunksOfSpec(spec, extended?, options?)`, of `@afora/codegen/chunks` and experimental, gives the declarations of the complete spec as chunks of text for the retrieval of [`@afora/rag`](../../docs/rag.md#chunks-of-a-project), with none of its values. Only this entry needs `@afora/rag`, an optional peer.
- `patchSpec(spec, patch)` gives the spec after a JSON Patch (RFC 6902, a list applied whole or not at all) or a JSON Merge Patch (RFC 7396, an object), and does not validate it. An `add` makes the collection it goes in, and a `move` never replaces a key. It throws `InvalidPatch` for a patch that is malformed, does not apply, is past its limits (100 operations, 200,000 characters) or names `__proto__`, `constructor` or `prototype` in a path or a key.
- `deriveSpec(spec, extended?, options?)` gives `{ spec, derived, notes }`: the spec with what it leaves out and its declarations already say, and each value filled in as `{ path, value, from }`, `from` being the paths it comes from. It is pure, never throws, and what the spec gives always wins; a spec that is valid without it derives nothing. Every function here that takes a spec derives it first, so calling it is only needed to see the result; deriving twice changes nothing. It fills in:
  - `relations` of a repository whose entity holds others, when each of those has exactly one repository;
  - `actions` of a repository, in the order of the catalog: what the standard use cases (and their options), the `find` and write steps and the repositories that name it in `relations` or `parents` (`findById`) and the `auth.check` of a sink (`findById`) use. Code is given its dependencies and does not show what it calls, so a repository that a hand-written use case, a use case with a `run` step, or the `dependencies` of a standard one name is left for the author to list, and so is one nothing uses;
  - the commands of an output that leaves `commands` out. Each use case no command holds becomes an operation of `<Entity>Commands`, named as the use case in camelCase (`CreatePost` is `PostCommands.createPost`). The entity is that of the repository of a standard use case, of the first write step, or of the first `find`; a use case in code goes by the only entity among the repositories it declares, then among the use cases it calls, and `AppCommands` takes the rest. The output serves the derived commands and nothing else: a command the spec declares or inherits is served only by an output that lists it. Without such an output no command is derived;
  - `transaction: true` on a derived command, where `read_then_write_without_transaction` would be a warning and all its repositories share one provider known to isolate: `inMemory`, or one whose catalog entry has `"isolatesTransactions": true`, as the default `provider` or as one key of `providers` (a provider written in a repository is an instance of its own). Anywhere else, and on a declared command, the warning stays;
  - the `statuses` of an output, from a `status` (400 to 599) on the declared exceptions. Core exceptions need none: the runtime gives them theirs.

  `notes` has the shape of the issues and says what to know of what is served: `command_not_served` (a declared command no output lists), `internal_use_case` (one that others call, or that a job runs by its name, and that has no `route`, so it is not served), `served_without_access` (every operation it serves with no `access`: each on its own when some use case of the spec, or of one it extends, declares an `access`, or a sink has `options.auth`; else one note on the output, naming them; `"access": { "public": true }` silences it; a derived command of an extended spec that an output lists is told the same way, at its entry of `commands`), `derived_name_taken` (the spec already uses the name `<Entity>Commands`, even for a command with some of these use cases: the others are not served, and no other name is made up), `derived_commands_shared` (several outputs leave `commands` out, and each serves every derived command), `use_case_not_served` (every output lists its commands, and a use case that would be served without them is in none) and, from `checkSpec` only, `owner_not_declared` (any authenticated caller can use an operation on an entity with an owner, and nothing in the spec compares the two; the `owner` option of a standard use case, a step that compares the two, or `scopes` in the `access` silences it; in steps it reads `findById` and the writes by an id of the input, not `findBy<Key>` nor `findMany`).

  The names are public, since a default route has them (`/post-commands/create-post`), and an unrelated edit can move one: renaming a use case or an entity, a new first write or `find` in its steps, another repository among the dependencies of one in code. Give a use case a `route`, or declare the command, to keep its path.
- `generate(spec, extended?, { providers, stages, policies }?)` throws `InvalidSpecError` (with `issues`) for an invalid spec.
- `discoverCatalog(root)` reads the catalogs the packages of a project declare, as JSON and without importing them: the `"afora"` field (`{ providers?, stages?, policies?, services? }`, entries as the flags take them, `module` defaulting to the package and a relative one being a path inside it) of the package.json of each package `root/package.json` lists in `dependencies` or `devDependencies`, found only in `root/node_modules` and only when it really is inside `root`, and of `root/package.json` itself. It gives a `DiscoveredCatalog`, a `CodegenOptions` whose entries carry their `package`, with `issues`: a field that is not an object (`invalid_afora_field`), a bad entry or a `module` that leaves its package, and a name two packages give (`invalid_provider_catalog`, `invalid_stage_catalog`, `invalid_policy_catalog`, `invalid_service_catalog`, naming both; neither is kept). `mergeCatalogs(discovered, given)` adds the catalogs of the flags, an entry of `given` replacing a discovered one of the same name (listed in `replaced`). See [Catalogs](../../docs/cli.md#catalogs).
- `@afora/codegen/cli` exports `main(argv)`, the command line of `afora-codegen` and of `afora` (`main(["check"])` gives the exit code), and `USAGE`. Importing it runs nothing.
- `catalog()` is read from `@afora/core` at runtime (`Std.properties`, `Std.factories`, `StdRecordPlugins`, the reserved keys): nothing is a list kept by hand.
- `catalogOf(options)`, experimental, is `catalog()` with the formulas of the `formulas` option, and the record and use case plugins they bring, each with its `package`.
- `extractSpec(app, { extends, outputDir, imports })` is the inverse of `generate`: `spec -> generate -> import -> extractSpec` gives back the same spec (`normalizeSpec` makes shorthand and object forms compare equal). Properties with custom handlers become opaque imports. Use cases: a steps use case comes back as steps (its `run` functions need `imports` `useCases.<Name>.run.<name>`), a hand-written `execute` as `{ import }` (`imports` `useCases.<Name>`), otherwise `ExtractionError` names the key. Commands and outputs come back as in the sections above. The input, response and context come back as the name of the registered blueprint (`describe().refs`) and as `{ fields }` when it was not registered, and an exception whose message is a function comes back without `message`, so generation gives it the default `"<Name>."`. Constructs the core does not describe (a `change` on a plugin key, the order of `plugins`) are not recovered.
- `writeGenerated(root, files)` writes only inside `root` (no `..`, no symlink out, nothing in `node_modules` or `.git`, however a case-insensitive file system spells them), overwrites and removes only files that carry the banner, and writes nothing if one is refused. A hand-written file that already has the name of a generated one (say `src/domain/greet.use-case.ts` once `Greet` is an `import` use case) is refused, never overwritten: the reason names the file and says to rename it, or the declaration the file is named after. `validateSpec` cannot see such a file (it reads no directory), only an import that points at a generated name (`generated_file`).
- `projectBoundaryIssues(spec, root)` is for a tool that takes a spec from someone it does not trust, as `@afora/mcp` does (the CLI trusts the spec of your repository and does not run it). It reports `outside_project` for every `{ "import" }` and `extends` that is not a file inside `root` or a package: a relative path that climbs out or goes through a symlink that leaves `root` (as written, and every file a runtime may load for it: `./x` is also `./x.ts`, `./x.js` is also `./x.ts`, a directory is also its `index.*` and the entry points of its `package.json`, an `extends` of a directory is its `afora.json`), an absolute path, a URL, a backslash, a percent-encoded character, a `?` or a `#` (a relative module must land inside `root` both as a path and as the URL a runtime resolves), a package path with a `.` or `..` segment, a module built into the runtime (`fs`, `child_process`, `bun`), and an `output.dir` in `node_modules` or `.git` (in any case, in a spelling a file system folds to them such as `node_moduleſ`, in a spelling Windows reads as them, with trailing dots or spaces, a stream suffix such as `::$INDEX_ALLOCATION` or a short name such as `NODE_M~1`, or through a link to one). `resolveExtended(spec, file, { root })` holds every spec extended by a path, at any depth, to the same rules from its own directory, its `output.dir` included (relative, no `..`, no root or drive on any platform, inside `root`), reads it only where it really is inside `root`, and throws `SpecLoadError` before reading what it extends. `boundaryIssues(spec, root, specDir)` checks one such spec, in `specDir`, by those rules, as `@afora/mcp` does before it writes a spec the root extends.
- `diagramOf(spec, { format, view, extended })` draws the application a spec describes as text, Mermaid (`format: "mermaid"`, the default) or PlantUML (`"plantuml"`). `view: "entities"` (the default) gives the entities and records with their keys, unique keys marked `UK`, sensitive keys marked `sensitive`, never with a value or an example, and the relations between them (a field that holds another one, the `parents` of a repository). `"operations"` gives the outputs, their commands, each use case with the route and `access` it declares, and the repositories, use cases, environments and services it uses and the errors it throws. `"events"` gives the events of the entities, the commands whose `events` (a policy, a handler or `"manual"`) takes them and the publishers they reach; a spec without events gives an empty diagram. It reads the normalized spec, so a spec and the extraction of the application generated from it draw the same, and the output is sorted and has no dates, so it can be committed and compared in CI. `DIAGRAM_VIEWS` and `DIAGRAM_FORMATS` list the values. The names of the nodes inside a diagram are not part of the contract; the views and the formats are. `afora-codegen diagram` prints it ([command line](../../docs/cli.md#afora-diagram)), and `afora_diagram` of `@afora/mcp` gives it to an agent.
- `previewFormulas(before, after, { before, after }, options?)`, experimental, gives what the formulas that `after` adds or changes give each entity (`{ formulas, api, issues, valid }`), the two objects being the specs each side extends; `previewText` prints it. `explainEntity(checked, name)` lists each part of an entity of a `checkSpec` result with where it comes from. They are `afora add` and `afora explain`.
- `diffApi(before, after, options?)` compares the API of two specs or two `describe()` outputs (`{ value, extended? }` each) and gives `{ changes, notes }`: what was added, removed and changed, and whether each change lets more callers through (`weaker`, `unknown`, `stronger`, `neutral`). `apiDiffFails(diff, "weaker" | "any")` is the gate and `apiDiffText(diff)` the text of `afora-codegen diff` ([command line](../../docs/cli.md#afora-diff)).
- `afora.schema.json` is the JSON Schema of the spec, for editors.

**Round trips.** `bun run test:roundtrip` (also run by CI beside `test:codegen`) proves both directions on complete applications, in `tests/roundtrip/`: specs that use every feature are generated, type-checked, linted, run and extracted back to the same normalized spec, and hand-written applications (with `execute`, `run` functions, an anonymous provider, a stage written by hand and function messages) are extracted with an `imports` map, generated and held to the same behavior functions as the original. An unmapped hand-written piece makes extraction throw an `ExtractionError` naming its key; an opaque property is the exception, it falls back to `./opaque`.

Generated code type-checks with TypeScript 5.5 or newer.
