# API tiers

Every export of `@afora/core` belongs to one tier. The tier says where it is imported from and what [VERSIONING.md](../VERSIONING.md) promises about it. This page is the audit of issue #42: each export of the package before 0.0.9, its tier and why; [Moved before 27.0](#moved-before-270) is the cut of #59.

## The tiers

| Tier         | Import from                | Contract | What it holds                                                                                                                                                                                          |
| ------------ | -------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| stable       | `@afora/core`              | yes      | The reader path of the README and these docs: properties, blueprints, records, entities, repositories, use cases, commands, outputs, applications, environments, exceptions, logging, the Std catalog. |
| stable       | `@afora/core/client`       | yes      | The part of the stable tier a client needs to declare blueprints, parse values and call use cases through their contracts, the same objects; it reaches no module only a server runs.                  |
| adapters     | `@afora/core/adapters`     | yes      | The plumbing for authors of sinks, providers and code generators: the provider SPI, `sinkOf`, `problemOf`, `statusOf`, the route helpers, the `app.describe()` types, reserved keys.                   |
| testing      | `@afora/core/testing`      | yes      | The contract kits (`providerContract`, `httpProviderContract`, `propertyContract`, `useCasePluginContract`, `serviceContract`, `formulaContract`) and `memoryPublisher`, which packages test against, `manualClock`, `testApplicationOf`, test data and assertions on events.                                                                   |
| experimental | `@afora/core/experimental` | no       | Features that may change in any release: slicing, use case introspection, types cut before 27.0. Each says what would promote it.                                                                     |
| experimental | `@afora/core/steps`        | no       | `stepsOf`, which runs the steps of a use case on a step engine. The only entry that loads `@esteira/core`. |
| internal     | nowhere                    | no       | Machinery of the core: base classes, runtime guards, constants of a rule. No longer exported.                                                                                                          |

