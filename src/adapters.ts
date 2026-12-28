/**
 * `@afora/core/adapters`: the plumbing for authors of sinks, providers and
 * code generators (`@afora/hono`, `@afora/drizzle`, `@afora/codegen`...).
 * Part of the compatibility policy in `VERSIONING.md`, like the main entry.
 * Application code needs only `@afora/core`. See `docs/api-tiers.md`.
 */

export {
	diffSchemas,
	schemaLockOf,
	schemaLockProblemsOf,
} from "./core/application/schema";
export type {
	ApplicationDescription,
	CommandDescription,
	EventPayloadDescription,
	ExceptionDescription,
	FieldDescription,
	FieldsDescription,
	LogDescription,
	OutputDescription,
	PropertyDescription,
	PropertyLineageDescription,
	PropertyReference,
	ProviderReference,
	RecordDescription,
	ServiceDescription,
	UseCaseDependencyDescription,
	UseCaseDescription,
	ViewDescription,
} from "./core/application/types/application.interface";
export { InvalidJwtOptions, jwtOf } from "./core/auth/jwt";
export type {
	DescribedJwtOptions,
	Jwt,
	JwtAlgorithm,
	JwtOptions,
	JwtSubject,
	JwtTokenOptions,
} from "./core/auth/types/jwt.interface";
export {
	ENTITY_IDENTITY_KEYS,
	RESERVED_ENTITY_KEYS,
} from "./core/entity/abstract-entity";
export { eventPolicyCatalogOf } from "./core/event-policy/event-policy";
export type { EventPolicyDescription } from "./core/event-policy/types/event-policy.interface";
export { responseSchemaOf } from "./core/openapi/openapi";
export { coerceTextValues } from "./core/output/coerce";
export { contractsDocumentOf } from "./core/output/contracts";
export {
	compileRoutes,
	HTTP_OPTION_KEYS,
	httpOptionsIssue,
} from "./core/output/http";
export {
	type OperationRoute,
	operationRoutes,
	ROUTE_OPTION_KEYS,
	requestIdHeaderOf,
	routeOptionsIssue,
} from "./core/output/openapi-sink";
export {
	outputValueOf,
	PROBLEM_MEDIA_TYPE,
	problemOf,
} from "./core/output/problem";
export {
	sinkOf,
	stageCatalogOf,
	stageDescriptionOf,
	stageKindOf,
} from "./core/output/stage";
export { statusOf } from "./core/output/status";
export type {
	Authenticator,
	AuthRequest,
	CompiledRoute,
	CompileRoutesSettings,
	FormParts,
	HttpOptions,
	HttpRequest,
	HttpResult,
	RouteTable,
} from "./core/output/types/http.interface";
export type {
	OperationDescriptor,
	Problem,
	ProblemOptions,
	SinkFactory,
	SinkSettings,
	SinkStage,
	StageDescription,
} from "./core/output/types/output.interface";
export {
	signatureHeadersOf,
	verifyWebhook,
	WEBHOOK_SCHEMES,
	type WebhookFailure,
	type WebhookOptions,
	type WebhookRequest,
	type WebhookScheme,
	webhookOptionsIssue,
} from "./core/output/webhook";
export {
	type PropertyLineage,
	propertyLineageOf,
} from "./core/property/lineage";
export { RESERVED_RECORD_KEYS } from "./core/record/abstract-record";
// For providers that add up their rows (`capabilities.aggregates`): in memory
// by `aggregateRows`, or as `periodOf` and `offsetTextOf` write a period.
export { aggregateRows } from "./core/repository/aggregate";
// For providers that serve the operators of `where` (`capabilities.operators`).
export {
	type Condition,
	type OrderKind,
	orderKindOf,
	type ParsedWhere,
	parseWhere,
	type QueryOperator,
	type RangeBound,
	type RangeCondition,
	type TextCondition,
	type WhereReading,
} from "./core/repository/conditions";
export { exactSumOf } from "./core/repository/decimal";
export { foldText, prefixRangeOf } from "./core/repository/fold";
// For providers that query one language of a localized field
// (`capabilities.localized`), as `"title.pt"`.
export {
	type LocalizedPath,
	localizedPathOf,
} from "./core/repository/localized-path";
// What a provider with `capabilities.many` checks each row it added to with.
export { keyOutsideOf } from "./core/repository/many";
export { offsetTextOf, periodOf } from "./core/repository/period";
export { providerDescriptionOf } from "./core/repository/provider";
// The value a row holds for a key, or for one language of it.
export { valueAt } from "./core/repository/value-at";
// For providers that filter, order and page rows themselves (document stores):
// the same rules as `inMemoryProvider`.
export {
	matchesQuery,
	prepareQuery,
	rowMatcherOf,
	sameValue,
	selectRows,
} from "./core/repository/query";
// For providers that search words (`capabilities.search`), which keep and look
// for those `searchWordsOf` gives.
export { SEARCH_LANGUAGES, searchWordsOf } from "./core/repository/search";
export {
	type SequenceCounter,
	sequenceCounterOf,
	sequenceNumberOf,
} from "./core/repository/sequence";
export { SCHEMA_VERSION_KEY } from "./core/repository/state";
export type {
	ProviderAggregate,
	ProviderAggregation,
	ProviderGroup,
	ProviderMeasure,
	ZoneOffset,
} from "./core/repository/types/aggregate.interface";
export type {
	ProviderManyResult,
	ProviderManyWrite,
	ProviderNumberBounds,
} from "./core/repository/types/many.interface";
export type {
	ProviderCapabilities,
	ProviderDescription,
	ProviderQuery,
} from "./core/repository/types/query.interface";
export type {
	IRepositoryProvider,
	ProviderIncrementOptions,
	ProviderKeyset,
	ProviderMigrationResult,
	ProviderPatchOptions,
	ProviderRemoveOptions,
	ProviderUpdateOptions,
	RepositoryContext,
	RepositoryData,
	RepositorySchema,
} from "./core/repository/types/repository.interface";
export type {
	MigrationJournal,
	MigrationJournalEntry,
	SchemaChange,
	SchemaChangeClass,
	SchemaChangeKind,
	SchemaLock,
	SchemaLockEntity,
	SchemaLockField,
	SchemaPlan,
} from "./core/repository/types/schema.interface";
export type { ProviderSearch } from "./core/repository/types/search.interface";
export { Demo } from "./core/symbols/demo";
export { Kind } from "./core/symbols/kind";
export {
	type ServiceFactorySettings,
	type ServiceOptions,
	serviceFactoryOf,
} from "./core/use-case/service";
export { chosenStatusOf } from "./core/use-case/status";
