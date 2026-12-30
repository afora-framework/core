# Changelog

## Unreleased

- **Breaking.** `delivery.queues` is removed: declare the queue in `queues`. A spec that has it is invalid (`unknown_key`), an extended one included (#670).
- The application a spec with a `trace` generates links its jobs and stored events to their request (#490), and `extract` no longer warns of `TracedDelivery` (#670).
- `check --target <targets>`: `unsupported_on_target` for what a provider or a runtime does not offer, a warning `not_run_on_target` for what no run covers; without the flag `check` is as before (#692).
- `report`, experimental, and `give` on the `include` of a `find` step: in the schema, validated, generated and extracted back; `diff` and subscriptions take `report` for a read (#663).
- `services.<name>.methods` beside `import`, experimental: in the schema, validated (`invalid_service`, `unknown_method`, `invalid_args`, inherited services too), generated with `serviceWithMethodsOf` and extracted back. Needs the core of this version (#356).
- `access.secondFactor`, experimental: in the schema, validated (refused with `public`, and on an operation a queue message runs), generated, extracted back, shown in the diagram and told by `diff` when an operation stops asking for it. The packages of this version need the core of this version (#668).
- `check` warns once for each experimental part and package entry a spec uses (`experimental_part`), with the exit code unchanged (#695).
- A spec takes `experimental`, the parts it accepts: in the schema and validated (`invalid_experimental`); it generates nothing and is not extracted (#695).
- `events.onRestore` of an entity, experimental: in the schema, validated, generated, extracted back and shown in the preview and the diagrams; a formula of a package may give it (#913).
- `validate` refuses, in a standard use case an output serves and a command with no `context`, an `access.context` key its operation does not have.
- `check` warns (`change_key_left_out`) about a key in `change` that its plugin does not open to change.
- A resource with `access: { "flag" }` alone takes a formula of a package.
- `check` warns (`unsupported_core_version`) when the installed `@afora/core` is on a line with an end date of fixes, with the exit code unchanged (#697).
- `generate --out`, with or without `--check`, no longer fails with `formula_conflict` on a command with `resources` of formulas (#893).

## 27.2.0-beta.7 — 2026-12-28

- A formula of a package that takes options, listed by its name alone, is generated as a call (`name({})`): it was generated as the bare factory, which threw `InvalidFormula` when the application loaded (#372).
- `notifications`, `notificationChannels` and `recipients`, experimental: validated (`invalid_notification`, `literal_secret`), generated (`notifications.ts`) and extracted back (#372).
- `init` suggests `.afora/` for `.gitignore`, and leaves the file as it is (#399).
- The sinks `sitemap` and `feed`, experimental: in the schema, validated (their options, listings anyone may call, a source that answers one item, a mapped key that is sensitive), generated and extracted back (#679). Also as the `sitemap` and `feed` options of the sinks that serve HTTP, generated as the calls of the stages.
- A sensitive option of a formula is `{ "env": "NAME" }` in a spec: a literal is refused, `afora env` lists the variable, and extraction refuses a value given in code (#676).
- A route takes `cache: "no-store"`; formulas over an entity with localized fields are read, and one with options is called though none are given (#657).
- `validateSpec` reports what `@afora/content` refuses as the application loads: a sensitive or encrypted key on an entry with revisions, its hard delete, and a tree that is not `versioned` (#657).
- The formula `retrievable` and the use case `retrieve` of `@afora/rag` are validated, generated and extracted back; a subscription of a formula that runs in a tenant gets its context, and the `description` of a use case of a package is extracted only when the spec gave it (#402).
- `useCases.<Name>.parts`, experimental: validated, generated, extracted back and written to the client (#675).
- `languages` and `{ "localized": ... }`, experimental: validated, generated (`localized.ts`), extracted back and written into the client; an index may name a path as `title.pt` (#677).
- `flags`, `access.flag` and `useCases.<Name>.flags`, experimental: validated (`invalid_flag`, `flag_conflict`, `unknown_flag`), generated (`flags.ts`), read by steps as `$flags.<name>`, and extracted back (#373).

## 27.2.0-beta.6 — 2026-12-27

- `export`, `exportRun`, `import`, `importRun` and `transferStatus`, experimental: validated, generated and extracted back, with `storage` as a key of `services` (#665).
- `oauthStart`, `oauthCallback`, `oauthLinkStart` and `oauthLink`, with `provider` as data and `identities` as the name of a repository, are validated, generated and extracted back (#340).
- The formulas of packages, experimental: the option and the flag `formulas`, read from the `"afora"` field of the packages of the project, for every command, `extract` included. A bad entry is `invalid_formula_catalog`. `catalogOf(options)` gives the catalog with them, and `diagramOf` takes `formulas` (#654).
- The data of a formula of a package is refused when a name in it is not an identifier, when its `module` is another package, or when two formulas describe one plugin differently. The code writes the access it gives, and `extract` names one only when it is what the package tells. Its jobs, subscriptions and events are checked as those of the spec, and are no longer extracted as written by hand (#654).
- `unknown_formula` names the packages of the project that were not read, `eject` says how to leave out a part it does not write, and `catalogOf` gives the options of a formula of a package with their types, in `takes` (#654).
- `plugins` of an entity and `generic` of a use case name the plugins a formula of an installed package brings, which is what `eject` writes (#654).
- `afora-codegen upgrade-formula` and `remove`, experimental. `check` compares the formulas of a spec with `afora.lock.json` (`formula_version_changed`, `invalid_lock`, and the warning `formula_not_recorded`), `add` records one there, `eject` takes it out, and `schema lock` keeps them (#689).
- `replace`, `before` and `after` in an entry of `formulas`, experimental: checked, generated and extracted back, for standard formulas and those of a package. `explain`, the preview of `add`, the comments of the generated code and `diff` mark the part, `eject` refuses it, and `check` and `upgrade-formula` name it when the formula has another version (#690).
- `omit` of a `create` or a `register` that leaves out a required key nothing else gives is `invalid_generic_option`. The application refused it only as it loaded (#690).
- `encrypted` and `acceptPlain` of an entity, experimental: checked (`invalid_encrypted`), generated and extracted back. `afora-codegen env` lists `AFORA_ENCRYPTION_KEYS` for a spec that has them, and `diff` ranks a key that stops being encrypted as `weaker` (#197).
- A use case, a team or a formula that matches, orders, adds to or copies an encrypted key is `invalid_generic_option` (`invalid_team` for a team), from the keys each one states. So is one that copies a key with something sensitive in it, at any depth. `encrypted` refuses the keys afora derives a unique one from, and `apiKeyCreate` a scope of the plan.
- The formula `searchable`, an index with `search` and `language`, and a `find` step of the action `search` are validated, generated and extracted back; the generated tables of `@afora/drizzle` get the index (#662).
- The `backend` of a queue is validated, generated and extracted back, experimental: `{ "use", "options" }` of a package that lists it in the `queues` of its `"afora"` field, or `{ "import" }`. New issues `unknown_queue_backend`, `invalid_queue_options`, `queue_backend_limit` and `invalid_queue_catalog`, the option `queues` of `validateSpec` and `generate`, and `queues` in what `discoverCatalog` gives (#488).
- `audit`, at the top level and on a repository, experimental: checked (`invalid_audit`, `missing_audit`, `audit_conflict`), generated with the repository `AuditEntries` and its table, and extracted back; `auditOf` and `auditLog` read it, or another repository of `AuditEntry`, always with an `access` that is not public. `diff` ranks a repository that stops being audited as `weaker` (#367).
- The sink `messages` is validated, generated and extracted back, experimental, with a function that makes the input as `"input": { "import" }`. New issues `missing_principal`, `missing_message_input`, `missing_message_context`, `sensitive_message_value` and `queue_without_backend`. `queues` that all have a `backend` need no `delivery` (#489).
- `presentation` of an entity, a blueprint and a use case, experimental: checked (`invalid_presentation`, `unknown_field`, `unknown_value`, `presentation_sensitive`, `presentation_unfilterable`), generated and extracted back; `diff` counts a change of it as neutral (#368).
- `diff` compares each pair of nested types of a response once, so its work follows the declarations and not the paths to them. Another path to a pair that differs is one line, which names the first.
- `explain` and the preview of `add` show what makes each use case of a formula and its options. What to read first has `GRANTS`, `SETS` and `NO OWNER` (#687).
- The default of an enum in the data of a formula, `default` or `noDefault` beside `schema`, is read and compared. A lock that does not say it is the warning `formula_not_recorded` (#689).
- Every command prints control characters, and those that show nothing or change the direction of a line, as `\uXXXX`, in text, in JSON and in errors. `printed` does it for other tools.
- `checkFormulaLock` and `lockFileOf` are exported (#689).

## 27.2.0-beta.5 — 2026-12-25

- **Behavior change:** a key of type `json` or a file in the `where` or the `filter` of the standard `list` is `invalid_generic_option`, as the use case refuses it when it is declared.
- `owner_not_declared` tells a write over many rows whose `where` holds the owner, or what ties its rows to the caller, only in some branches of an `or` or under a `not` (SEC-125).
- A `find` step takes the action `aggregate`: `validateSpec` checks its `by`, `give` and `maxGroups` (`invalid_aggregate`), and the type of its rows against what reads them (#663).
- The steps `patchMany`, `incrementMany` and `deleteMany`, and the actions of those names, are checked, generated and extracted back. `many_unavailable` reports an action that would leave an event or the children of a parent behind (#664).
The [root CHANGELOG](../../CHANGELOG.md) has the details.

- The `where` of a `find` step takes a range (`gt`, `gte`, `lt`, `lte`), and the standard `list` the option `filter`: both are validated, generated and extracted back. New issue `invalid_where` and warning `optional_bound` (#659).
- The `where` of a `find` step takes `or` and `not`: both are validated, generated and extracted back (#661).
- `text` of a repository, `startsWith` of an index, `startsWith` and `contains` in the `where` of a `find` step, and the option `search` of the standard `list` are validated, generated and extracted back; the generated tables of `@afora/drizzle` get the `text` of their repositories. New warning `search_reads_all`: a `search` that no `where`, `owner` or scope narrows (#660).
- **Behavior change:** a `json` of the input, or something inside one, compared in a `where`, or by a `findBy<Key>`, with a key that holds scalars is a `type_mismatch`. A spec that does so was valid before: give the input the type of the key (#659).
- New warning `json_in_where`: a `where`, or the `args` of a `find`, that is itself one `json`, and a `json` of the context, of the result of a step or in an `in` compared with a key that holds scalars (#661).
- An event of an entity takes `payload` and `from` in `afora.json`: checked (`invalid_event_payload`), generated and extracted back. `$event` of a subscription is checked against the payload (#417).
- **`formulas` of an entity and `resources` of a command,** experimental: validated (`unknown_formula`, `invalid_formula`, `invalid_formula_option`, `invalid_resource`, `formula_conflict`, `formula_use_case`), generated as `formulas` and `resourceOf`, and extracted back. The warning `formula_not_served` tells of use cases of a formula that no command serves. `catalog()` lists the `formulas`, and a `DerivedValue` has the `origin` of what a formula gives. `names` of a resource calls an operation something else, for a command that serves two entities with the same formula. `writableSpec` gives a derived spec without what its formulas give (#652).
- What a formula asks of an entity is checked, experimental: `formula_requirement_missing`, with a `fix` to review where one exists, `formula_sensitive_key`, `formula_opaque_key` for a formula that reads the kind of an opaque key, and the warning `formula_key_unchecked` (#653).
- `afora-codegen add` and `explain`, `previewFormulas`, `previewText` and `explainEntity`, experimental: what a formula gives an entity, before and after it is applied. The generated code has a comment with what each formula gives, so code generated from a spec with formulas changes once (#687).
- `afora-codegen eject`, experimental: writes what a formula gives an entity as declarations of the spec (#688).
- `check` compares a standard operation written by hand with what the formulas of its entity add also when the entity, or the use case, comes from a spec that this one extends.
- `extractSpec` refuses a formula of your own that has the name of a standard one.
- `previewFormulas` gives `notCompared`, and `add` says it, when the API was not compared because a spec is not valid (#687).
- **Type change:** `CommandSpec.useCases` is optional, for a command that has only `resources`. Code that reads it has to take `undefined` (#652).
- `extendedIssues`, experimental: what makes each spec that another one extends invalid, at any depth (#687).
- `afora-codegen diff` and `diffApi`: what changed in the API between two specs or two `describe()` outputs, and whether each change weakens access (#273).
- The standard use cases `passwordResetStart`, `passwordResetSend` and `passwordResetFinish`, and the record plugin `accountLink`, all experimental, are validated (`invalid_generic_option`), generated and extracted back (#666).
- The standard use cases `emailVerifyStart`, `emailVerifySend`, `emailVerifyFinish` and `changeEmail`, the record plugin `verifiable`, `verify` of `register`, `verified` of `login`, `access.verified` and `auth.verified` of a sink, all experimental, are validated, generated and extracted back. The warning `verified_without_accounts` tells of an output that asks for a verified email and does not say who has one (#667).
- `changePassword` takes `attempts: { max, window }`, experimental: validated, generated and extracted back (#667).
- The standard use cases `sessionList`, `sessionRevoke` and `sessionRevokeAll`, the record plugin `sessionDevice`, `device` of `login` and `emailLinkFinish`, and `sessions` of `changePassword` and `passwordResetFinish`, all experimental, are validated (`invalid_generic_option`), generated and extracted back. `changeEmail`, and `changePassword` with `attempts`, need `owner` (#669).
- The standard use cases `loginVerify`, `totpStart`, `totpConfirm`, `totpStop` and `totpRecovery`, the record plugin `secondFactor`, and `factors` of `login` and `emailLinkFinish`, all experimental, are validated (`invalid_generic_option`), generated and extracted back (#668).
- **Refused now** (`invalid_generic_option`): two entities of accounts with one entity of second factors, also through two repositories, and two that share one entity of sessions when their ids may be the same (`serial` or `key`).
- `"generic": "health"` and `"ready"`: the standard use cases made for no repository, checked, generated and extracted back (#680).
- `afora-codegen env` and `environmentVariablesOf`: the environment variables a spec declares, never their values (#680).
- Remote documents are asked for without encoding, and one that comes compressed is refused, so `--max-bytes` bounds what is held on every runtime (SEC-117).
- The generated validators of a URL with `hosts: "public"` refuse names under `.svc`, `.lan` and `.corp`.

## 27.2.0-beta.4 — 2026-12-22

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- A marker of the instructions of `init` counts when it is alone on its line. A file whose directory takes no new file is written in place.
- `check` lets steps leave out the keys the plugins `teamMember` and `teamInvitation` derive, and knows the keys of plugins that hold the id of another entity: text or number, taken where either is (#610).
- A use case that a job runs and that has no `route` no longer gets the warning `internal_use_case`: that is how the docs declare it (#642).
- The record plugin `teamMember` is known: a standard use case that would read the members of every team, or go around the rules of a team, is `invalid_generic_option` (#643).
- **`teams` in an `afora.json`,** experimental: who is in a tenant and with which role, for `teamCreate`, `teamRole` and `teamRemove`, which name a team in the option `team`. It is validated (`invalid_team`), generated into `teams.ts`, inherited, and extracted back (#643).
- `invitations` and `verified` of a team, and `teamInvite`, `teamInviteSend`, `teamInvitations` and `teamJoin`, are checked, generated and extracted. The warning `team_invite_without_limits` tells a `teamInvite` that sends as many emails as its caller asks for (#643).
- The warning `team_scope_without_role` tells of a scope that no role of a team has, with the nearest name, and `team_roles_not_read` of a sink that gives no member the scopes of their role. `tenant_from_header` leaves out the use cases of a team that read the member who calls (#643).
- `restore` over an entity with `apiKey`, and a standard use case whose repository reaches the members or invitations of every team by its `relations`, are `invalid_generic_option`, as the core refuses them (#643).
- `teamInvitations` needs `findCursor` in the repository of the invitations, derived when its `actions` are left out (#643).
- The placeholders in the `subject` and `text` of `teamInviteSend` are checked by name (#643).
- `keys` of a team, the option `team` of `apiKeyCreate` and `auth.team` of a sink are checked, generated and extracted. The warning `team_without_keys` tells an output that takes the API keys of a team that does not end them, and `team_without_authentication` one with `auth.team` and no `auth.jwt` (#643).
- The note `owner_not_declared` does not count a check of a key that an earlier step set.
- The `generation` of the record plugin `session` is sensitive, as in the core: an `update` of sessions with no other change key is `generic_unavailable`, and a `where` of `list` cannot name it (SEC-109).
- The `limit` of a list written as steps from an HTTP contract may be 0, as in the standard `list`.
- The note `owner_not_declared` does not count a check of a key that a stored `build`, or a use case called before it, set (SEC-102). Use cases that call each other are read once for each way they are called.
- The action `patch` and the step `patch` are validated, generated and extracted back. An action an entity cannot have is `patch_unavailable`, and a key of `set` that is not a change key is `invalid_change_key` (#608).
- The `change` step with `from`, `keys`, `clear` and `trim`, and `clear` in the one with `key` and `value`, are validated, generated and extracted back (#357).
- A field takes `"clearable": true`, in the input of a use case: `null` is a value of it. It is `invalid_field` in a record, an entity or an environment. The clients made from contracts and the standalone validators read it; the generated `runtime.ts` of the validators has a few more lines (#418).
- `checkSpec` gives the note `owner_not_declared`: an operation that any authenticated caller can use on an entity with an owner, with nothing in the spec that compares the two. In steps it reads `findById` and the writes by an id of the input, `delete` and `restore` included (#271).
- The generated `application.ts` refuses a use case class, named by `implementation.import`, that declares another `route`, `access`, `input`, `response`, `context`, `errors`, `idempotent` or `limits` than the spec. The code of a spec without one does not change (#603).
- `views`, experimental: validated (`unknown_path`, `unknown_view`, `invalid_view`, each at its place in the view), generated as `viewOf` in `views.ts`, extracted back, and the type of the response in the client and the validators. A `return` makes one with `{ "view", "of" }` (#354).
- The client takes any value for a sensitive `json`, whose mask keeps its shape, in place of text (#354).
- A `find` step takes `include`, experimental: validated (`invalid_include`), generated and extracted back, and the actions of the repositories it names are derived (#355).
- Steps take `$now`, `{ "expr": <expression> }` as a value and the operator `concat`, experimental: validated, generated and extracted back, each issue at its place in the value (#609). `now` is a reserved name: a spec that binds it is `invalid_step_name`.
- `validateSpec` refuses a `register` or a `create` whose entity derives, from what the input gives, a key that a token or a proven email is read from, and the note `owner_not_declared` follows `derive` too (SEC-82). A sensitive key that a plugin adds to a nested entity counts as sensitive in `derive`. `keptFromCaller` gives the keys that each `create` and `register` keeps from its caller.
- A record and an entity take `derive`: validated (`unknown_field`, `invalid_derive`), generated and extracted back. The generated client may leave a derived key out of what it sends (#416).
- Steps take `try` with its `catch`, experimental: validated, generated and extracted back (#607). `specWarnings` has the new warning `unknown_handled_exception`, for a name in `on` that no known exception has.
- Steps take `service`, experimental: validated, generated and extracted back, its dependency derived (#356). An entry of the service catalog may state its `methods`, with how many arguments each takes, which `check` verifies the steps against (`unknown_method`, `invalid_args`).
- The `with` of `url` takes `hosts: "public"` and `protocols`, which `validateSpec` refused. The generated code, `extractSpec` and the validators carry them; the validators report a host that is not public with `private_host` (#275).
- A `find` step takes `"lock": true`, validated, generated and extracted back. New issue codes: `invalid_lock` and `lock_without_transaction`. A derived command that holds one gets `"transaction": true` (#606).
- The step `increment`, experimental, is validated, generated and extracted back, and gives a repository with no `actions` the one it needs (#605). A key of `by` that is not a number in the `change` list of the entity is `invalid_change_key`. It counts as a write for `retry_after_write` and `read_then_write_without_transaction`.
- The option `attempts` of `login` and `emailLinkStart`, experimental, is validated (`invalid_generic_option`), generated and extracted back (#272).
- The `limits` of a use case, experimental, are validated (the new issue `invalid_limits`), generated and extracted back, and a generated client has `UseCaseLimitReached` in the errors of the contract (#276).
- `validateSpec` knows what each step gives and takes, and reports a path its result lacks (`unknown_key`), a value that does not fit (`type_mismatch`) and a change key or a method the record found lacks (`invalid_change_key`, `unknown_method`). What the spec does not tell is not reported. The `path` of an issue about a reference reaches the reference (#295).
- A `run` step takes `returns`, validated, generated and extracted back. The spec graph has what it refers to (#295).
- The keys of the plugin `teamMember`, and the `email` of `emailLink`, are refused in the `change` of an entity (`plugin_conflict`), as those of `apiKey` are (#560, #643).
- An entity that has a name another one lists in `previousNames`, both stored through the same provider of the spec, gets the new warning `previous_name_in_use`; the spec is valid (#642).
- An entity with the plugin `apiKey` is refused in `register` and `teamCreate` as in `create` (`invalid_generic_option`, SEC-86), and so are the keys of the plugin in `change` (`plugin_conflict`) and a `tenant` of `auth.apiKey` that is in `change` (`invalid_stage_options`, SEC-88).
- The standard use cases `apiKeyCreate` and `apiKeyRevoke`, the record plugin `apiKey` and `auth.apiKey` of a sink, all experimental, are validated (`invalid_generic_option`, `invalid_stage_options`), generated and extracted back, and `auth.apiKey` gives its repository `findById` (#642). The `auth` of `hono`, `fastify`, `express` and `elysia` is checked as the sink does when the output is built.
- `validateSpec`, `generate` and `deriveSpec` read the views of a spec in bounded time, and a view too large to check is `invalid_view` at its field. The check that a job keeps nothing sensitive reads each type once (SEC-104).
- `{ "literal": { "view", "of" } }` in a `return` is generated as data, not as the class of a view (#354).
- A second value in the `args` of a `find` by `findById` or `findBy<Key>` that is no option of it, such as `{ "withDeleted": true }`, is `invalid_args`.
- `check` tells a sensitive key that a standard use case takes where the core refuses it: in the input of a job (`sensitive_job_input`), in `limits` (`invalid_limits`) and with `idempotent` (`invalid_idempotent`) (SEC-96). It finds the same keys as the core in the input of every one of them.

## 27.2.0-beta.3 — 2026-12-22

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- `validateSpec` refuses a standard `refresh` without `token.refresh` (`invalid_generic_option` at `options.token`), and `specWarnings` has the new warning `login_without_refresh_token` (#553).
- A required key with a `default` that nothing gives is refused in the `context` of a job (`missing_job_context`), in the input of a schedule (`missing_schedule_input`) and in that of an `enqueue` step (`invalid_step`) (#554).
- The `default` of an enum makes its key optional in the input of the generated `create` and `register` (#554).
- `useCaseIdsOf` bounds its work and its paths, and says so with `truncated` (#525).
- The standard use cases `emailLinkStart`, `emailLinkSend` and `emailLinkFinish`, and the record plugin `emailLink`, all experimental, are validated (`invalid_generic_option`), generated and extracted back. A `create` or a `register` that takes the key of `verified` from its input is refused too (#560).
- `validateSpec` no longer follows lists of steps below the depth it refuses, so a spec nested far too deep is refused sooner, with `invalid_step`.
- `extract` warns on standard error of an application that stores `TracedDelivery`: a spec gives it as `Delivery` (#490).
- The field `{ "sequence": { "per" } }` of an entity is validated, generated and extracted back (#353). New issue code: `invalid_sequence`. A provider of the catalog names the factory of the table of the counters in `tables.sequences`. The types `SequenceField` and `SequenceOptionsSpec` are exported.
- `validateSpec` refuses two repositories, extended specs included, that would count a sequence of one entity apart (#353).
- `ensure` takes an expression, experimental, validated, generated and extracted back (#358). Issue: `invalid_expression`, at the place in the tree. `read_then_write_without_transaction` reads it too. The types `StepExpressionSpec` and `StepOperandSpec` are exported.
- Steps take `when`, and `cases` with lists of steps, experimental: validated, generated and extracted back, each issue at its place in the list (#359). What reads the steps of a spec (`actions` left out, warnings, jobs, imports) reads the lists too. In the JSON Schema, a step and an expression are `$defs.Step` and `$defs.StepExpression`.
- Steps take `each`, with steps that run per item of a list, experimental: validated, generated and extracted back (#360).
- Steps that call something take `catch` and `retry`, experimental: validated, generated and extracted back (#361). A `retry` that a command with a transaction reaches after a write is the new issue `retry_after_write`.
- `specGraphOf`, `sliceOf`, `specOfNodes` and `findNode` read a spec as a graph: a declaration with what it refers to, in place of the whole spec (#475).
- `patchSpec(spec, patch)`: the spec after a JSON Patch or a JSON Merge Patch, with no path or key that reaches a prototype and with limits on the operations, the patch and the result; it throws `InvalidPatch` (#468).
- `specWarnings` has the new warning `auth_check_without_find_by_id`, for the `auth.check` of a sink (#526).

## 27.2.0-beta.2 — 2026-12-21

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- A job or a subscription whose use case requires a context key its command does not hand it is `missing_job_context` or `invalid_subscription`, and a `lease` or `backoff` duration over 100 years is `invalid_job` (#486, #202).
- An `access.tenant` whose context key is not the one of the scoped repositories the use case reaches, or a use case reaching repositories scoped by two keys, is the issue `invalid_access`, as the core refuses it (#363).
- `queues` and `jobs` in `afora.json`, the step `enqueue`, `$delivery` in steps, and the dependencies `"jobs.<name>"` and `"CurrentDelivery"`, all experimental, are validated, generated and extracted back (#486). Issues: `invalid_job`, `invalid_queue`, `job_conflict`, `missing_job_context`, `queue_conflict`, `sensitive_job_input`, `unknown_job` and `unknown_queue`. The types `JobSpec`, `QueueSpec` and `DurationSpec` are exported.
- `schedules` in `afora.json`, experimental, is validated, generated and extracted back (#198). Issues: `invalid_schedule`, `missing_schedule_input`, `schedule_conflict` and `unknown_job`. The type `ScheduleSpec` is exported.
- A use case that a job runs by its name is left out of the derived commands unless it has a `route` (`internal_use_case`). The note is also given for the use cases of a command that only subscriptions run, in place of `command_not_served` (#202).
- The `access` of a use case takes `tenant: { context }`, beside `scopes`, and `ensure` takes `holds`, a scope of the caller (#363). Both round-trip. `tenant_from_header` is not given when the access checks the caller in that tenant. The new warning `holds_without_caller` is for an operation whose steps use `holds` while its access is absent or public.
- `subscriptions` in `afora.json` (`{ "<name>": { "on", "run", "input"?, "context"?, "queue"? } }`, experimental): the operations that run when an event is raised. Validated, generated, extracted back and drawn in the diagram of events. New issue codes: `invalid_subscription`, `subscription_conflict`, `subscription_cycle`, `subscription_requires_transaction`, `unknown_event` and `unknown_operation`, and the warning `subscription_event_undeclared`. `SubscriptionSpec` is exported (#202).
- `deriveSpec` and `checkSpec` give the note `use_case_not_served`: a use case that no command holds, when every output lists its `commands`, unless others call it and it has no `route` (#466).
- `compileContract` compiles an HTTP contract into declarations, assumptions and questions; `InvalidContract` is a contract past its limits. The instructions `init` writes name `afora_from_contract` for a brief with HTTP routes (#467).
- `compileContract` names every piece of a contract in an assumption, a question or `left`, and reads routes in lists, headings and tables with more columns (#467).
- `compileContract` refuses a default outside the values of its key, finds secret names whatever separates their words, and keeps what a long quoted text says of a guarantee past the cut (#467).
- `compileContract` tells each default of the line of an entity, or asks about one that does not fit its type; a cut quote says how much was cut (#467).
- `catalog().useCases` lists `errors` among the `options` of each (#466).
- `idempotent` on a use case and the top-level `idempotency` are validated, generated and extracted back (#371). Issues: `idempotency_conflict`, `invalid_idempotency`, `invalid_idempotent` and `missing_idempotency`.

## 27.2.0-beta.1 — 2026-12-19

The [root CHANGELOG](../../CHANGELOG.md) has the details.

- `validateSpec` refuses the key of `owner`, a sensitive key, `limit` and `offset` in the `where` of `list`, as the use case already did when declared (#465).
- A repository takes `scope: { key, context }`, generated as the `scope` of `repositoryOf` and extracted back (#352). Issues: `invalid_scope`, `unknown_scope_key` and `missing_scope_context`. `useCaseIdsOf` leaves the key of the scope out of the input of the standard use cases.
- `delivery` in `afora.json` (`{ "provider"?, "retention"?, "queues"? }`, experimental) generates the repository `Deliveries` and registers it with the entity `Delivery`; a catalog provider that makes tables gets one for it. A command can name the built-in policy `outboxEvents`. Both round-trip, and a command whose repositories use another provider than `delivery` is refused. New issue codes: `delivery_conflict`, `invalid_delivery`, `missing_delivery` and `policy_requires_transaction` (#334).
- A spec may leave out the `actions` and `relations` of a repository, the `commands` of an output and the `statuses` an exception gives with its own `status` (`invalid_status`). Every function that takes a spec, the loader and the command line derive them first, and tell issues, warnings and fixes on the spec as written. A spec valid in 27.1 derives nothing (#466).
- `deriveSpec(spec, extended?, options?)` gives the complete spec, where each value came from, and `notes` on the derived commands, which `check` and `generate` print with the warnings. Also new: `checkSpec`, the catalogs as the second argument of `loadSpec`, and `isolatesTransactions` on a provider of the catalog. `invalid_commands` lists the declared commands. See the [README](README.md#api) (#466).
- An issue may carry `fix`, and `repairSpec(spec, issues)` applies the safe ones; the first is for `name_collision` (#464).
- `init` takes `--agent codex` (`.codex/config.toml` and `AGENTS.md`), and without `--agent` sets up each client whose files are there. The instructions it writes are shorter, exported as `AGENT_INSTRUCTIONS` and `AGENT_STEPS`. The MCP entry runs `npx` without Bun, an empty folder gets a `tsconfig.json`, and a later run keeps `--app`.
- `init` refuses a file that is not UTF-8 or cannot be written before it writes any. Files are replaced whole, JSON is edited as text, and `--dry-run` prints what `init` sets rather than the files.

## 27.1.0-rc.4 — 2026-12-26

- **Change of behavior:** an `orderBy` of a standard `list`, of a `find` step or of its `find` options on a sensitive key is refused by `validateSpec`, as the core refuses it (SEC-124).
- `relations` is an option of the standard `update` too, and may name a key that holds an entity inside an object or a list (SEC-120).

## 27.1.0-rc.3 — 2026-12-23

See the [root CHANGELOG](../../CHANGELOG.md) for what changed in `@afora/core`.

### Changed

- **Change of behavior:** the `generation` of the record plugin `session` is sensitive, as in the core: an `update` of sessions with no other change key is `generic_unavailable`. A `list` whose `where` names it passes the validation, and is refused when the generated code is loaded (SEC-109).

### Fixed

- An import of an export named with a reserved word (`"../label.ts#default"`) is bound to another name (`default2`), so that the generated code parses.
- A standard `refresh` whose `token` has no `refresh` is `invalid_generic_option` at `options.token` (#553). See the [root CHANGELOG](../../CHANGELOG.md).
- `afora-codegen init` refuses a file whose afora markers are not exactly one pair, in order, and replaces each file whole, keeping its mode. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-rc.2 — 2026-12-22

- `validateSpec` refuses `find` step query arguments that are not valid query options (with `suggestion: "where"` when the key names a field of the entity), unknown `where` keys, and invalid `limit`, `offset`, `withDeleted`, `withExpired` or `orderBy` values (#459). See the [root CHANGELOG](../../CHANGELOG.md).
- `multipleOf` in the validators that `afora-codegen validators` writes follows TypeBox 1.4.9: the remainder of a decimal is compared by the size of the value, no longer by a fixed tolerance. Generate them again to take it.

## 27.1.0-rc.1 — 2026-12-15

- More issues carry `suggestion`: a field named in `unique`, `sensitive` or `change`, the `entity` of a repository, an exception in `errors` or `ensure.error`, a dependency, a `layer`, and a `$reference` whose first name binds nothing. Codes, paths and the order of issues do not change. See the [root CHANGELOG](../../CHANGELOG.md).
- A suggestion names only what would pass (an `ensure.error` the use case lists, `findBy<Key>` only for a unique key); a field type in the wrong case gets one across Std properties and declared types; a name of one or two characters gets one only when it differs in case. See the [root CHANGELOG](../../CHANGELOG.md).
- The repository actions the validator accepts and suggests come from the same list as `catalog().repositoryActions`, and `validateSpec` has its doc comment again.

## 27.1.0-beta.6 — 2026-12-15

- An issue carries `suggestion`, optional, when the name given was most likely meant to be one name; its message ends with `Did you mean "<name>"?`. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.5 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.4. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.4 — 2026-12-14

A candidate of 27.1.0, with no changes since 27.1.0-beta.3. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.3 — 2026-12-10

- `remotes` in `afora.json` (#315): deployed afora applications as services. `generate` reads each contracts document (https only, a size limit, a timeout, no redirect to another origin), refuses one with code (`remote_code`), writes a `remoteServiceOf` service and pins the document with its sha256 in `afora.remotes.lock.json`; `check` and `generate --check` read only the pin and print a diff when a file differs. `client --from` uses the same fetch path. See the [root CHANGELOG](../../CHANGELOG.md).
- `discoverCatalog(root)` and `mergeCatalogs(discovered, given)` (#318): the catalogs the packages of a project declare in the `"afora"` field of their package.json, read as JSON, never imported. `check`, `generate`, `validators`, `client` and `diagram` read them by default; the catalog flags add to them and win, and `--no-discover` turns it off.
- `@afora/codegen/cli` exports `main(argv)` and `USAGE`, the command line of `afora-codegen`, for `afora` of `@afora/cli` (#319). The usage names the `afora` equivalent. See the [root CHANGELOG](../../CHANGELOG.md).
- `main(argv, { bin, reporter })` reports what a command does as events (`loaded`, `issues`, `valid`, `file`, `line`) to a `reporter`, which `afora` uses for its terminal interface and `--json` (#319). The default, `printReporter`, prints the lines `linesOf(event)` gives: the output of `afora-codegen` does not change. `AGENTS`, the clients of `init --agent`, is exported too.

## 27.1.0-beta.2 — 2026-12-09

A candidate of 27.1.0, with no changes since 27.1.0-beta.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.1.0-beta.1 — 2026-12-09

### Added

- `login`, `refresh` and `logout` take `sessions`, the name of a repository whose entity has the plugin `session` and lists `create`, `findById`, `increment` and `delete` (`invalid_generic_option` otherwise); it is generated as a reference to the repository and extracted back by name. A numeric change key of a plugin (the `generation` of `session`) counts for `increment` (#215).
- `logout` takes `owner` and `token`, and `changePassword` takes `token`; the description of the `token` option covers `versionFrom` (a required, integer, sensitive key in the `change` list) and `rotate` (#193, #215).
- `register` takes `takesTokenKeys: true`, accepted only with an `access` that asks for `scopes` (#216).
- A field or a property declaration takes `{ "money": { "currency", "min", "max", "nonNegative", "name" } }`, generated as `ctx.money(...)` (`moneyOf` for a declaration) and extracted back from `describe()`. `validateSpec` checks the options as `moneyOf` does (`invalid_money`): a currency of three upper-case letters or a non-empty list of different ones, bounds that are safe integers, a `min` no greater than `max` (#196).
- An entity takes `implementation`, a class written by hand (`{ "import": "../handlers/booking#Booking" }`): `generate` writes `export class <Name>Base extends entityOf(...) {}` in `<kebab-name>.entity.ts`, with its events bound to the base, and every generated entity the base needs through its fields gets a file of its own. The class extends the base, and the repositories, fields and variants, `build` steps, `application.ts` and `index.ts` use it. Issues: `invalid_implementation`, `invalid_import`, `name_collision`, `file_collision`, `import_cycle` and `generated_file`. Extraction needs the import key `entities.<Name>` for an entity `describe()` marks `implementation: "class"`. See [Entities with methods](../../docs/afora-json.md#entities-with-methods) (#200).
- A record takes `implementation` as an entity does: `generate` writes `export class <Name>Base extends recordOf(...) {}` in `<kebab-name>.record.ts`, and every field, list, variant and entity that names the record, `application.ts` and `index.ts` use the imported class. `validateSpec` reports `invalid_implementation`, `invalid_import`, `name_collision`, `file_collision`, `import_cycle` and `generated_file` at `records.<Name>`. `extractSpec` writes the `implementation` only when `imports` maps `records.<Name>`, and extracts an unmapped record as before (#200).
- The `events` of an entity take `emits`, the events its methods raise, generated as the `emits` option of `entityOf` and extracted back (#201).
- `useCaseIdsOf(spec, name)` gives the ids on the wire of a use case: each path of its input and response that holds an id (dotted, `[]` for the item of a list), `"string"` or `"integer"` as the strategy of its entity says. An entity is given whole (`item.id`, `item.author.id`), a standard use case takes the entity of a key by its id (`authorId`), and a field of type `id` is a string. `catalog().useCases` gives each standard use case `ids: { input, response }`, the paths of the id of its entity (`get`: `id` and `item.id`; `list`: `items[].id`). Types `UseCaseIds` and `GenericUseCaseInfo` are exported (#189).
- `idWireTypeOf(entity)` gives the type of an id on the wire, `"string"` for `"uuid7"`, `"uuid"` and `"key"` (and an `id` left out), `"integer"` for `"serial"`, and `catalog().idStrategies` lists each strategy with its `wire` type (types `IdWireType` and `IdStrategyInfo`). See [Ids](../../docs/afora-json.md#ids) (#189).
- A repository takes `parents`, generated as the `parents` of `repositoryOf` (the parent repository declared first) and extracted back. Issues: `invalid_parents`, `unknown_repository` and `parent_cycle`. See [Parents](../../docs/afora-json.md#parents) (#244).
- `list` takes `where` (#243), and `create` takes `computed`, written with `before` (#247). See [Standard use cases](../../docs/std-use-cases.md).
- A provider entry with `tables: { export, module?, dialect }` makes the tables of the provider: one call of `export` per entity stored through it, with the `indexes` of its repositories, in `schema.ts` for one dialect (given to the provider as `tables` when its options have none) or in `schema.<dialect>.ts` for each of several. `drizzleCatalogOf` of `@afora/drizzle` gives such an entry. See [the README](README.md) and [`@afora/drizzle`](../drizzle/README.md#codegen-and-extraction) (#157).
- `boundaryIssues(spec, root, specDir)` is exported: `projectBoundaryIssues` for a spec whose file is in `specDir`, held to the rules of a spec extended by a path, as `@afora/mcp` checks a spec the root extends (#281).

- A use case that depends on a service of a spec extended as a package, or of a spec it extends in turn, is typed through the application of that spec: `serviceOf<ServiceOf<typeof LibApp, "priceSources">>("priceSources")`, with `import type { App as LibApp } from "@acme/lib"` (the alias of `application.ts`) and `type ServiceOf` from `@afora/core`. Before, its value was `unknown`. A service of the spec itself, or one whose factory is importable from the output, keeps `Awaited<ReturnType<typeof factory>>` (#280). `ServiceOf` and `EventDefinition`, the types of `@afora/core` the generated code imports, are reserved names (`reserved_name`), as its values are.

### Changed

- The description of an exception's `layer` lists `interface` (#187).
- An index may name a sensitive key among its keys; only a sensitive `orderBy` is `invalid_index` (#195).

### Fixed

- `resolveExtended(spec, file, { root })` reads a package of a workspace: a link in `node_modules` that leads to a directory inside `root` (the member `packages/lib` of a Bun, npm or pnpm workspace). Its spec is read from its real path under the rules of a spec extended by a path: its `extends` resolve from its own directory, and it, its `output.dir` and what it extends must stay inside `root`. A link that leaves `root` is refused as before, without naming a path outside it (#279).
- `extractSpec` keeps the default of an enum declared inline in a field (#203).

## 27.0.0 — 2026-12-01

The stable release of 27.0.0-rc.6, with no changes since. See the [root CHANGELOG](../../CHANGELOG.md).

Since 0.0.13, it went through [27.0.0-rc.1](#2700-rc1--2026-11-16), [27.0.0-rc.2](#2700-rc2--2026-11-16), [27.0.0-rc.3](#2700-rc3--2026-11-16), [27.0.0-rc.4](#2700-rc4--2026-11-16), [27.0.0-rc.5](#2700-rc5--2026-11-24) and [27.0.0-rc.6](#2700-rc6--2026-11-24); their sections below list the changes.

## 27.0.0-rc.6 — 2026-11-24

### Security

- **Breaking.** `resolveExtended(..., { root })` looks up a package named by `extends` in the `node_modules` of `root` only (and of its directories, as Node would, but never above `root`, in a package cache or the registry), and its spec, with what that spec extends, must really be inside `<root>/node_modules`, or `SpecLoadError` is thrown. `loadSpec` resolves a package as before. (SEC-54)
- With a root, the messages of `resolveExtended` name a file from the root, never by an absolute path. (SEC-55)

### Fixed

- `generate` writes a key of a free-form JSON value (the options of a stage) as a shorthand property only when it is an identifier, so `{ "200": 200, "true": true }` prints as `{ "200": 200, true: true }` and the generated module parses. (SEC-56)

## 27.0.0-rc.5 — 2026-11-24

### Security

- `generate` trims the end of each printed line in linear time. (SEC-31)
- `output.dir` is relative on every platform: `validateSpec` gives `invalid_output` for one that starts with `/` or `\` (a root or UNC path) or with a drive (`D:`), `resolveExtended` refuses an extended spec with such an `output.dir`, and `confinePath` (so `writeGenerated`) holds a path on another Windows drive outside the project. (SEC-39)
- `loadSpec` and `resolveExtended` report a spec file that is not valid JSON by its path (with a line and column when the runtime gives the offset), never with the parser's message, which could quote the file. (SEC-33)

### Fixed

- The file name of a use case kept in its own file (`register-user.use-case.ts`) is made in linear time for a name with a long run of capitals; the names are the same as before.
- `projectBoundaryIssues`, `resolveExtended` and `confinePath` refuse `node_modules` and `.git` in the spellings Windows reads as them too: with trailing dots or spaces, with a stream suffix (`:...`) and as a short name (`NODE_M~1`, `GIT~1`), on every platform. (SEC-40)
- `extractSpec` no longer drops the hooks of a sink (#199): a stage whose description has `hooks: true` (as `hono(options, { authenticator })`) throws an `ExtractionError` naming `outputs.<Name>.pipe.<index>` until it is mapped in `imports` (`--import` in the CLI), and is then written as `{ "import": "..." }`. It was written as `{ "sink", "options" }` before, so the generated code had no authenticator and no middlewares, and the mapping was ignored.

## 27.0.0-rc.4 — 2026-11-16

### Security

- `generate` trims the trailing `/` of `output.dir` in linear time; the regular expression it went through took seconds on a long run of `/` not at the end. The trailing `/` of an `import` module is trimmed without a regular expression too (that one was not reachable: the module is normalized first).

## 27.0.0-rc.3 — 2026-11-16

### Security

- A relative `{ "import" }` or `extends` is refused (`outside_project`) when any file a runtime may load for it (`x`, `x.ts`…`x.json`, `x.ts` for `x.js`, `x/index.*`, the entry points of `x/package.json`, `x/afora.json` for an `extends`) is a symbolic link that leaves the project; `resolveExtended(..., { root })` also checks the real path of each spec file it reads. (SEC-05)
- `boundaryIssues` (run by `resolveExtended` on each spec it reaches by a path) refuses an `output.dir` that is absolute, has a `..` or leaves the project. (SEC-06)
- `output.dir` in a folded spelling of `node_modules` or `.git` (`node_moduleſ`, fullwidth letters, combining marks) is `outside_project`; `confinePath` refuses paths in `node_modules` or `.git`, so `writeGenerated` refuses the file. (SEC-17)

### Added

- The standard use cases of `@afora/core` take new options, and a spec can declare them: `changePassword` (`as`, `owner`, the hooks), `relations` on `create` and `register`, `maxLimit` on `list`, `owner` on `restore`, and `owner.key: "id"`.
- `validateSpec` refuses at declaration what the core refuses: `owner.key: "id"` on `create`/`register`, `restore` with `owner` without the `exists` action, a `maxLimit` that is not a whole number of at least 1, a malformed `relations` (`invalid_generic_option`); an `update` whose change keys are all sensitive, or whose owner key is one of its change keys (new code `generic_unavailable`).

## 27.0.0-rc.2 — 2026-11-16

A candidate of 27.0.0, with no changes since 27.0.0-rc.1. See the [root CHANGELOG](../../CHANGELOG.md).

## 27.0.0-rc.1 — 2026-11-16

The first release candidate of 27.0, with the API of 0.0.13; it needs `@afora/core >=27.0.0-rc.1`. See the [root CHANGELOG](../../CHANGELOG.md).

## 0.0.13 — 2026-11-16

### A status chosen at run time (#116)

- A use case route takes `"statuses": [503]`, the other statuses its `execute` may choose with `withStatus` (in hand-written code, or in the function of a `run` step): checked as `useCaseOf` checks it (`invalid_route` for a status that is not a 2xx with a body, a 4xx or a 5xx, for 204, 205, 400, 500, a duplicate or the route `status`), generated and extracted back. `afora.schema.json` has it.

### File fields (#118)

- A field or a property declaration `{ "file": { "types": ["image/png"], "maxBytes": 5000000 } }` (and the Std `"file"`), generated as `ctx.fileOf(...)` / `fileOf(...)`, extracted back and checked (`invalid_file`; not an environment variable); `afora.schema.json` has it. New types `FileField` and `FileOptionsSpec`. An entity holding a file is `entity_file`, a sensitive or unique file `invalid_file`.

### Serial ids (#122)

- An entity takes `"id": "serial"`, a positive integer the database assigns on `create`, generated as `{ id: Serial }` and extracted back; `afora.schema.json` has it.

### Security: the project boundary (#69)

- `projectBoundaryIssues` reports `outside_project` for the specifiers that escaped it: a package path with a `.` or `..` segment (`pkg/../../../x`, which resolves from `node_modules/pkg` to outside the project, for an `import` and for an `extends`), a backslash or a percent-encoded character in any module (Node and Bun resolve an import as a URL, so `./a\..\..\x` and `./%2e%2e/x` climb out although `path.resolve` keeps them inside on POSIX), control characters, a module built into the runtime (`child_process`, `fs`, `bun`: a `run` step could call `execSync`), a relative module or `extends` that goes through a symlink leaving the project, and an `output.dir` in `node_modules` or `.git`.
- A relative module is also resolved as the URL a runtime loads, and must land inside the project: a `?` or `#` in a module is refused (`../../../evil.ts?/../project/x.ts` is a folder to `path.resolve` and `../../../evil.ts` to Node and Bun). The `node_modules` and `.git` check of `output.dir` ignores case (`Node_Modules`, `.GIT`) and also applies to where a symlinked `output.dir` really is.
- `resolveExtended(spec, file, { root })`: with `root`, each spec reached by a path, at any depth, must pass the boundary check from its own directory (its `extends`, `import`s and `output.dir`), or `SpecLoadError` is thrown before what it extends is read. A spec reached as a package is not checked.
- `generate` writes a `__proto__` key of a JSON value (a provider's options, say) as the computed key `["__proto__"]`, so it stays an own property, as `JSON.parse` gave it, instead of setting the prototype of the object.

### A list as the response (#117)

- The `response` of a use case written in the spec can be a list field: `"Article[]"`, `{ "type": "Article", "list": { "maxItems": 50 } }`, `"string[]"` or `{ "fields": {...}, "list": true }`, generated as `listOf(...)` and extracted back from `describe()` (`responseList`). It must be a list, not optional, and not of variants (`invalid_blueprint`); a `route.setCookie` with it is `invalid_route`. `afora.schema.json` describes it.

### Services (#115)

- A top-level `"services": { "cache": { "import": "../services.ts#cache" } }` names the factory of each service of the application, generated as `applicationOf({ services })`. A use case names one in its `dependencies` (`{ "cache": "cache" }`), generated as `serviceOf<Awaited<ReturnType<typeof cache>>>("cache")`, with the factory imported by `import type`, so a hand-written `execute` reads it typed by what the factory returns. One inherited from a spec extended by a relative path, or whose factory comes from a package, is typed the same; one whose factory cannot be imported from the child (relative to a spec reached as a package, or of a nested extended spec) is `unknown`. Issues: `invalid_services`, `invalid_name` (also for a service named `Logger`), `duplicate_name` (a service named like a declaration) and `invalid_import`. `extractSpec` needs `imports["services.<name>"]`. `afora.schema.json` describes it.

### Imported use cases as dependencies (#64)

- **Breaking.** A use case implemented by `{ "import" }` can be a dependency of another use case, and a steps use case can `call` it; the `import_dependency` issue is gone. Each use case that hand-written code needs (the `<Name>Base` of every `import` use case, and every steps use case such a class depends on) is generated in its own `<kebab-name>.use-case.ts` in `output.dir`, which never imports `use-cases.ts`; `use-cases.ts` re-exports it. A handler imports its base from that file (`import { RegisterBase } from "../domain/register.use-case"`); importing it from `use-cases.ts` keeps working only as long as no other use case (steps or `import`) depends on that handler: the dependent's `<kebab-name>.use-case.ts` imports the handler, the handler imports `use-cases.ts`, and `use-cases.ts` re-exports the dependent's file, a loop of imports that can reach the handler before its class is defined. The validator does not read handler code, so it cannot report this.
- New issues: `import_cycle`, a hand-written module that would import itself back through the generated files, and `file_collision`, two use cases that would get the same file name (file names are lowercase kebab-case, so `GetURL` and `GetUrl` collide), and `generated_file`, an `{ "import" }` (or the `import` of an opaque property) whose module, resolved from `output.dir`, is a file the generator writes there (one of `GENERATED_FILES` or an emitted `*.use-case.ts`). `writeGenerated` removes stale `*.use-case.ts` files that carry the generated banner, and refuses a file without the banner whatever its name, with a reason that names it and says to rename it. `import_cycle` treats `../handlers/all`, `../handlers/all.js` and `../handlers/all/index.ts` as one module.

### Tracing (#65)

- `"trace": { "import": "./trace.ts#tracer" }` at the top level of a spec is the tracer of the application (`otelTracer()` of `@afora/otel`, say), generated as `applicationOf({ trace })`. Anything but an import is `invalid_trace`. `extractSpec` needs `imports.trace` for an application with a tracer, which `describe()` gives as opaque. `afora.schema.json` describes it.

### `params` on a `run` step

- A `run` step of `afora.json` may declare `"params"`, a blueprint by name or `{ "fields": {...} }` whose fields match its `args` by position, so the args are checked before the function runs (see `docs/use-cases.md#steps` of `@afora/core`). `validateSpec` and `afora-codegen check` resolve it like the `input` of a use case and report `invalid_args` when a list of args has another length; `generate` emits it as a blueprint; `extractSpec` gives it back by its fields, and `normalizeSpec` compacts them. `afora.schema.json` has it. Needs the `@afora/core` that reads `params`.

### Project boundary (#69)

- `projectBoundaryIssues(spec, root)`: the places where a spec reaches outside a project directory, as issues `outside_project`: an `{ "import": "<module>#<name>" }` whose module is a file outside it (resolved from `output.dir`), an absolute path or a URL, and an `extends` outside it. For tools that take a spec from someone they do not trust; `validateSpec` does not run it, since a spec has no directory of its own. `@afora/mcp` runs it on every spec.

### Routes and access (#75, #60)

- A use case takes `"route"` (`{ method, path?, status?, query?, headers?, cookie?, setCookie? }`) and `"access"` (`{ public: true }` or `{ scopes?, owner?, context? }`), in a written use case and beside `"generic"` in a standard one. They are generated as the `route` and `access` settings of `useCaseOf` (options of a standard use case; no decorators are written) and extracted back from `describe()`, whether the class used the settings or `@Route` and `@Access`. `afora.schema.json` describes both.
- Validation: `invalid_route` and `invalid_access` for a malformed declaration and, in a written use case, for a key that is not in the input, the response or the context, or that a route reads from two places.
- The catalog lists the standard `refresh` and `logout`, and `token` among the options of `login`.

### Schema evolution (#28)

- Fields take `"fill"` and `"renamedFrom"` in the object form of a type or enum field (not a list), generated as options of `with` (`ctx.enumOf([...]).with({ fill })`, `ctx.text({ renamedFrom })`) and extracted back to the field level from `describe()`; an enum refined only with them is no longer opaque. Entities take `"schemaVersion"`, `"upgrade"` (`{ "<n>": { "import": "./upgrades#toV2" } }`, generated as imported bindings; extraction needs `entities.<Name>.upgrade.<n>` in `imports`) and `"previousNames"`, in `afora.schema.json` too. Invalid values are `invalid_option`, `invalid_import`, `invalid_field` or `invalid_enum`. Generated code with them needs the `@afora/core` that has schema evolution.
- CLI: `afora-codegen schema lock <file.ts>#App [--out afora.lock.json] [--force]` writes the schema lock of the application, refusing a change that lacks its declaration or version bump unless `--force`; `afora-codegen schema check <file.ts>#App [--lock afora.lock.json]` fails when the lock is stale, a declared change is unsatisfied, an entity of the lock is gone without `previousNames`, or a `schemaVersion` went down, and prints an `upgrade` stub for each missing step.

### Optimistic concurrency and atomic increment (#44, #34)

- An entity takes `"versioned": true`, generated as `entityOf(..., { versioned: true })` and extracted back from `describe()`. Its identity has `version`, so a field `version` is `identity_key` and `change: ["version"]` is `change_identity`; on a record it is `unknown_key`, and a value that is not a boolean is `invalid_option`.
- `increment` is a repository action, listed in `catalog().repositoryActions` and `afora.schema.json`; it needs a number key in the entity's `change` (`increment_needs_number`), and a `find` step cannot call it (`write_in_find`). The generated code needs the `@afora/core` that has it.

### Added

- Records that expire (#35): `"expires": { "after": { "days": 400 } }` or `{ "at": "<a dateTime or date field>" }` on an entity, generated as the `expires` option of `entityOf` and extracted back from `describe()`. New issue `invalid_expires`; with `after`, a field named `expiresAt` is `identity_key`. New type `EntityExpiresSpec`. Generated code with `expires` needs the `@afora/core` that has records that expire.
- Entity events in the spec: `"events": { "onCreate"?, "onUpdate"?, "onDelete"? }` on an entity, each an event name or `{ name, handler: { import } }` (or a list), generated as `export const <Name>Events = { ... eventOf(...) }` with the lifecycle options of `entityOf`, and extracted back from `describe()` (`entities.<Name>.events.<event>` in `imports` for a handler). New issues `invalid_event` and `event_conflict`; `name_collision` when a declaration takes `<Name>Events`.
- Event policies in the spec: a command's `events` may be `{ "policy": name, "options"?: {...} }`, generated as the call of the factory (`publishEvents({...})` from `@afora/core`, or the export of a policy of the `policies` option) and extracted back from `describe()`. The top-level `publishers` (`{ key: { "import": "./realtime.ts#hub" } }`) becomes `applicationOf({ publishers })`, and extraction needs `publishers.<key>` in `imports`. New issues `unknown_event_policy`, `invalid_event_policy_options`, `unknown_publisher`, `invalid_publishers` and `invalid_policy_catalog`; `catalog().policies`; the `policies` option and the `--policies <module>` flag; the types `EventPolicySpec` and `EventPolicyCatalogEntry`. Generated code with a policy needs the `@afora/core` that has event policies.
- Standard use cases that write take `before` and `after` (`{ "import": "./file.ts#function" }`), `dependencies` (key -> a declared use case, repository or environment, or `"Logger"`) and `throws` (exception names, or `{ "core": "Name" }`) in their `options`: validated (`invalid_generic_option`, `invalid_import`, and the dependency issues of a written use case), generated into the options of the `StdUseCases` call with the functions imported, and extracted back (`useCases.<Name>.before` and `.after` in `imports`). `catalog().useCases` lists them; `catalog().factories` says how `jsonOf` is written, and `"json"` is a Std field type.

## 0.0.1 — unreleased (draft: dated when it is published)

### Changed

- `Spec.useCases` holds `UseCaseSpec | GenericUseCaseSpec`. Each has the keys of the other as optional `undefined`, so reading `spec.useCases.Register.input` still type-checks, now possibly `undefined`.
- `findCursor` is accepted in the `actions` of a repository and as the action of a `find` step, listed in `catalog().repositoryActions` and in `afora.schema.json`. The generated code needs `@afora/core` 0.0.6 or later.
- Records and entities are generated with their declared name, `recordOf(blueprint, { name: "User" })` and `entityOf(blueprint, { name: "User" })`, so the name a provider keys its storage by does not depend on the class name, which bundlers rename. The generated code needs `@afora/core` 0.0.6 or later.

- TypeBox (`^1`) is a required peer dependency, shared with `@afora/core` and the generated application's own schemas.
- Record and entity fields may now be named `blueprint` and `options`, following the core's move of instance metadata to `Meta`. Covered by generation, persistence and extraction round trips; the spec shape is unchanged.

### Added

- Standard use cases in `afora.json`: `{ "generic": "create", "repository": "Posts", "options": {...} }` declares a use case of `StdUseCases` made for a repository, generated as `export const CreatePost = StdUseCases.context.create(Posts, {...})` and extracted back as written, with no import to map. `catalog().useCases` lists them (`GenericUseCaseInfo`: `actions`, `plugins`, `options`), and the validator reports `unknown_generic`, `unknown_repository`, `generic_requires_action`, `generic_requires_plugin` and `invalid_generic_option`. Also exported: `GenericUseCaseSpec`. Requires `@afora/core` 0.0.7 or later.
- The `restore` repository action (`restore_needs_soft` without `"deletion": "soft"`) and the `restore` step; `ifPresent` on a `change` step; `args` as one `$reference` to a list.

- `commands.<Name>.environments`: the environments of a command, checked like those of a repository (`unknown_environment`, `duplicate_environment`, `invalid_option`), generated as `environmentDependencies`, dropped when empty by normalization, and extracted back from `describe().commands`.
- Round-trip suite of complete applications, `tests/roundtrip` (`bun run test:roundtrip`): three specs that use every feature (extending another spec included) go JSON -> app -> JSON and keep the same normalized spec after type-check, Biome and a behavioral run, and two hand-written applications go app -> JSON -> app with the same behavior functions passing on the original and on the generated code.
- `commands` and `outputs` in the spec. Commands `{ description?, tags?, context?, useCases, transaction?, events?, onEventError? }` and outputs `{ commands, statuses?, pipe }` are validated (stable codes such as `unknown_use_case`, `invalid_operation`, `invalid_events`, `event_error_requires_after_commit`, `unknown_command`, `unknown_stage`, `stage_kind_mismatch`, `sink_not_last`, `invalid_stage_options`, `invalid_status`; `transaction` is checked when the code runs), normalized (defaults dropped), generated as `commands.ts` (`commandOf`) and `outputs.ts` (`outputOf`) and registered in `application.ts`, and extracted from `describe().commands` / `describe().outputs` (`imports` keys `commands.<Name>.events`, `commands.<Name>.onEventError`, `outputs.<Name>.pipe.<index>`, else `ExtractionError`). New types `CommandSpec`, `OutputSpec`, `PipeEntrySpec`, `StageCatalogEntry`.
- Stage catalog: `stages` in the `validateSpec` / `generate` options (`{ name, module, export, kind? }`, like `providers`), `--stages <module>` in the CLI and `catalog().stages` for the built-in `select` and `openapi` of `StdStages`.
- Extraction names the registered blueprints a use case or command uses as `input`, `response` or `context` (`"input": "RegisterInput"`) from the new `refs` of `describe()`, and keeps inline `fields` for the ones that are not registered.
- `exceptions` and `useCases` in the spec (the v1 rejection of `useCases` is gone): exceptions `{ layer, message? }`, use cases with metadata, `input`/`response`/`context` (blueprint name or inline `fields`), `dependencies`, `errors` (declared or core exceptions, listed by `catalog().exceptionLayers` / `coreExceptions`) and an `implementation` that is `{ steps }` (the T15 DSL, validated with the core's codes plus `unknown_exception`, `unknown_blueprint`, `invalid_import`, `import_dependency`) or `{ import }` (generated `<Name>Base` that the hand-written class extends). Generated as `exceptions.ts` and `use-cases.ts` and registered in `application.ts`; extracted from `describe()` (`imports` keys `useCases.<Name>` and `useCases.<Name>.run.<name>`, else `ExtractionError`); normalized (default `tags`, `deprecated` and message dropped). An exception whose message is a function is extracted without `message`.
- `provider` in the spec, at the application and per repository: `"inMemory"`, `{ "use", "options" }` or `{ "import": "./file.ts#name" }`, with `{ "import" }` references nested in the options. Validated (`unknown_provider`, `invalid_provider`, `invalid_import`, `invalid_provider_catalog`), normalized (`"inMemory"` is `{ use: "inMemory", options: {} }`; an omitted provider is never a shared one), generated (`provider:` in `applicationOf` / `repositoryOf`, named imports) and extracted from `describe()`. External providers are a codegen option, `{ providers: [{ name, module, export }] }`, accepted by `validateSpec(spec, extended, options)` and `generate(spec, extended, options)`; the CLI takes `--providers <module>`. An opaque provider needs `imports` (`provider`, `repositories.<Name>.provider`; CLI `--import key=./file.ts#name`) or extraction throws `ExtractionError`.
- Repository actions `findMany`, `exists` and `findPage` in the spec, schema, validation, generation and extraction.
- Repository `deletion: "hard" | "soft"` in the spec, schema, validation (`invalid_deletion`), generation and extraction. Normalization omits the default `hard`; round trips preserve soft deletion behavior.
- First version. `afora.json` (version 1): `properties` (`base` + `with`, `enum`, `opaque` imports), `blueprints`, `records`, `entities`, `environments`, `repositories`, `extends` and `output.dir`; `useCases` is reserved. Fields in shorthand (`"Age?"`, `"string[]"`) or object form.
- `validateSpec(spec, extended?)`: issues with `path`, `code` and `message` for unknown references, name collisions, cycles, reserved and identity keys, `unique`/`sensitive`/`change`, plugins, repository actions and relations, and `with` options.
- `generate(spec, extended?)`: deterministic, Biome-clean files (`properties`, `blueprints`, `records`, `entities`, `environments`, `repositories`, `application`, `index`) using only the public API of `@afora/core`.
- `extractSpec(app)` and `normalizeSpec`: the inverse of `generate`, from `app.describe()`.
- `catalog()`, read from `@afora/core` at runtime; `specSchema` and `afora.schema.json`.
- `loadSpec`, `resolveExtended`, `writeGenerated` and `confinePath` (writes confined to the project, only files with the generated banner are overwritten or removed).
- `afora-codegen check | generate | extract`.