- **Application code needs only `@afora/core`.** The adapters entry exists so that the main entry stays a surface a reader can hold in their head; nothing in it is needed to declare a domain, run it or serve it with a companion package.
- **Packages built on afora** import only these entries; what they may rely on and what they owe is in [Packages built on afora](../VERSIONING.md#packages-built-on-afora).
- **Stable and adapters follow semver.** Before 27.0 they may still break, and each break is listed in `CHANGELOG.md` with a Migration block (before and after). From 27.0 on, a break waits for the next year's major (see [VERSIONING.md](../VERSIONING.md)).
- **Experimental and internal are outside the contract.** An experimental export may change or go in any release; it is promoted to stable or adapters when it settles. Each export of `src/experimental.ts` has a `// promote when:` comment right above it that says what would promote it, and a new one comes with that comment (`src/experimental.test.ts` fails without it). The [table of the entry](#aforacoreexperimental) repeats each condition. Internal code is reached only through the stable builders.
- **One name, one entry.** No name is exported by two entries. A package that needs both kinds imports from both: `import { ExceptionLayers } from "@afora/core"` and `import { sinkOf } from "@afora/core/adapters"`. The one exception is `@afora/core/client`, which re-exports part of `@afora/core` as it is.
- **The client entry.** `@afora/core/client` exports `blueprintOf`, `listOf`, `optionalOf`, `variantOf`, `clearableOf`, `enumOf`, `propertyOf`, `exceptionOf`, `ExceptionLayers`, `InvalidBlueprintValue`, `contractOf`, `isContract`, `InvalidContractDeclaration`, `recordJsonOf`, `InvalidRecordJson`, `clientOf`, `fetchTransport`, `handlerTransport`, `ContractCallFailed`, `InvalidClientDeclaration` and the types `StandardSchemaV1`, `Issue`, `IssueCode`, `ParseResult`, `AnyParsable`, the contract types (`UseCaseContract`, `AnyContract`, `ContractSettings`, `ContractInput`, `ContractResponse`, `ContractMethod`, `ContractPath`, `ContractRouteOf`), `RecordJsonBlueprint`, `ResponseOf`, `ResponseValue`, `UseCaseOutput`, `RouteDeclaration`, `RouteMethod`, `RouteSuccessStatus`, and the client types (`ClientOf`, `Transport`, `TransportRequest`, `FetchTransportOptions`, `HandlerTransportOptions`, `ContractProblem`): what an interface needs to declare blueprints, parse values and call use cases through their contracts ([Contracts](use-cases.md#contracts)). They are the objects of `@afora/core` (the same `Std`, the same symbols), so a blueprint made from either entry is accepted by the other and a project can share its blueprints between the API and the interface. The entry reaches none of the code of records, entities, repositories, the execution of use cases, commands, outputs, logging, tracing or OpenAPI, even before a bundler drops unused modules (`src/client.test.ts` walks its imports and names the leaf modules of those folders it shares: the check of a declared name, the id strategy of `Id` with its exception, the check of the route of a contract, and `recordJsonOf` with its exception); `bun run bench:guard` holds the size of a bundle that validates one object through it (`SIZE_LIMITS` in `bench/guard.limits.ts`). Most of that size is TypeBox: a bundler that drops unused modules already leaves the server modules out of a bundle that imports `@afora/core` (see [Performance](performance.md)).
- **The entries share module state.** `dist/` has one module per module of `src/`, transpiled and not bundled (`scripts/build.ts`), and every entry imports the same files, so a class, a symbol or a registry is the same object whichever entry it comes from (`bun run smoke` checks it on Node). With `"sideEffects": false` in `package.json`, a bundler keeps only the modules an application imports.
- **`bun run test:api` snapshots each entry.** A change to the snapshot of `@afora/core`, `/client`, `/adapters` or `/testing` is a change to the contract; one to `/experimental` or `/steps` is reviewed but is not.

The tiers are of the exports of `@afora/core`. The level of each package and entry of the repository, and the conditions to move up, are in [Maturity](../VERSIONING.md#maturity).

## Mail over SMTP

Since 27.2.0-beta.8 (#671), `@afora/mail/smtp` is **stable**: `smtpMail`, its options and its catalog entry. See [Mail](mail.md#limits).

## Deciding a tier

A new export is stable when the docs show it to someone writing an application, adapters when only a package that plugs into the core (a sink, a provider, a generator) needs it, experimental when its shape is still moving, and internal otherwise. When in doubt, it is stable: moving a name out of stable is breaking, moving one in is not.

## Moved in 0.0.9

- **To `@afora/core/adapters` (49):** `coerceTextValues`, `outputValueOf`, `problemOf`, `PROBLEM_MEDIA_TYPE`, `statusOf`, `sinkOf`, `stageCatalogOf`, `stageKindOf`, `operationRoutes`, `routeOptionsIssue`, `requestIdHeaderOf`, `ROUTE_OPTION_KEYS`, `ENTITY_IDENTITY_KEYS`, `RESERVED_ENTITY_KEYS`, `RESERVED_RECORD_KEYS`, `Kind`, `Demo`, and the types `IRepositoryProvider`, `RepositoryContext`, `RepositoryData`, `ProviderQuery`, `ProviderCapabilities`, `ProviderIncrementOptions`, `ProviderKeyset`, `ProviderUpdateOptions`, `OperationDescriptor`, `OperationRoute`, `Problem`, `ProblemOptions`, `SinkFactory`, `SinkSettings`, `SinkStage`, and the `app.describe()` types (`ApplicationDescription` and every `*Description` or `*Reference` it is made of).
- **To `@afora/core/experimental` (9):** `providerDescriptionOf`, `eventPolicyCatalogOf`, `eventPolicyDescriptionOf`, `stageDescriptionOf`, `propertyLineageOf`, `useCaseOriginOf`, `useCaseTargetOf`, and the types `PropertyLineage`, `UseCaseOriginInfo`. Five of them moved on to `@afora/core/adapters` in #305 (see [Added after 0.0.9](#added-after-009)).
- **No longer exported (31):** the base classes `AbstractProperty`, `AbstractDefineProperty`, `AbstractRecord`, `AbstractEntity`, `AbstractRepository`, `AbstractUseCase`; the guards `isApplication`, `isProviderSlot`, `isProviderStorage`, `isLogFactory`, `isBlueprint`, `isBlueprintList`, `isOptionalRecord`, `isRecordClass`, `isEnvironment`, `isProperty`, `isRecordPlugin`, `isRepository`, `isPasswordHash`; `recordFieldOf`, `schemaOf` and `SchemaClass`; `PropertyStates`, `UNEXPECTED_ERROR`; `PASSWORD_MIN_LENGTH`, `PASSWORD_MAX_LENGTH`, `PASSWORD_SPECIAL_CHARACTERS`, `passwordIssues`; and the `@internal` types `UseCaseContextOf`, `UseCasePluginContext`, `UseCasePluginsByName`.
- **Stayed stable (468):** everything else. A few were weighed and kept because the docs show them to application code: `stripUndeclared`, `recordPluginCatalogOf`, `providerOf`, `recordNameOf`, `RepositoryQuery`, `RouteOptions`, `AnyApplication`, the `Meta` and `State` symbols, and the documented guards (`isEntity`, `isEntityClass`, `isCommand`, `isOutput`, `isUseCase`, `isUseCaseClass`, `isUseCasePlugin`, `isUseCaseCatalog`, `isProviderFactory`).

The [CHANGELOG](../CHANGELOG.md) has the migration, before and after.

## Moved before 27.0

Issue #59 cut the stable surface before the freeze: from 27.0 on, moving a name out of stable is breaking, moving one in is not. `bun run stable:usage` (after `bun run build`) writes [the usage report](plans/stable-usage.md): each stable export, the examples, packages and docs that name it, and the used exports whose declarations name it. Of 502 stable exports, 41 were named by none of them and reached by no used declaration. Each was weighed: it moved to `@afora/core/experimental` unless application code can receive it from a stable call, needs it to annotate a value a stable call gives or takes, or it belongs to a documented family that moving it would split. Nothing went to internal. The report now lists 495 stable exports, with the ones added since.

- **To `@afora/core/experimental` (15):**
  - `AbstractPropertyConstructor` (names the internal base class `AbstractProperty`; `PropertyClass` and `AnyPropertyConstructor` are the stable names), `IPropertyCollection` (`Record<string, AnyPropertyConstructor>`), `EntityStorageSettings` (what `entityOf` keeps under `EntitySettings`, with bookkeeping such as `schemaVersioned` and `previousNames` that may change; `app.describe()` is the stable read of `versioned` and `expires`). Promoted when a stable signature needs to name them. #305 removed the first two: nothing named them, and they had no plausible condition for promotion.
  - `RepositoryCount`, `RepositoryCreate`, `RepositoryDelete`, `RepositoryIncrement`, `RepositoryRestore`, `RepositoryUpdate`, `RepositoryExists`, `RepositoryExplain`, `RepositoryFindCursor`, `RepositoryFindMany`, `RepositoryFindPage`, `RepositoryForEachPage`: the interface that holds each generated method. Code names a repository with `RepositoryOf<typeof Post, ["findById", "create"]>`, a method with `RepositoryOf<...>["create"]`; these still show in hovers as the parts of that type. Promoted if a stable signature or the docs name one. `RepositoryFindBy` and `RepositoryFindManyBy`, of the same family, were already stable and stay.
- **Kept stable (26):**
  - `InvalidRecordValue`, `PropertyRequired`: raised by every record built from invalid input (`exception.is(PropertyRequired)` through a record), siblings of the documented `InvalidPropertyValue` and `UndeclaredRecordProperty`.
  - `InvalidRepositoryEntity`: raised at run time by `create`, `update` and `delete` for an entity that is not an instance of the declared class (`instanceof`), which the types cannot rule out for plain JavaScript or a structurally identical class; sibling of the documented repository exceptions.
  - `InvalidLogDeclaration`: raised at run time by `applicationOf({ log })` and `logProviderOf` for a `log` that is malformed, e.g. built from configuration, as `logFrom` makes it on `app.start()`.
  - `InvalidUseCaseDependencies`: raised by `execute(overrides)` for an override [Use cases](use-cases.md) rules out, and by a dependency function called after execution.
  - `SyncVerifyUnsupported`: raised by `Password.verifySync` without a `verifySync` in the hasher, which the README describes; sibling of `PasswordHasherRequired`.
  - `ReservedBlueprintKey`: enforces the reserved context keys of [Blueprints](blueprints.md); sibling of the documented `ReservedRecordKey` and `ReservedEntityKey`.
  - `Publishable`, `Archivable`, `Taggable`, `Ownable`: moved at first, as `StdRecordPlugins` reaches them, and moved back once [Std properties](std-properties.md) and [Records](records.md) documented them by name (`plugins: [Publishable, Taggable]`). `Authenticatable` was not among the 41: the report counted it as referenced, matching a local type of the same name in the standard use cases.
  - `LogLevels`: moved at first, and moved back once [Logging](logging.md) used it (`ctx.enumOf([...LogLevels])` for a `LOG_LEVEL` variable).
  - `BooleanProperty`, `NumberProperty`, `DateProperty`: the Std primitives behind `ctx.boolean`, `ctx.number` and `ctx.date`, siblings of `StringProperty`, `Integer`, `Text` and `DateTime`, to refine outside a blueprint as `StringProperty.with(...)` is.
  - `RepositoryPage`, `RepositoryCursorPage`, `RepositoryCursorQuery`, `RepositoryPlan`, `RepositoryWalkPage`, `RepositoryWalkOptions`, `RepositoryWalkResult`, `RepositoryCreateInput`, `RepositoryIncrementDeltas`, `RepositoryIncrementOptions`, `EntityIncrementKeyOf`: what the generated methods take and give (a hover on `await Users.findPage()` reads `RepositoryPage<typeof User>`), the types code annotates when it passes a page, a cursor or a walk result along.

The report now lists 11 of the kept ones as unused and unreferenced, the repository value types; the docs name the others. This section is why they stay.

## Audit of `@afora/core` (as of 0.0.8)

Each export of `src/index.ts` at 0.0.8, in the order of the file.

| Export                             | Kind  | Tier         | Entry                      | Reason                                                                                                                 |
| ---------------------------------- | ----- | ------------ | -------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `applicationOf`                    | value | stable       | `@afora/core`              | Reader path: [Applications](applications.md).                                                                          |
| `isApplication`                    | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `ApplicationAlreadyStarted`        | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `ApplicationConflict`              | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `ApplicationNotStarted`            | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `DuplicateApplicationDeclaration`  | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `InvalidApplicationDeclaration`    | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `InvalidApplicationEnvironment`    | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `ProviderNotBound`                 | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `UnregisteredApplicationReference` | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `UnregisteredRepositoryDependency` | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `UnregisteredUseCaseDependency`    | value | stable       | `@afora/core`              | Exception users catch ([Applications](applications.md)).                                                               |
| `isProviderSlot`                   | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `isProviderStorage`                | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `ProviderSlot`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `ProviderStorage`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `providersOf`                      | value | stable       | `@afora/core`              | Reader path: [Applications](applications.md).                                                                          |
| `Register`                         | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `RegisteredApplication`            | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `resetApplication`                 | value | stable       | `@afora/core`              | Reader path: [Applications](applications.md).                                                                          |
| `useApplication`                   | value | stable       | `@afora/core`              | Reader path: [Applications](applications.md).                                                                          |
| `isLogFactory`                     | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `isProviderFactory`                | value | stable       | `@afora/core`              | Reader path: [Applications](applications.md).                                                                          |
| `LogFactory`                       | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `logFrom`                          | value | stable       | `@afora/core`              | Reader path: [Applications](applications.md).                                                                          |
| `ProviderFactory`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `providerFrom`                     | value | stable       | `@afora/core`              | Reader path: [Applications](applications.md).                                                                          |
| `AnyApplication`                   | type  | stable       | `@afora/core`              | Names any application in application code; codegen uses it too.                                                        |
| `ApplicationCollections`           | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `ApplicationContext`               | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `ApplicationDescription`           | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `ApplicationRunArgs`               | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `ApplicationRunOptions`            | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `ApplicationSettings`              | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `ApplicationStartOptions`          | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `CommandDescription`               | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `ExceptionDescription`             | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `FieldDescription`                 | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `FieldsDescription`                | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `IApplication`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Applications](applications.md).                                                              |
| `LogDescription`                   | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `OutputDescription`                | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `PropertyDescription`              | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `PropertyLineageDescription`       | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `PropertyReference`                | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `ProviderReference`                | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `RecordDescription`                | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `UseCaseDependencyDescription`     | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `UseCaseDescription`               | type  | adapters     | `@afora/core/adapters`     | Part of the `app.describe()` graph, read by codegen extraction.                                                        |
| `blueprintBuilderOf`               | value | stable       | `@afora/core`              | Reader path: [Blueprints](blueprints.md).                                                                              |
| `blueprintPluginOf`                | value | stable       | `@afora/core`              | Reader path: [Blueprints](blueprints.md).                                                                              |
| `InvalidBlueprintVariant`          | value | stable       | `@afora/core`              | Exception users catch ([Blueprints](blueprints.md)).                                                                   |
| `ReservedBlueprintKey`             | value | stable       | `@afora/core`              | Exception users catch ([Blueprints](blueprints.md)).                                                                   |
| `UndeclaredBlueprintProperty`      | value | stable       | `@afora/core`              | Exception users catch ([Blueprints](blueprints.md)).                                                                   |
| `isBlueprint`                      | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `isBlueprintList`                  | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `listOf`                           | value | stable       | `@afora/core`              | Reader path: [Blueprints](blueprints.md).                                                                              |
| `variantOf`                        | value | stable       | `@afora/core`              | Reader path: [Blueprints](blueprints.md).                                                                              |
| `optionalOf`                       | value | stable       | `@afora/core`              | Reader path: [Blueprints](blueprints.md).                                                                              |
| `isOptionalRecord`                 | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `isRecordClass`                    | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `recordFieldOf`                    | value | internal     | none                       | Blueprint machinery; not documented.                                                                                   |
| `AnyBlueprint`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `AnyBlueprintList`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `AnyBlueprintVariant`              | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `AnyOptionalRecord`                | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `AnyRecordClass`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintBuilder`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintContext`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintData`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintDefinition`              | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintField`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintHelpers`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintInput`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintListOptions`             | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintPluginContext`           | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintSchema`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintSource`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintValue`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `IBlueprint`                       | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `IBlueprintCollection`             | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `IBlueprintList`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `IBlueprintVariant`                | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintVariants`                | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `OptionalBlueprint`                | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `OptionalBlueprintList`            | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `OptionalBlueprintVariant`         | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `OptionalRecord`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `BlueprintFactory`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `IBlueprintFactories`              | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `IBlueprintPlugin`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Blueprints](blueprints.md).                                                                  |
| `commandBuilderOf`                 | value | stable       | `@afora/core`              | Reader path: [Commands](commands.md).                                                                                  |
| `isCommand`                        | value | stable       | `@afora/core`              | Reader path: [Commands](commands.md).                                                                                  |
| `CommandEventFailed`               | value | stable       | `@afora/core`              | Exception users catch ([Commands](commands.md)).                                                                       |
| `InvalidCommandContext`            | value | stable       | `@afora/core`              | Exception users catch ([Commands](commands.md)).                                                                       |
| `InvalidCommandDeclaration`        | value | stable       | `@afora/core`              | Exception users catch ([Commands](commands.md)).                                                                       |
| `InvalidCommandEnvironment`        | value | stable       | `@afora/core`              | Exception users catch ([Commands](commands.md)).                                                                       |
| `UnknownCommandOperation`          | value | stable       | `@afora/core`              | Exception users catch ([Commands](commands.md)).                                                                       |
| `AnyCommand`                       | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandBuilder`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandBuilderSettings`           | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandEnvOption`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandEventErrorHandler`         | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandEventHandler`              | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandEventInfo`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandEvents`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandExecution`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandInput`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandOf`                        | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandOperation`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandOptions`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandResponse`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandSettings`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandUseCases`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `CommandUseCasesOption`            | type  | stable       | `@afora/core`              | Type on the reader path: [Commands](commands.md).                                                                      |
| `AbstractEntity`                   | value | internal     | none                       | Base class of the builders; extend what `*Of` returns, never the base. Types that need it name it through the builder. |
| `ENTITY_IDENTITY_KEYS`             | value | adapters     | `@afora/core/adapters`     | Codegen and providers know the keys an entity adds.                                                                    |
| `EntitySettings`                   | value | stable       | `@afora/core`              | Documented in Entities.                                                                                                |
| `EntityUniqueKeys`                 | value | stable       | `@afora/core`              | Reader path: [Entities](entities.md).                                                                                  |
| `RESERVED_ENTITY_KEYS`             | value | adapters     | `@afora/core/adapters`     | Codegen rejects declarations that use them.                                                                            |
| `entityBuilderOf`                  | value | stable       | `@afora/core`              | Reader path: [Entities](entities.md).                                                                                  |
| `isEntity`                         | value | stable       | `@afora/core`              | Reader path: [Entities](entities.md).                                                                                  |
| `isEntityClass`                    | value | stable       | `@afora/core`              | Reader path: [Entities](entities.md).                                                                                  |
| `AnyEntityClass`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityEvent`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityEventReference`             | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityEvents`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EventDefinition`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EventHandlerContext`              | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `eventOf`                          | value | stable       | `@afora/core`              | Reader path: [Entities](entities.md).                                                                                  |
| `EventPayload`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md#the-payload-of-an-event).                                              |
| `EventPayloadHandlerContext`       | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md#the-payload-of-an-event).                                              |
| `EventPayloadOptions`              | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md#the-payload-of-an-event).                                              |
| `InvalidEventPayload`              | value | stable       | `@afora/core`              | Exception users catch ([Entities](entities.md#the-payload-of-an-event)).                                               |
| `DeletedEntity`                    | value | stable       | `@afora/core`              | Exception users catch ([Entities](entities.md)).                                                                       |
| `ImmutableEntityKey`               | value | stable       | `@afora/core`              | Exception users catch ([Entities](entities.md)).                                                                       |
| `InvalidEntityExpiry`              | value | stable       | `@afora/core`              | Exception users catch ([Entities](entities.md)).                                                                       |
| `ReservedEntityKey`                | value | stable       | `@afora/core`              | Exception users catch ([Entities](entities.md)).                                                                       |
| `DeclaredEntityInstance`           | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityBuilder`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityBuilderSettings`            | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityConstructor`                | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityDuration`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityExpires`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityIdentityKey`                | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityInput`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityOptions`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityProperties`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityStorageOptions`             | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EmailLinkMailer` | type | What `emailLinkSend` sends with: any service with this `send`, as that of `@afora/mail`. | The use cases of the email link are promoted, once an application has run on them with limits on attempts (#272, #276). |
| `aesGcmCipher` | value | The cipher of the `encrypted` keys of an entity, from keys you give it. | An application has rotated its keys on it, and a cipher over a key service was written, without a change to `Cipher`. |
| `Cipher`, `CipherUse`, `AesGcmCipherOptions` | type | What `aesGcmCipher` gives and takes, and the `cipher` of the runtime. | With `aesGcmCipher`. |
| `EncryptionKeyRequired`, `InvalidEncryptionKeys`, `InvalidEncryptedKey`, `ValueNotEncrypted`, `EncryptedValueUnreadable`, `CipherFailed` | value | What an encrypted key, or its cipher, fails with. | With `aesGcmCipher`, and the options `encrypted` and `acceptPlain` of `entityOf`. |
| `apiKeysOf` | value | Reads the keys of `apiKeyCreate` in a sink with no `auth.apiKey`. | With `apiKeyCreate`, once an application has run on them for one minor release without a change. |
| `ApiKeys`, `ApiKeysOptions` | type | What `apiKeysOf` gives and takes. | With `apiKeysOf`. |
| `StdApiKeyOptions` | type | The options of `apiKeyCreate`. | With `apiKeysOf`. |
| `StdSessionDevice` | type | The option `device` of `login`: what a session keeps of the request. | With `sessionList`, once an application has shown its users where they are signed in (#669). |
| `EmailNotVerified` | value | What an `access` or a `login` with `verified` refuses with, a 403. | With `access.verified`. |
| `EmailLinkNotSent` | value | What the job of `emailLinkSend` fails with. | With `EmailLinkMailer`. |
| `StdOAuthProvider` | type | The option `provider` of `oauthStart` and the others: an identity provider. | An application has signed in with two providers, one of them without OpenID Connect, without a change to it (#340). |
| `IdentityProviderFailed` | value | What a sign-in fails with, a 502, when the identity provider does not answer as it should. | With `StdOAuthProvider`. |
| `AccountEmailNotSent` | value | What the jobs of `passwordResetSend` and `emailVerifySend` fail with. | With `EmailLinkMailer`. |
| `teamOf` | value | Declares a team for the standard use cases of one ([Teams](teams.md)). | The use cases of a team are promoted, once a second application has run on them (#643). |
| `Team`, `TeamRoles`, `TeamSettings` | type | What `teamOf` takes and gives. | With `teamOf`. |
| `TeamNeedsOwner`, `TeamInviteNotSent`, `InvalidTeamDeclaration` | value | What the use cases of a team, and `teamOf`, throw. | With `teamOf`. |
| `limitsTeam`, `TeamLimits`, `TeamSeatsTaken` | value, type | How many people a team takes, and scopes its members hold, said by a record plugin ([Teams](teams.md#seats-and-scopes-of-the-team), #658). | With `teamOf`. |
| `EntityStorageSettings`            | type  | experimental | `@afora/core/experimental` | Moved before 27.0: type plumbing nothing names ([why](#moved-before-270)).                                             |
| `EntityUniqueKey`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `ExpiresAtField`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `ExpiringIdentity`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `IEntityIdentity`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `IEntityVersion`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `VersionedIdentity`                | type  | stable       | `@afora/core`              | Type on the reader path: [Entities](entities.md).                                                                      |
| `EntityVersion`                    | value | stable       | `@afora/core`              | Reader path: [Entities](entities.md).                                                                                  |
| `AnyEnvironment`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Environments](environments.md).                                                              |
| `EnvironmentDependencies`          | type  | stable       | `@afora/core`              | Type on the reader path: [Environments](environments.md).                                                              |
| `EnvironmentOptions`               | type  | stable       | `@afora/core`              | Type on the reader path: [Environments](environments.md).                                                              |
| `EnvironmentSource`                | type  | stable       | `@afora/core`              | Type on the reader path: [Environments](environments.md).                                                              |
| `EnvironmentValue`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Environments](environments.md).                                                              |
| `IEnvironment`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Environments](environments.md).                                                              |
| `environmentOf`                    | value | stable       | `@afora/core`              | Reader path: [Environments](environments.md).                                                                          |
| `InvalidEnvironment`               | value | stable       | `@afora/core`              | Exception users catch ([Environments](environments.md)).                                                               |
| `isEnvironment`                    | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `eventPolicyCatalogOf`             | value | adapters     | `@afora/core/adapters`     | Catalog helper; sibling of `stageCatalogOf`. Promoted in #305.                                                         |
| `eventPolicyDescriptionOf`         | value | experimental | `@afora/core/experimental` | Description helper; `app.describe()` gives the same data.                                                              |
| `outboxEvents`                     | value | experimental | `@afora/core/experimental` | Event policy that stores the events in the transaction of the command.                                                 |
| `OutboxEventsOptions`              | type  | experimental | `@afora/core/experimental` | Options of `outboxEvents`.                                                                                             |
| `PublishedDelivery`                | type  | experimental | `@afora/core/experimental` | What a publisher gets with an event that was stored.                                                                   |
| `CommandTransactionInfo`           | type  | experimental | `@afora/core/experimental` | What the `inTransaction` of an event policy gets.                                                                      |
| `DeliveryDraft`                    | type  | experimental | `@afora/core/experimental` | What `info.deliveries.write` takes.                                                                                    |
| `DeliveryKind`                     | type  | experimental | `@afora/core/experimental` | The kinds of a `DeliveryDraft`.                                                                                        |
| `DeliveryReceipt`                  | type  | experimental | `@afora/core/experimental` | What `info.deliveries.write` gives.                                                                                    |
| `DeliveryWriter`                   | type  | experimental | `@afora/core/experimental` | The type of `info.deliveries`.                                                                                         |
| `DeliveryDescription`              | type  | experimental | `@afora/core/experimental` | How `app.describe()` gives `delivery`.                                                                                 |
| `DeliverySettings`                 | type  | experimental | `@afora/core/experimental` | The `delivery` of `applicationOf`.                                                                                     |
| `SubscriptionSettings` | type | experimental | `@afora/core/experimental` | One of the `subscriptions` of `applicationOf`. |
| `SubscriptionDescription` | type | experimental | `@afora/core/experimental` | How `app.describe()` gives a subscription. |
| `Delivery` | value | experimental | `@afora/core/experimental` | What an application has to deliver: an entity, one row per destination. |
| `DeliveryIndexes` | value | experimental | `@afora/core/experimental` | The index the engine reads `Delivery` by, for `drizzleTableOf`. |
| `declareAs` | value | experimental | `@afora/core/experimental` | Says what a package declared a use case as, for `describe()`. |
| `UseCaseDeclared` | type | experimental | `@afora/core/experimental` | What `declareAs` takes: a kind, a name and data. |
| `deliveriesOf` | value | experimental | `@afora/core/experimental` | The repository of `Delivery`. |
| `EVENT_STREAM_MEDIA_TYPE` | value | experimental | `@afora/core/experimental` | `text/event-stream`. |
| `eventStreamFrame` | value | experimental | `@afora/core/experimental` | Writes one server-sent event. |
| `uncountedCallOf` | value | experimental | `@afora/core/experimental` | The options of a call that does not count in the `limits` of its use case. |
| `eventStreamComment` | value | experimental | `@afora/core/experimental` | Writes a comment of a stream. |
| `EventStreamFrame` | type | experimental | `@afora/core/experimental` | What `eventStreamFrame` takes. |
| `LiveDeclaration` | type | experimental | `@afora/core/experimental` | The `live` of a use case. |
| `LiveLink` | type | experimental | `@afora/core/experimental` | How a client follows live queries. |
| `LiveLinkRequest` | type | experimental | `@afora/core/experimental` | What a `LiveLink` is asked to follow. |
| `liveTopicsOf` | value | experimental | `@afora/core/experimental` | The topics of a live query for an input. |
| `sensitivePathOf` | value | experimental | `@afora/core/experimental` | The path of the first sensitive or encrypted key of a blueprint, at any depth. |
| `entityClassesOf` | value | experimental | `@afora/core/experimental` | The entity classes the properties of a blueprint hold, at any depth. |
| `inLanguage` | value | experimental | `@afora/core/experimental` | A value of a field read in one language. |
| `localizedFieldsOf` | value | experimental | `@afora/core/experimental` | The languages of each localized field of a field, at any depth. |
| `mapLocalized` | value | experimental | `@afora/core/experimental` | A value with each localized one in it replaced. |
| `StreamOperation` | type | experimental | `@afora/core/experimental` | An operation as the caller of a stream may read it. |
| `StageStream` | type | experimental | `@afora/core/experimental` | What the `stream` of a transform gives. |
| `StreamCaller` | type | experimental | `@afora/core/experimental` | Who asked for a stream. |
| `StreamRequest` | type | experimental | `@afora/core/experimental` | What a stream is opened with. |
| `StoredEvent` | type | experimental | `@afora/core/experimental` | An event an outbox still keeps. |
| `StoredEvents` | type | experimental | `@afora/core/experimental` | Reads again what an outbox gave a publisher. |
| `webhookPublisher` | value | experimental | `@afora/core/experimental` | Publisher that sends events as signed webhooks ([Webhooks](commands.md#webhooks)). |
| `webhookEndpointsOf` | value | experimental | `@afora/core/experimental` | Gives `webhookPublisher` the endpoints kept in a repository. |
| `webhookEndpointOf` | value | experimental | `@afora/core/experimental` | `WebhookEndpoint` with a `tenant`, or for development. |
| `WebhookEndpoint` | value | experimental | `@afora/core/experimental` | The entity of an endpoint that a user registers. |
| `InvalidWebhookPublisher` | value | experimental | `@afora/core/experimental` | Thrown for options that cannot be used. |
| `InvalidWebhookEndpoint` | value | experimental | `@afora/core/experimental` | Thrown for an address that is refused. |
| `WebhookDeliveryFailed` | value | experimental | `@afora/core/experimental` | Thrown when an endpoint does not take a webhook. |
| `WebhookPublisherOptions` | type | experimental | `@afora/core/experimental` | Options of `webhookPublisher`. |
| `WebhookEndpoints` | type | experimental | `@afora/core/experimental` | The function form of `endpoints`. |
| `WebhookTarget` | type | experimental | `@afora/core/experimental` | An endpoint with an id and a secret. |
| `WebhookFetch` | type | experimental | `@afora/core/experimental` | The `fetch` of `webhookPublisher`. |
| `WebhookEndpointSettings` | type | experimental | `@afora/core/experimental` | Options of `webhookEndpointOf`. |
| `WebhookEndpointsOptions` | type | experimental | `@afora/core/experimental` | Options of `webhookEndpointsOf`. |
| `DeliveryRejected` | value | experimental | `@afora/core/experimental` | What a publisher throws when an event can never be published. |
| `formulaOf` | value | Declares a formula ([Formulas](formulas.md)). | The standard formulas and one domain kit are built on it without a change to its shape (#652). |
| `formulaCatalogOf` | value | The formulas an entity builder picks from. | With `formulaOf`. |
| `formulasOf` | value | The formulas of an entity. | With `formulaOf`. |
| `StdFormulas` | value | The standard formulas. | With `formulaOf`. |
| `InvalidFormula`, `InvalidFormulaOption`, `FormulaConflict` | value | What a formula, or an entity that lists one, is refused with. | With `formulaOf`. |
| `FormulaSettings`, `FormulaParts`, `FormulaUseCase`, `FormulaEntity`, `FormulaOptionSpec`, `FormulaOptionSpecs`, `FormulaOptionValues`, `FormulaModel`, `FormulaModelKey`, `FormulaKeyKind` | type | What `formulaOf` takes, and what `give` reads. | With `formulaOf`. |
| `IFormula`, `AnyFormula`, `IFormulaUse`, `IFormulaCatalog`, `FormulaEntry`, `StdFormulasByName`, `StdFormulaContext` | type | What `formulaOf`, a catalog and `formulas` of `entityOf` are typed with. | With `formulaOf`. |
| `formulaPlanOf`, `placeFormulas`, `withFormulaIndexes` | value | What the formulas of an entity give it, and where a resource and a repository put it, for codegen. | With `formulaOf`, to `@afora/core/adapters`. |
| `FormulaPlan`, `FormulaPart`, `FormulaPartValues`, `FormulaPlace`, `PlacedFormulas`, `PlacedUseCase`, `PlacedOperation` | type | What those take and give. | With `formulaPlanOf`. |
| `formulaOption` | value | The value of an option inside a part of a formula, without code (#654). | With `formulaOf`. |
| `formulaEntriesOf` | value | The formulas of a catalog as a package writes them in its `package.json` (#654). | Two packages of formulas ship on it without a change to its shape. |
| `FormulaCatalogEntry`, `FormulaFieldData`, `FormulaOptionData`, `FormulaRecordPluginData`, `FormulaUseCasePluginData`, `FormulaUseCaseData`, `FormulaPartsData` | type | What `formulaEntriesOf` gives. | With `formulaEntriesOf`. |
| `stdFormulaEntriesOf`, `formulaChangesOf` | value | The standard formulas as data, and what changes between two versions of a formula (#689). | With `formulaEntriesOf`. |
| `FormulaVersionChange` | type | What `formulaChangesOf` gives. | With `formulaChangesOf`. |
| `FormulaKeeps`, `FormulaHookCall`, `FormulaHookFunction`, `FormulaHook`, `FormulaReplacing`, `FormulaReplacement`, `FormulaReplacementDescriptor`, `FormulaHookDescriptor`, `FormulaReplaced`, `FormulaPartAround` | type | `replace`, `before`, `after` and `keeps` of a formula, and how they are described (#690). | With `formulaOf`. |
| `FormulasByName`, `AbstractProperty`, `Callable`, `StoredFields` | type | Named by the declaration files of a package that exports a catalog or a record (#654). | With `formulaCatalogOf`. |
| `FormulaDescriptor`, `FormulaOrigin` | type | How `formulasOf` and `app.describe()` give a formula. | With `formulaOf`. |
| `checkedUseCase` | value | experimental | `@afora/core/experimental` | Refuses a use case class that differs from its spec; called by the `application.ts` of `@afora/codegen`. |
| `CurrentDelivery` | value | experimental | `@afora/core/experimental` | The dependency that tells a use case which delivery it runs for. |
| `CurrentDeliveryInfo` | type | experimental | `@afora/core/experimental` | What `CurrentDelivery` gives: the id and the attempt. |
| `CurrentDeliveryDeclaration` | type | experimental | `@afora/core/experimental` | The type of `CurrentDelivery`. |
| `InvalidDeliveryRequest` | value | experimental | `@afora/core/experimental` | What `app.deliveries` throws for a call it cannot serve. |
| `DeliveryEngine` | type | experimental | `@afora/core/experimental` | The type of `app.deliveries`. |
| `DeliveryReport` | type | experimental | `@afora/core/experimental` | What `drain` gives. |
| `DeliveryDrainOptions` | type | experimental | `@afora/core/experimental` | Options of `drain`. |
| `DeliveryStartOptions` | type | experimental | `@afora/core/experimental` | Options of `start`. |
| `DeliveryStopOptions` | type | experimental | `@afora/core/experimental` | Options of `stop`. |
| `deliveryContract` | value | experimental | `@afora/core/experimental` | Contract kit of the deliveries over a provider. Not in `@afora/core/testing`, whose exports follow semver: its cases rest on experimental names. |
| `DeliveryContractOptions` | type | experimental | `@afora/core/experimental` | Options of `deliveryContract`. |
| `IdempotencyKey` | value | experimental | `@afora/core/experimental` | A key a caller sent and the answer it got: an entity. |
| `idempotencyKeysOf` | value | experimental | `@afora/core/experimental` | The repository of `IdempotencyKey`. |
| `IdempotencySettings` | type | experimental | `@afora/core/experimental` | The `idempotency` of `applicationOf`. |
| `IdempotencyDescription` | type | experimental | `@afora/core/experimental` | How `app.describe()` gives `idempotency`. |
| `InvalidIdempotencyKey` | value | experimental | `@afora/core/experimental` | The 400 of a key that cannot be one. |
| `IdempotencyKeyReused` | value | experimental | `@afora/core/experimental` | The 422 of a key sent with another input. |
| `IdempotencyKeyInUse` | value | experimental | `@afora/core/experimental` | The 409 of a key whose first call still runs. |
| `idempotencyContract` | value | experimental | `@afora/core/experimental` | Contract kit of idempotent operations over a provider. |
| `IdempotencyContractOptions` | type | experimental | `@afora/core/experimental` | Options of `idempotencyContract`. |
| `IdempotencyContractOrder` | value | experimental | `@afora/core/experimental` | The entity the cases of `idempotencyContract` write. |
| `LimitCounter` | type | experimental | `@afora/core/experimental` | Where the counts of `limits` and `attempts` live: the `counter` of `configure`. |
| `LimitCount` | type | experimental | `@afora/core/experimental` | What the `add` of a `LimitCounter` gives. |
| `memoryCounter` | value | experimental | `@afora/core/experimental` | The default `LimitCounter`, in the memory of the process. |
| `MemoryCounterOptions` | type | experimental | `@afora/core/experimental` | Options of `memoryCounter`. |
| `limitCounterContract` | value | experimental | `@afora/core/experimental` | Contract kit of a `LimitCounter`. |
| `LimitCounterContractOptions` | type | experimental | `@afora/core/experimental` | Options of `limitCounterContract`. |
| `UseCaseLimit` | type | experimental | `@afora/core/experimental` | One of the `limits` of a use case. |
| `UseCaseLimitKey` | type | experimental | `@afora/core/experimental` | What a `UseCaseLimit` counts per. |
| `StdAttemptOptions` | type | experimental | `@afora/core/experimental` | The option `attempts` of `login` and of the use cases that send an email or take a code. |
| `jobOf` | value | experimental | `@afora/core/experimental` | The dependency on a job, whose `enqueue` stores it. |
| `JobReference` | type | experimental | `@afora/core/experimental` | What `jobOf` gives. |
| `JobHandle` | type | experimental | `@afora/core/experimental` | The type of `app.jobs.<name>`. |
| `JobEnqueueOptions` | type | experimental | `@afora/core/experimental` | Options of `enqueue`. |
| `JobCollection` | type | experimental | `@afora/core/experimental` | The `jobs` of `applicationOf`. |
| `JobSettings` | type | experimental | `@afora/core/experimental` | One job of `applicationOf`. |
| `JobDescription` | type | experimental | `@afora/core/experimental` | How `app.describe()` gives a job. |
| `QueueSettings` | type | experimental | `@afora/core/experimental` | One queue of `applicationOf`. |
| `QueueDescription` | type | experimental | `@afora/core/experimental` | How `app.describe()` gives a queue. |
| `queueBackendOf` | value | experimental | `@afora/core/experimental` | Makes the backend of a queue from the functions that send and receive. |
| `QueueBackend` | type | experimental | `@afora/core/experimental` | What `queueBackendOf` gives: the `backend` of a queue. |
| `QueueBackendSettings` | type | experimental | `@afora/core/experimental` | What `queueBackendOf` takes. |
| `QueueTransport` | type | experimental | `@afora/core/experimental` | The functions of a backend. |
| `QueueCapabilities` | type | experimental | `@afora/core/experimental` | What a backend can do. |
| `OutgoingQueueMessage` | type | experimental | `@afora/core/experimental` | A message a backend sends. |
| `QueueMessage` | type | experimental | `@afora/core/experimental` | A message a backend received. |
| `QueueReceiveOptions` | type | experimental | `@afora/core/experimental` | Options of `receive` of a backend. |
| `QueueConsumer` | type | experimental | `@afora/core/experimental` | The type of `app.queues`. |
| `QueueStartOptions` | type | experimental | `@afora/core/experimental` | Options of `app.queues.start`. |
| `QueueDrainOptions` | type | experimental | `@afora/core/experimental` | Options of `app.queues.drain`. |
| `QueueDeliverOptions` | type | experimental | `@afora/core/experimental` | Options of `app.queues.deliver`. |
| `QueueReport` | type | experimental | `@afora/core/experimental` | What `app.queues.drain` gives. |
| `QueueBatchResult` | type | experimental | `@afora/core/experimental` | What `app.queues.deliver` gives. |
| `memoryQueue` | value | experimental | `@afora/core/experimental` | A backend in memory, for tests. |
| `MemoryQueue` | type | experimental | `@afora/core/experimental` | What `memoryQueue` gives. |
| `MemoryQueueOptions` | type | experimental | `@afora/core/experimental` | Options of `memoryQueue`. |
| `messages` | value | experimental | `@afora/core/experimental` | The sink that runs an operation for each message of a queue. |
| `MessagesOptions` | type | experimental | `@afora/core/experimental` | Options of `messages`. |
| `MessageMapping` | type | experimental | `@afora/core/experimental` | Input or context keys taken from a message. |
| `MessagesHooks` | type | experimental | `@afora/core/experimental` | The function `messages` takes to make the input. |
| `MessageEndpoint` | type | experimental | `@afora/core/experimental` | What the `messages` sink builds. |
| `sitemap` | value | experimental | `@afora/core/experimental` | The sink that builds the sitemap of a site from public listings. |
| `feed` | value | experimental | `@afora/core/experimental` | The sink that builds an Atom or JSON Feed of a public listing. |
| `SitemapOptions` | type | experimental | `@afora/core/experimental` | Options of `sitemap`. |
| `SitemapEntry` | type | experimental | `@afora/core/experimental` | A listing whose rows are pages. |
| `FeedOptions` | type | experimental | `@afora/core/experimental` | Options of `feed`. |
| `FeedValue` | type | experimental | `@afora/core/experimental` | Where a value of a feed item comes from. |
| `SiteDocument` | type | experimental | `@afora/core/experimental` | What `sitemap` and `feed` build. |
| `SiteRow` | type | experimental | `@afora/core/experimental` | A row as the functions of these sinks read it. |
| `MessageToHandle` | type | experimental | `@afora/core/experimental` | A message given to `handle`. |
| `queueContract` | value | experimental | `@afora/core/experimental` | Contract kit of the jobs over the database or a backend. |
| `QueueContractOptions` | type | experimental | `@afora/core/experimental` | Options of `queueContract`. |
| `scheduleProblemOf` | value | experimental | `@afora/core/experimental` | Says why an `every` or a `cron` cannot tick, for a tool that checks a declaration. |
| `ScheduleCollection` | type | experimental | `@afora/core/experimental` | The `schedules` of `applicationOf`. |
| `ScheduleSettings` | type | experimental | `@afora/core/experimental` | One schedule of `applicationOf`. |
| `ScheduleTiming` | type | experimental | `@afora/core/experimental` | The `every` or `cron` of a schedule. |
| `ScheduleDescription` | type | experimental | `@afora/core/experimental` | How `app.describe()` gives a schedule. |
| `ScheduleHandle` | type | experimental | `@afora/core/experimental` | The type of `app.schedules.<name>`. |
| `CurrentDelivery` | value | experimental | `@afora/core/experimental` | The dependency that tells a use case which delivery it runs for. |
| `CurrentDeliveryDeclaration` | type | experimental | `@afora/core/experimental` | The type of `CurrentDelivery`. |
| `CurrentDeliveryInfo` | type | experimental | `@afora/core/experimental` | What `CurrentDelivery` gives. |
| `eventPolicyOf`                    | value | stable       | `@afora/core`              | Reader path: [Commands (event policies)](commands.md).                                                                 |
| `InvalidEventPolicy`               | value | stable       | `@afora/core`              | Exception users catch ([Commands (event policies)](commands.md)).                                                      |
| `PublisherNotBound`                | value | stable       | `@afora/core`              | Exception users catch ([Commands (event policies)](commands.md)).                                                      |
| `publishEvents`                    | value | stable       | `@afora/core`              | Reader path: [Commands (event policies)](commands.md).                                                                 |
| `EventPolicyDescription`           | type  | adapters     | `@afora/core/adapters`     | Part of `app.describe()`.                                                                                              |
| `EventPolicyFactory`               | type  | stable       | `@afora/core`              | Type on the reader path: [Commands (event policies)](commands.md).                                                     |
| `EventPolicyOptions`               | type  | stable       | `@afora/core`              | Type on the reader path: [Commands (event policies)](commands.md).                                                     |
| `EventPolicySettings`              | type  | stable       | `@afora/core`              | Type on the reader path: [Commands (event policies)](commands.md).                                                     |
| `IEventPolicyCatalog`              | type  | stable       | `@afora/core`              | Type on the reader path: [Commands (event policies)](commands.md).                                                     |
| `IEventPublisher`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Commands (event policies)](commands.md).                                                     |
| `PublishEventsOptions`             | type  | stable       | `@afora/core`              | Type on the reader path: [Commands (event policies)](commands.md).                                                     |
| `PublishedEvent`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Commands (event policies)](commands.md).                                                     |
| `ExceptionLayers`                  | value | stable       | `@afora/core`              | Reader path: [Exceptions](exceptions.md).                                                                              |
| `DeclaredExceptionClass`           | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `Exception`                        | value | stable       | `@afora/core`              | Reader path: [Exceptions](exceptions.md).                                                                              |
| `exceptionOf`                      | value | stable       | `@afora/core`              | Reader path: [Exceptions](exceptions.md).                                                                              |
| `UNEXPECTED_ERROR`                 | value | internal     | none                       | Message constant of the exception machinery; match on the class, `layer` or issue `code` instead.                      |
| `guard`                            | value | stable       | `@afora/core`              | Reader path: [Exceptions](exceptions.md).                                                                              |
| `ExceptionArgs`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `ExceptionClass`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `ExceptionDeclaration`             | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `ExceptionFrame`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `ExceptionInit`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `ExceptionMessage`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `ExceptionPropagation`             | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `ExceptionScope`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Exceptions](exceptions.md).                                                                  |
| `InvalidLogDeclaration`            | value | stable       | `@afora/core`              | Exception users catch ([Logging](logging.md)).                                                                         |
| `ILogger`                          | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `ILogProvider`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `LogEntry`                         | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `LogFields`                        | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `LoggerDeclaration`                | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `LogLevel`                         | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `LogProviderSettings`              | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `LogSettings`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `MemoryLogProvider`                | type  | stable       | `@afora/core`              | Type on the reader path: [Logging](logging.md).                                                                        |
| `consoleLogProvider`               | value | stable       | `@afora/core`              | Reader path: [Logging](logging.md).                                                                                    |
| `jsonLogProvider`                  | value | stable       | `@afora/core`              | Reader path: [Logging](logging.md).                                                                                    |
| `Logger`                           | value | stable       | `@afora/core`              | Reader path: [Logging](logging.md).                                                                                    |
| `LogLevels`                        | value | stable       | `@afora/core`              | Reader path: [Logging](logging.md).                                                                                    |
| `logProviderOf`                    | value | stable       | `@afora/core`              | Reader path: [Logging](logging.md).                                                                                    |
| `memoryLogProvider`                | value | stable       | `@afora/core`              | Reader path: [Logging](logging.md).                                                                                    |
| `InvalidOpenAPIModel`              | value | stable       | `@afora/core`              | Exception users catch ([OpenAPI](openapi.md)).                                                                         |
| `jsonSchemaOf`                     | value | stable       | `@afora/core`              | Reader path: [OpenAPI](openapi.md#json-schema).                                                                        |
| `toOpenAPI`                        | value | stable       | `@afora/core`              | Reader path: [OpenAPI](openapi.md).                                                                                    |
| `JSONSchema`                       | type  | stable       | `@afora/core`              | Type on the reader path: [OpenAPI](openapi.md#json-schema).                                                            |
| `OpenAPIComponents`                | type  | stable       | `@afora/core`              | Type on the reader path: [OpenAPI](openapi.md).                                                                        |
| `OpenAPIOptions`                   | type  | stable       | `@afora/core`              | Type on the reader path: [OpenAPI](openapi.md).                                                                        |
| `OpenAPISchema`                    | type  | stable       | `@afora/core`              | Type on the reader path: [OpenAPI](openapi.md).                                                                        |
| `responseSchemaOf`                 | value | adapters     | `@afora/core/adapters`     | Sinks describe a response as they send it, sensitive keys masked (mcp `outputSchema`).                                 |
| `coerceTextValues`                 | value | adapters     | `@afora/core/adapters`     | Sinks coerce query, path and text input (hono, mcp, ws).                                                               |
| `DuplicateOperation`               | value | stable       | `@afora/core`              | Exception users catch ([Outputs](outputs.md)).                                                                         |
| `InvalidOutputStage`               | value | stable       | `@afora/core`              | Exception users catch ([Outputs](outputs.md)).                                                                         |
| `OpenAPIDocument`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OpenAPIMethod`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OpenAPISecurityScheme`            | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OpenAPISinkOptions`               | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OperationRoute`                   | type  | adapters     | `@afora/core/adapters`     | What `operationRoutes` gives.                                                                                          |
| `RouteOptions`                     | type  | stable       | `@afora/core`              | Options users pass to `openapi` and HTTP sinks.                                                                        |
| `RouteStatus`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `SecurityRequirement`              | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `openapi`                          | value | stable       | `@afora/core`              | Reader path: [Outputs](outputs.md).                                                                                    |
| `operationRoutes`                  | value | adapters     | `@afora/core/adapters`     | HTTP sinks serve the routes the `openapi` sink documents.                                                              |
| `ROUTE_OPTION_KEYS`                | value | adapters     | `@afora/core/adapters`     | HTTP sinks take the shared route options.                                                                              |
| `requestIdHeaderOf`                | value | adapters     | `@afora/core/adapters`     | HTTP sinks read and set the request id header.                                                                         |
| `routeOptionsIssue`                | value | adapters     | `@afora/core/adapters`     | HTTP sinks validate the shared route options.                                                                          |
| `isOutput`                         | value | stable       | `@afora/core`              | Reader path: [Outputs](outputs.md).                                                                                    |
| `operationOf`                      | value | stable       | `@afora/core`              | Reader path: [Outputs](outputs.md).                                                                                    |
| `outputOf`                         | value | stable       | `@afora/core`              | Reader path: [Outputs](outputs.md).                                                                                    |
| `outputValueOf`                    | value | adapters     | `@afora/core/adapters`     | Sinks send every response through it to mask sensitive values.                                                         |
| `PROBLEM_MEDIA_TYPE`               | value | adapters     | `@afora/core/adapters`     | Content type of the problem documents of HTTP sinks.                                                                   |
| `problemOf`                        | value | adapters     | `@afora/core/adapters`     | Sinks turn an error into an RFC 9457 problem.                                                                          |
| `SelectOptions`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `select`                           | value | stable       | `@afora/core`              | Reader path: [Outputs](outputs.md).                                                                                    |
| `serviceFactoryOf`                 | value | adapters     | `@afora/core/adapters`     | A package offers a service that codegen can name by `use` and extraction can give back (#313).                         |
| `ServiceFactorySettings`           | type  | adapters     | `@afora/core/adapters`     | The settings of `serviceFactoryOf`.                                                                                    |
| `ServiceOptions`                   | type  | adapters     | `@afora/core/adapters`     | The JSON options a service of a catalog keeps.                                                                         |
| `ServiceDescription`               | type  | adapters     | `@afora/core/adapters`     | How `app.describe()` gives a service: `{ from }`, or `{ from, kind: "catalog", use, options }`.                        |
| `sinkOf`                           | value | adapters     | `@afora/core/adapters`     | Writing a sink (hono, mcp, ws).                                                                                        |
| `stageCatalogOf`                   | value | adapters     | `@afora/core/adapters`     | A package publishes its stages for codegen (`HonoStages`, `WsStages`).                                                 |
| `stageDescriptionOf`               | value | adapters     | `@afora/core/adapters`     | Description helper the sink packages read. Promoted in #305.                                                           |
| `stageKindOf`                      | value | adapters     | `@afora/core/adapters`     | Codegen reads whether a stage is a transform or a sink.                                                                |
| `transformOf`                      | value | stable       | `@afora/core`              | Reader path: [Outputs](outputs.md).                                                                                    |
| `statusOf`                         | value | adapters     | `@afora/core/adapters`     | Sinks map an error to a status.                                                                                        |
| `AnyOutput`                        | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `IStageCatalog`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OperationCallOptions`             | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OperationDescriptor`              | type  | adapters     | `@afora/core/adapters`     | What a sink receives for each operation (`output.operations`).                                                         |
| `OperationPatch`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OutputApplication`                | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OutputOf`                         | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OutputSettings`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OutputSource`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `OutputStatuses`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `PipeResult`                       | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `Problem`                          | type  | adapters     | `@afora/core/adapters`     | What `problemOf` gives; a sink sends it.                                                                               |
| `ProblemOptions`                   | type  | adapters     | `@afora/core/adapters`     | Options of `problemOf`.                                                                                                |
| `SinkFactory`                      | type  | adapters     | `@afora/core/adapters`     | Type of what `sinkOf` makes.                                                                                           |
| `SinkSettings`                     | type  | adapters     | `@afora/core/adapters`     | Settings of `sinkOf`.                                                                                                  |
| `SinkStage`                        | type  | adapters     | `@afora/core/adapters`     | A sink stage, as a sink author handles it.                                                                             |
| `Stage`                            | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `StageContext`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `StageDescription`                 | type  | adapters     | `@afora/core/adapters`     | Part of `app.describe()`.                                                                                              |
| `StageFactory`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `StageOptions`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `TransformFactory`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `TransformSettings`                | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `TransformStage`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Outputs](outputs.md).                                                                        |
| `stripUndeclared`                  | value | stable       | `@afora/core`              | Documented for application code (Standard Schema, payloads from other services); also used by `@afora/hono`.           |
| `Issue`                            | type  | stable       | `@afora/core`              | Type on the reader path: [Standard Schema](standard-schema.md).                                                        |
| `IssueCode`                        | type  | stable       | `@afora/core`              | Type on the reader path: [Standard Schema](standard-schema.md).                                                        |
| `ParseResult`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Standard Schema](standard-schema.md).                                                        |
| `AbstractProperty`                 | value | internal     | none                       | Base class of the builders; extend what `*Of` returns, never the base. Types that need it name it through the builder. |
| `AbstractDefineProperty`           | value | internal     | none                       | Base class of the builders; extend what `*Of` returns, never the base. Types that need it name it through the builder. |
| `PropertyStates`                   | value | internal     | none                       | The step names of the property pipeline; `definition[State]` is documented, the enum is not needed to read it.         |
| `InvalidPropertyValue`             | value | stable       | `@afora/core`              | Exception users catch ([Properties](properties.md)).                                                                   |
| `PropertyRequired`                 | value | stable       | `@afora/core`              | Exception users catch ([Properties](properties.md)).                                                                   |
| `IPropertyInput`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `PropertyInput`                    | value | stable       | `@afora/core`              | Reader path: [Properties](properties.md).                                                                              |
| `propertyInputOf`                  | value | stable       | `@afora/core`              | Reader path: [Properties](properties.md).                                                                              |
| `isProperty`                       | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `PropertyLineage`                  | type  | adapters     | `@afora/core/adapters`     | Type of `propertyLineageOf`. Promoted in #305.                                                                         |
| `propertyLineageOf`                | value | adapters     | `@afora/core/adapters`     | Description helper; `app.describe()` gives `lineage`. Promoted in #305.                                                |
| `DeclaredProperty`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `PropertyClass`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `propertyOf`                       | value | stable       | `@afora/core`              | Reader path: [Properties](properties.md).                                                                              |
| `AbstractPropertyConstructor`      | type  | removed      | nowhere                    | Moved before 27.0, removed in #305: nothing named it ([why](#moved-before-270)).                                       |
| `IDefineProperty`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `OptionalProperty`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `IProperty`                        | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `AnyPropertyConstructor`           | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `IPropertyCollection`              | type  | removed      | nowhere                    | Moved before 27.0, removed in #305: nothing named it ([why](#moved-before-270)).                                       |
| `PropertyValue`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `CallableProperty`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `NumberConstraints`                | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `PropertyMetadata`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `PropertyOptions`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `StringConstraints`                | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `IPropertyType`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `SensitiveMark`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `UniqueMark`                       | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `AbstractRecord`                   | value | internal     | none                       | Base class of the builders; extend what `*Of` returns, never the base. Types that need it name it through the builder. |
| `RESERVED_RECORD_KEYS`             | value | adapters     | `@afora/core/adapters`     | Codegen rejects declarations that use them; listed in VERSIONING.md.                                                   |
| `IncompatibleRecordPlugin`         | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `InvalidRecordDeclaration`         | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `InvalidRecordPlugin`              | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `InvalidRecordValue`               | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `RecordPluginConflict`             | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `ReservedRecordKey`                | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `UndeclaredRecordProperty`         | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `UnknownRecordPlugin`              | value | stable       | `@afora/core`              | Exception users catch ([Records](records.md)).                                                                         |
| `MASK`                             | value | stable       | `@afora/core`              | Reader path: [Records](records.md).                                                                                    |
| `recordNameOf`                     | value | stable       | `@afora/core`              | Documented in Records and Repositories.                                                                                |
| `hasPlugin`                        | value | stable       | `@afora/core`              | Reader path: [Records](records.md).                                                                                    |
| `isRecordPlugin`                   | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `pluginsOf`                        | value | stable       | `@afora/core`              | Reader path: [Records](records.md).                                                                                    |
| `recordPluginOf`                   | value | stable       | `@afora/core`              | Reader path: [Records](records.md).                                                                                    |
| `recordPluginCatalogOf`            | value | stable       | `@afora/core`              | Documented in Records for your own catalog of record plugins.                                                          |
| `RecordBuilder`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `recordBuilderOf`                  | value | stable       | `@afora/core`              | Reader path: [Records](records.md).                                                                                    |
| `AnyRecordPlugin`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `IRecordPlugin`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `IRecordPluginCatalog`             | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `PluginUniqueKey`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordPluginDescriptor`           | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordPluginOptions`              | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordPluginReference`            | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordPluginRequirement`          | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordPluginsOption`              | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `DeclaredRecordInstance`           | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `IRecord`                          | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `MarkedUniqueKey`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `Masked`                           | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordChange`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordChanges`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordConstructor`                | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordEffect`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordEffects`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordJson`                       | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordKey`                        | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordOptions`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordSettings`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `RecordValue`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Records](records.md).                                                                        |
| `InvalidRepositoryCursor`          | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `InvalidRepositoryData`            | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `InvalidRepositoryDeclaration`     | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `InvalidRepositoryEntity`          | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `InvalidRepositoryIncrement`       | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `InvalidRepositoryPatch`           | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `InvalidRepositoryQuery`           | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `RepositoryConcurrencyConflict`    | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `RepositoryDeadlock`               | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `RepositoryEntityNotFound`         | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `RepositoryLimitExceeded`          | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `RepositoryUniqueViolation`        | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `RepositoryUsedOutsideApplication` | value | stable       | `@afora/core`              | Exception users catch ([Repositories](repositories.md)).                                                               |
| `InMemoryProvider`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `inMemoryProvider`                 | value | stable       | `@afora/core`              | Reader path: [Repositories](repositories.md).                                                                          |
| `providerDescriptionOf`            | value | adapters     | `@afora/core/adapters`     | Description helper; sibling of `stageDescriptionOf`. Promoted in #305.                                                 |
| `providerOf`                       | value | stable       | `@afora/core`              | Documented: named providers that codegen can extract.                                                                  |
| `RepositorySettings`               | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `AbstractRepository`               | value | internal     | none                       | Base class of the builders; extend what `*Of` returns, never the base. Types that need it name it through the builder. |
| `isRepository`                     | value | internal     | none                       | Runtime guard used by the core itself; not in the docs, the packages or the examples.                                  |
| `RepositoryOf`                     | value | stable       | `@afora/core`              | Reader path: [Repositories](repositories.md).                                                                          |
| `repositoryOf`                     | value | stable       | `@afora/core`              | Reader path: [Repositories](repositories.md).                                                                          |
| `ProviderCapabilities`             | type  | adapters     | `@afora/core/adapters`     | What a provider advertises.                                                                                            |
| `ProviderDescription`              | type  | adapters     | `@afora/core/adapters`     | Part of `app.describe()`, read by codegen extraction.                                                                  |
| `ProviderOption`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `ProviderOptions`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `ProviderQuery`                    | type  | adapters     | `@afora/core/adapters`     | The query a provider receives (`after`, `index`).                                                                      |
| `ProviderSettings`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryCursorPage`             | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryCursorQuery`            | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryExists`                 | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryExplain`                | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryFindCursor`             | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryFindMany`               | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryFindPage`               | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryForEachPage`            | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryIndex`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryOrder`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryPage`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryPlan`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryQuery`                  | type  | stable       | `@afora/core`              | Typed query of `findMany` and friends, named by application code.                                                      |
| `RepositoryScans`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryWalkOptions`            | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryWalkPage`               | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryWalkResult`             | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryWhere`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `AnyRepository`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `AnyRepositoryEntity`              | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `EntityIncrementKeyOf`             | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `EntityInstanceOf`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `EntityKeyOf`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `EntityNonUniqueKeyOf`             | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `EntityUniqueKeyOf`                | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `EntityValueOf`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `IRepositoryProvider`              | type  | adapters     | `@afora/core/adapters`     | The provider SPI, implemented by `@afora/drizzle` and custom providers.                                                |
| `ProviderIncrementOptions`         | type  | adapters     | `@afora/core/adapters`     | Options of `IRepositoryProvider.increment`.                                                                            |
| `ProviderPatchOptions`             | type  | adapters     | `@afora/core/adapters`     | Options of `IRepositoryProvider.patch`.                                                                                |
| `ProviderKeyset`                   | type  | adapters     | `@afora/core/adapters`     | Keyset paging, for providers that read by cursor.                                                                      |
| `ProviderUpdateOptions`            | type  | adapters     | `@afora/core/adapters`     | Options of `IRepositoryProvider.update`.                                                                               |
| `QueryValueOf`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryAction`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryContext`                | type  | adapters     | `@afora/core/adapters`     | What each provider call receives.                                                                                      |
| `RepositoryCount`                  | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryCreate`                 | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryCreateInput`            | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryData`                   | type  | adapters     | `@afora/core/adapters`     | A stored row, as a provider reads and writes it.                                                                       |
| `RepositoryDelete`                 | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryFindBy`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryFindManyBy`             | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryIncrement`              | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryIncrementDeltas`        | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryIncrementOptions`       | type  | stable       | `@afora/core`              | Type on the reader path: [Repositories](repositories.md).                                                              |
| `RepositoryRestore`                | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `RepositoryUpdate`                 | type  | experimental | `@afora/core/experimental` | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                 |
| `SchemaClass`                      | type  | internal     | none                       | Type of `schemaOf`, which is internal.                                                                                 |
| `schemaOf`                         | value | internal     | none                       | Machinery behind `SchemaProperty`; not documented.                                                                     |
| `ISchema`                          | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `ISchemaType`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Properties](properties.md).                                                                  |
| `StandardSchemaV1`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Standard Schema](standard-schema.md).                                                        |
| `Demo`                             | value | adapters     | `@afora/core/adapters`     | Symbol of the demo values, read by tools that build examples.                                                          |
| `Kind`                             | value | adapters     | `@afora/core/adapters`     | Brand symbol, read by tools that tell declarations apart.                                                              |
| `Meta`                             | value | stable       | `@afora/core`              | Documented in Records (metadata under the `Meta` symbol).                                                              |
| `State`                            | value | stable       | `@afora/core`              | Documented in Properties (`definition[State]`).                                                                        |
| `IncompatibleUseCasePlugin`        | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `InvalidUseCasePlugin`             | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `InvalidUseCaseStep`               | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `UnknownUseCasePlugin`             | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `UseCaseEntityConflict`            | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `UseCaseEntityNotFound`            | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `UseCaseInvalidCredentials`        | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `UseCaseUnavailable`               | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `isUseCasePlugin`                  | value | stable       | `@afora/core`              | Reader path: [Use cases](use-cases.md).                                                                                |
| `useCaseOriginOf`                  | value | experimental | `@afora/core/experimental` | Introspection of use case plugins; may change.                                                                         |
| `useCasePluginOf`                  | value | stable       | `@afora/core`              | Reader path: [Use cases](use-cases.md).                                                                                |
| `isUseCaseCatalog`                 | value | stable       | `@afora/core`              | Reader path: [Use cases](use-cases.md).                                                                                |
| `useCaseCatalogOf`                 | value | stable       | `@afora/core`              | Reader path: [Use cases](use-cases.md).                                                                                |
| `StepArgs`                         | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepEnsureKind`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepErrorDescription`             | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepFindTarget`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepReadAction`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepReference`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepRepositoryWith`               | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepValue`                        | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseStep`                      | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseStepDescription`           | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `useCaseTargetOf`                  | value | experimental | `@afora/core/experimental` | Introspection of use case plugins; plugins get the target in `compile`.                                                |
| `AnyUseCasePlugin`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `EntityOfRepository`               | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `IUseCaseCatalog`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `IUseCasePlugin`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `MissingRecordPlugin`              | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `MissingRepositoryAction`          | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseCompilation`               | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCasePartsCompilation`          | type  | experimental | `@afora/core`              | Reader path: [Use cases](use-cases.md#plugins).                                                                        |
| `UseCaseContextOf`                 | type  | internal     | none                       | Marked `@internal`.                                                                                                    |
| `UseCaseFieldPlan`                 | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseMaker`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseOriginInfo`                | type  | experimental | `@afora/core/experimental` | Type of `useCaseOriginOf`.                                                                                             |
| `UseCasePluginContext`             | type  | internal     | none                       | Marked `@internal`.                                                                                                    |
| `UseCasePluginDescriptor`          | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCasePluginRequirements`        | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCasePluginSettings`            | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCasePluginsByName`             | type  | internal     | none                       | Marked `@internal`.                                                                                                    |
| `UseCaseTarget`                    | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseTargetInfo`                | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `AnyExceptionClass`                | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `AnyUseCaseClass`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `DependencyFunctions`              | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `DependencyOf`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `DependencyOverrides`              | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `StepsUseCaseConstructor`          | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseCollection`                | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseConstructor`               | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseContext`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseDependencies`              | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseDependency`                | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseInput`                     | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseOptions`                   | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseResponse`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseSettings`                  | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `UseCaseStepsSettings`             | type  | stable       | `@afora/core`              | Type on the reader path: [Use cases](use-cases.md).                                                                    |
| `AbstractUseCase`                  | value | internal     | none                       | Base class of the builders; extend what `*Of` returns, never the base. Types that need it name it through the builder. |
| `InvalidUseCaseDeclaration`        | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `InvalidUseCaseDependencies`       | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `isUseCase`                        | value | stable       | `@afora/core`              | Reader path: [Use cases](use-cases.md).                                                                                |
| `isUseCaseClass`                   | value | stable       | `@afora/core`              | Reader path: [Use cases](use-cases.md).                                                                                |
| `UseCaseAlreadyExecuted`           | value | stable       | `@afora/core`              | Exception users catch ([Use cases](use-cases.md)).                                                                     |
| `useCaseOf`                        | value | stable       | `@afora/core`              | Reader path: [Use cases](use-cases.md).                                                                                |
| `blueprintOf`                      | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Std`                              | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `commandOf`                        | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `entityOf`                         | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `StdEventPolicies`                 | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Email`                            | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `Ip`                               | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `Phone`                            | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `Url`                              | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `UrlOptions`                       | type  | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `InvalidUrlOptions`                | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `EnumClass`                        | type  | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `enumOf`                           | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `InvalidJsonData`                  | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `InvalidJsonSchema`                | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `SchemaProperty`                   | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `Id`                               | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `Slug`                             | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `JsonClass`                        | type  | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `JsonValue`                        | type  | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `checkJsonSchema`                  | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `JsonProperty`                     | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `jsonOf`                           | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `jsonSchemaIssues`                 | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `isPasswordHash`                   | value | internal     | none                       | Detail of `Password`; not documented, not used outside the core.                                                       |
| `PASSWORD_MAX_LENGTH`              | value | internal     | none                       | Detail of the `Password` rule; the rule is documented in Properties.                                                   |
| `PASSWORD_MIN_LENGTH`              | value | internal     | none                       | Detail of the `Password` rule; the rule is documented in Properties.                                                   |
| `PASSWORD_SPECIAL_CHARACTERS`      | value | internal     | none                       | Detail of the `Password` rule; the rule is documented in Properties.                                                   |
| `Password`                         | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `PlainPassword`                    | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `passwordIssues`                   | value | internal     | none                       | Detail of the `Password` rule; `Password.safeParse` gives the same issues.                                             |
| `BooleanProperty`                  | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `Integer`                          | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `NumberProperty`                   | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `StringProperty`                   | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `Text`                             | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `CreatedAt`                        | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `DateProperty`                     | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `DateTime`                         | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `DeletedAt`                        | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `ExpiresAt`                        | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `UpdatedAt`                        | value | stable       | `@afora/core`              | Std property or helper ([Properties](properties.md)).                                                                  |
| `recordOf`                         | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Archivable`                       | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Authenticatable`                  | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Ownable`                          | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Publishable`                      | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `StdRecordPlugins`                 | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Taggable`                         | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `Clock`                            | type  | stable       | `@afora/core`              | Runtime configuration (`configure({ clock })`), in [Runtime](runtime.md#time).                                         |
| `IdGenerator`                      | type  | stable       | `@afora/core`              | Runtime configuration (`configure`), in the [README](../README.md).                                                    |
| `RandomSource`                     | type  | stable       | `@afora/core`              | Runtime configuration (`configure({ random })`), in [Runtime](runtime.md#the-random-source).                           |
| `PasswordHasher`                   | type  | stable       | `@afora/core`              | Runtime configuration (`configure`), in the [README](../README.md).                                                    |
| `RuntimeServices`                  | type  | stable       | `@afora/core`              | Runtime configuration (`configure`), in the [README](../README.md).                                                    |
| `configure`                        | value | stable       | `@afora/core`              | Runtime configuration (`configure`), in the [README](../README.md).                                                    |
| `PasswordHasherRequired`           | value | stable       | `@afora/core`              | Runtime configuration (`configure`), in the [README](../README.md).                                                    |
| `RandomSourceRequired`             | value | stable       | `@afora/core`              | Runtime configuration (`configure({ random })`), in [Runtime](runtime.md#the-random-source).                           |
| `resetRuntime`                     | value | stable       | `@afora/core`              | Runtime configuration (`configure`), in the [README](../README.md).                                                    |
| `SyncVerifyUnsupported`            | value | stable       | `@afora/core`              | Runtime configuration (`configure`), in the [README](../README.md).                                                    |
| `StdStages`                        | value | stable       | `@afora/core`              | Std instance of the core builders, the reader path of the [README](../README.md).                                      |
| `StdUseCases`                      | value | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `HealthCheckClass`                 | type  | stable       | `@afora/core`              | The class `healthCheckOf` makes.                                                                       |
| `HealthCheckOptions`               | type  | stable       | `@afora/core`              | What `healthCheckOf` takes.                                                                            |
| `healthCheckOf`                    | value | stable       | `@afora/core`              | The use case of `GET /health` ([Standard use cases](std-use-cases.md#health-and-readiness)).           |
| `ReadinessCheckClass`              | type  | stable       | `@afora/core`              | The class `readinessCheckOf` makes.                                                                    |
| `ReadinessCheckOptions`            | type  | stable       | `@afora/core`              | What `readinessCheckOf` takes.                                                                         |
| `readinessCheckOf`                 | value | stable       | `@afora/core`              | The use case of `GET /ready` ([Standard use cases](std-use-cases.md#health-and-readiness)).            |
| `ArchiveMaker`                     | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `CreateMaker`                      | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `DeleteMaker`                      | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `GetMaker`                         | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `ListMaker`                        | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `LoginMaker`                       | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `PublishMaker`                     | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `RegisterMaker`                    | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `RestoreMaker`                     | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdCreateOptions`                 | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdEntityOptions`                 | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdHookArgs`                      | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdHookOptions`                   | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdLifecycleOptions`              | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdListOptions`                   | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdNoHookOptions`                 | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdOwnerOption`                   | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdTokenOptions`                  | type  | stable       | `@afora/core`              | The option `token` of `login`, `refresh` and `logout` ([Sessions that are stable](#sessions-that-are-stable)). |
| `StdUseCaseContext`                | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdUseCaseErrors`                 | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdUseCaseOptions`                | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `StdUseCasePlugins`                | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `TagMaker`                         | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |
| `UpdateMaker`                      | type  | stable       | `@afora/core`              | Standard use cases ([Standard use cases](std-use-cases.md)).                                                           |

## Added after 0.0.9

- **`@afora/core/experimental` and `@afora/core/adapters`** (#662): the types `SearchLanguage`, `RepositorySearch`, `RepositorySearchQuery`, `RepositorySearchPage`, `RepositoryExcerpt` and `StdSearchOptions`, of the action `search` of `repositoryOf` and the standard use case of that name; and for providers `searchWordsOf`, `SEARCH_LANGUAGES` and `ProviderSearch`. `RepositoryIndex` gains the optional `search` and `language`, `ProviderQuery` the optional `search` and `ProviderCapabilities` the optional `search`. Experimental.
- **`@afora/core`, `@afora/core/experimental` and `@afora/core/adapters`** (#664): the exception `RepositoryLimitExceeded`, and the types `RepositoryPatchMany`, `RepositoryIncrementMany` and `RepositoryDeleteMany`, their options and `RepositoryManyResult`, of the actions of those names of `repositoryOf`; and for providers `ProviderManyWrite`, `ProviderManyResult`, `ProviderNumberBounds` and `keyOutsideOf`. `IRepositoryProvider` gains the optional `writeMany` and `ProviderCapabilities` the optional `many`, and `ProviderCall` the operation `"writeMany"`, so a `switch` over it with a `never` at the end needs its case. Experimental, but for the exception.
- **`@afora/core/experimental` and `@afora/core/adapters`** (#663): the types `AggregateGroup`, `AggregateOptions`, `AggregatePeriod`, `AggregateRow`, `AggregateValue` and `RepositoryAggregate`, of the action `aggregate` of `repositoryOf`; and for providers `aggregateRows`, `exactSumOf`, `offsetTextOf`, `periodOf` and the types of what they are given. `IRepositoryProvider` gains the optional `aggregate` and `ProviderCapabilities` the optional `aggregates`, and `ProviderCall` the operation `"aggregate"`, so a `switch` over it with a `never` at the end needs its case. Experimental.
- **`@afora/core` and `@afora/core/adapters`** (#659): `parseWhere`, `rowMatcherOf`, `orderKindOf` and the types `ParsedWhere`, `Condition`, `RangeCondition`, `RangeBound`, `QueryOperator`, `OrderKind` and `WhereReading`, the conditions of a `where` read once for providers. Experimental: they settle with the other operators of a `where`. In `@afora/core`, the types `RepositoryRange` and `RepositoryNot` (#661), stable, the ends and the value left out a key of a `where` takes.
- **`@afora/core` and `@afora/core/adapters`** (#417): the exception `InvalidEventPayload` and the types `EventPayload`, `EventPayloadOptions` and `EventPayloadHandlerContext`, for the `payload` of `eventOf`; stable. In `adapters`, the type `EventPayloadDescription`, which `describe()` gives.
- **`@afora/core` and `@afora/core/adapters`** (#608): the exception `InvalidRepositoryPatch` and the types `RepositoryPatchSet` and `RepositoryPatchOptions`, for the action `patch` of `repositoryOf`; stable, shown in [Repositories](repositories.md#repositories). `IRepositoryProvider` gains the optional `patch` and `ProviderCapabilities` the optional `patch`, with the type `ProviderPatchOptions`; `ProviderCall` gains the operation `"patch"`. The step `patch` is experimental, and so is `RepositoryPatch` (`@afora/core/experimental`). Additive.
- **`@afora/core` and `@afora/core/client`** (#418): `clearableOf`, the field of an input that `null` clears; stable, since the input of the standard `update` and the generated clients are made of it, shown in [Blueprints](blueprints.md#a-key-that-null-clears). `FieldDescription` of `@afora/core/adapters` gains the optional `clearable`. Additive.
- **`@afora/core`** (#352): the exceptions `TenantMismatch` and `RepositoryScopeRequired`, and the types `RepositoryScope` and `ScopedRepositoryCreateInput`, for `repositoryOf({ scope })`; stable, shown in [Tenants](repositories.md#tenants). `RepositorySettings` takes a fifth type parameter, with a default. `RepositoryContext` gains the optional `scope` and `ProviderCapabilities` the optional `scopes`. Additive.
- **`@afora/core/testing`** (#323): `propertyContract` and `useCasePluginContract`, with the types `PropertyContractOptions` and `UseCasePluginContractOptions`, the contract tests of a property and of a use case plugin, with the calling convention of `providerContract`. Testing tier: a case added later is a minor change, listed in the CHANGELOG. See [Properties and use case plugins](testing.md#properties-and-use-case-plugins).
- **`@afora/core`** (#314): `remoteServiceOf` and the types `RemoteService` and `RemoteServiceOptions`, a service made from the contracts of another afora application; stable, shown in [Another application as a service](use-cases.md#another-application-as-a-service). It is a thin layer over `clientOf` and `serviceOf`, which are stable, and adds no layer: what fails goes through `ExceptionLayers.Service`.

- **`@afora/core`** (#329): the exceptions `InvalidWebhookSignature` and `WebhookSecretMissing`, moved from `@afora/hono` (which re-exports them), stable so that the `statuses` of any output can name them. **`@afora/core/adapters`** (#329): `verifyWebhook`, `signatureHeadersOf`, `WEBHOOK_SCHEMES` and the types `WebhookOptions`, `WebhookRequest`, `WebhookFailure` and `WebhookScheme`, moved from `@afora/hono`; `HttpOptions` gains `webhooks`, `HttpRequest` the optional `bytes()` and `CompileRoutesSettings` `bytes` and `bindings`. Additive. See [Webhooks](outputs.md#webhooks).
- **`@afora/core/adapters`** (#311): `contractsDocumentOf`, the contracts of an output as an `afora.json` document, which the HTTP sinks serve with the new `contracts` option of `HttpOptions` and `afora-codegen client` reads; `RouteTable` gains the matching optional `contracts` route. Adapters tier, additive. See [Outputs](outputs.md#serving-the-contracts).
- **`@afora/core/adapters`** (#305): `stageDescriptionOf`, `providerDescriptionOf`, `eventPolicyCatalogOf`, `propertyLineageOf` and the type `PropertyLineage`, promoted from `@afora/core/experimental`. The description helpers sit next to `stageKindOf` and `stageCatalogOf`, and they give the stable `StageDescription`, `ProviderDescription`, `IEventPolicyCatalog` and, in its JSON form, `PropertyLineageDescription`.
- **`@afora/core/testing`** (#310): `exampleOf`, `factoryOf`, `sequence`, `sequentialIds`, `eventsOf`, `expectEvents`, the exceptions `MissingSample` and `UnexpectedEvents`, and the types `Factory`, `FactoryDefaults`, `FactoryInput`, `Sequence`, `EventSource` and `RaisedEvent`; `TestApplicationOptions` gains `ids`. See [Test data](testing.md#test-data). The samples they give are not part of the contract, only that they are valid for the blueprint.
- **`@afora/core` and `@afora/core/client`** (#306): `clientOf`, `fetchTransport`, `handlerTransport`, the exceptions `ContractCallFailed` and `InvalidClientDeclaration` (layer `interface`), and the types `ClientOf`, `Transport`, `TransportRequest`, `FetchTransportOptions`, `HandlerTransportOptions` and `ContractProblem`; stable, shown in [Calling a contract](use-cases.md#calling-a-contract). The surface rests on contracts, which are already stable. Only the types code names are exported: the type of one call and of its result are reached through `ClientOf`. `ContractCallFailed` carries a `ContractProblem` in `details.problem`, the problem as the client checked it (`type` and `title`, the other fields only when they have their type), rather than the `Problem` a server writes.
- **`@afora/core/adapters`** (#200): no new name; `implementation: "class"` of a `RecordDescription` in `app.describe()` now also marks a record whose class declares members of its own, not only an entity. `@afora/codegen`, outside these tiers, gains `useCaseIdsOf` and the types `UseCaseIds` and `GenericUseCaseInfo` (#189).
- **`@afora/core`** (#280): the type `ServiceOf<typeof App, "name">`, what the factory of a service of an application makes, those it inherits through `extends` included; stable, shown in [Use cases](use-cases.md#services). `IApplication` takes a third type parameter and `ApplicationSettings` a fourth, the service factories, with a default, so existing annotations keep their meaning.
- **`@afora/core` and `@afora/core/client`**: `contractOf`, `isContract`, `InvalidContractDeclaration`, `recordJsonOf`, `InvalidRecordJson` and the types `UseCaseContract`, `AnyContract`, `ContractSettings`, `ContractInput`, `ContractResponse`, `ContractMethod`, `ContractPath`, `ContractRouteOf` and `RecordJsonBlueprint`, stable; `@afora/core` also gives `implementationOf` and the type of its settings, `UseCaseImplementation`. See [Contracts](use-cases.md#contracts) and [The blueprint of toJSON](records.md#the-blueprint-of-tojson).
- **`@afora/core/client`** (#185): a new entry, stable, with `blueprintOf`, `listOf`, `optionalOf`, `variantOf`, `enumOf`, `propertyOf`, `exceptionOf`, `ExceptionLayers` and the types `StandardSchemaV1`, `Issue`, `IssueCode`, `ParseResult` and `AnyParsable`, the same objects as `@afora/core` (see [The client entry](#the-tiers)).
- **`@afora/core`** (#65): `memoryTracer`, `InvalidTraceDeclaration` and the types `ITracer`, `ITraceSpan`, `TraceAttributes`, `TraceStatus`, `MemoryTracer` and `MemorySpan`: the `trace` of an application, shown to application code in [Tracing](tracing.md) as `log` is in [Logging](logging.md) (`memoryTracer` is stable like `memoryLogProvider`). `ApplicationDescription` (`@afora/core/adapters`) gains `trace`, `{ kind: "opaque" }` when the application has one.
- **`@afora/core`** (#119): the types `RouteFields` and `RouteBody`, the parts of `RouteDeclaration` and `RouteSettings` that allow `body` only on a `delete` route, stable as the route types are; see [Use cases](use-cases.md#routes).
- **`@afora/core`** (#172, #173): `withRuntime`, the runtime services for the code a function runs, and the type `Clock`, the service `configure({ clock })` and the `runtime` of an application take; stable as `configure` is, shown to application code in [Runtime](runtime.md#per-application-and-per-call).
- **`@afora/core`** (#175): the static `run` of a use case and the replacements it takes, with the types `UseCaseRunArgs`, `UseCaseRunOptions`, `UseCaseReplacements`, `ReplacementOf`, `UseCaseExecution` and `CommandReplaceOption` (the `replace` of a command's `run`), and the exception `UnusedUseCaseReplacement`; stable, shown in [Use cases](use-cases.md#run-and-replace).
- **`@afora/core` and `@afora/core/client`** (#188): the exception `InvalidBlueprintValue`, which `parse` of a blueprint, a list or a variant throws; stable, shown in [Blueprints](blueprints.md).
- **`@afora/core`** (#176): `app.with`, a member of every application, and the types of its settings and options, `ApplicationReplacementSettings` and `ApplicationReplacementOptions`; stable, shown in [Applications](applications.md#replacing-registrations).
- **`@afora/core`** (#174): the exceptions `RepositoryIsFrozen` and `RepositoryWrittenOutsideApplication`, raised to application code by a repository (see [Spying on the database](testing.md#spying-on-the-database) and [Testing an application](testing.md#an-application-and-its-api)); stable, siblings of `RepositoryUsedOutsideApplication`. **`@afora/core/testing`** (#174): `testApplicationOf` and the types `TestApplication` and `TestApplicationOptions`, how a test runs an application ([Testing](testing.md#an-application-and-its-api)).
- **`@afora/core`** (#244, #246): the exception `RepositoryDeleteRestricted`, which the `delete` of a parent throws when a child restricts it, and the types `RepositoryParent` (an entry of `repositoryOf({ parents })`) and `RepositoryInstance` (a declared repository named by its declaration); stable, shown in [Repositories](repositories.md#parents). **`@afora/core/adapters`** (#157): the types `MigrationJournal` and `MigrationJournalEntry`, the `journal` of a provider that `app.migrate` records applied plans in (see [Schema evolution](schema-evolution.md)).
- **`@afora/core`** (#116): `withStatus` and `UndeclaredStatus`, a status a use case chooses at run time, shown to application code in [Use cases](use-cases.md#a-status-chosen-at-run-time). **`@afora/core/adapters`** (#116): `chosenStatusOf`, which only a sink that serves HTTP reads (`compileRoutes` does); see [Outputs](outputs.md).

## Added in 0.0.9

Exports that are new since the audit, with their tier:

- **`@afora/core`:** the types of `app.migrate`: `SchemaMigrationOptions`, `SchemaMigrationReport`, `EntityMigrationReport` and `SchemaMigrationInvalidRow`; the exceptions `InvalidEntitySchemaVersion`, `InvalidStoredSchemaVersion`, `InvalidSchemaMigration` and `SchemaLockMismatch`; `EntityUpgrade` and `EntityUpgrades`; and the strict step types (`CheckedSteps`, `StepReferenceType`, `StepReferencesOf`, `StepValueCheck`, `StepsInitialScope`, `UseCaseDeclaration`). See [Schema evolution](schema-evolution.md) and [Use cases](use-cases.md).
- **`@afora/core`** (#75): `Route` and the types `RouteDeclaration` and `RouteSettings`, the route a use case declares, shown to application code in [Use cases](use-cases.md#routes); `Access`, `Unauthenticated`, `Forbidden` and the types `AccessDeclaration` and `Principal`, who may call it, in [Access](auth.md); `resourceOf` and the types `ResourceAction`, `ResourceOptions` and `ResourceUseCases`, the CRUD shortcut of [Standard use cases](std-use-cases.md#a-resource-in-one-line).
- **`@afora/core/adapters`** (#75): what a sink that serves HTTP needs: `compileRoutes`, `HTTP_OPTION_KEYS`, `httpOptionsIssue` and the types `HttpOptions`, `HttpRequest`, `HttpResult`, `CompiledRoute`, `RouteTable`, `CompileRoutesSettings`, `Authenticator` and `AuthRequest`.
- **`@afora/core/testing`** (#75): `httpProviderContract` and the type `HttpProviderContractSettings`, which packages that serve HTTP test against, as repository providers do with `providerContract`.
- **`@afora/core/adapters`:** what providers and code generators need for schema evolution: `SCHEMA_VERSION_KEY` (a reserved storage key, like the other reserved keys), `schemaLockOf`, `diffSchemas`, `schemaLockProblemsOf`, and the types `RepositorySchema`, `ProviderMigrationResult`, `SchemaPlan`, `SchemaChange`, `SchemaChangeKind`, `SchemaChangeClass`, `SchemaLock`, `SchemaLockEntity` and `SchemaLockField`.
- **`@afora/core/adapters`** (#60, promoted in #186): `jwtOf`, `InvalidJwtOptions` and the types `Jwt`, `JwtOptions`, `DescribedJwtOptions`, `JwtAlgorithm`, `JwtSubject` and `JwtTokenOptions`. The deprecated re-exports of `@afora/core/experimental` were removed in #305. `StdTokenOptions` followed in 27.2.0-beta.5, with [the sessions](#sessions-that-are-stable).
- **`@afora/core/adapters`** (#262): `selectRows`, `matchesQuery`, `sameValue` and `prepareQuery`, the query rules of `inMemoryProvider` for providers that filter, order and page rows themselves (`@afora/dynamodb`). They were experimental in 0.0.9; the deprecated re-exports of `@afora/core/experimental` were removed in #305.

## Sessions that are stable

Since 27.2.0-beta.5 (#669), the sessions of `login`, `refresh` and `logout` follow the compatibility policy:

- **The record plugin `session`:** its name, its keys `subject` and `generation`, that `generation` is sensitive and in `change`, and that no entity opens `subject` to change.
- **The option `sessions`** of `login`, `refresh` and `logout`: a repository of an entity with that plugin and the actions `create`, `findById`, `increment` and `delete`. In `afora.json`, the name of that repository.
- **The option `token`,** whose type is now the stable `StdTokenOptions`: `refresh`, `scopes`, `scopesFrom`, `claims`, `versionFrom` and `rotate`, beside the options of `jwtOf`. For `logout` and `changePassword`, `{ versionFrom }` alone too.
- **The claims:** `sid` in both tokens, `gen` and `jti` in the refresh token, `ver` in both with `versionFrom`. `token.claims` fills the access token, so it is refused where it would name one that token carries: `sid` with `sessions`, and `ver` with `versionFrom`. Without them, those two are yours to name, and so are `gen` and `jti` always. A token is otherwise opaque to a client.
- **What they do:** one session for each login; a refresh token works once, with no grace window, so a client that sends one again because it lost the answer is signed out too; one used again ends its session, in a transaction too; `logout` takes the refresh token, ends that session alone and answers empty tokens whatever it was given. The refusal is `UseCaseInvalidCredentials`.

It does not cover `attempts`, `verified`, `device` and `factors` of `login`, `sessions` of `changePassword`, `passwordResetFinish` and `emailLinkFinish`, the plugin `sessionDevice`, `sessionList`, `sessionRevoke` and `sessionRevokeAll`, nor `auth.check`: all of them are experimental.

## Answers in parts

Since 27.2.0-beta.7 (#675), the `parts` of a use case and of a contract, `onPart` and `signal` of a call, `CallAborted`, `InvalidUseCasePart`, the types `CommandPartsOption`, `AbstractPartsUseCase` and `PartsUseCaseConstructor`, and `api.Name.parts` of a client are **experimental**, although they come from the stable entries. See [Answers in parts](parts.md).

## Images

Since 27.2.0-beta.7 (#678), the whole of `@afora/storage/images` and `@afora/storage/images/sharp`, and `memoryImageProcessor` and `imageProcessorContract` of `@afora/storage/testing`, are **experimental**. See [Images](images.md).

## Storage backends

Since 27.2.0-beta.8 (#485), `@afora/storage/s3` is **stable**, and `@afora/storage/std` exports the same objects. `uploadUrl` and `stat` of a storage, with `SignedUpload`, `UploadUrlOptions`, `ObjectStat` and `StorageWithUploads`, stay **experimental**, and so does `localStorage` with its catalog builder. See [File storage](storage.md#limits).

## `@afora/core/experimental`

Every export of the entry (#305), with the condition its `// promote when:` comment states in `src/experimental.ts`. None is covered by the compatibility policy.

| Export                     | Kind  | Reason                                                                                                                | Promote when                                                                                                                      |
| -------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `sliceOf`                  | value | Slicing of blueprints.                                                                                                | An example or a package uses slicing, and the selector (a mask, a blueprint or a record class) has not changed for one release.   |
| `sliceValue`               | value | Slicing of values.                                                                                                    | With `sliceOf`.                                                                                                                   |
| `SlicedBlueprint`          | type  | Type of `sliceOf`.                                                                                                    | With `sliceOf`.                                                                                                                   |
| `SlicedValue`              | type  | Type of `sliceValue`.                                                                                                 | With `sliceValue`.                                                                                                                |
| `SliceMask`                | type  | Mask of `sliceOf`.                                                                                                    | With `sliceOf`.                                                                                                                   |
| `ValueMask`                | type  | Mask of `sliceValue`.                                                                                                 | With `sliceValue`.                                                                                                                |
| `eventPolicyDescriptionOf` | value | Description helper; it gives `undefined` for a handler written by hand, where its siblings give `{ kind: "opaque" }`. | It gives `{ kind: "opaque" }` for a handler written by hand, and a package or a reader of `describe()` outside the core needs it. |
| `outboxEvents`             | value | Event policy that stores the events in the transaction of the command.                                                | The subscriptions and the outgoing webhooks are built on it, and the deliveries of two instances against Postgres have run in CI for a minor release without a change to its shape. |
| `OutboxEventsOptions`      | type  | Options of `outboxEvents`.                                                                                            | With `outboxEvents`.                                                                                                              |
| `PublishedDelivery`        | type  | What a publisher gets with an event that was stored.                                                                  | With `outboxEvents`.                                                                                                              |
| `CommandTransactionInfo`   | type  | What the `inTransaction` of an event policy gets.                                                                     | With `outboxEvents`.                                                                                                              |
| `DeliveryDraft`            | type  | What `info.deliveries.write` takes.                                                                                   | With `outboxEvents`.                                                                                                              |
| `DeliveryKind`             | type  | The kinds of a `DeliveryDraft`.                                                                                       | With `outboxEvents`.                                                                                                              |
| `DeliveryReceipt`          | type  | What `info.deliveries.write` gives.                                                                                   | With `outboxEvents`.                                                                                                              |
| `DeliveryWriter`           | type  | The type of `info.deliveries`.                                                                                        | With `outboxEvents`.                                                                                                              |
| `DeliveryDescription`      | type  | How `app.describe()` gives `delivery`.                                                                                | With `outboxEvents`.                                                                                                              |
| `DeliverySettings`         | type  | The `delivery` of `applicationOf`.                                                                                    | With `outboxEvents`.                                                                                                              |
| `SubscriptionSettings` | type | One of the `subscriptions` of `applicationOf`. | With the `delivery` of an application, once the declared payload of an event (#417) is what `$event` reads. |
| `SubscriptionDescription` | type | How `app.describe()` gives a subscription. | With `SubscriptionSettings`. |
| `Delivery` | value | What an application has to deliver: an entity, one row per destination. | The outbox, jobs and schedules run on it, and two instances against a Postgres server have run in CI for a minor release without a change to the stored shape. |
| `DeliveryIndexes` | value | The index the engine reads `Delivery` by, for `drizzleTableOf`. | With `Delivery`. |
| `declareAs` | value | Says what a package declared a use case as, for `describe()`. | A second package declares its use cases with it. |
| `UseCaseDeclared` | type | What `declareAs` takes: a kind, a name and data. | With `declareAs`. |
| `deliveriesOf` | value | The repository of `Delivery`. | With `Delivery`. |
| `EVENT_STREAM_MEDIA_TYPE` | value | `text/event-stream`. | With `eventStreamFrame`. |
| `AuditEntry` | value | A write of an audited repository, as it is kept: an entity. See [Audit log](audit.md). | An application has kept its log for one minor release without a change to the stored shape. |
| `auditEntriesOf` | value | The repository of `AuditEntry`, which only reads. | With `AuditEntry`. |
| `AuditEntriesOptions` | type | What `auditEntriesOf` takes. | With `AuditEntry`. |
| `AuditIndexes`, `TenantAuditIndexes` | value | The indexes of the log, for a table that declares its own. | With `AuditEntry`. |
| `auditedAs` | value | Gives a script the name its entries say. | With `AuditEntry`. |
| `AuditSettings` | type | The `audit` of `applicationOf`. | With `AuditEntry`. |
| `AuditDescription` | type | How `app.describe()` gives `audit`. | With `AuditEntry`. |
| `AuditChange`, `AuditAction`, `AuditPrevious` | type | What an entry says of a key, of the write, and of the values before it. | With `AuditEntry`. |
| `AuditLogRequired`, `AuditLogAppendOnly` | value | What a write without a log, or one of the log itself, is refused with. | With `AuditEntry`. |
| `auditContract`, `auditContractEntities` | value | Contract kit of the audit log over a provider, and the entities it writes. | With `AuditEntry`, to `@afora/core/testing`. |
| `AuditContractOptions` | type | Options of `auditContract`. | With `auditContract`. |
| `eventStreamFrame` | value | Writes one server-sent event. | `sse` of `@afora/ws` and the use cases that answer in parts (#675) have written streams with it for one minor release without a change. |
| `eventStreamComment` | value | Writes a comment of a stream. | With `eventStreamFrame`. |
| `EventStreamFrame` | type | What `eventStreamFrame` takes. | With `eventStreamFrame`. |
| `LiveDeclaration` | type | The `live` of a use case. | With `LiveLink`. |
| `LiveLink` | type | How a client follows live queries. | An application has followed live queries in production, over both links of `@afora/ws/client`. |
| `LiveLinkRequest` | type | What a `LiveLink` is asked to follow. | With `LiveLink`. |
| `liveTopicsOf` | value | The topics of a live query for an input. | With `LiveLink`. |
| `sensitivePathOf` | value | The path of the first sensitive or encrypted key of a blueprint, at any depth. | With `LiveLink`, for a sink that sends what a blueprint describes. |
| `entityClassesOf` | value | The entity classes the properties of a blueprint hold, at any depth. | With `sensitivePathOf`, for a formula that copies the values of an entity. |
| `inLanguage` | value | A value of a field read in one language. | With `localizedPluginOf`, for a package that reads localized values. |
| `localizedFieldsOf` | value | The languages of each localized field of a field, at any depth. | With `localizedPluginOf`, for a package that reads localized values. |
| `mapLocalized` | value | A value with each localized one in it replaced. | With `localizedPluginOf`, for a package that reads localized values. |
| `uncountedCallOf` | value | The options of a call that does not count in the `limits` of its use case. | With `LiveLink`, for a sink that reads a query again. |
| `StreamOperation` | type | An operation as the caller of a stream may read it. | With `sse` of `@afora/ws`. |
| `StageStream` | type | What the `stream` of a transform gives. | With `sse` of `@afora/ws`. |
| `StreamCaller` | type | Who asked for a stream. | With `sse` of `@afora/ws`. |
| `StreamRequest` | type | What a stream is opened with. | With `sse` of `@afora/ws`. |
| `StoredEvent` | type | An event an outbox still keeps. | With `sse` of `@afora/ws`. |
| `StoredEvents` | type | Reads again what an outbox gave a publisher. | With `sse` of `@afora/ws`. |
| `webhookPublisher` | value | Publisher that sends events as signed webhooks ([Webhooks](commands.md#webhooks)). | With `outboxEvents`, once an application has sent webhooks through it for one minor release without a change of shape. |
| `webhookEndpointsOf` | value | Gives `webhookPublisher` the endpoints kept in a repository. | With `webhookPublisher`. |
| `webhookEndpointOf` | value | `WebhookEndpoint` with a `tenant`, or for development. | With `webhookPublisher`. |
| `WebhookEndpoint` | value | The entity of an endpoint that a user registers. | With `webhookPublisher`. |
| `InvalidWebhookPublisher` | value | Thrown for options that cannot be used. | With `webhookPublisher`. |
| `InvalidWebhookEndpoint` | value | Thrown for an address that is refused. | With `webhookPublisher`. |
| `WebhookDeliveryFailed` | value | Thrown when an endpoint does not take a webhook. | With `webhookPublisher`. |
| `WebhookPublisherOptions` | type | Options of `webhookPublisher`. | With `webhookPublisher`. |
| `WebhookEndpoints` | type | The function form of `endpoints`. | With `webhookPublisher`. |
| `WebhookTarget` | type | An endpoint with an id and a secret. | With `webhookPublisher`. |
| `WebhookFetch` | type | The `fetch` of `webhookPublisher`. | With `webhookPublisher`. |
| `WebhookEndpointSettings` | type | Options of `webhookEndpointOf`. | With `webhookPublisher`. |
| `WebhookEndpointsOptions` | type | Options of `webhookEndpointsOf`. | With `webhookPublisher`. |
| `DeliveryRejected` | value | What a publisher throws when an event can never be published. | With `Delivery`. |
| `CurrentDelivery` | value | The dependency that tells a use case which delivery it runs for. | With the jobs and subscriptions that read it. |
| `CurrentDeliveryInfo` | type | What `CurrentDelivery` gives: the id and the attempt. | With `CurrentDelivery`. |
| `CurrentDeliveryDeclaration` | type | The type of `CurrentDelivery`. | With `CurrentDelivery`. |
| `InvalidDeliveryRequest` | value | What `app.deliveries` throws for a call it cannot serve. | With `Delivery`. |
| `DeliveryEngine` | type | The type of `app.deliveries`. | With `Delivery`. |
| `DeliveryReport` | type | What `drain` gives. | With `Delivery`. |
| `DeliveryDrainOptions` | type | Options of `drain`. | With `Delivery`. |
| `DeliveryStartOptions` | type | Options of `start`. | With `Delivery`. |
| `DeliveryStopOptions` | type | Options of `stop`. | With `Delivery`. |
| `deliveryContract` | value | Contract kit of the deliveries over a provider. Not in `@afora/core/testing`, whose exports follow semver: its cases rest on experimental names. | With `Delivery`, to `@afora/core/testing`, once a provider outside this repository runs it. |
| `DeliveryContractOptions` | type | Options of `deliveryContract`. | With `deliveryContract`. |
| `IdempotencyKey` | value | A key a caller sent and the answer it got: an entity. | Two instances on a Postgres server have run it in CI for one minor release without a change to the stored shape. |
| `idempotencyKeysOf` | value | The repository of `IdempotencyKey`. | With `IdempotencyKey`. |
| `IdempotencySettings` | type | The `idempotency` of `applicationOf`. | With `IdempotencyKey`. |
| `IdempotencyDescription` | type | How `app.describe()` gives `idempotency`. | With `IdempotencyKey`. |
| `InvalidIdempotencyKey` | value | The 400 of a key that cannot be one. | With `IdempotencyKey`. |
| `IdempotencyKeyReused` | value | The 422 of a key sent with another input. | With `IdempotencyKey`. |
| `IdempotencyKeyInUse` | value | The 409 of a key whose first call still runs. | With `IdempotencyKey`. |
| `idempotencyContract` | value | Contract kit of idempotent operations over a provider. | With `IdempotencyKey`, to `@afora/core/testing`. |
| `IdempotencyContractOptions` | type | Options of `idempotencyContract`. | With `idempotencyContract`. |
| `IdempotencyContractOrder` | value | The entity the cases of `idempotencyContract` write. | With `idempotencyContract`. |
| `jobOf` | value | The dependency on a job, whose `enqueue` stores it. | The queues have another backend, and the jobs of `@afora/mvc` are built on it without a change to its shape. |
| `JobReference` | type | What `jobOf` gives. | With `jobOf`. |
| `JobHandle` | type | The type of `app.jobs.<name>`. | With `jobOf`. |
| `JobEnqueueOptions` | type | Options of `enqueue`. | With `jobOf`. |
| `JobCollection` | type | The `jobs` of `applicationOf`. | With `jobOf`. |
| `JobSettings` | type | One job of `applicationOf`. | With `jobOf`. |
| `JobDescription` | type | How `app.describe()` gives a job. | With `jobOf`. |
| `QueueSettings` | type | One queue of `applicationOf`. | With `jobOf`. |
| `QueueDescription` | type | How `app.describe()` gives a queue. | With `jobOf`. |
| `queueBackendOf` | value | Makes the backend of a queue from the functions that send and receive. | A second backend is built on it, and an application has sent its jobs through one for one minor release without a change of shape. |
| `QueueBackend` | type | What `queueBackendOf` gives: the `backend` of a queue. | With `queueBackendOf`. |
| `QueueBackendSettings` | type | What `queueBackendOf` takes. | With `queueBackendOf`. |
| `QueueTransport` | type | The functions of a backend. | With `queueBackendOf`. |
| `QueueCapabilities` | type | What a backend can do. | With `queueBackendOf`. |
| `OutgoingQueueMessage` | type | A message a backend sends. | With `queueBackendOf`. |
| `QueueMessage` | type | A message a backend received. | With `queueBackendOf`. |
| `QueueReceiveOptions` | type | Options of `receive` of a backend. | With `queueBackendOf`. |
| `QueueConsumer` | type | The type of `app.queues`. | With `queueBackendOf`. |
| `QueueStartOptions` | type | Options of `app.queues.start`. | With `queueBackendOf`. |
| `QueueDrainOptions` | type | Options of `app.queues.drain`. | With `queueBackendOf`. |
| `QueueDeliverOptions` | type | Options of `app.queues.deliver`. | With `queueBackendOf`. |
| `QueueReport` | type | What `app.queues.drain` gives. | With `queueBackendOf`. |
| `QueueBatchResult` | type | What `app.queues.deliver` gives. | With `queueBackendOf`. |
| `memoryQueue` | value | A backend in memory, for tests. | With `queueBackendOf`. |
| `MemoryQueue` | type | What `memoryQueue` gives. | With `queueBackendOf`. |
| `MemoryQueueOptions` | type | Options of `memoryQueue`. | With `queueBackendOf`. |
| `messages` | value | The sink that runs an operation for each message of a queue. | An application has read a queue of another system with it for one minor release without a change to its options. |
| `MessagesOptions` | type | Options of `messages`. | With `messages`. |
| `MessageMapping` | type | Input or context keys taken from a message. | With `messages`. |
| `MessagesHooks` | type | The function `messages` takes to make the input. | With `messages`. |
| `sitemap` | value | The sink that builds the sitemap of a site from public listings. | Once an application has served a sitemap and a feed from these for one minor release. |
| `feed` | value | The sink that builds an Atom or JSON Feed of a public listing. | With `sitemap`. |
| `SitemapOptions` | type | Options of `sitemap`. | With `sitemap`. |
| `SitemapEntry` | type | A listing whose rows are pages. | With `sitemap`. |
| `FeedOptions` | type | Options of `feed`. | With `sitemap`. |
| `FeedValue` | type | Where a value of a feed item comes from. | With `sitemap`. |
| `SiteDocument` | type | What `sitemap` and `feed` build. | With `sitemap`. |
| `SiteRow` | type | A row as the functions of these sinks read it. | With `sitemap`. |
| `MessageEndpoint` | type | What the `messages` sink builds. | With `messages`. |
| `MessageToHandle` | type | A message given to `handle`. | With `messages`. |
| `queueContract` | value | Contract kit of the jobs over the database or a backend. | With `queueBackendOf`, to `@afora/core/testing`. |
| `QueueContractOptions` | type | Options of `queueContract`. | With `queueContract`. |
| `scheduleProblemOf` | value | Says why an `every` or a `cron` cannot tick, for a tool that checks a declaration. | With `jobOf`. |
| `ScheduleCollection` | type | The `schedules` of `applicationOf`. | With `jobOf`. |
| `ScheduleSettings` | type | One schedule of `applicationOf`. | With `jobOf`. |
| `ScheduleTiming` | type | The `every` or `cron` of a schedule. | With `jobOf`. |
| `ScheduleDescription` | type | How `app.describe()` gives a schedule. | With `jobOf`. |
| `ScheduleHandle` | type | The type of `app.schedules.<name>`. | With `jobOf`. |
| `CurrentDelivery` | value | The dependency that tells a use case which delivery it runs for. | With `jobOf`. |
| `CurrentDeliveryDeclaration` | type | The type of `CurrentDelivery`. | With `CurrentDelivery`. |
| `CurrentDeliveryInfo` | type | What `CurrentDelivery` gives. | With `CurrentDelivery`. |
| `useCaseOriginOf`          | value | Introspection of use case plugins; its info holds live objects. `app.describe()` covers it.                           | A package (codegen, mcp) reads the origin of a use case class instead of `app.describe()`.                                        |
| `UseCaseOriginInfo`        | type  | Type of `useCaseOriginOf`.                                                                                            | With `useCaseOriginOf`.                                                                                                           |
| `useCaseTargetOf`          | value | Introspection of use case plugins; plugins get the target in `compile`.                                               | A use case plugin outside the core needs the target outside `compile`, and its second parameter (`source`) has been reviewed.     |
| `EntityStorageSettings`    | type  | Moved before 27.0 ([why](#moved-before-270)); bookkeeping that may change.                                            | A stable signature needs to name it.                                                                                              |
| `RepositoryExists`         | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryExplain`        | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryFindCursor`     | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryFindMany`       | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryFindPage`       | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryForEachPage`    | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryCount`          | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryCreate`         | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryDelete`         | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryIncrement`      | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryRestore`        | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `RepositoryUpdate`         | type  | Moved before 27.0: name the repository with `RepositoryOf` ([why](#moved-before-270)).                                | A stable signature or the docs name it.                                                                                           |
| `checkedUseCase` | value | Compares a use case written by hand with the declaration of its spec, for generated code. | What it compares has not changed for one minor release; then to `@afora/core/adapters`, as only generated code calls it. |
| `localizedPluginOf` | value | The plugin of localized fields, `ctx.localizedOf` ([Localized fields](localized.md)). | A minor release without a change to what it declares, reads or queries. |
| `LocalizedPlugin` | type | Type of `localizedPluginOf`. | With `localizedPluginOf`. |
| `LocalizedPluginOptions` | type | Its languages. | With `localizedPluginOf`. |
| `LocalizedFactories` | type | The `ctx` it adds. | With `localizedPluginOf`. |
| `LocalizedFactory` | type | Type of `ctx.localizedOf`. | With `localizedPluginOf`. |
| `LocalizedProperties` | type | The keys of a localized field. | With `localizedPluginOf`. |
| `LocalizedPathOf` | type | The keys a query reads in one language, `title.pt`. | With `localizedPluginOf`. |
| `LocalizedClientOf` | type | What `clientOf` returns: `ClientOf`, with `lang` on the calls that answer localized fields. | With `localizedPluginOf`. |
| `operationToolsOf` | value | The operations as tools, for a sink for models and agents. | `mcpTools` and `modelTools` of `@afora/ai` have served the same tools for one minor release without a change to their options. |
| `OperationTool` | type | One operation as a tool. | With `operationToolsOf`. |
| `OperationToolCall` | type | What one call of a tool is made with. | With `operationToolsOf`. |
| `OperationToolResult` | type | What a call of a tool gives. | With `operationToolsOf`. |
| `OperationTools` | type | What `operationToolsOf` gives. | With `operationToolsOf`. |
| `OperationToolsOptions` | type | Options of `operationToolsOf`. | With `operationToolsOf`. |

## `@afora/core/steps`

| Export    | Kind  | Tier         | Reason                                                                                                                                    | Promote when                                                                                                         |
| --------- | ----- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `stepsOf` | value | experimental | Runs a list of steps on `@esteira/core` ([why](use-cases.md#running-on-the-step-engine)). An entry of its own, so that no other loads it. | The forms that need the engine have shipped in one minor release without a change to what `stepsOf` takes and gives. |

## `@afora/core/testing`

| Export                         | Kind  | Tier    | Reason                                                                                          |
| ------------------------------ | ----- | ------- | ----------------------------------------------------------------------------------------------- |
| `recordedRunner`               | value | testing | Experimental: a runner of the kits that tells which cases asserted, for a support report.       |
| `RecordedReport`               | type  | testing | Experimental: what `recordedRunner` gives of a run.                                             |
| `RecordedCase`                 | type  | testing | Experimental: one case of a `RecordedReport`.                                                   |
| `testApplicationOf`            | value | testing | An application for one test: a store of its own, started, stopped; `ids` sets its id generator. |
| `TestApplication`              | type  | testing | Type of `testApplicationOf`.                                                                    |
| `TestApplicationOptions`       | type  | testing | The options of `testApplicationOf`.                                                             |
| `ManualClock`                  | type  | testing | Type of `manualClock`.                                                                          |
| `ClockSpan`                    | type  | testing | The parts `manualClock().advance` takes.                                                        |
| `manualClock`                  | value | testing | A clock for `configure({ clock })` that only moves when told.                                   |
| `MemoryPublisher`              | type  | testing | Type of `memoryPublisher`.                                                                      |
| `memoryPublisher`              | value | testing | An in-memory `IEventPublisher` for tests of event policies and publishers.                      |
| `spyProvider`                  | value | testing | A provider that records its calls and fails on demand.                                          |
| `ProviderSpy`                  | type  | testing | Type of `spyProvider`.                                                                          |
| `SpiedCall`                    | type  | testing | A call `spyProvider` recorded.                                                                  |
| `exampleOf`                    | value | testing | A valid input for a blueprint, from the samples of its properties (#310).                       |
| `factoryOf`                    | value | testing | `build()` and `input()` of a record or an entity, unique keys numbered per build (#310).        |
| `sequence`                     | value | testing | A default of `factoryOf` that gives a value per build (#310).                                   |
| `Factory`                      | type  | testing | Type of `factoryOf` (#310).                                                                     |
| `FactoryDefaults`              | type  | testing | The defaults `factoryOf` takes (#310).                                                          |
| `FactoryInput`                 | type  | testing | The input a factory builds from (#310).                                                         |
| `Sequence`                     | type  | testing | Type of `sequence` (#310).                                                                      |
| `MissingSample`                | value | testing | Thrown by `exampleOf` and `factoryOf` for a key with no sample (#310).                          |
| `sequentialIds`                | value | testing | An id generator that counts, for `testApplicationOf(app, { ids })` (#310).                      |
| `eventsOf`                     | value | testing | The events of an entity, a use case or a `memoryPublisher()`, taken (#310).                     |
| `expectEvents`                 | value | testing | Asserts the names of those events in order (#310).                                              |
| `UnexpectedEvents`             | value | testing | Thrown by `expectEvents`, listing what was raised (#310).                                       |
| `EventSource`                  | type  | testing | What `eventsOf` reads (#310).                                                                   |
| `RaisedEvent`                  | type  | testing | An event as `eventsOf` gives it (#310).                                                         |
| `ContractRunner`               | type  | testing | The contract test kit that provider packages run against.                                       |
| `ProviderContractOptions`      | type  | testing | The contract test kit that provider packages run against.                                       |
| `providerContract`             | value | testing | The contract test kit that provider packages run against.                                       |
| `serviceContract`              | value | testing | The contract test kit that service implementations run against (#313).                          |
| `propertyContract`             | value | testing | The contract test kit that property packages run against (#323).                                |
| `PropertyContractOptions`      | type  | testing | The options of `propertyContract`.                                                              |
| `useCasePluginContract`        | value | testing | The contract test kit that use case plugin packages run against (#323).                         |
| `UseCasePluginContractOptions` | type  | testing | The options of `useCasePluginContract`.                                                         |
| `ServiceContractCase`          | type  | testing | A case of a kind of service, for `serviceContract`.                                             |
| `ServiceContractSettings`      | type  | testing | The settings of `serviceContract`.                                                              |
| `formulaContract`              | value | testing | Experimental: the contract test kit that packages of formulas run against (#654).               |
| `FormulaContractCase`          | type  | testing | Experimental: an entity a formula is applied to, for `formulaContract`.                         |
| `FormulaContractOptions`       | type  | testing | Experimental: what `formulaContract` takes.                                                     |
| `httpProviderContract`         | value | testing | The cases an HTTP sink for a server runs against, as `@afora/hono` does.                        |
| `HttpProviderContractSettings` | type  | testing | The settings of `httpProviderContract`.                                                         |
| `guaranteesContract`           | value | testing | Experimental: the guarantees over a provider, as tests of a runner (#691).                      |
| `runGuarantees`                | value | testing | Experimental: the same without a runner, with a report (#691).                                  |
| `guarantees`                   | value | testing | Experimental: the list, as data (#691).                                                         |
| `guaranteeEntities`            | value | testing | Experimental: the entities the checks store (#691).                                             |
| `faultyProvider`               | value | testing | Experimental: a provider that fails or stops at a chosen point (#691).                          |
| `GuaranteeBroken`              | value | testing | Experimental: thrown by a check that found something else stored (#691).                        |
| `Guarantee`                    | type  | testing | Experimental: an entry of `guarantees` (#691).                                                  |
| `GuaranteeCheck`               | type  | testing | Experimental: a check of a guarantee (#691).                                                    |
| `GuaranteeCheckReport`         | type  | testing | Experimental: how a check ended (#691).                                                         |
| `GuaranteeEntity`              | type  | testing | Experimental: an entry of `guaranteeEntities` (#691).                                           |
| `GuaranteeReport`              | type  | testing | Experimental: how a guarantee ended (#691).                                                     |
| `GuaranteesOptions`            | type  | testing | Experimental: the options of `guaranteesContract` (#691).                                       |
| `GuaranteeWorld`               | type  | testing | Experimental: what a check runs over (#691).                                                    |
| `FaultyProvider`               | type  | testing | Experimental: type of `faultyProvider` (#691).                                                  |
| `ProviderFault`                | type  | testing | Experimental: where and how `faultyProvider` fails (#691).                                      |
| `ProviderWrite`                | type  | testing | Experimental: a write, as `on` of a fault reads it (#691).                                      |
