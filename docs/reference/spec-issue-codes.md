# Spec issue codes

`afora_spec_validate`, `afora check` and the other MCP tools that read an `afora.json` return what is wrong with it as issues: `{ path, code, message }`, and `spec`, the file, for an issue in a spec the root extends. `path` says where in the spec, `message` says what is wrong in words, and `code` says which rule it breaks. `warnings` have the same shape and never make a spec invalid: `valid` stays `true`.

The `code` values are part of the contract ([VERSIONING.md](../../VERSIONING.md)): a new code is an additive change, so match on a code with a fallback for one you do not know. The text of `message` is not part of the contract. When the name given was most likely meant to be one name, the issue also has `suggestion`, that name (`"email"` for a field typed `"emial"`), and its message ends with `Did you mean "email"?`. The format of the file is in [afora.json](../afora-json.md); the issue codes of a value parsed at runtime are in [Issue codes](issue-codes.md).

An issue, a warning or a note about a value the spec leaves out and codegen derives ([what you can leave out](../afora-json.md#what-you-can-leave-out)) has the path of the declaration the value came from, and its message says so. A `fix` never touches a derived value.

## Fixes

An issue whose fix is known also has `fix`: `{ safety, ops }`, where `ops` is a JSON Patch ([RFC 6902](https://www.rfc-editor.org/rfc/rfc6902)) on the spec that was checked.

- `"safe"`: there is one candidate, it renames only a name made up in the spec, and it changes no route, no operation id and no stored name. `afora_spec_write` and `afora_spec_upsert` apply it, validate the result, write it and answer the issues they fixed under `repaired`. `repairSpec(spec, issues)` of `@afora/codegen` does the same in code.
- `"review"`: someone has to decide. It is never applied.

When the spec is still invalid once repaired, nothing is written, and the issues are told with the names and paths of the spec as it was sent: those the repair fixes, then those that are left. A fix marked `"safe"` can be left for the next write to apply.

`name_collision` has a fix when one of the declarations is a repository of the spec: the repository `Posts` becomes `PostsRepository`, in `repositories` and in every reference to it (`relations`, `parents`, the repositories of a team, the `repository` and `sessions` of a standard use case, `dependencies`, and the `auth.check`, `auth.apiKey` and `auth.team` of an output). The repository is the one renamed because its name stays inside the generated code: its rows are stored by its entity, and a use case calls it by the key of its `dependencies`, which is kept. The name of a command is in its default route, the ids of its operations and the keys of `route`, and the name of an entity is in its table, so neither is ever renamed. The fix is to review when:

- a dependency could mean the other declaration (a use case or an environment has the name too);
- the name is in options the generator passes on without reading, as a value or a key, such as those of a stage or a provider;
- the `auth.check` or `auth.apiKey` of an output names the repository, since that name may also be a key of the `repositories` given to the sink in code;
- an extended spec has a repository of that name;
- the project already has the repository, which code written by hand may import (the MCP tools check it).

There is no fix when no repository is involved, or when the new name is already in use.

## Spec and files

| Code                  | When                                                                                                                                                              |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extends_conflict`    | Two specs joined by `extends` declare different things under one name, or the same declaration under two names.                                                  |
| `file_collision`      | Two declarations would be generated into the same file (names that differ only in case or separators) and each needs a file of its own for a hand-written class. |
| `generated_file`      | A hand-written `import` points at a file inside the output directory, which the generator writes and overwrites.                                                  |
| `import_cycle`        | The generated files would import each other in a loop, because a hand-written module holds several classes or functions.                                         |
| `internal_error`      | The validator itself failed on the spec; the message carries the error.                                                                                            |
| `invalid_extends`     | `extends` is not an array of references (relative paths or package names), lists one twice, names a file the project cannot read, or is used in a spec read from a URL. |
| `invalid_output`      | `output.dir` is not a relative directory inside the project (no `..`).                                                                                             |
| `invalid_spec`        | The spec (or the document of a remote) is not a JSON object.                                                                                                       |
| `outside_project`     | A path of the spec (an `import`, an `extends` entry or `output.dir`) is absolute, goes through `..` or a symbolic link out of the project, or points into `node_modules` or `.git`. |
| `unresolved_extends`  | A spec named in `extends` was not loaded; give a relative path to its `afora.json` or a package that ships one.                                                   |
| `unsupported_core_version` | A warning of `check`, at the root: the installed `@afora/core` is on a line with an [end date](../../VERSIONING.md#supported-versions). |
| `unsupported_version` | `version` is not `1`. |

## Formulas

| Code                          | When                                                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `formula_conflict`            | A formula gives what the spec, or another formula, already has: a field, a record plugin, an operation, the name of a use case or a route.                             |
| `formula_key_unchecked`       | Warning. A formula uses an opaque property. The spec does not say its kind, nor if it is sensitive: the application checks both.                                       |
| `formula_not_served`          | Warning. The formulas of an entity have use cases, and no command has a resource that serves them.                                                                     |
| `formula_opaque_key`          | What a formula gives depends on the kind of an opaque property, which the spec does not say.                                                                           |
| `formula_requirement_missing` | An entity, or its repository, lacks what a formula requires. Has a `fix` to review when adding a key, a record plugin, a unique key or `"deletion": "soft"` is enough. |
| `formula_sensitive_key`       | A formula uses a sensitive key of the entity and does not say why.                                                                                                     |
| `invalid_formula`             | An entry of `formulas` is not a formula, or lists one twice, or `without` names a part it does not give.                                                               |
| `invalid_formula_option`      | An option of a formula is missing, unknown, of a wrong value, or names a key the entity does not have or of a kind the option does not take.                           |
| `invalid_resource`            | A resource of a command is not one: no `path`, unknown or empty `actions`, or `names` of operations it does not have.                                                  |
| `unknown_formula`             | An entry of `formulas` names a formula that does not exist.                                                                                                            |

## Declarations and names

| Code                    | When                                                                                                            |
| ----------------------- | --------------------------------------------------------------------------------------------------------------- |
| `duplicate_environment` | An environment is listed twice in the `environments` of a repository or a use case.                             |
| `invalid_collection`    | A collection (`blueprints`, `records`, `entities`, `useCases`...) is not an object of declarations by name.     |
| `invalid_declaration`   | A declaration is not an object.                                                                                 |
| `invalid_option`        | A key of a declaration holds a value of the wrong kind (a `description` that is not a string, `tags` that are not distinct strings, an unknown `id` strategy...); the message says what is expected. Also at the `actions` of a repository that leaves them out when none can be derived: list the methods it gets. |
| `name_collision`        | A name is already taken: by another declaration (names are shared by every kind), by one of an extended spec, by the generated `<Name>Base` of a declaration or by the holder of its events. |
| `reserved_name`         | A declaration is named like an export of `@afora/core`, or `App` or `Providers`, which the generated code imports or exports. |
| `unknown_environment`   | A name in `environments` is not a declared environment.                                                         |

## Fields and properties

| Code                        | When                                                                                                                              |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `identity_key`              | A field uses a key every entity already has (`id`, `createdAt`, `updatedAt`, `deletedAt`, or the `expires` key); remove it from the fields. |
| `invalid_enum`              | An `enum` is not a non-empty array of unique strings or numbers, has no valid `name`, or its `default` or `fill` is not one of its values. |
| `invalid_environment_field` | A variable of an environment is a list, a file, an object or one of several objects: an environment holds properties only.        |
| `invalid_field`             | A field is not a type name (with optional `[]` and `?`) or an object with exactly one of `type`, `enum`, `file`, `money`, `sequence`, `fields` or `variant`; also a bad `optional`, `fill` or `renamedFrom`. |
| `invalid_fields`            | `fields` is not an object of fields by key.                                                                                       |
| `invalid_file`              | A `file` field is malformed (`types`, `maxBytes` or `name`), or a file is used where it cannot be (for example as a unique key).  |
| `invalid_derive`            | `derive` is not an object of keys, names an identity key or a sequence, derives a key from itself or in a cycle, reads through a list or a variant, or copies a sensitive value into a key that is not `sensitive`. |
| `invalid_key`               | A field key is not an identifier (letters, digits, `_` or `$`, not starting with a digit).                                        |
| `invalid_list`              | `list` is not `true` or an object of `minItems` and `maxItems`, an option is not a non-negative integer, or `minItems` is above `maxItems`. |
| `invalid_money`             | A `money` field is malformed: its `currency` is not an ISO 4217 code (or a list of them), `nonNegative` is not a boolean, or no amount is accepted. |
| `invalid_sequence`          | A `sequence` is not `{ "per"?: key }`, is not a field of an entity itself, or is in `change`; its `per` is not a required, non-sensitive field holding a text, a number or an entity, or is in `change`; or the key is in `unique` while its `per` is not the key of the repository's `scope`; or two repositories create its entity over one provider with other scopes. |
| `invalid_property`          | A declared property does not have exactly one of `base`, `enum`, `file`, `money` or `opaque`, or its `optional`, `opaque`, `import`, `ref` or `base` is malformed. |
| `invalid_variant`           | A `variant` is malformed (`key` or `of`), names something that is not a declaration, names a record or entity as two variants, or a variant declares the key the variant is told apart by. |
| `invalid_with`              | `with` is not an object, refines an opaque property, names an option the property does not have, or gives an option the wrong kind of value (`pattern`, `multipleOf`, `min` above `max`...); also `with` on something that is not a property. |
| `reserved_key`              | A field key is a member of every object (such as `constructor`) or of every record or entity; rename the field.                   |
| `unknown_type`              | A field names a type that is neither a Std property nor a declaration of the spec (or the specs it extends).                      |
| `unusable_type`             | A field names a Std property that needs a TypeBox schema, which JSON cannot carry; declare an opaque property that imports it.    |
| `wrong_kind`                | A name is a declaration of another kind than the place accepts (a use case where a blueprint is expected, an entity in an environment, a blueprint as the base of a property...). |

## Records and entities

| Code                | When                                                                                                                   |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `change_identity`   | `change` lists an identity key of an entity, which cannot be changed.                                                  |
| `duplicate_plugin`  | A record plugin is listed twice.                                                                                       |
| `entity_file`       | An entity has a field that holds a file; store where the file went (a URL, a storage key) instead.                     |
| `event_conflict`    | An event name is used again with another handler; one name is one event.                                               |
| `invalid_event`     | An event is not an identifier or `{ "name", "handler"? }`.                                                             |
| `invalid_expires`   | `expires` is not `{ "after": { "days": ... } }` or `{ "at": "<a date field>" }`, or `at` does not name a date field.  |
| `invalid_implementation` | `implementation` is not `{ "import": "./file.ts#Class" }` (or, for a use case, `{ "steps": [...] }`).            |
| `plugin_conflict`   | A plugin adds a key the fields already declare, or one that an identity key or another plugin already takes.           |
| `unknown_field`     | A key named in an option (`unique`, `sensitive`, `change`...) is not a field of the declaration or of its plugins.     |
| `unknown_plugin`    | A plugin is not one of the Std record plugins.                                                                         |

## Repositories and providers

A repository gets only the methods listed in `actions`. `findBy<Key>` (`findById` too) is for unique keys only: `id`, the keys in the entity's `unique`, fields whose property is always unique (`slug`) and the unique keys of its plugins (`email` of `authenticatable`). `findManyBy<Key>` is for keys that are not unique. `create`, `update`, `delete`, `restore`, `increment`, `count`, `findMany`, `exists`, `findPage`, `findCursor`, `explain` and `forEachPage` need no key. `relations` lists exactly one repository for each entity the repository's entity holds: in its fields, or inside the records, blueprints, nested objects and variants they hold. It stops at an entity: when `Post` holds `User` and `User` holds `Org`, the relations of `Posts` are `["Users"]`, and listing `Orgs` there is `extra_relation`.

| Code                       | When                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `action_not_unique`        | `findBy<Key>` names a key that is not unique; use `findManyBy<Key>` or add the key to the entity's `unique`.                           |
| `action_unique`            | `findManyBy<Key>` names a unique key; use `findBy<Key>`.                                                                               |
| `action_unknown_key`       | `findBy<Key>` or `findManyBy<Key>` names a key the entity does not have.                                                               |
| `duplicate_action`         | An action is listed twice.                                                                                                             |
| `extra_relation`           | `relations` lists a repository of an entity the repository's entity does not hold itself; an entity held only through another entity is not held. |
| `increment_needs_number`   | `increment` is listed but the entity has no number key in its `change` list.                                                           |
| `invalid_deletion`         | `deletion` is not `"hard"` or `"soft"`.                                                                                                |
| `invalid_index`            | `indexes` is not an object of `{ "where": [keys], "orderBy"?: key, "startsWith"?: key }` by identifier, a key is listed twice, an `orderBy` is sensitive or not scalar, a `startsWith` is not in the `text` of the repository or stands beside an `orderBy`, or two indexes are the same. |
| `invalid_log`              | `log` is not `{ level?, providers? }` or an import, or its `providers` is not a list of `"console"`, `"json"` or imports.             |
| `invalid_log_level`        | The log `level` is not one of the levels listed in the message.                                                                        |
| `invalid_parents`          | `parents` is not an object of `{ "repository", "onDelete": "cascade" or "restrict" }` by the key that holds the parent's id, or the key is an identity key or not a single value. |
| `invalid_provider`         | A provider is not `"inMemory"`, `{ "use", "options"? }` or `{ "import" }`; or has other keys, bad `options`, or a non-finite number. |
| `invalid_provider_key`     | A key of `providers` is not camelCase, or is `inMemory`, the built-in provider.                                                        |
| `invalid_relations`        | Two repositories listed in `relations` are of the same entity; list one per entity.                                                    |
| `invalid_scope`            | `scope` is not `{ "key", "context" }`, its `context` is not an identifier, or its `key` is an identity key, optional, does not hold a text or a number, or is not the one of another repository of the entity. |
| `invalid_trace`            | `trace` is not an import of a tracer.                                                                                                  |
| `many_unavailable`         | `patchMany`, `incrementMany` or `deleteMany` is listed but would leave an event or the children of a parent behind, or the entity has no key it could write. |
| `missing_provider_tables`  | A provider with several dialects needs `tables`, because codegen writes one schema per dialect and cannot choose.                      |
| `missing_relation`         | The repository's entity holds an entity (in its fields, or inside the records, blueprints, nested objects and variants they hold) whose repository is not listed in `relations`. |
| `parent_cycle`             | `parents` make a loop of repositories; a delete walks parents to children, so they cannot loop.                                        |
| `provider_conflict`        | Two specs joined by `extends` declare a provider of the same key that is not the same provider.                                        |
| `patch_unavailable`        | `patch` is listed but the entity has no change key it could write, or has `upgrade`.                                                   |
| `restore_needs_soft`       | `restore` is listed but the repository does not have `"deletion": "soft"`.                                                             |
| `unknown_entity`           | The `entity` of a repository is not a declared entity.                                                                                 |
| `unknown_index_key`        | An index names a key the entity does not have.                                                                                         |
| `unknown_log_provider`     | A log provider is not `"console"`, `"json"` or an import.                                                                              |
| `unknown_provider`         | A provider name is not `"inMemory"` or a key of `providers`, or `use` is not a provider of the catalog.                                |
| `unknown_relation`         | A name in `relations` is not a declared repository.                                                                                    |
| `unknown_repository`       | A name is not a declared repository (a parent of `parents`, or the repository of a standard use case).                                 |
| `unknown_scope_key`        | The `key` of a `scope` is not a key of the entity.                                                                                     |

## Exceptions

| Code                | When                                                                                                  |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| `duplicate_error`   | An exception is listed twice in the `errors` of a use case.                                           |
| `invalid_layer`     | The `layer` of an exception is not one of the layers listed in the message.                           |
| `invalid_message`   | The `message` of an exception is not a non-empty string.                                              |
| `invalid_status`    | The `status` of an exception is not an integer from 400 to 599.                                       |
| `unknown_exception` | A name in `errors`, `statuses`, `ensure.error` or a `catch` is neither a declared exception nor a core one (see `coreExceptions` in `afora_catalog`). |

## Use cases

| Code                       | When                                                                                                                          |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `contract_only`            | A use case without `implementation` (a contract) is called by a command or a dependency, or has keys only an implementation takes. |
| `generic_requires_action`  | A standard use case needs an action the repository does not list (`restore` needs `exists` when the repository has a `scope`).                                                             |
| `generic_requires_plugin`  | A standard use case needs a plugin the entity does not have.                                                                  |
| `generic_unavailable`      | A standard use case cannot be built for this entity or repository; the message says why.                                      |
| `invalid_access`           | The `access` of a route is not `{ public?, scopes?, owner?, context?, tenant? }`, one of them is malformed, or `tenant` comes without `scopes`.                         |
| `invalid_blueprint`        | An `input`, a `response` or a similar key is not the name of a blueprint or `{ "fields": {...} }`.                            |
| `invalid_dependencies`     | `dependencies` is not an object of key to declaration name.                                                                   |
| `invalid_generic_option`   | An option of a standard use case is not valid for it; the message says which.                                                 |
| `invalid_idempotent`       | `idempotent` is not a boolean, or the use case cannot be: it reads with `get`, sets cookies, takes a sensitive value, or takes or gives a password or a token. |
| `invalid_limits`           | `limits` is not a list of `{ max, per, window }`, one of them is malformed or repeated, or a `per` names a key that is missing, optional, not scalar or sensitive, or a caller without an `access` that asks for one. |
| `invalid_route`            | A `route` is not `{ method, path?, status?, statuses?, query?, headers?, cookie?, setCookie?, body? }` or one of its values is malformed. |
| `missing_scope_context`    | A use case depends on a repository with a `scope`, directly, through its `relations` or through a use case it calls, or deletes the parent of one, and does not declare its context key as a required key. |
| `unknown_blueprint`        | A name given as a blueprint is not a declared blueprint.                                                                      |
| `unknown_generic`          | `generic` is not a standard use case.                                                                                         |

## Steps

These are raised on the `implementation.steps` of a use case. The `path` ends at the step, and at the key of the step when one is at fault.

| Code                   | When                                                                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_args`         | The `args` of a `run` step are not as many as the `params` it declares, or those of a `find` are not what its action takes, such as `withDeleted` in a `findById`. |
| `invalid_change_key`   | A `change` step names a key that is not a change key of the record or entity it changes, built or found, or the `by` of an `increment` one that is not a number in the `change` list of the entity.                                         |
| `invalid_class`        | A `build` step does not name a declared record or entity.                                                                        |
| `invalid_import`       | An `import` is not `{ "import": "./file.ts#name" }` (module, `#`, exported name), for example the `fn` of a `run` step, an event handler, a service, a publisher or a schema upgrade. |
| `invalid_include`      | The `include` of a `find` step names a repository whose `parents` do not name the one read, or has an option it does not take or a wrong value, or the read gives no entity (`count`, `exists`). |
| `invalid_where`        | The `where` of a step has a range of a key without an order or of a sensitive one, an operator that does not go with a range, two ends on the same side, a date that is not one, an `or` that is not a list of conditions, has an empty one or is inside another, a `not` that is not a value or a list of them, a search of a key that is sensitive, holds no text or is not in the `text` of the repository, a text to search for that is empty, has only accents or is too long, or one of these in the `where` of a `patch`. |
| `invalid_view`         | A [view](../afora-json.md#views) has a field of no known form, a nested view of something its path does not hold, a sensitive value given to a function, an `include` that is wrong, or gives more than can be checked: 10,000 fields, with those of the records and blueprints in it, 64 levels, or 100,000 fields in all the views the spec declares (those of the specs it extends do not count). |
| `unknown_path`         | A path of a view names a key its source does not have, or is not a path (`$.author.name`).                                        |
| `unknown_view`         | A field of a view names a view that is not declared.                                                                             |
| `invalid_lock`         | The `lock` of a `find` step is not `true`, or its action is not `findBy<Key>`, which reads one row. |
| `invalid_reference`    | A string starting with `$` is not a valid reference, `$context` is used by a use case with no context, or the root is reserved.  |
| `invalid_expression`   | An [expression](../use-cases.md#expressions) of a step has an unknown operator, operands the operator does not take, or more levels or nodes than allowed. |
| `invalid_step`         | A step is malformed: a key it needs is missing or it has one that does not belong, `args` or `values` are of the wrong kind, `find` is not `<repository>.<action>`, `ensure` is not a known kind or misses (or has an unneeded) `other`, or a `cases` has no list, or lists that do not go together, or an `each` has no steps, a `limit` that is not a positive integer, or `collect` without `as`, or a `catch` or a `retry` is malformed or out of its bounds, or a `try` has no steps, or an entry of its `catch` no `steps`, or one for every error is not the last. |
| `invalid_step_name`    | The name a step binds (`as`, or the name of a `run`) is not an identifier, is reserved, or is bound twice.                       |
| `invalid_value`        | A value of a step holds something other than JSON values and references.                                                         |
| `type_mismatch` | A value of a step, or a constant of an output of messages, does not fit where it is given: it is of another type, it may be missing where a value is needed, or an object lacks a key. The message says what it is and what is taken. See [The types of the steps](../afora-json.md#the-types-of-the-steps). |
| `unknown_method` | A `service` step names a method that the catalog entry of the service does not have in its `methods`, or an `invoke` one that its record does not have. |
| `lock_without_transaction` | A `find` step with `lock` may be reached by a command without `"transaction": true`, or by a job that runs the use case with no command: nothing would hold the row. |
| `misplaced_return`     | `return` is not the last step, or appears more than once without a `when`, or a step follows a `cases` or a `try` in which every list returns. |
| `missing_return`       | `steps` is empty or does not end with a `return` without `when`, or with a `cases` in which every list returns. |
| `retry_after_write`    | A command with `"transaction": true` may reach a step with `retry` after a write, where a step cannot run again. |
| `run_without_params`   | A `run` step gives `args` without `params`, the blueprint that names them.                                                       |
| `unbound_reference`    | A reference uses a name that no earlier step binds, or that only some lists of an earlier `cases` do. |
| `undeclared_error`     | `ensure.error`, or a `catch`, names an exception that is not listed in the `errors` of the use case.                                            |
| `unknown_action`       | A step calls an action the repository does not have, or `find` names an action that is not a read (including `forEachPage`, which cannot be a step); also an unknown action in `actions` of a repository. |
| `unknown_dependency`   | A step names a repository, use case or environment that is not a dependency of the use case.                                     |
| `unknown_job` | An `enqueue` step, or a schedule, names a job that is not in `jobs`. |
| `unknown_key`          | A key is not valid where it stands (the message lists the valid ones), for any object of the spec; in a reference, the input, the context or the result of the step it reads has no such key. |
| `unknown_step`         | A step is not an object or is of no known kind.                                                                                  |
| `write_in_find`        | A `find` step calls a write action (such as `create` or `update`); `find` only reads.                                            |

## Commands and events

| Code                                  | When                                                                                                                      |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `delivery_conflict`                   | The spec and one it extends, or two it extends, declare `delivery`: an application has one.                               |
| `event_error_requires_after_commit`   | `onEventError` is set on a command whose `events` is not the `"after-commit"` policy.                                     |
| `idempotency_conflict`                | The spec and one it extends, or two it extends, declare `idempotency`: an application has one.                            |
| `invalid_delivery`                    | `delivery` is not `{ provider?, retention?, queues? }`, its `retention` is not a duration of at least one day, a queue has no name or a `concurrency` that is not a whole number of at least 1, or a command that stores deliveries uses repositories on another provider. |
| `invalid_event_policy_options`        | The `options` of an event policy are not a JSON object, or the policy refuses them; the message carries the reason.       |
| `invalid_events`                      | The `events` of a command are not `"after-commit"`, `"manual"`, `{ "policy", "options"? }` or an import; the `events` of an entity are not `{ onCreate?, onUpdate?, onDelete?, emits? }` of event names, or a cycle lists none. |
| `invalid_idempotency`                 | `idempotency` is not `{ provider?, retention? }`, its `retention` is not a duration from one minute to 100 years, or a command in a transaction uses repositories on another provider. |
| `invalid_job` | A job is not `{ run, queue?, maxAttempts?, lease?, backoff?, context? }`, one of those is malformed, or it gives a `context` that nothing uses, with a sensitive value, or taken from an optional key of the input. |
| `invalid_operation`                   | An operation name in `useCases` is not an identifier.                                                                     |
| `invalid_queue` | `queues` is not settings by name, a `concurrency` is not a whole number of at least 1, or a `backend` is neither `{ use, options? }` nor `{ import }`. |
| `invalid_queue_options` | The options of the `backend` of a queue do not fit the schema of its catalog entry. |
| `invalid_schedule` | A schedule is not `{ job, input? }` with either `every` or `cron`, its `every` is not from one minute to 365 days in whole seconds, or its `cron` cannot be read or never happens. |
| `invalid_subscription` | A subscription is not `{ on, run, input?, context?, queue? }`, its `input` or `context` lacks a required key, or it takes from the event a sensitive value, or one it may lack for a required key. |
| `invalid_team` | A team is not `{ teams, members, accounts, context, roles, owner, manage, keys?, invitations?, verified? }`, a repository or the entity of its members, invitations or keys cannot keep its rules, the role that owns lacks a scope, or the entity has two teams. |
| `job_conflict` | Two jobs have one name, across the spec and those it extends. |
| `invalid_use_cases`                   | `useCases` is missing or is not a non-empty object of operation name to use case name.                                    |
| `job_conflict` | Two jobs have one name, across the spec and those it extends. |
| `missing_delivery`                    | A command uses `outboxEvents`, or the spec has `jobs`, `subscriptions` or `queues` without a `backend`, and neither the spec nor one it extends declares `delivery`. |
| `missing_idempotency`                 | A command has an `idempotent` use case and neither the spec nor one it extends declares `idempotency`.                    |
| `missing_job_context` | A job runs with a context that requires a key its `context` does not give. |
| `missing_message_context` | The operation the messages of a queue run requires a context key the output does not give, or its command does not hand to the use case. |
| `missing_message_input` | The operation the messages of a queue run requires an input key the mapping does not give. |
| `missing_principal` | The messages of a queue run an operation with an `access`, and the output has no `principal`, or one it lets in for no message: without the scopes, in no tenant either, without a claim it reads, or with no verified email where it asks for one. |
| `missing_schedule_input` | The job of a schedule requires an input key that its `input` does not give. |
| `policy_requires_transaction`         | A command uses `outboxEvents` without `"transaction": true`.                                                              |
| `queue_backend_limit` | Something asks of a queue with a `backend` what it cannot do: a job sets its attempts, a step gives a `key` or a longer `delay`, an event would wait in it, or `delivery.queues` names it. |
| `queue_conflict` | A queue is in `queues` and in `delivery.queues` with another `concurrency`, two of `queues` have the same `backend`, or an output of messages reads a queue that a job or another output uses. |
| `queue_without_backend` | An output reads the messages of a queue that waits in the database. |
| `schedule_conflict` | Two schedules have one name, across the spec and those it extends. |
| `sensitive_job_input` | A job runs a use case with a sensitive key in its input, which would be stored in clear. |
| `sensitive_message_value` | The mapping of an output of messages has a constant for a sensitive key, at any depth. |
| `subscription_conflict` | Two subscriptions have one name, across the spec and those it extends. |
| `subscription_cycle` | The operations of some subscriptions, made of steps, always start one another. |
| `subscription_requires_transaction` | A command may raise an event a subscription listens to, without `"transaction": true`. |
| `unknown_event_policy`                | The policy of `events` is not an event policy of the catalog.                                                             |
| `unknown_event` | A subscription listens to an event its entity does not declare. |
| `unknown_operation` | A subscription, or an output of messages, runs an operation its command does not have. |
| `unknown_queue` | A job, or an output of messages, names a queue that is not declared. |
| `unknown_queue_backend` | The `backend` of a queue is not one of a package of the project. |
| `unknown_use_case`                    | A use case named in `useCases`, or in the `run` of a job, is not a declared use case or operation (`wrong_kind` when the name is another kind of declaration).    |

## Publishers and services

| Code                      | When                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `duplicate_name`          | A service or a remote has the name of a declaration, or a remote has the name of a service.                                    |
| `invalid_name`            | A name is not valid: the spec `name` is not a non-empty string, a publisher or service key is not an identifier, a service is named `Logger`, or a remote name is not lower camel case or is reserved. |
| `invalid_publishers`      | `publishers` is not an object of imports by key.                                                                               |
| `invalid_service`         | A service is both written by hand (`import`) and built by the catalog (`use`).                                                 |
| `invalid_service_options` | The `options` of a service are not a JSON object, or the catalog's builder refuses them.                                       |
| `invalid_services`        | `services` is not an object of services by name.                                                                               |
| `unknown_publisher`       | An event policy names a publisher that is not a key of `publishers`.                                                           |
| `unknown_service`         | `use` is not a service of the catalog.                                                                                         |

## Outputs and stages

| Code                  | When                                                                                                        |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `duplicate_command`   | A command is listed twice in the `commands` of an output.                                                   |
| `access_required`     | The output has `access: { "required": true }` and a use case it serves declares no `access`. Say who may call it; `{ "public": true }` is anyone. The operations a `select` of the pipe removes do not count; with another transform or an `import` in the pipe nothing is refused here (see the note `access_decided_in_code`). |
| `invalid_output_access` | The `access` of an output is not `{ "required": true }` or `{ "required": false }`. |
| `invalid_commands`    | The `commands` of an output are not a non-empty list of command names, or are left out where no command can be derived. The message lists the declared commands. |
| `invalid_pipe`        | `pipe` is missing or is not a list of stages (it may be empty).                                             |
| `invalid_stage`       | A stage is not `{ "transform" }`, `{ "sink" }` or `{ "import" }` with `options?`.                           |
| `invalid_stage_options` | The `options` of a stage are not a JSON object (no functions or imports), or the `auth` of an HTTP sink is not one it takes, or its `auth.check` or `auth.apiKey` names a repository with a `scope`, or its `auth.apiKey` one of an entity without the plugin `apiKey`, or it lacks the `tenant` the keys belong to. |
| `invalid_status`      | The status of an exception in `statuses` is not an integer from 400 to 599.                                 |
| `invalid_statuses`    | `statuses` is not a map of exception name to status.                                                        |
| `sink_not_last`       | A sink is not the last stage of the pipe.                                                                   |
| `stage_kind_mismatch` | A stage is written as a `transform` but is a `sink`, or the other way round.                                |
| `unknown_command`     | A command named in an output is not a declared command.                                                     |
| `unknown_stage`       | A stage is not a stage of the catalog.                                                                      |

## Remotes

A remote is read as contracts, never as code. Spec files read by the MCP tools also check the pin of the remotes (`afora generate` writes it).

| Code                | When                                                                                                                                     |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_remote`    | A remote is malformed: `remotes` is not an object, or a remote has a bad `spec`, `baseUrl`, `description` or `headers`, an unusable header name, or an `env` that is not a variable name. |
| `invalid_remote_url`| The `spec` or `baseUrl` of a remote is not an acceptable URL; the message says why.                                                      |
| `remote_code`       | A remote's document, or the remote itself, holds code (`import`, `extends`, a hook), which a remote never brings into the project; or it is nested too deep to read. |
| `remote_credential` | A header value is written in the spec; name the environment variable that holds it, `{ "env": "NAME" }`.                                 |
| `remote_pin`        | The pin of the remotes is not valid: wrong format, a different `spec`, a document that does not match its `sha256`, a remote the spec no longer names, or a pin file refused by the MCP tools. |
| `remote_unpinned`   | The pin file does not exist or lacks a remote, or its contracts were not given: run `afora generate`, which reads the remotes and pins them. |

## Catalogs

Catalogs are the lists of providers, stages, policies and services that packages and the `afora` field of a `package.json` give to codegen.

| Code                       | When                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------- |
| `invalid_afora_field`      | The `afora` field of a `package.json` is not an object, or the `package.json` is not a JSON object. |
| `invalid_policy_catalog`   | An entry of `policies` of a catalog is malformed (`policies[index]: ...`).                    |
| `invalid_provider_catalog` | An entry of `providers` of a catalog is malformed.                                            |
| `invalid_queue_catalog`    | An entry of `queues` of a catalog is malformed.                                               |
| `invalid_service_catalog`  | An entry of `services` of a catalog is malformed.                                             |
| `invalid_stage_catalog`    | An entry of `stages` of a catalog is malformed.                                               |

## Validators and clients

These come from generating the validators or the client of a spec, not from checking the spec itself.

| Code                | When                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `build_failed`      | `@afora/core` refused to build the type a validator is written for.                                                  |
| `client_generic`    | A client was asked for a standard use case, whose input and response follow its repository; generate the application. |
| `client_list_response` | A response is a list of values other than objects, which the client does not write; answer a list of a blueprint, a record or an entity.                                |
| `client_no_route`   | A client was asked for a use case with no `route`.                                                                   |
| `client_plugins`    | A record or entity has plugins, whose keys the client does not write (it rejects a response that holds them).                                                        |
| `custom_property`   | A property parses with code of its own (a `preHandle` or `afterHandle`), which no validator can be written for.      |
| `name_conflict`     | The name or file of a validator is taken by a declaration, the runtime, or another validator.                        |
| `not_a_type`        | A declaration is not a type a field can hold.                                                                        |
| `opaque_property`   | A property is opaque: what it does is code the spec does not hold.                                                   |
| `record_field`      | A field holds a record or an entity, whose parsing builds an instance of its class.                                  |
| `record_variant`    | A variant is a record or an entity, whose parsing builds an instance of its class.                                   |
| `schema_property`   | A property holds a JSON Schema checked against the draft 2020-12 meta-schema, which a validator without TypeBox does not carry. |
| `unsupported_schema`| The schema of a property uses something the validators do not check.                                                 |

## Errors while the steps run

The validator checks the steps, not the values they will get. A few things can only fail when a use case of steps runs: it then throws `InvalidUseCaseStep` (the `use-case` layer) with `details: { index, reason, code }`, `index` being the step. `invalid_comparison`, `invalid_result` and `invalid_target` never come back from `afora_spec_validate`. `invalid_args` does, as an issue (above), when the `args` of a `run` are a list of another length than its `params`; here it is what the validator cannot see: `args` that resolve to a list only when the step runs, and values a parameter rejects.

| Code                 | When                                                                                                                                       |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `invalid_args`       | The args of a `run` do not match its `params`: another number of values, or a value a parameter rejects (its issues are in `details.issues`). |
| `invalid_comparison` | An ordering `ensure` (`lessThan`, `atMost`, `atLeast`, `greaterThan`) got values that are not two finite numbers or two Dates.              |
| `invalid_result`     | What the function of a `run` gave does not match its `returns` (the issues are in `details.issues`). |
| `invalid_target`     | `args` did not resolve to a list, or the target of a `change` or `invoke` is not a record, or lacks the change key or public method named. |

## Warnings

A warning has the same shape as an issue and never makes a spec invalid: `valid` stays `true`.

| Code                                  | When                                                                                                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_then_write_without_transaction` | A use case of steps checks a value it read (`ensure`) and then writes, itself or through a `call` to a use case of steps or a standard one, and its command does not set `"transaction": true`, so two concurrent calls can both pass the check. |
| `optional_bound` | An end of a range, the value of a `not`, or the text of a `startsWith` or a `contains`, in the `where` of a `find` step is an optional key of the input. When it is left out the query matches nothing: use the option `filter` of the standard `list`, its option `search` for a text, or a step for each case. |
| `json_in_where` | In a `find` or a `patch`, a `json` is a whole `where`, or the whole `args`: whoever gives it chooses the keys and the operators of the query. Or a `json` of the context or of the result of a step, or one given to an `in`, is compared with a key that holds plain values, and the step fails when it holds anything else. Write the conditions out, and declare each value with the type of its key. |
| `search_reads_all` | A standard `list` has `search`, and neither `where` nor `owner`, over a repository without a `scope`. No index serves a search, so each call with a `q` reads every row. |
| `subscription_event_undeclared` | A subscription listens to an event that its entity, with a class written by hand, does not name in `events`. It is stored after the commit, and a misspelled one never runs. |
| `holds_without_caller` | An output serves an operation whose own steps ask for a scope of the caller (`ensure: "holds"`), and its use case has no `access`, or a public one. No sink authenticates the call, so the step always fails. `"access": {}` is enough. |
| `unknown_handled_exception` | A name in the `on` of the `catch` of a `try` is not an exception of the spec, of the core or of a package of afora, so the entry may be for nothing. Right when code throws it: declare it in `exceptions`. |
| `login_without_refresh_token` | A standard `login` has a `token` without `refresh`, while a `refresh` of the same entity exists: that login answers no refresh token, so there is nothing to exchange. Give both the same `token`, with `"refresh": { "expiresIn": 604800 }`. |
| `previous_name_in_use` | An entity has a name another one lists in `previousNames`, and both have a repository on the same provider: `app.migrate` refuses to apply, since it would move the rows of one to the other. In a rename, remove the old entity, migrate, then remove the name; if they are two entities, remove the name. |
| `change_key_left_out` | A key in the `change` of an entity or a record is of a plugin that does not open it to change, so the generated code leaves it out. |
| `auth_check_without_find_by_id` | The `auth.check` or `auth.apiKey` of a sink names a repository whose `actions` lack `findById`, or its `auth.team` one that lacks `findMany`, written, or derived in a spec this one extends, or one the spec does not declare, so the output fails when it is built (`InvalidOutputStage`). Right only when the hooks of the sink give the repository. |
| `team_without_authentication` | The `auth.team` of a sink reads the role of who calls, and there is no `auth.jwt` to say who that is. Right only when the hooks of the sink give an authenticator. |
| `team_invite_without_limits` | A `teamInvite` has no `limits`, so it sends an email for each call, to any address its caller names ([Teams](../teams.md#inviting)). |
| `team_scope_without_role` | A use case asks for a scope in a team (`access.scopes` with `tenant`), or its `apiKeyCreate` lists one, that no role of the team has. The message has the nearest name. Right only for a scope that a token holds everywhere, such as that of who runs the platform. |
| `team_roles_not_read` | A sink reads tokens and serves operations that ask for scopes in a team, and has neither `auth.team` nor `auth.jwt.tenants`, so every member gets a 403 ([Teams](../teams.md#the-role-in-the-rest-of-the-api)). |
| `team_without_keys` | An output takes API keys (`auth.apiKey`) and reads the members of a team (`auth.team`) that has no `keys`, so the keys of a member who is removed go on working ([Teams](../teams.md#the-api-keys-of-a-team)). |
| `tenant_from_header` | An operation reaches a repository with a `scope`, and a sink gives its context key from a header (`context.headers`) that the `access.context` of the use case does not replace and its `access.tenant` does not check, nor the use case itself as those of a team do, so whoever sends the request chooses the tenant. Right only behind a gateway that always sets the header. |

`afora_project` also gives advice, as `{ path, code, message }` apart from the warnings: `scans_allowed` (a repository that lists, with `scans: "allow"` and no `indexes`), `update_not_versioned` (a repository with `update` whose entity is not `versioned`) and `use_case_wraps_client` (a hand-written use case that only wraps a client, which a `serviceOf` fits better).

## Notes

A note has the shape of an issue and is about what the outputs serve: the commands derived for one that leaves `commands` out ([what you can leave out](../afora-json.md#what-you-can-leave-out)), what no command holds when every output lists its own, or an access that may lack an owner. It never makes a spec invalid. `afora check` prints notes with the warnings; the MCP tools give them as `notes`, only when there are any.

| Code | When |
| --- | --- |
| `command_not_served` | A declared command is listed by no output. An output that leaves `commands` out serves the derived ones only. |
| `derived_commands_shared` | Several outputs leave `commands` out, and each serves every derived command. List `commands` where they should differ. |
| `derived_name_taken` | The spec, or one it extends, already uses the name a derived command would take (`PostCommands`), so the use cases it would hold are not served. Put them in a command of another name and list it in an output, or rename a declaration of yours. |
| `access_decided_in_code` | An output with `access: { "required": true }` has a stage in its pipe that the spec cannot read (a transform other than `select`, or an `import`) and serves a use case with no `access`. The generated `outputOf` decides when the application loads, and throws if the stage keeps it. |
| `internal_use_case` | A use case that others call has no `route`, so it is not served. Give it a `route` to serve it. One that a job runs is left out with no warning. Or only subscriptions run its command, which no output lists: list the command to serve it. |
| `owner_not_declared` | An output serves, to any authenticated caller, a use case that reaches an entity with an owner, and nothing in the spec compares that owner with the caller. An entity has an owner when it has the plugin `ownable`, or when a standard use case declares an `owner` for it. A standard use case that takes `owner` and has none is told: declare it. So is one of steps that finds the entity (`findById`), or writes it (`increment`, `delete`, `restore`, or a `patch` whose `where` does not ask for the owner), by an id of its input: compare its owner with the caller in an `ensure`, `{ "ensure": "equals", "value": "$doc.ownerId", "other": "$context.userId" }`. In steps, `"access": { "owner": { "input": "userId" } }` is not enough: it proves that `userId` is the caller, not that the row is theirs, so compare the row with `$input.userId`. Nor is a check of the caller alone, one of the tenant alone, or a `find` whose result nothing checks. When reaching it is meant, as for an administrator, give its `access` the `scopes` it asks for: that silences the note. A `findBy<Key>` and a `findMany` of the steps have no note, and what a hand-written `execute`, a `before` or a service does cannot be read, so it has none either: check those yourself. |
| `served_without_access` | An operation is served by a derived command with no `access`, so nothing checks who calls it (an output with `access.required` gets the error `access_required` instead). When some use case of the spec, or of one it extends, declares an `access`, or a sink has `options.auth`, there is a note for each, at its use case, or at the entry of `commands` for a derived command of an extended spec. When nothing speaks of access or auth there is one, at the output, naming the operations. Say the `access` of the use case: `{ "public": true }` where anyone may call it. |
| `use_case_not_served` | A use case is in no command, and every output lists its `commands`, so nothing serves it: an output that lists commands serves only those, and none is derived for it. Put it in a command that an output lists. It is told of each use case that would be served if an output left `commands` out: not of one that others call, or that a job runs by its name, and that has no `route`, nor of one with no `implementation` (a contract). |
