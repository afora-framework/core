/**
 * `@afora/core/experimental`: features that may change in any release. Not
 * covered by the compatibility policy in `VERSIONING.md`. Each export says,
 * in a `// promote when:` comment, what would move it to `@afora/core` or
 * `@afora/core/adapters`; an export added here comes with one. See
 * `docs/api-tiers.md`.
 */

// promote when: what it compares has not changed for one minor release; then it
// goes to `@afora/core/adapters`, as only generated code calls it.
export { checkedUseCase } from "./core/application/checked";
// promote when: with `jobOf`, what a tool checks an `every` or a `cron` by.
export { scheduleProblemOf } from "./core/application/schedules";
// promote when: with `outboxEvents`, the `delivery` of an application and how
// `describe` gives it.
// promote when: with the `delivery` of an application, once the declared
// payload of an event (#417) is what `$event` reads.
// promote when: with `idempotent`, the `idempotency` of an application and
// how `describe` gives it.
export type {
	AuditDescription,
	AuditSettings,
	DeliveryDescription,
	DeliverySettings,
	IdempotencyDescription,
	IdempotencySettings,
	SubscriptionDescription,
	SubscriptionSettings,
} from "./core/application/types/application.interface";
// promote when: with `jobOf`, the `jobs` and `queues` of an application and how
// `describe` gives them.
export type {
	JobCollection,
	JobDescription,
	JobSettings,
	QueueDescription,
	QueueSettings,
} from "./core/application/types/jobs.interface";
// promote when: with `jobOf`, the `schedules` of an application, how `describe`
// gives them and what `app.schedules` holds.
export type {
	ScheduleCollection,
	ScheduleDescription,
	ScheduleHandle,
	ScheduleSettings,
	ScheduleTiming,
} from "./core/application/types/schedules.interface";
// promote when: with `AuditEntry`, what a write without a log, or one of the
// log itself, is refused with.
export { AuditLogAppendOnly, AuditLogRequired } from "./core/audit/exceptions";
// promote when: with `AuditEntry`, how a script gives its name.
export { auditedAs } from "./core/audit/named";
// promote when: with `AuditEntry`, what its `changes` hold.
export type {
	AuditAction,
	AuditChange,
	AuditPrevious,
} from "./core/audit/types/audit.interface";
// promote when: with `apiKeyCreate` and the `auth.apiKey` of the HTTP sinks,
// once an application has run on them for one minor release without a change.
export { apiKeysOf } from "./core/auth/api-key";
// promote when: with `apiKeysOf`, what it takes and gives.
export type {
	ApiKeys,
	ApiKeysOptions,
} from "./core/auth/types/api-key.interface";
// promote when: an example or a package uses slicing, and the selector (a
// mask, a blueprint or a record class) has not changed for one release.
export { sliceOf, sliceValue } from "./core/blueprint/slice";
// promote when: with `sliceOf` and `sliceValue`, the types they take and give.
export type {
	SlicedBlueprint,
	SlicedValue,
	SliceMask,
	ValueMask,
} from "./core/blueprint/types/slice.interface";
// promote when: an application has followed live queries in production, over
// both links of `@afora/ws/client` (#369).
export type {
	LiveLink,
	LiveLinkRequest,
} from "./core/client/types/live.interface";
// promote when: with `outboxEvents`, what the `inTransaction` of a policy
// made by `eventPolicyOf` gets.
export type { CommandTransactionInfo } from "./core/command/types/command.interface";
// promote when: with the jobs and subscriptions that read it.
export {
	CurrentDelivery,
	type CurrentDeliveryDeclaration,
	type CurrentDeliveryInfo,
} from "./core/delivery/current";
// promote when: another backend of the queues and the jobs of `@afora/mvc` are
// built on the jobs without a change to their shape.
export {
	type JobEnqueueOptions,
	type JobHandle,
	type JobReference,
	jobOf,
} from "./core/delivery/job";
// promote when: with `queueBackendOf`, the queue a test reads.
export {
	type MemoryQueue,
	type MemoryQueueOptions,
	memoryQueue,
} from "./core/delivery/memory-queue";
// promote when: a second backend is built on it, and an application has sent
// its jobs through one for one minor release without a change of shape.
export { queueBackendOf } from "./core/delivery/queue";
// promote when: with `sse` of `@afora/ws`, what a stage with a stream reads
// the outbox with.
export type { StoredEvent, StoredEvents } from "./core/delivery/replay";
// promote when: with `outboxEvents`, what `info.deliveries` takes and gives.
export type {
	DeliveryDraft,
	DeliveryKind,
	DeliveryReceipt,
	DeliveryWriter,
} from "./core/delivery/types/delivery.interface";
// promote when: an application has rotated its keys on `aesGcmCipher`, and a
// cipher over a key service was written, without a change to `Cipher`.
export { aesGcmCipher } from "./core/encryption/cipher";
// promote when: with `aesGcmCipher`, what the `encrypted` of an entity, and a
// value it lists, fail with.
export {
	CipherFailed,
	EncryptedValueUnreadable,
	EncryptionKeyRequired,
	InvalidEncryptedKey,
	InvalidEncryptionKeys,
	ValueNotEncrypted,
} from "./core/encryption/exceptions";
// promote when: with `aesGcmCipher`, what it takes and the cipher it gives.
export type {
	AesGcmCipherOptions,
	Cipher,
	CipherUse,
} from "./core/encryption/types/cipher.interface";
// promote when: it gives `{ kind: "opaque" }` for a handler written by hand,
// as `stageDescriptionOf` and `providerDescriptionOf` do, and a package or a
// reader of `describe()` outside the core needs it.
export { eventPolicyDescriptionOf } from "./core/event-policy/event-policy";
// promote when: the subscriptions and the outgoing webhooks are built on it,
// and the deliveries of two instances against Postgres have run in CI for a
// minor release without a change to its shape.
export { outboxEvents } from "./core/event-policy/outbox";
// promote when: with `outboxEvents`, the options it takes and what its
// publisher gets with each event.
export type {
	OutboxEventsOptions,
	PublishedDelivery,
} from "./core/event-policy/types/event-policy.interface";
// promote when: the standard formulas and one domain kit are built on them
// without a change to their shape (#652).
// promote when: with `formulaOf`, to `@afora/core/adapters`: what codegen reads
// a spec with formulas by, so that it says what the application does.
export { formulaPlanOf, formulasOf } from "./core/formula/entity";
// promote when: with `formulaOf`, what a formula is refused with.
export {
	FormulaConflict,
	FormulaRequirementMissing,
	FormulaSensitiveKey,
	InvalidFormula,
	InvalidFormulaOption,
	OpaqueFormulaKey,
} from "./core/formula/exceptions";
// promote when: with `formulasOf`, what declares a formula and a catalog.
export { formulaCatalogOf, formulaOf } from "./core/formula/formula";
// promote when: with `formulaPlanOf`.
export { withFormulaIndexes } from "./core/formula/indexes";
// promote when: with `formulaPlanOf`.
export { opaqueFormulaKey } from "./core/formula/model";
// promote when: with `formulaOf`, and `@afora/store` writes its formulas with it.
export { formulaOption } from "./core/formula/option";
// promote when: with `formulaPlanOf`.
export {
	type FormulaPlace,
	operationNamesOf,
	type PlacedFormulas,
	type PlacedOperation,
	type PlacedUseCase,
	placeFormulas,
} from "./core/formula/place";
// promote when: with `formulaPlanOf`.
export { checkRepositoryRequirements } from "./core/formula/requirements";
// promote when: with `formulaPlanOf`.
export { formulaOfDescriptor } from "./core/formula/resolve";
// promote when: with `formulaPlanOf`.
export {
	joinedFormulaOptions,
	keepsFormulaOptions,
	TRANSFER_TAKES,
} from "./core/formula/resource";
// promote when: with `formulaOf`, the types it takes and gives, and how
// `describe` gives them.
export type {
	AnyFormula,
	FormulaDescriptor,
	FormulaEntity,
	FormulaEntry,
	FormulaHook,
	FormulaHookCall,
	FormulaHookDescriptor,
	FormulaHookFunction,
	FormulaKeeps,
	FormulaKeyKind,
	FormulaModel,
	FormulaModelKey,
	FormulaOptionSpec,
	FormulaOptionSpecs,
	FormulaOptionValues,
	FormulaOrigin,
	FormulaPart,
	FormulaPartAround,
	FormulaParts,
	FormulaPartValues,
	FormulaPlan,
	FormulaReplaced,
	FormulaReplacement,
	FormulaReplacementDescriptor,
	FormulaReplacing,
	FormulaRequirement,
	FormulaRequirements,
	FormulaSettings,
	FormulasByName,
	FormulaUpgrade,
	FormulaUseCase,
	IFormula,
	IFormulaCatalog,
	IFormulaUse,
} from "./core/formula/types/formula.interface";
// promote when: with `formulaEntriesOf`, once every kind of a package is told
// as data in one shape (#341).
export type {
	FormulaCatalogEntry,
	FormulaFieldData,
	FormulaOptionData,
	FormulaPartsData,
	FormulaRecordPluginData,
	FormulaUseCaseData,
	FormulaUseCasePluginData,
} from "./core/formula/types/package.interface";
// promote when: with `attempts`, once an application has run on a counter
// shared by its instances without a change to the interface.
export {
	type MemoryCounterOptions,
	memoryCounter,
} from "./core/limits/counter";
// promote when: with `memoryCounter`.
export type {
	LimitCount,
	LimitCounter,
} from "./core/limits/types/counter.interface";
// promote when: `sse` of `@afora/ws` and the use cases that answer in parts
// (#675) have written streams with it for one minor release without a change.
export {
	EVENT_STREAM_MEDIA_TYPE,
	type EventStreamFrame,
	eventStreamComment,
	eventStreamFrame,
} from "./core/output/event-stream";
// promote when: with `idempotencyKeysOf`, what a call with a key is refused with;
// `SecondFactorRequired` with `access.secondFactor`.
export {
	IdempotencyKeyInUse,
	IdempotencyKeyReused,
	InvalidIdempotencyKey,
	SecondFactorRequired,
} from "./core/output/exceptions";
// promote when: with `AuditEntry`, the `audit` of an application and how
// `describe` gives it.
// promote when: once an application has served a sitemap and a
// feed from these for one minor release; then they go to `@afora/core`.
export { feed } from "./core/output/feed";
// promote when: an application has read a queue of another system with it for
// one minor release without a change to its options.
export {
	type MessageEndpoint,
	type MessageMapping,
	type MessagesHooks,
	type MessagesOptions,
	type MessageToHandle,
	messages,
} from "./core/output/messages";
// promote when: `mcpTools` and `modelTools` of `@afora/ai` have served the
// same tools for one minor release without a change to their options.
export {
	type OperationTool,
	type OperationToolCall,
	type OperationToolResult,
	type OperationTools,
	type OperationToolsOptions,
	operationToolsOf,
} from "./core/output/operation-tools";
// promote when: with `LiveLink`, for a sink that reads a query again.
export { uncountedCallOf } from "./core/output/output";
// promote when: with `feed`.
export { sitemap } from "./core/output/sitemap";
// promote when: with `sitemap` and `feed`.
export type {
	FeedOptions,
	FeedValue,
	SiteDocument,
	SitemapEntry,
	SitemapOptions,
	SiteRow,
} from "./core/output/types/site.interface";
// promote when: with `sse` of `@afora/ws`, what the `stream` of a stage takes
// and gives.
export type {
	StageStream,
	StreamCaller,
	StreamOperation,
	StreamRequest,
} from "./core/output/types/stream.interface";
// promote when: with `formulaCatalogOf`: only the declarations (`.d.ts`) of a
// package that exports a catalog or a record name them.
export type { AbstractProperty } from "./core/property/abstract-property";
// promote when: with `AbstractProperty`.
export type {
	Callable,
	StoredFields,
} from "./core/property/types/property-options.interface";
// promote when: with `LiveLink`, for a sink that sends what a blueprint describes.
export { sensitivePathOf } from "./core/record/sensitive";
// promote when: with `sensitivePathOf`, for a formula that copies the values of
// an entity and so cannot take one that holds another inside.
export { entityClassesOf } from "./core/repository/references";
// promote when: the use cases of a team are promoted, once a second application
// has run on them (#643).
export {
	InvalidTeamDeclaration,
	TeamInviteNotSent,
	TeamNeedsOwner,
	TeamSeatsTaken,
} from "./core/team/exceptions";
// promote when: with `teamOf`, once a second package limits a team (#658).
export { limitsTeam, type TeamLimits } from "./core/team/limits";
// promote when: with `TeamNeedsOwner`, once the invitations take the same team.
export { teamOf } from "./core/team/team";
// promote when: with `teamOf`, the types it takes and gives.
export type {
	Team,
	TeamDescription,
	TeamRoles,
	TeamSettings,
} from "./core/team/types/team.interface";
// promote when: with `emailLinkSend`, `passwordResetSend` and
// `emailVerifySend`, what their jobs fail with; with `access.verified`; and
// with `oauthStart` and `oauthCallback`, what a provider fails with.
export {
	AccountEmailNotSent,
	EmailLinkNotSent,
	EmailNotVerified,
	IdentityProviderFailed,
} from "./core/use-case/exceptions";
// promote when: with `LiveLink`.
export { liveTopicsOf } from "./core/use-case/live";
// promote when: a package (codegen, mcp) reads the origin of a use case class
// instead of `app.describe()`.
export { useCaseOriginOf } from "./core/use-case/plugin";
// promote when: with the forms of steps that take an expression (`ensure`, `when`),
// once its operators have not changed for one minor release.
export type {
	StepExpression,
	StepExpressionOperator,
	StepOperand,
} from "./core/use-case/steps/types/expression.interface";
// promote when: with the `catch` and `retry` of a step, and its `clear`.
export type {
	StepCatch,
	StepClear,
	StepHandler,
	StepRetry,
} from "./core/use-case/steps/types/steps.interface";
// promote when: a use case plugin outside the core needs the target outside
// `compile`, and its second parameter (`source`, a name for the error) has
// been reviewed.
export { useCaseTargetOf } from "./core/use-case/target";
// promote when: with `memoryCounter`, the `limits` of a use case.
export type {
	UseCaseLimit,
	UseCaseLimitKey,
} from "./core/use-case/types/limits.interface";
// promote when: with `LiveLink`.
export type { LiveDeclaration } from "./core/use-case/types/live.interface";
// promote when: with `useCaseOriginOf`, the type of what it gives.
export type { UseCaseOriginInfo } from "./core/use-case/types/plugin.interface";
// promote when: the use cases of the email link are promoted, with the option
// `attempts`, once an application has run on them with limits (#272, #276);
// `StdSessionDevice` with the use cases of the sessions of a caller, once an
// application has shown its users where they are signed in (#669); and
// `StdOAuthProvider` once the flow has passed against two real providers.
export type {
	EmailLinkMailer,
	StdApiKeyOptions,
	StdAttemptOptions,
	StdOAuthProvider,
	StdSessionDevice,
} from "./std/use-cases/types";

