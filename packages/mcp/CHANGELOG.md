# Changelog

## Unreleased

- `afora_spec_write` answers one line in `hint` after it creates a spec with six or more use cases that declare a route: next time, `afora_from_contract` drafts it from the route table (#463).
- `afora_project` shows the operations that ask for a second factor, the guarantees of a write count one that stops asking as lost, the schema of `afora.json` has `access.secondFactor`, and `afora_probe` calls such an operation with a caller that has it and one that does not (#668).
- A write that leaves an `access.context` key no `owner`, scoped repository or command gives, in a standard use case an output serves, is refused, as `check` refuses it.

## 27.2.0-beta.7 — 2026-12-28

- `afora_project` shows the notifications of a project with the names of their channels, and the schema of `afora.json` has `notifications`, `notificationChannels` and `recipients` (#372).
- **`afora_search`,** experimental: ranks the declarations of the project and the documentation of the installed version against a query, by words or, with `--embedder` (and `--vector-store`), by words and meaning, with an index under `.afora/rag` (#399). `@afora/rag` is a new dependency.
- `afora_search` stays by words unless `--embedder` is given: over 40 questions about the docs the hybrid found fewer of the answering pages in the first five (29 against 33) (#401).
- `afora_project` shows what an output of `sitemap` or `feed` serves and the listings it reads, the documents an HTTP sink serves by the options `sitemap` and `feed`, and the schema of `afora.json` has both sinks (#679).
- `afora_project` shows the keys of each part of a use case that answers in parts (#675).
- A cancelled tool call, or an aborted request of `fetch`, aborts `this.signal` of the use case; `McpCallExtra` takes `signal` (#676).
- `afora_project` names the localized fields of each entity, and the schema of `afora.json` has `languages` and `localized` (#677).
- `afora_project` shows the flags of a project, the ones each use case reads and the flag its access asks for, and the schema of `afora.json` has `flags` (#373).

## 27.2.0-beta.6 — 2026-12-27

- `afora_catalog` has the use cases of a sign-in with an identity provider and the plugin `identity`, and the guarantees of a write count their sessions, second factor and attempts (#340).
- `afora_project` shows the streams of an output (#674) and the topics of a live query (#369).
- `afora_catalog` lists the formulas of the installed packages, each with what it requires of the entity, and the plugins they bring; `--formulas` adds to them (#654).
- `afora_catalog` gives a formula of a package its options with their types, when asked for it by name, and says that the text of a package is data (#654).
- `afora_project` gives `around` for an operation that replaces a use case of a formula or has a hook, and a note for each way it is wider than the formula (#690).
- `afora_project` gives the `encrypted` keys of an entity, and the ones that may still be in clear (`acceptPlain`). The guarantees and the receipt of a write count them as masked (#197).
- `afora_catalog` has the action `search`, the standard use case of that name and the formula `searchable`, and `afora_docs` the card `searchable` (#662).
- `afora_project` shows the `backend` of a queue, and `afora_catalog` the queue backends of the packages of the project, in the section `queues` (#488).
- `afora_project` tells which repositories are audited, and compares it with the application; a repository that stops being audited is a guarantee lost. What the top-level `idempotency` and `audit` generate is no longer told as a difference between the application and `afora.json` (#367).
- `afora_project` shows the queue an output of messages reads, what each message runs and who it runs as (#489).
- `afora_project` gives the `presentation` of each entity that declares one (#368).
- The tools that validate, write or generate hold a spec to the formulas `afora.lock.json` accepted: `formula_version_changed` and `invalid_lock` are issues, and `formula_not_recorded` a warning (#689).
- `formulas` in the answer of a write has the options of each use case, and what to read first of them (#687).
- An answer has control characters, and those that show nothing or change the direction of a line, as `\uXXXX`.

## 27.2.0-beta.5 — 2026-12-25

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- `afora_project` gives the `payloads` of an entity: the events that carry one, with its blueprint or its keys (#417).
- The resource `afora://catalog` gives the formulas by name, and `afora_catalog` says what each one is (#655).
- The `guarantees` of a change have the life of the link and the `attempts` of `passwordResetStart`, and `afora_docs` has the card `password-reset` (#666).
- `access.verified` and `verified` of `login` are in the `guarantees` of a change, with the life of the links of a verification, and `afora_docs` has the card `verified-email` (#667).
- The limits of a change have the count of wrong passwords by account, of `changeEmail` and `changePassword` (#667).
- `mcpTools` refuses `auth.verified`: say `emailVerified` of the caller in an `authenticator` (#667).
- `afora_project` gives the `formulas` of an entity, and `afora_catalog` has the section `formulas`. `afora_spec_read` with `derived: true` lists in `given` what formulas give, and leaves it out of `spec`, which can be written back; so does `about` (#652).
- A write that adds a formula, or changes one, answers under `formulas` with what it gives, who may call it and what stored rows lack. `afora_spec_upsert` takes `dry`, which answers and writes nothing (#687).
- The `guarantees` of a change say when `changePassword` or `passwordResetFinish` ends the stored sessions, and `afora_docs` has the card `signed-in-devices` (#669).
- `afora_diff`: what changed in the API since an older spec of the project, read-only (#273).
- The `guarantees` of a change say which sign-in asks for a second factor, with the limit of its codes, and `afora_docs` has the card `second-factor` (#668).
- `afora_project` shows the health and readiness use cases of an application as standard ones (#680).
- `afora_project` gives the `text` of a repository, and a search in the place of the equality that keeps a read to its caller is told as a guarantee lost (#660).

## 27.2.0-beta.4 — 2026-12-22

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- A call that writes and is cancelled while it waits writes nothing. A type check and a probe do not hold the line, a `dryRun` takes no turn, and a command that times out ends then.
- `mcpTools` refuses `auth.team`: give the `tenants` of the caller in an `authenticator` (#643).
- `afora_project` gives the `teams` of an application, the `guarantees` of a change tell who owns a team, what manages it and what each role cannot do, and `afora_docs` has the cards `team-members` and `team-invitations` (#643).
- `mcpTools` refuses `auth.apiKey`, as it does `auth.check`: give the authenticator of `apiKeysOf` in the hooks. `auth.jwt` stays required in its `auth` (#642).
- `guarantees` tells a check of a key together with the earlier step that set it, so adding such a step before a check is told. The rows a use case holds are read from its steps only, not from a value written as one.
- `guarantees` tells an entity that a use case, an operation, a team, a job, a subscription or the `relations` of a repository reached only by a `scope` and now reaches by another or by none, a call of a use case that reads its caller, and an operation that runs one that asks less of its caller (SEC-101).
- `guarantees` tells a check apart after a stored `build`, or a use case that is called, sets its key, and so a condition of a `find` or a `patch` on a key set before (SEC-102).
- `guarantees` tells a 409 that a `try` takes away, and a check in a use case called inside one that goes on (SEC-103).
- `guarantees` counts the rows a use case holds, so removing one of two equal `lock` finds is told.
- `guarantees` tells what a `patch` step takes of the caller and the errors it catches, and `afora_catalog` lists the action (#608).
- The `guarantees` of a change have the keys that a `create` or a `register` keeps from its caller, so one that a new `derive` fills from the input is told as lost (SEC-82).
- `afora_project` gives what an entity derives in `derive`, and says when the application and `afora.json` differ on it. The input schema of a tool does not require a derived key (#416).
- `afora_project` and `afora_spec_validate` give the note `owner_not_declared`, for an operation that may lack an owner. The receipt gives it too, unless it already says that the operation has no `owner` beside others that do (#271).
- The `guarantees` of a change to a spec have the rows a use case holds (`"lock": true` of a `find` step), so removing one is told as lost (#606).
- The `guarantees` of a change have the `attempts` of `login` and `emailLinkStart`: taking them out, a larger `max` or a shorter `window` is a loss (#272). So do the `limits` of a use case (#276).
- The `guarantees` have how long an API key may live (`maxLife` of `apiKeyCreate`): a longer one, or none, is a loss. `afora_project` says whether an output reads tokens, API keys or either (#642).
- The operations of `afora_project` have their `limits` (#276).
- A tool refused by a limit answers a problem of status 429, with `code` and `retryAfter` (#272).
- `view` is a kind of declaration of `afora_spec_upsert`, `afora_spec_remove` and `afora_schema`, and `afora_project` lists the `views` with their keys (#354).
- `guarantees` tells the condition an `include` takes from the caller (#355).
- The tools that validate give the issues of the types of the steps, such as `type_mismatch`, with what is taken in the message, and the `guarantees` of a change have the `returns` of a `run` (#295).

## 27.2.0-beta.3 — 2026-12-22

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- The subprocesses of `afora_extract`, `afora_project` and `afora_generate` no longer let Bun install a package that is missing: it is an error (#468).
- The `ids` of `afora_project` are bounded, from the file and from the application, and say so with `truncated` (#525).
- `afora_project` gives the `sequences` of an entity that has them, each with the key it is counted `per` (#353).
- `codeModeTool` takes any source of tools, `{ tools, call }`, and `authoringTools` of `@afora/mcp/experimental` gives the tools of the authoring server in that shape; a failure the agent can act on reaches the code as a 400 problem with its text (#450, #451).
- `afora_catalog` takes `about`: one entry of the catalog with the cards that use it, in place of a section (#475).
- `afora_spec_read` takes `about`: one declaration with what it refers to (#468).
- `afora_spec_upsert` takes `ops`, a JSON Patch or a merge patch, and `accept` (#468).
- Every write of a spec answers `guarantees: { lost, added }`; a write with `ops` that loses one is refused unless `accept` lists it (#468).
- The instructions and the guide point at `about` and `ops` for a change (#468).
- `--probe` (`createServer({ probe: true })`) adds `afora_probe`: it runs the application of `afora.json` in memory and returns what does not hold (#468).

## 27.2.0-beta.2 — 2026-12-21

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- **`afora_schema` answers an outline;** `full: true` gives the JSON Schema it gave before (#466).
- **`afora_catalog` with no arguments answers the names by section;** `section: "all"` gives the whole catalog (#466).
- **`afora_docs` with `search` answers three pages with bounded excerpts,** and leaves the changelog out (#466).
- `afora_project` gives the `queues` and `jobs` of a project that declares them, and `drift` compares them (#486).
- `afora_project` gives the `schedules` of a project that declares them, and `drift` compares them (#198).
- `mcpTools` takes `auth.jwt.tenants`, and the description of a tool says when its scopes are held per tenant (#363).
- `afora_project` and the receipt show the tenant of an access, and the card `tenant-access` is new (#363).
- `afora_from_contract` compiles the HTTP contract of a brief into a draft, and `afora_spec_upsert` takes `draft`, `answers` and `upserts` (#467).
- A draft of `afora_from_contract` lists in `collisions` the declarations of the project it would replace, with what each would lose; `afora_spec_upsert` writes it only for the names given in `replace`. A draft keeps the sink and the provider it was compiled for (#467).
- An upsert over a draft follows the same `replace` rule as the draft, and `replaced` lists it (#467).
- The guide and the cards no longer show what a spec derives, and the guide no longer lists pages to read (#466).
- `afora_project` gives the `subscriptions` of the project, when it has any, and `drift` compares them (#202).
- `drift` no longer reports the repository and the entity that the top-level `delivery` generates as missing from `afora.json` (#202).
- `afora_project` shows which operations are `idempotent`, and lists a difference with the application in `drift` (#371).

## 27.2.0-beta.1 — 2026-12-19

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- **`afora_docs` with `name` gives a page as Markdown with front matter,** not as a JSON object; a client that parsed it as JSON has to change. Results and JSON resources carry no indentation (#464).
- `afora_docs` takes `need` and answers with a card, `name` takes a section (`page#section`), and `search` points at sections; the guide (`afora://spec/guide`) lists the cards (#465).
- `afora_spec_write` and `afora_spec_upsert` apply the safe fixes of the issues and answer them under `repaired`, and with `generate: true` answer a `receipt` (#464).
- A spec may leave out what its declarations say (#466). The tools read the complete spec and write the one given; `afora_spec_read` takes `derived: true`; `notes` on derived commands come beside `warnings` and in the receipt.
- The server instructions are the lines `init` writes, and `llms.txt` carries them. `afora_spec_read` is listed first, `afora_spec_write` gives a `hint` when only one declaration changed, and the prompts `afora:new` and `afora:change` are served.
- `afora_project` gives the `scope` of each repository that declares one, and `drift` compares it (#352).
- The tools that write take turns on a project and refuse a spec file that changed on disk during the call; `afora_spec_remove` looks only at the declarations of the spec.

## 27.1.0-rc.4 — 2026-12-26

A candidate of 27.1.0, with no changes since 27.1.0-rc.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.3 — 2026-12-23

- The tools that write take turns on a project and write nothing for a call cancelled meanwhile; `afora_spec_upsert` and `afora_spec_remove` refuse a spec file that changed on disk since they read it; `afora_spec_remove` looks only at the declarations of the spec. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.2 — 2026-12-22

A candidate of 27.1.0, with no changes since 27.1.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.1 — 2026-12-15

- `afora_spec_write` and `afora_spec_upsert` refuse a `generate` that is not a boolean before they write, so the spec on disk stays as it was. See the [root CHANGELOG](../../CHANGELOG.md).
- `afora_catalog` returns `catalogIssues` and `replaced` with every answer and no longer lists them as sections; `section: "index"` with a `name` is an error. See the [root CHANGELOG](../../CHANGELOG.md).
- The guide says again that a project written in code (`--app`) gets TypeScript and no `afora.json`, and the instructions of a server started with `--app` say so; it also says that `"key": "id"` in `owner` is not for `create` or `register`, and that `invalid_comparison` is thrown while the steps run. See the [root CHANGELOG](../../CHANGELOG.md).
- The context budget also measures a project that is not empty (`scripts/context-budget.ts --sample`) and a server started with `--app`. See the [root CHANGELOG](../../CHANGELOG.md).
- The notes of 27.1.0-beta.6 in the root CHANGELOG are corrected: the size of the tool definitions that shipped and the comparison of the context, like with like.

## 27.1.0-beta.6 — 2026-12-15

- `afora_schema` (new, read-only): the JSON Schema of `afora.json`, or of one kind of declaration. `afora_spec_validate`, `afora_spec_write` and `afora_spec_upsert` take `spec` and `declaration` as any JSON object instead of inlining that schema, and validate them as before. See the [root CHANGELOG](../../CHANGELOG.md).
- Short tool descriptions and server instructions; the detail moved to "Tools in detail" in this README and to `reference/spec-issue-codes` (served by `afora_docs`). See the [root CHANGELOG](../../CHANGELOG.md).
- `afora_catalog` takes `section` and `name` (optional; no arguments still give the whole catalog). The guide is short and indexes `agent-guide`, the full reference, in `afora_docs`. See the [root CHANGELOG](../../CHANGELOG.md).
- `afora_spec_upsert` and `afora_spec_write` take `generate: true` to generate in the same call (`generation` in the result), and issues carry `suggestion` when the fix is one name. See the [root CHANGELOG](../../CHANGELOG.md).
- `scripts/context-budget.ts` and `tests/context-budget.test.ts` (`bun run test:mcp:budget` at the root): the context the server costs an agent, item by item, under a budget. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

- The guide says to name the owner key by the domain (`owner.key`) and that `ownable` adds `ownerId` (#424), and that a use case that reads and then writes on what it read belongs in a command with `transaction: true`, with what each provider isolates (#425). `afora_docs` with `search` cuts lines between words, around a match outside a code span when there is one (#425). See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

- Code mode, experimental (#317): `codeModeTool` and `cloudflareExecutor` in `@afora/mcp/experimental`, `executorContract` in `@afora/mcp/testing`. `mcpTools` does not register `execute_code`. See [Code mode](README.md#code-mode-experimental) and the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

- `afora_generate` generates the services of `remotes` from the pin beside the spec and answers `remote_unpinned` without one (#315): no tool reads the network. See the [root CHANGELOG](../../CHANGELOG.md).
- The catalogs the packages of the project declare in the `"afora"` field of their package.json are read again on each tool call, with the flags added (#318); `afora_catalog` lists each found entry with its `package`, and `--no-discover` (`discover: false` of `createServer`) turns it off. The package.json has the field, with `mcpTools`.
- `@afora/mcp/cli` exports `main(argv)`, `serverOptionsOf` and `USAGE`, for `afora mcp` of `@afora/cli` (#319). The usage names the `afora` equivalent. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.2 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.1.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.1 — 2026-12-09

### Changed

- `mcpTools` refuses `auth.check`, the per-request check of the HTTP sinks, with `InvalidOutputStage`, rather than ignore it (#193).

### Added

- `afora_project` gives `advice`, a list of `{ code, path, message }` (`[]` for a clean project), from the application and from `afora.json`: `scans_allowed`, `update_not_versioned` and `use_case_wraps_client`. It is never an error (#263).
- `afora_project` gives each entity `id: { strategy, wire }` (`uuid7`, `uuid`, `key` or `serial`; `string` or `integer` on the wire) and each operation `ids: { input, response }`, the paths that hold an id with their wire type (`{}` when there are none), read from `afora.json` or from the application's `describe()`. Its `drift` reports an entity whose id strategy differs between them (#189).
- `fetch(request)`, a new member of what an `mcpTools` output builds (`const mcp = Tools.build()`), serves the tools over Streamable HTTP, stateless, on web `Request` and `Response` (Bun, Node >= 22, Workers). Only `POST` is accepted (405 with `Allow: POST` otherwise). With an authenticator (the `auth` option or the `authenticator` hook), a request without a principal is a 401 with `WWW-Authenticate` before the handshake, so the whole endpoint is private; only headers reach the authenticator, so a token read from a cookie alone does not apply. Each tool still checks the access its use case declares. See [Serve over HTTP](README.md#serve-over-http) (#245).
- `requiredScopes`, an option of `mcpTools`: a principal that lacks any of the scopes listed is a 403 with `error="insufficient_scope"`. It needs an authenticator (#245).
- `afora_spec_read`, `afora_spec_validate`, `afora_spec_upsert`, `afora_spec_remove` and `afora_generate` take `spec`, and `afora_spec_write` takes `path`: the path of a spec in the `extends` chain of the root `afora.json`, at any depth (`packages/lib/afora.json`), compared by its real path inside the project. The root is the default; a spec the root does not extend is refused with an error, and nothing is written. The spec named is checked in its own chain, from its own directory, and `afora_generate` writes it under its own `output.dir`. A change that leaves it valid is written, and what it breaks in the specs that extend it comes back in `issues`, each with its file in `spec`. See [Specs the project extends](README.md#specs-the-project-extends) (#281).
- `afora_project` reads a stage that `afora.json` names by an import (`{ "import": "./stages.ts#api" }`) from the application when it is known, so its sink, options and hooks show as for a stage written in JSON. With `compare: false` the application is not imported and the stage stays opaque (#217).

### Changed

- The guide and the description of `afora_spec_write` say that a record takes `implementation`, a class written by hand, as an entity does (#200).
- An `extends` entry that cannot be resolved (a package that is not installed, a file that is not there, a cycle, a spec that leaves the project through a link or by a package path) is one issue, `invalid_extends`, at `["extends", <index>]` with the reason, in place of `unresolved_extends` on `extends` and an `unknown_type` for each use of what it would have declared. An entry that leaves the project as spelled stays `outside_project`, with no `unknown_type` either. `afora_spec_write` writes nothing. A package that is a workspace member linked inside the project is extended (#278, #279).
- The diagnostics of `afora_generate` keep a quoted type whose type arguments are plain names (`'ServiceFactory<unknown>'`, as tsc now prints the factory a service must be); any other quoted type is still redacted.
- The guide of the server says that registering a command in an application registers the use cases it holds, so an agent no longer lists them in `useCases` as well (#194).
- The `mcpTools` sink imports `jwtOf` from `@afora/core/adapters`, where it is now stable, and [the README](README.md#expose-an-output-as-mcp-tools) no longer calls the `auth` option experimental (#186).
- Gets the options of `@afora/codegen` for ending sessions (`token.versionFrom`, `token.rotate`, `owner` and `token` of `logout`, `token` of `changePassword`) and `takesTokenKeys` of `register` (#193, #215, #216).
- The guide and the descriptions of `afora_catalog` and `afora_spec_upsert` list the money form, `{ "money": { "currency": "BRL" } }`, an integer of minor units, and get the checks of `@afora/codegen` (`invalid_money`) (#196).
- Gets the forms of `@afora/codegen` for entities with a class written by hand and the events they raise (`implementation`, `events.emits`), the wire type of an id, the `parents` of a repository, `where` of `list`, `computed` of `create` and the tables a provider entry makes, and the fix of extraction for the default of an inline enum (#157, #189, #200, #201, #203, #243, #244, #247).

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

### Security

- `afora_generate` runs `tsc` with `--pretty false`, so a project whose tsconfig sets `pretty` gets its diagnostics parsed and redacted like any other, and a `tsc` that fails without a diagnostic is reported by its exit code, never with what it printed. (SEC-53)
- **Breaking.** A package named by `extends` is looked up in the `node_modules` of the project only, never in a parent directory, a package cache or the registry, and its spec, with what that spec extends, must really be inside `<project>/node_modules`; otherwise the issue is `unresolved_extends`. Gets the fix of `@afora/codegen`. (SEC-54)
- `unresolved_extends` names a file from the project root, never by an absolute path. (SEC-55)
- Gets the fix of `@afora/codegen` for a free-form JSON key printed as a shorthand property (SEC-56).

## 27.0.0-rc.5 — 2026-11-24

### Security

- The diagnostics of `afora_generate` carry the file, line, column, TS code and a message whose string and template literals and quoted types are redacted (`"…"`, `'…'`); a quoted plain name such as `'ServiceFactory'` is kept. A type of a project module written `as const` no longer brings its values into the answer. (SEC-32)
- An `afora.json`, or a spec it extends, that is not valid JSON is reported without the parser's message, which could quote the file; `unresolved_extends` gives the paths inside the project from its root. (SEC-33)
- Gets the fix of `@afora/codegen` for a spec string with a long run of spaces (SEC-31).
- Gets the fix of `@afora/codegen` for an `output.dir` with a root or a drive (SEC-39): `afora_spec_validate`, `afora_spec_write`, `afora_generate` and `afora_extract` (its `outputDir`) report it as `invalid_output`.

### Fixed

- `afora_project` gives the default route of an operation in linear time for a name with a long run of capitals; the routes are the same as before.
- `afora_generate` type-checks with the TypeScript installed in the project (`node_modules/typescript` of the project directory), run by the server's own runtime, and only with it: a `tsc` of a parent directory, the `PATH` or a package cache is never run (`bunx --no-install` and `npx --no-install` looked there). A project without TypeScript gets `typecheck: { ran: false }` with the reason. (SEC-41)
- Gets the fix of `@afora/codegen` for `node_modules` and `.git` in the spellings Windows reads as them (SEC-40).
- `afora_project` shows `hooks: true` on an output whose sink was given hooks in code (an authenticator, middlewares), and its `authentication` and notes say so. `afora_extract` asks for `outputs.<Name>.pipe.<index>` in `imports` for such a stage instead of dropping its hooks (#199).

## 27.0.0-rc.4 — 2026-11-16

### Security

- The parser of `tsc` output reads a diagnostic line in linear time; a line repeating `(0,0): error TS0: ` took seconds.

## 27.0.0-rc.3 — 2026-11-16

### Security

- `afora_spec_validate`, `afora_spec_write` and `afora_generate` get the boundary fixes of `@afora/codegen` (SEC-05, SEC-06, SEC-17). When loading what a spec extends fails, `unresolved_extends` carries the loader's reason instead of a generic "was not loaded".
- The `app` of `afora_project` and `afora_extract` must be a `.ts`, `.tsx`, `.mts`, `.js` or `.mjs` module outside `node_modules` and `.git`, and only the `--app` module when the server was started with one. A failed import is reported by a code (`import_failed`, `not_an_application`, `extract_failed`), never with what the runtime printed. (SEC-18)

### Changed

- The guide describes `changePassword`, that `update` never takes a sensitive key, `owner.key: "id"`, `restore` with `owner`, `relations` and `maxLimit`.

## 27.0.0-rc.2 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, with the API of 0.0.13; it needs `@afora/core >=27.0.0-rc.1`. See the [root CHANGELOG](../../CHANGELOG.md).

## 0.0.13 — 2026-11-16

### A status chosen at run time (#116)

- A tool call of a use case that returns `withStatus(status, body)` gives the body: the status is HTTP only. The guide names `route.statuses`.

### File fields (#118)

- The guide shows file fields, `"file"` and `{ "file": { "types", "maxBytes" } }`, read from a `multipart/form-data` body.

### Serial ids (#122)

- The guide names `"id": "serial"`, an integer the database assigns on `create`, and the providers that assign ids.

### Security: the project boundary (#69)

- Every tool that validates, writes or generates refuses with `outside_project` what `@afora/codegen` now reports: an `import` or `extends` through a package path with a `.` or `..` segment, a backslash, a percent-encoded character, a built-in module (`child_process`, `fs`, `bun`) or a symlink that leaves the project, and an `output.dir` in `node_modules` or `.git`. An `extends` refused this way is not read. A relative module is also checked as the URL a runtime resolves (a `?` or `#` is refused), the `node_modules`/`.git` check ignores case and follows a symlinked `output.dir`, and a spec extended inside the project is held to the same rules, at any depth (`resolveExtended` with `root`).
- `afora_generate` runs `bunx --no-install tsc`: a project without TypeScript no longer makes it fetch the `tsc` package of the registry and run it.

- A use case whose response is a list (#117) answers its tool call with the JSON array as text, as any other response; the guide says a `response` can be a list field (`"Article[]"`).

- The guide and the tool descriptions cover the top-level `services` of a spec (#115): a use case dependency that names a service, the factory of each as an import, and `services.<name>` among the `imports` of `afora_extract`.

### `params` on a `run` step

- The guide's example declares `"params"` on its `run` step and says to declare it whenever the function relies on what it gets, so the args are checked before it runs.

### Code first, access and the project boundary (#75, #60, #64, #69)

- New tool `afora_project` (read-only): entities, repositories, every operation with how it is implemented and its declared route and access, and each output with the route every operation is served at (and whether the sink, the use case or the default decided it) and who may call it, plus notes on operations left open or that will answer 401. It reads a TypeScript application directly (`--app` or `app`), from `app.describe()`, with no `afora.json` and no `imports`; else the file. `source: "app" | "file"` chooses between them when the project has both. With both, the result has `drift: { between, inSync, differences }`: where the application and `afora.json` say different things (an entity, repository, operation or output in only one of them, other repository actions, an operation implemented, routed or protected differently, another route in an output), so a spec that fell behind the code is seen at once. `compare: false` skips it; what a spec inherits with `extends` is not reported as missing from the file; an application that cannot be read gives `drift.error`, not a failed call. `projectDifferences` is exported. `projectViewOfSpec`, `projectViewOfDescription` and the types `ProjectView` and `RouteView` are exported.
- The guide has "Routes and access", "Steps or code" (what steps are for, that they have no branching, loops or expressions, when a `run` step is enough and when to move to an `import` use case) and "A project written in code".
- The `mcpTools` sink enforces the `access` of use cases: the caller is `extra.principal`, else the `authenticator` hook (`mcpTools(options, hooks)`, type `McpToolsHooks`), else the token of the new `auth` option; without one such a tool answers a 401 problem. A tool description says what it requires, and `annotations` carry `readOnlyHint` and `destructiveHint` from the route of the use case.
- The peer dependency on `@afora/core` is `>=0.0.9`: the sink uses the access of operations and `jwtOf`.
- **Security.** An `{ "import": ... }` or an `extends` that names a file outside the project (a relative path that leaves it, an absolute path, a URL) is rejected with `outside_project` by every tool that validates, writes or generates, and an `extends` outside the project is not read. The trust model is in the README.

### Optimistic concurrency and atomic increment (#44, #34)

- The guide teaches `"versioned": true` on entities (the `version` identity key, `RepositoryConcurrencyConflict`) and the `increment` action.

### Added

- The guide teaches records that expire (`"expires": { "after": { "days": 400 } }` or `{ "at": "until" }` on an entity).
- The guide and the tool descriptions teach the lifecycle events of entities (`"events": { "onCreate": "created" }`).
- The guide and the tool descriptions teach event policies (`"events": { "policy": "publishEvents", "options": {...} }`) and the top-level `publishers`; `afora_catalog` lists the policies under `policies`, and `--policies <module>` adds those of another catalog.

## 0.0.1 — unreleased (draft: dated when it is published)

### Added

- The guide teaches the standard use cases of `afora.json` (`{ "generic", "repository", "options" }`), and `afora_catalog` lists them under `useCases`. It also covers the `restore` action and step.

- The guide and the repository `actions` accept `findCursor`, the query that pages by position.
- `mcpTools` sink (with `McpStages` and `stages`): exposes the operations of an afora output as MCP tools (`{ tools, call, register, server }`), with inline input schemas, masked responses, problem JSON errors with `isError` and a `context` mapping.
- Commands and outputs: `afora_spec_upsert`/`remove`/`write` accept `command` and `output` declarations, `afora_catalog` lists the `stages` a pipe may name, the guide teaches both, and `afora_extract` takes `imports` for `commands.<Name>.events`, `commands.<Name>.onEventError` and `outputs.<Name>.pipe.<index>`. `afora-mcp --stages <module>` (and `createServer({ stages })`) supplies the catalog of external stages, as `--providers` does for providers.
- Exceptions, use cases and steps: `afora_spec_upsert`/`remove`/`write` accept `exception` and `useCase` declarations (invalid ones are issues and nothing is written), `afora_catalog` lists `exceptionLayers` and `coreExceptions`, the guide teaches the steps DSL, and `afora_extract` takes `imports` for hand-written use cases and `run` functions.
- Providers: the guide, `afora_spec_write`/`afora_spec_upsert` (repository `provider`) and `afora_generate` handle `provider` and the actions `findMany`, `exists`, `findPage`; invalid providers are issues and nothing is written. `afora-mcp --providers <module>` (and `createServer({ providers })`) supplies the catalog of external providers, listed by `afora_catalog`; `afora_extract` takes `imports` for a provider created without `providerOf`.
- Repository authoring accepts `deletion: "hard" | "soft"`, validates it through the codegen schema, and generates/extracts soft deletion without losing the setting.

### Changed

- TypeBox (`^1`) is a required peer dependency, shared with `@afora/core` and `@afora/codegen`.

### Added

- First version. `afora-mcp --project <dir> [--app file.ts#App]`, a stdio MCP server with the tools `afora_catalog`, `afora_spec_read`, `afora_extract`, `afora_spec_validate`, `afora_spec_upsert`, `afora_spec_remove`, `afora_spec_write` and `afora_generate`, and the resources `afora://spec/schema`, `afora://catalog` and `afora://spec/guide`.
- Writes confined to the project; only files with the generated banner are overwritten or removed.
- `afora_generate` runs `tsc --noEmit` and returns the diagnostics of the generated files.