// Moved out of stable before the 27.0 freeze (#59): types unused by the
// examples, the packages and the docs, and covered by a stable export. See
// "Moved before 27.0" in `docs/api-tiers.md`.

// promote when: with `flagOf`, how `describe` gives a flag.
export type { FlagDescription } from "./core/application/types/application.interface";
// promote when: with `localizedPluginOf`, for a formula that reads stored values
// of localized fields, as one that publishes the languages one by one.
export { localizedFieldsOf } from "./core/blueprint/has-localized";
// promote when: with `localizedFieldsOf`.
export { inLanguage, mapLocalized } from "./core/blueprint/in-language";
// promote when: with `localizedPluginOf`, the client of contracts that answer localized fields.
export type { LocalizedClientOf } from "./core/client/types/client.interface";
// promote when: with `Delivery`, what the engine raises and reads.
export { InvalidDeliveryRequest } from "./core/delivery/engine-exceptions";
// promote when: with `Delivery`, what the engine raises and reads.
export { DeliveryRejected } from "./core/delivery/exceptions";
// promote when: with `Delivery`, the types of `app.deliveries`.
export type {
	DeliveryDrainOptions,
	DeliveryEngine,
	DeliveryQueueSettings,
	DeliveryReport,
	DeliveryStartOptions,
	DeliveryStopOptions,
} from "./core/delivery/types/engine.interface";
// promote when: with `queueBackendOf`, what it takes and the types of
// `app.queues`.
export type {
	OutgoingQueueMessage,
	QueueBackend,
	QueueBackendSettings,
	QueueBatchResult,
	QueueCapabilities,
	QueueConsumer,
	QueueDeliverOptions,
	QueueDrainOptions,
	QueueMessage,
	QueueReceiveOptions,
	QueueReport,
	QueueStartOptions,
	QueueTransport,
} from "./core/delivery/types/queue.interface";
// What `entityOf` keeps under `EntitySettings`, with bookkeeping that may
// still change; `app.describe()` is the stable read of `versioned` and `expires`.
// promote when: a stable signature needs to name it.
export type { EntityStorageSettings } from "./core/entity/types/entity.interface";
// promote when: with the `flags` of an application, how a flag is declared and
// its rules are checked have not changed for one minor release.
// promote when: with `flagOf`, what rules that do not pass a flag are refused with.
export {
	InvalidFlagDeclaration,
	InvalidFlagRules,
} from "./core/flags/exceptions";
// promote when: with `InvalidFlagDeclaration`, what `flags` of an application takes.
export { flagOf } from "./core/flags/flag";
// promote when: with `FlagProvider`, once an application has kept its rules
// through one for one minor release.
export { inMemoryFlags, repositoryFlags } from "./core/flags/providers";
// promote when: with `flagOf`, the shape of a rule set.
export { ruleSetOf } from "./core/flags/rules";
// promote when: with `flagOf`.
// promote when: with `inMemoryFlags`.
export type {
	AnyFlag,
	Flag,
	FlagClaimValue,
	FlagCondition,
	FlagInputOf,
	FlagProvider,
	FlagRule,
	FlagRuleSet,
	FlagRulesRepository,
	FlagStore,
	FlagValueOf,
	FlagValues,
} from "./core/flags/types/flags.interface";
// promote when: with `access.flag`, what a call is refused with when its flag
// cannot be read.
export { FlagUnavailable } from "./core/output/exceptions";
// promote when: with `presentationIssuesOf`, the keys it checks against.
export type {
	PresentationIssue,
	PresentedKey,
	PresentedKeys,
	PresentedKind,
} from "./core/presentation/check";
// promote when: with `presentationOf`, what a code generator checks a spec by.
// promote when: with `presentationIssuesOf`, how a code generator joins the
// keys of the variants of a variant.
export {
	joinedPresentedKeys,
	presentationIssuesOf,
} from "./core/presentation/check";
// promote when: with `presentationOf`, once an interface outside this
// repository has read presentations for one minor release without a change.
export { presentationOf } from "./core/presentation/computed";
// promote when: with `presentationIssuesOf`, the keys it checks against.
export { presentedKeysOf } from "./core/presentation/keys";
// promote when: with `presentationOf`, how a declaration without the
// `presentation` option is given one, and read back.
export {
	declaredPresentationOf,
	presented,
} from "./core/presentation/presentation";
// promote when: with `presentationOf`, what a presentation holds.
export type {
	BlueprintPresentation,
	ComputedPresentation,
	EntityPresentation,
	FieldPresentation,
	Presentation,
	PresentationForms,
	PresentationName,
	PresentationText,
	UseCasePresentation,
} from "./core/presentation/types/presentation.interface";
// promote when: `aggregate` went one minor release without a change.
export type {
	AggregateGroup,
	AggregateOptions,
	AggregatePeriod,
	AggregateRow,
	AggregateValue,
} from "./core/repository/types/aggregate.interface";
// promote when: the writes over many rows went one minor release without a change.
export type {
	RepositoryDeleteMany,
	RepositoryIncrementMany,
	RepositoryIncrementManyOptions,
	RepositoryManyOptions,
	RepositoryManyResult,
	RepositoryPatchMany,
	RepositoryPatchManyOptions,
} from "./core/repository/types/many.interface";
// The interface holding each generated repository method: name the repository
// with `RepositoryOf<typeof Entity, [...]>` instead. The values these methods
// take and give (`RepositoryPage`, `RepositoryCursorQuery`...) stay stable.
// promote when: a stable signature or the docs name one of them.
// promote when: with `localizedPluginOf`, the keys a query reads in one language.
export type {
	LocalizedPathOf,
	RepositoryExists,
	RepositoryExplain,
	RepositoryFindCursor,
	RepositoryFindMany,
	RepositoryFindPage,
	RepositoryForEachPage,
} from "./core/repository/types/query.interface";
// promote when: a stable signature or the docs name one of them.
export type {
	RepositoryAggregate,
	RepositoryCount,
	RepositoryCreate,
	RepositoryDelete,
	RepositoryIncrement,
	RepositoryPatch,
	RepositoryRestore,
	RepositoryUpdate,
} from "./core/repository/types/repository.interface";
// promote when: `search` went one minor release without a change.
export type {
	RepositoryExcerpt,
	RepositorySearch,
	RepositorySearchPage,
	RepositorySearchQuery,
	SearchLanguage,
} from "./core/repository/types/search.interface";
// promote when: its text and its limits went one minor release without a change.
export {
	type RecentRequest,
	type RecentSpan,
	type RecentTracer,
	type RecentTracerOptions,
	recentTracer,
} from "./core/tracing/recent";
// promote when: with `formulaChangesOf`, which tools compare the access of parts by.
export {
	type AccessChange,
	accessChangesOf,
} from "./core/use-case/access-change";
// promote when: with `declareAs`, the shape of what it takes.
export type { UseCaseDeclared } from "./core/use-case/declared";
// promote when: a second package declares its use cases with it, and what
// `describe` gives has not changed for one minor release.
export { declareAs } from "./core/use-case/declared";
// promote when: a project has declared the methods of a service written by
// hand, and `check` has used them for one minor release.
export {
	type DeclaredServiceMethods,
	serviceWithMethodsOf,
} from "./core/use-case/service";
// promote when: an application has kept its log for one minor release without a
// change to the stored shape.
export {
	type AuditEntriesOptions,
	AuditEntry,
	AuditIndexes,
	auditEntriesOf,
	TenantAuditIndexes,
} from "./std/audit";
// promote when: the outbox, jobs and schedules run on it, and a test with two
// instances on a Postgres server has run in CI for one minor release without
// a change to the stored shape.
export {
	Delivery,
	DeliveryIndexes,
	deliveriesOf,
	TracedDelivery,
	tracedDeliveriesOf,
} from "./std/delivery";
// promote when: the localized fields of #677 (reading, update, queries,
// contracts and `afora.json`) have gone one minor release without a change of
// shape.
export { InvalidLanguages } from "./std/exceptions";
// promote when: with `formulaEntriesOf`.
export {
	type FormulaVersionChange,
	formulaChangesOf,
} from "./std/formulas/changes";
// promote when: `@afora/store` ships its formulas with it, and #341 settles the
// shape of the catalog of a package.
export {
	formulaEntriesOf,
	stdFormulaEntriesOf,
} from "./std/formulas/entries";
// promote when: with `formulaOf`, the formulas `entityOf` picks from.
export {
	type StdFormulaContext,
	StdFormulas,
	type StdFormulasByName,
} from "./std/formulas/index";
// promote when: two instances on a Postgres server have run it in CI for one
// minor release without a change to the stored shape.
export { IdempotencyKey, idempotencyKeysOf } from "./std/idempotency";
// promote when: the localized fields of #677 (reading, update, queries,
// contracts and `afora.json`) have gone one minor release without a change of
// shape.
export { localizedPluginOf } from "./std/localized";
// promote when: with `localizedPluginOf`, what it takes and gives.
export type {
	LocalizedFactories,
	LocalizedFactory,
	LocalizedPlugin,
	LocalizedPluginOptions,
	LocalizedProperties,
} from "./std/types/localized.interface";
// promote when: with `export` and `import`, what their `storage` and their
// report are.
export type { TransferIssue, TransferStorage } from "./std/use-cases/transfer";
// promote when: `search`, `export`, `import` and `report` went one minor release
// without a change.
export type {
	StdExportOptions,
	StdImportOptions,
	StdReportOptions,
	StdSearchOptions,
} from "./std/use-cases/types";
// promote when: an application has sent webhooks through the outbox for one
// minor release without a change of shape.
export {
	WebhookEndpoint,
	webhookEndpointOf,
	webhookEndpointsOf,
} from "./std/webhooks/endpoint";
// promote when: with `webhookPublisher`, what it raises.
export {
	InvalidWebhookEndpoint,
	InvalidWebhookPublisher,
	WebhookDeliveryFailed,
} from "./std/webhooks/exceptions";
// promote when: with `outboxEvents`, once an application has sent webhooks
// through it for one minor release without a change of shape.
export { webhookPublisher } from "./std/webhooks/publisher";
// promote when: with `webhookPublisher`, what it and its endpoints take.
export type {
	WebhookEndpointSettings,
	WebhookEndpoints,
	WebhookEndpointsOptions,
	WebhookFetch,
	WebhookPublisherOptions,
	WebhookTarget,
} from "./std/webhooks/types/webhooks.interface";
// promote when: with `AuditEntry`, to `@afora/core/testing`.
export {
	type AuditContractOptions,
	auditContract,
	auditContractEntities,
} from "./testing/audit-contract";
// promote when: with `Delivery`, to `@afora/core/testing`, once a provider
// outside this repository runs it.
export {
	type DeliveryContractOptions,
	deliveryContract,
} from "./testing/delivery-contract";
// promote when: with `idempotencyKeysOf`, to `@afora/core/testing`.
export {
	type IdempotencyContractOptions,
	IdempotencyContractOrder,
	idempotencyContract,
} from "./testing/idempotency-contract";
// promote when: with `LimitCounter`, to `@afora/core/testing`.
export {
	type LimitCounterContractOptions,
	limitCounterContract,
} from "./testing/limit-counter-contract";
// promote when: with `queueBackendOf`, to `@afora/core/testing`.
export {
	type QueueContractOptions,
	queueContract,
} from "./testing/queue-contract";
