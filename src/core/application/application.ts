import type { TSchema } from "typebox";
import { fieldOf } from "../blueprint/callable";
import { clearedFieldOf } from "../blueprint/cleared";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { localizedInfoOf } from "../blueprint/localized-info";
import { isRecordClass, recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	BlueprintVariants,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { settledAftermaths } from "../command/aftermath";
import {
	commandOf,
	commandTransactionProvider,
	isCommand,
	verifyCommand,
} from "../command/command";
import type { AnyCommand } from "../command/types/command.interface";
import { isCurrentDeliveryDeclaration } from "../delivery/current";
import { ApplicationJobsKey, isJobReference } from "../delivery/job";
import { storedEventsOf } from "../delivery/replay";
import type { DeliveryRepository } from "../delivery/types/engine.interface";
import {
	EntityIdStrategy,
	EntitySettings,
	identityKeysOf,
	isVersionedEntityClass,
} from "../entity/abstract-entity";
import { declaresOwnMembers, isEntityClass } from "../entity/entity";
import {
	type EventDefinition,
	emittedEventsOf,
	eventHasHandler,
	lifecycleEventsOf,
	payloadOfEvent,
} from "../entity/event";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import type { IdStrategy } from "../entity/types/id.interface";
import {
	type AnyEnvironment,
	InvalidEnvironment,
	isEnvironment,
} from "../environment/environment";
import {
	eventPolicyDescriptionOf,
	eventPolicyPublishersOf,
} from "../event-policy/event-policy";
import {
	ApplicationPublishersKey,
	bindPublishers,
	isEventPublisher,
	type Publishers,
	publishersOver,
} from "../event-policy/publishers";
import type { IEventPublisher } from "../event-policy/types/event-policy.interface";
import {
	declaredMessageOf,
	Exception,
	isDeclaredException,
} from "../exception/exception";
import { isExportedException } from "../exception/exported";
import {
	type ApplicationFlags,
	ApplicationFlagsKey,
	engineOf,
	type FlagRepositoryBinding,
	FlagRepositoryKey,
} from "../flags/key";
import type { AnyFlag, FlagProvider } from "../flags/types/flags.interface";
import {
	checkFormulaDeclarations,
	formulaOfDeclaration,
	formulaViewsOf,
	setFormulaDeclarations,
	withFormulaDeclarations,
} from "../formula/application";
import { formulaOfEvent, formulaPlanOf, formulasOf } from "../formula/entity";
import { FormulaConflict } from "../formula/exceptions";
import { indexOriginsOf } from "../formula/indexes";
import { joinedReplaced, replacedBy } from "../formula/replaced";
import {
	formulaAddingTo,
	resourceBatchesOf,
	servedAs,
} from "../formula/resource";
import type {
	FormulaDescriptor,
	FormulaOrigin,
	FormulaReplaced,
} from "../formula/types/formula.interface";
import { memoryCounter } from "../limits/counter";
import {
	ApplicationLoggerKey,
	applicationLogger,
	checkLogSettings,
	isLoggerDeclaration,
	type LogSettings,
	logProviderNameOf,
	silentLogger,
} from "../logger/logger";
import { plainOf } from "../openapi/walker";
import {
	isOutput,
	outputOf,
	readsRepositories,
	servedOutputOf,
} from "../output/output";
import { stageDescriptionOf } from "../output/stage";
import type { AnyOutput } from "../output/types/output.interface";
import { presentationEntryOf } from "../presentation/presentation";
import type {
	BlueprintPresentation,
	EntityPresentation,
	UseCasePresentation,
} from "../presentation/types/presentation.interface";
import { isProperty } from "../property/is-property";
import { type PropertyLineage, propertyLineageOf } from "../property/lineage";
import { derivedKeysOf } from "../record/derived-keys";
import { declaredRecordNameOf, recordNameOf } from "../record/name";
import { pluginsOf } from "../record/plugin";
import { checkCiphers } from "../repository/encrypted";
import {
	RepositoryDeleteRestricted,
	RepositoryLimitExceeded,
} from "../repository/exceptions";
import { assertLocalizedIndexes } from "../repository/localized-path";
import { providerDescriptionOf } from "../repository/provider";
import {
	assertGeneratedIds,
	assertSequences,
	isRepository,
} from "../repository/repository";
import { assertSharedCounters } from "../repository/sequence";
import {
	assertScopes,
	bindRepository,
	findState,
	inspectRepository,
	markRegisteredRepository,
	providerOfRepository,
	type RepositoryChild,
	type RepositoryInspection,
	repositoryDeclarationOf,
	type StrictWrites,
	StrictWritesKey,
	setRepositoryChildren,
	strictWritesOf,
} from "../repository/state";
import { scopeLostBy } from "../repository/tenant";
import type { ProviderDescription } from "../repository/types/query.interface";
import type { IRepositoryProvider } from "../repository/types/repository.interface";
import type { SchemaMigrationOptions } from "../repository/types/schema.interface";
import {
	ApplicationRuntimeKey,
	applicationRuntimeOf,
	CountingApplicationKey,
	DefaultCounterKey,
	type RuntimeServices,
	runtimeServicesProblem,
} from "../runtime-scope";
import { rawTypeOf } from "../schema/schema";
import type { ISchema } from "../schema/types/schema.interface";
import { Kind } from "../symbols/kind";
import { teamsDescriptionOf, teamsIn } from "../team/describe";
import { bindKeysOfTeam } from "../team/keys";
import { isTeam, teamOfMembers } from "../team/registry";
import {
	ApplicationTracerKey,
	checkTracer,
	type ITracer,
} from "../tracing/tracing";
import { declaredOf } from "../use-case/declared";
import { useCaseLimitsOf } from "../use-case/limits";
import { useCaseLiveOf } from "../use-case/live";
import {
	compiledRunOf,
	isVersionedUseCase,
	keepsWrites,
	keepWrites,
	useCaseOriginOf,
} from "../use-case/plugin";
import {
	asksReadiness,
	probeOf,
	setReadinessProbe,
} from "../use-case/readiness";
import { responsePropertiesOf } from "../use-case/response";
import {
	type ApplicationReplacements,
	ApplicationReplacementsKey,
} from "../use-case/scope";
import {
	ApplicationServicesKey,
	catalogServiceOf,
	declaredMethodsOf,
	isService,
	type ServiceFactories,
	type ServiceFactory,
} from "../use-case/service";
import { describeSteps } from "../use-case/steps/describe";
import { boundIncludeRefusal, includesOf } from "../use-case/steps/includes";
import { locksOf } from "../use-case/steps/locks";
import { manyKindOf } from "../use-case/steps/many";
import { everyStep, exceptionsOf } from "../use-case/steps/nested";
import { interpretedStepsOf } from "../use-case/steps/run";
import { viewsIn } from "../use-case/steps/views";
import {
	type AnyUseCaseClass,
	isUseCaseClass,
	markBoundUseCase,
} from "../use-case/use-case";
import { viewDefinitionOf } from "../view/definition";
import {
	type ApplicationAudit,
	auditCommand,
	auditDescriptionOf,
	auditOfApplication,
	bindAudit,
	checkAuditReplaced,
	setAudit,
} from "./audit";
import { applicationDeliveriesOf, withoutDeliveries } from "./deliveries";
import {
	ApplicationAlreadyStarted,
	ApplicationConflict,
	DuplicateApplicationDeclaration,
	InvalidApplicationDeclaration,
	InvalidApplicationEnvironment,
	SchemaLockMismatch,
	UnregisteredApplicationReference,
	UnregisteredRepositoryDependency,
	UnregisteredUseCaseDependency,
} from "./exceptions";
import { assertServedFilters } from "./filters";
import {
	type ApplicationIdempotency,
	bindIdempotentOperations,
	checkIdempotencyReplaced,
	idempotencyDescriptionOf,
	idempotencyOf,
	setIdempotency,
} from "./idempotency";
import {
	type ApplicationJobs,
	checkTeamJobs,
	jobRunnerOf,
	jobsDescriptionOf,
	jobsOf,
	setJobs,
} from "./jobs";
import { defaultLiveOf, servesLive } from "./live";
import { isLock, migrateApplication } from "./migrate";
import {
	type ApplicationDelivery,
	bindOutbox,
	checkDeliveryReplaced,
	deliveryDescriptionOf,
	deliveryOf,
	setDelivery,
} from "./outbox";
import {
	isProviderSlot,
	isProviderStorage,
	type ProviderSlot,
	slotEntry,
	slotsOf,
} from "./providers";
import {
	applicationQueuesOf,
	checkEventQueues,
	messageQueuesOf,
} from "./queues";
import { setStartedApplication, startedApplication } from "./registry";
import {
	type ApplicationSchedules,
	schedulerOf,
	schedulesDescriptionOf,
	schedulesOf,
	setSchedules,
} from "./schedules";
import { schemaLockOf, schemaLockProblemsOf } from "./schema";
import {
	checkCapabilities,
	checkIncludes,
	checkLocks,
	checkTransactions,
	closeAll,
	deferredEnvironments,
	deferredProvider,
	isDeferredProvider,
	isLogFactory,
	isProviderFactory,
	type LogFactory,
	pingProvider,
	releaseProvider,
	startDeferred,
} from "./start";
import {
	type ApplicationSubscriptions,
	applicationSubscriptionsOf,
	setSubscriptions,
	subscribeCommand,
	subscriptionTargets,
	warnUndeclaredEvents,
	withSubscriptionQueues,
} from "./subscriptions";
import type {
	AnyApplication,
	ApplicationCollectionKey,
	ApplicationCollections,
	ApplicationContext,
	ApplicationDescription,
	ApplicationSettings,
	CommandDescription,
	EventPayloadDescription,
	FieldDescription,
	FieldsDescription,
	IApplication,
	InheritedCommands,
	InheritedJobs,
	InheritedSchedules,
	MergedCollections,
	MergedServices,
	PropertyDescription,
	PropertyLineageDescription,
	PropertyReference,
	ProviderReference,
	RecordDescription,
	UseCaseDescription,
	ViewDescription,
} from "./types/application.interface";
import type { JobCollection, JobHandles } from "./types/jobs.interface";
import type {
	ScheduleCollection,
	ScheduleHandles,
} from "./types/schedules.interface";
import { blueprintKeyOf, unregisteredInView, viewDescriptionOf } from "./views";

const KEYS = [
	"properties",
	"blueprints",
	"records",
	"entities",
	"environments",
	"repositories",
	"useCases",
	"commands",
	"outputs",
	"exceptions",
] as const satisfies readonly ApplicationCollectionKey[];

/** How long the result of a readiness check is kept. */
const READINESS_KEPT_MS = 1000;

/** One registered declaration. */
interface Entry {
	readonly collection: ApplicationCollectionKey;
	readonly name: string;
	readonly value: unknown;
	/** What tells two declarations apart: the object itself, but for blueprints and repositories. */
	readonly key: object;
	/** The application that registered it. */
	readonly from: string;
}

type Registry = Record<ApplicationCollectionKey, Map<string, Entry>>;

/** The resolved declarations of each application, and its bound repositories. */
const internals = new WeakMap<object, Registry>();
/** The `log` each application was declared with (or inherited), for `extends`. */
const logSettings = new WeakMap<object, LogSettings | LogFactory>();
/** The `trace` each application was declared with (or inherited), for `extends`. */
const traceSettings = new WeakMap<object, ITracer>();
/** The flags each application has (inherited ones included), for `extends`. */
const flagSettings = new WeakMap<object, ApplicationFlags>();
/** The `runtime` services each application has (its own over inherited ones), for `extends`. */
const runtimeSettings = new WeakMap<object, RuntimeServices>();

/** The runtime services of `application` (its own over inherited ones); `undefined` without any. @internal */
export function applicationRuntimeServicesOf(
	application: object,
): RuntimeServices | undefined {
	return runtimeSettings.get(application);
}

/** One registration an application made by `app.with` replaces: its key and what replaces it. */
interface Replacement<Value> {
	readonly name: string;
	readonly value: Value;
}

/**
 * What an application made by `app.with` replaces, checked already: the
 * repositories by declaration (their `Entry.key`), the use cases by their
 * declared class, the environments by environment, and the keys of the
 * services and publishers (given as its own `services` and `publishers`).
 */
interface Replaced {
	readonly repositories: ReadonlyMap<object, Replacement<object>>;
	readonly useCases: ReadonlyMap<
		object,
		Replacement<(input: unknown) => unknown>
	>;
	readonly environments: ReadonlyMap<
		object,
		Replacement<Readonly<Record<string, unknown>>>
	>;
	readonly services: ReadonlySet<string>;
	readonly publishers: ReadonlySet<string>;
}

/** The setting by which `app.with` gives `applicationOf` what it replaces. Internal. */
const ReplacedKey: unique symbol = Symbol("afora.application.replaced");

/** What `testApplicationOf` gives `applicationOf`. @internal */
export interface TestApplicationSettings {
	/** What every repository reads and writes through, whatever it declared. */
	readonly provider: IRepositoryProvider;
	/** Whether writes through a repository no application bound throw while it runs. */
	readonly strict: boolean;
}
/** The key of `TestApplicationSettings` in the settings of `applicationOf`. @internal */
export const TestApplicationKey: unique symbol = Symbol(
	"afora.application.test",
);
/** The test settings of each application made by `testApplicationOf`, for `extends`. */
const testSettings = new WeakMap<object, TestApplicationSettings>();
/** `Symbol.asyncDispose`, or its registered stand-in where the runtime has none. */
const asyncDispose: symbol =
	(Symbol as { readonly asyncDispose?: symbol }).asyncDispose ??
	Symbol.for("Symbol.asyncDispose");

/** What each application replaces (inherited replacements included), for `extends`. */
const replacedSettings = new WeakMap<object, Replaced>();

/** The replacements of the applications `extended`, in order, then `own`; `undefined` without any. */
function replacedOf(
	extended: readonly object[],
	own: Replaced | undefined,
): Replaced | undefined {
	const all = [
		...extended.map((application) => replacedSettings.get(application)),
		own,
	].filter((replaced): replaced is Replaced => replaced !== undefined);
	if (all.length === 0) return undefined;
	if (all.length === 1) return all[0];
	const maps = <Value>(
		pick: (replaced: Replaced) => ReadonlyMap<object, Value>,
	) => new Map(all.flatMap((replaced) => [...pick(replaced)]));
	const sets = (pick: (replaced: Replaced) => ReadonlySet<string>) =>
		new Set(all.flatMap((replaced) => [...pick(replaced)]));
	return {
		repositories: maps((replaced) => replaced.repositories),
		useCases: maps((replaced) => replaced.useCases),
		environments: maps((replaced) => replaced.environments),
		services: sets((replaced) => replaced.services),
		publishers: sets((replaced) => replaced.publishers),
	};
}

/**
 * `repository` with the methods of `fake` in their place, each called with
 * `fake` as `this`; the others are those of `repository`, which stays
 * what the application inspects, migrates and checks.
 */
function replacedRepositoryOf(repository: object, fake: object): object {
	const view = Object.create(repository) as object;
	for (const [method, implementation] of Object.entries(fake)) {
		Object.defineProperty(view, method, {
			value: (...args: unknown[]) =>
				(implementation as (...args: unknown[]) => unknown).apply(fake, args),
			enumerable: true,
		});
	}
	return Object.freeze(view);
}

/** The words of `items`: "a", "a and b", "a, b and c". */
function wordsOf(items: readonly string[]): string {
	return items.length < 2
		? items.join("")
		: `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * Throws `InvalidApplicationDeclaration` when `options.complete` of
 * `app.with` (`true`, or the keys of some repositories) names a repository
 * whose fake in `fakes` lacks an action it declares. `repositoryOf` gives
 * the repository of a key, or throws when the application has none.
 */
function checkComplete(
	name: string,
	options: unknown,
	fakes: unknown,
	repositoryOf: (key: string) => object,
): void {
	if (options === undefined) return;
	if (!isObjectOf(options)) {
		invalid(name, "Expected the options of app.with to be an object.");
	}
	const { complete } = options;
	if (complete === undefined || complete === false) return;
	const given = (fakes ?? {}) as Readonly<Record<string, object>>;
	let keys: readonly string[];
	if (complete === true) keys = Object.keys(given);
	else if (
		Array.isArray(complete) &&
		complete.every((key) => typeof key === "string")
	) {
		keys = complete;
	} else {
		invalid(
			name,
			"complete of app.with must be true or the keys of the repositories whose fake gives every action.",
		);
	}
	const asked =
		complete === true
			? "complete: true asks for every action the repository declares"
			: "complete asks for every action of the repositories it names";
	for (const key of keys) {
		const repository = repositoryOf(key);
		const fake = Object.hasOwn(given, key) ? given[key] : {};
		const missing = (inspectRepository(repository)?.actions ?? []).filter(
			(action) => !Object.hasOwn(fake as object, action),
		);
		if (missing.length > 0) {
			invalid(
				name,
				`repositories.${key} of app.with lacks ${wordsOf(missing)} (${asked}).`,
			);
		}
	}
}

/** Whether `method` names a method of `repository` (an action or one it declares). */
function isRepositoryMethod(repository: object, method: string): boolean {
	return (
		method !== "constructor" &&
		!(method in Object.prototype) &&
		typeof Reflect.get(repository, method) === "function"
	);
}

/** Whether `value` is a plain object (not `null`, not a list). */
function isObjectOf(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What `settings` holds for the last of `extended` that has something there. */
function inherited<Value>(
	extended: readonly object[],
	settings: WeakMap<object, Value>,
): Value | undefined {
	for (let index = extended.length - 1; index >= 0; index--) {
		const value = settings.get(extended[index] as object);
		if (value !== undefined) return value;
	}
	return undefined;
}

/** A provider of `providersOf` an application registers, by key. */
interface NamedProvider {
	readonly slot: ProviderSlot;
	/** The application that registered its storage. */
	readonly from: string;
	/** What the repositories of the application read and write through. */
	readonly instance: IRepositoryProvider;
}
/** The providers of `providersOf` of each application, for `extends`. */
const namedProviders = new WeakMap<
	object,
	ReadonlyMap<string, NamedProvider>
>();
/** The slot each application's default provider was declared with, if any. */
const defaultSlots = new WeakMap<object, ProviderSlot>();

/** How `describe` names a provider of `providersOf`. */
function referenceOf(slot: ProviderSlot): ProviderReference {
	return { kind: "ref", key: slotEntry(slot).key };
}

const KIND_OF: Readonly<Record<ApplicationCollectionKey, string>> = {
	properties: "property",
	blueprints: "blueprint",
	records: "record",
	entities: "entity",
	environments: "environment",
	repositories: "repository",
	useCases: "use case",
	commands: "command",
	outputs: "output",
	exceptions: "exception",
};

/** Whether `value` is an application made by `applicationOf`. */
export function isApplication(value: unknown): value is AnyApplication {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "application"
	);
}

function invalid(source: string, reason: string): never {
	throw new InvalidApplicationDeclaration({ source, details: { reason } });
}

/** The application that declared each publisher of an application, by key. */
const publisherOrigins = new WeakMap<
	object,
	Readonly<Record<string, string>>
>();

/**
 * The publishers of an application: those of the applications it extends,
 * then its own, a later one winning a key; with the application that
 * declared each.
 */
function publishersOf(
	name: string,
	declared: unknown,
	extended: readonly AnyApplication[],
): {
	readonly publishers: Publishers;
	readonly origins: Record<string, string>;
} {
	const merged: Record<string, IEventPublisher> = {};
	const origins: Record<string, string> = {};
	for (const other of extended) {
		Object.assign(
			merged,
			(other as { readonly [ApplicationPublishersKey]?: Publishers })[
				ApplicationPublishersKey
			],
		);
		Object.assign(origins, publisherOrigins.get(other));
	}
	if (declared !== undefined) {
		if (
			typeof declared !== "object" ||
			declared === null ||
			Array.isArray(declared)
		) {
			invalid(
				name,
				"Expected `publishers` to be an object of publishers by key.",
			);
		}
		for (const [key, publisher] of Object.entries(declared)) {
			if (!/^[A-Za-z_$][\w$]*$/.test(key)) {
				invalid(
					name,
					`Expected the publisher key "${key}" to be an identifier.`,
				);
			}
			if (!isEventPublisher(publisher)) {
				invalid(
					name,
					`Expected the publisher "${key}" to be an object with a publish(topic, event) method.`,
				);
			}
			merged[key] = publisher;
			origins[key] = name;
		}
	}
	return { publishers: Object.freeze(merged), origins };
}

/** The service factories each application binds (inherited ones included), for `extends`. */
const serviceSettings = new WeakMap<object, ServiceFactories>();
/** The application that declared each service of an application, by name. */
const serviceOrigins = new WeakMap<object, Readonly<Record<string, string>>>();

/**
 * The services of an application: those of the applications it extends,
 * then its own, a later one winning a name; with the application that
 * declared each.
 */
function servicesOf(
	name: string,
	declared: unknown,
	extended: readonly AnyApplication[],
): {
	readonly services: ServiceFactories;
	readonly origins: Record<string, string>;
} {
	const merged: Record<string, ServiceFactory> = {};
	const origins: Record<string, string> = {};
	for (const other of extended) {
		Object.assign(merged, serviceSettings.get(other));
		Object.assign(origins, serviceOrigins.get(other));
	}
	if (declared !== undefined) {
		if (
			typeof declared !== "object" ||
			declared === null ||
			Array.isArray(declared)
		) {
			invalid(
				name,
				"Expected `services` to be an object of service factories by name.",
			);
		}
		for (const [key, factory] of Object.entries(declared)) {
			if (!/^[A-Za-z_$][\w$]*$/.test(key)) {
				invalid(
					name,
					`Expected the service name "${key}" to be an identifier.`,
				);
			}
			if (typeof factory !== "function") {
				invalid(
					name,
					`Expected the service "${key}" to be a function that makes its value.`,
				);
			}
			merged[key] = factory as ServiceFactory;
			origins[key] = name;
		}
	}
	return { services: Object.freeze(merged), origins };
}

/**
 * The flags of an application and where their rules are read: those of the
 * applications it extends, then its own; `undefined` without any. Every flag
 * a use case declares must be one of them.
 */
function flagsOf(
	name: string,
	settings: { readonly flags?: unknown; readonly flagProvider?: unknown },
	extended: readonly AnyApplication[],
	useCases: readonly Entry[],
): ApplicationFlags | undefined {
	const before = extended.map((other) => flagSettings.get(other));
	const flags: Record<string, AnyFlag> = Object.assign(
		{},
		...before.map((one) => one?.flags),
	);
	const from: Record<string, string> = Object.assign(
		{},
		...before.map((one) => one?.from),
	);
	const own = settings.flags ?? {};
	if (typeof own !== "object" || Array.isArray(own)) {
		invalid(name, "Expected `flags` to be an object of flags by name.");
	}
	for (const [key, flag] of Object.entries(own as Record<string, unknown>)) {
		if (engineOf(flag) === undefined || (flag as AnyFlag).name !== key) {
			invalid(
				name,
				`Expected flags.${key} to be a flag made by flagOf named "${key}".`,
			);
		}
		flags[key] = flag as AnyFlag;
		from[key] = name;
	}
	const provider =
		(settings.flagProvider as FlagProvider | undefined) ??
		before.findLast((one) => one?.provider)?.provider;
	if (provider !== undefined && typeof provider.rulesOf !== "function") {
		invalid(name, "Expected `flagProvider` to be a flag provider.");
	}
	for (const entry of useCases) {
		for (const flag of (entry.value as AnyUseCaseClass).flags ?? []) {
			if (flags[flag.name] !== flag) {
				throw new UnregisteredApplicationReference({
					source: name,
					details: {
						holder: `use case "${entry.name}"`,
						reference: `flag "${flag.name}"`,
					},
				});
			}
		}
	}
	for (const entry of useCases) {
		const asked = (entry.value as AnyUseCaseClass).access?.flag;
		if (
			asked !== undefined &&
			(!Object.hasOwn(flags, asked) ||
				typeof flags[asked]?.default !== "boolean")
		) {
			invalid(
				name,
				`Expected access.flag of the use case "${entry.name}" to name a boolean flag of \`flags\`.`,
			);
		}
	}
	return Object.keys(flags).length === 0 && provider === undefined
		? undefined
		: Object.freeze({ flags: Object.freeze(flags), provider, from });
}

/**
 * `provider` reading the repository this application binds, when it is over a
 * registered one: then a provider of this application alone, with its own
 * cache, so that another one keeps reading its own rows.
 */
function boundFlagProvider(
	provider: FlagProvider | undefined,
	boundByState: ReadonlyMap<object, unknown>,
): FlagProvider | undefined {
	const binding = (
		provider as
			| { readonly [FlagRepositoryKey]?: FlagRepositoryBinding }
			| undefined
	)?.[FlagRepositoryKey];
	if (binding === undefined) return provider;
	const bound = boundByState.get(
		repositoryDeclarationOf(binding.repository) ?? binding.repository,
	);
	return bound === undefined || bound === binding.repository
		? provider
		: binding.over(bound as object);
}

/** Whether `value` is a declaration of `collection`'s kind. */
function isOfKind(collection: ApplicationCollectionKey, value: unknown) {
	switch (collection) {
		case "properties":
			return isProperty(value);
		case "blueprints":
			return isBlueprint(value);
		case "records":
			return isRecordClass(value) && !isEntityClass(value);
		case "entities":
			return isEntityClass(value);
		case "environments":
			return isEnvironment(value);
		case "repositories":
			return inspectRepository(value) !== undefined;
		case "useCases":
			return isUseCaseClass(value);
		case "commands":
			return isCommand(value);
		case "outputs":
			return isOutput(value);
		case "exceptions":
			return isDeclaredException(value);
	}
}

function keyOf(collection: ApplicationCollectionKey, value: unknown): object {
	switch (collection) {
		case "properties":
			return fieldOf(value as BlueprintField) as object;
		case "blueprints":
			return blueprintKeyOf(value as AnyBlueprint);
		case "repositories":
			return (inspectRepository(value) as RepositoryInspection).state;
		default:
			return value as object;
	}
}

function emptyRegistry(): Registry {
	return Object.fromEntries(
		KEYS.map((key) => [key, new Map<string, Entry>()]),
	) as Registry;
}

/** What to add to the refusal of a key that is the name of an entity of afora. */
const reservedHintOf = (collection: string, name: string): string =>
	collection === "entities" &&
	(name === "Delivery" || name === "IdempotencyKey")
		? ` "${name}" is the name of an entity of afora: name an entity of your own otherwise.`
		: "";

/** Adds the declarations of `settings`, after those of the applications it extends. */
function resolve(
	settings: ApplicationSettings<
		string,
		readonly AnyApplication[],
		ApplicationCollections
	>,
): Registry {
	const registry = emptyRegistry();
	const byKey = new Map<object, Entry>();
	const source = settings.name;

	const add = (entry: Entry): void => {
		const same = registry[entry.collection].get(entry.name);
		if (same) {
			if (same.key === entry.key) return;
			conflict(
				`${KIND_OF[entry.collection]} "${entry.name}" is declared as different objects by "${same.from}" and by "${entry.from}".`,
				same,
				entry,
			);
		}
		const other = byKey.get(entry.key);
		if (other) {
			if (other.from === entry.from) {
				throw new DuplicateApplicationDeclaration({
					source,
					details: {
						first: `${KIND_OF[other.collection]} "${other.name}"`,
						second: `${KIND_OF[entry.collection]} "${entry.name}"`,
					},
				});
			}
			conflict(
				`The same ${KIND_OF[entry.collection]} is ${KIND_OF[other.collection]} "${other.name}" in "${other.from}" and ${KIND_OF[entry.collection]} "${entry.name}" in "${entry.from}".`,
				other,
				entry,
			);
		}
		registry[entry.collection].set(entry.name, entry);
		byKey.set(entry.key, entry);
	};
	const conflict = (reason: string, first: Entry, second: Entry): never => {
		const formula = [second, first].find(
			({ collection, value }) =>
				collection === "useCases" &&
				useCaseOriginOf(value)?.formula !== undefined,
		);
		if (formula !== undefined) {
			const other = formula === second ? first : second;
			throw new FormulaConflict({
				source,
				details: {
					formula: useCaseOriginOf(formula.value)?.formula?.formula as string,
					part: KIND_OF[formula.collection],
					name: formula.name,
					owner: `"${other.from}"`,
				},
			});
		}
		throw new ApplicationConflict({
			source,
			details: {
				reason,
				origins: [first.from, second.from],
				declarations: [
					`${KIND_OF[first.collection]} ${first.name}`,
					`${KIND_OF[second.collection]} ${second.name}`,
				],
			},
		});
	};

	for (const other of settings.extends ?? []) {
		const resolved = internals.get(other);
		if (!resolved) invalid(source, "Expected `extends` to hold applications.");
		for (const key of KEYS) {
			for (const entry of (resolved as Registry)[key].values()) add(entry);
		}
	}

	for (const collection of KEYS) {
		const declared = settings[collection];
		if (declared === undefined) continue;
		if (
			typeof declared !== "object" ||
			declared === null ||
			Array.isArray(declared)
		) {
			invalid(
				source,
				`Expected ${collection} to be an object of declarations.`,
			);
		}
		for (const [name, value] of Object.entries(declared)) {
			if (!isOfKind(collection, value)) {
				invalid(
					source,
					`${collection}.${name} is not a ${KIND_OF[collection]} (${collection} takes ${KIND_OF[collection]} declarations).`,
				);
			}
			const declaredName =
				collection === "useCases"
					? (value as AnyUseCaseClass).useCaseName
					: collection === "commands"
						? (value as AnyCommand).commandName
						: collection === "outputs"
							? (value as AnyOutput).outputName
							: collection === "exceptions"
								? (value as { name: string }).name
								: collection === "records" || collection === "entities"
									? // Only a name the class declares; the name of a class is free.
										(declaredRecordNameOf(value as object) ?? name)
									: name;
			if (declaredName !== name) {
				invalid(
					source,
					`${collection}.${name} must be keyed by its name, "${declaredName}".${reservedHintOf(collection, declaredName)}`,
				);
			}
			add({
				collection,
				name,
				value,
				key: keyOf(collection, value),
				from: source,
			});
		}
	}
	for (const entity of [...registry.entities.values()]) {
		if (entity.from !== source) continue;
		for (const { name, view, origin } of formulaViewsOf(entity)) {
			if (registry.blueprints.has(name)) {
				throw new FormulaConflict({
					source,
					details: {
						formula: origin.formula,
						part: "view",
						name,
						owner: "the application, or another formula,",
					},
				});
			}
			if (!isBlueprint(view)) {
				invalid(
					source,
					`The view "${name}" of the formula "${origin.formula}" is not a blueprint.`,
				);
			}
			add({
				collection: "blueprints",
				name,
				value: view,
				key: keyOf("blueprints", view),
				from: source,
			});
		}
	}
	// The use cases a command holds, written by hand or made by a plugin
	// (`ctx.create(Posts)`), need no listing: the command registers them, by
	// name, with the checks of any other use case.
	for (const entry of [...registry.commands.values()]) {
		for (const UseCase of Object.values((entry.value as AnyCommand).useCases)) {
			if (!byKey.has(UseCase)) {
				add({
					collection: "useCases",
					name: UseCase.useCaseName,
					value: UseCase,
					key: UseCase,
					from: entry.from,
				});
			}
			// The exceptions it declares (`errors`, `throws` of its hooks and those
			// of a step) are registered with it; the core's own need none.
			const thrown = [
				...UseCase.errors,
				...everyStep(interpretedStepsOf(UseCase) ?? []).flatMap(([, step]) =>
					exceptionsOf(step),
				),
			];
			for (const Thrown of thrown as (
				| AnyUseCaseClass["errors"][number]
				| undefined
			)[]) {
				if (
					Thrown === undefined ||
					byKey.has(Thrown) ||
					!isDeclaredException(Thrown) ||
					isExportedException(Thrown)
				) {
					continue;
				}
				add({
					collection: "exceptions",
					name: Thrown.name,
					value: Thrown,
					key: Thrown,
					from: entry.from,
				});
			}
		}
	}
	return registry;
}

/** The records and entities `properties` hold, through blueprints and lists. */
function recordsIn(properties: IBlueprintCollection): Set<object> {
	const found = new Set<object>();
	const visit = (field: unknown): void => {
		if (isBlueprintList(field)) visit(field.item);
		else if (isBlueprint(field)) walk(field.properties);
		else if (isBlueprintVariant(field)) {
			for (const variant of Object.values(
				field.variants as BlueprintVariants,
			)) {
				visit(variant);
			}
		} else {
			const record = recordFieldOf(field)?.record;
			if (record) found.add(record);
		}
	};
	const walk = (collection: IBlueprintCollection): void => {
		for (const field of Object.values(collection)) visit(field);
	};
	walk(properties);
	return found;
}

/** Checks the resolved set as a whole; throws on the first reference left outside it. */
function validate(source: string, registry: Registry): void {
	const registered = new Set<object>([
		...[...registry.records.values()].map((entry) => entry.key),
		...[...registry.entities.values()].map((entry) => entry.key),
	]);
	const holders: readonly (readonly [ApplicationCollectionKey, string])[] = [
		["blueprints", "properties"],
		["records", "blueprint.properties"],
		["entities", "blueprint.properties"],
	];
	for (const [collection] of holders) {
		for (const entry of registry[collection].values()) {
			const properties =
				collection === "blueprints"
					? (entry.value as AnyBlueprint).properties
					: (entry.value as { blueprint: AnyBlueprint }).blueprint.properties;
			for (const record of recordsIn(properties)) {
				if (registered.has(record)) continue;
				throw new UnregisteredApplicationReference({
					source,
					details: {
						holder: `${KIND_OF[collection]} "${entry.name}"`,
						reference: `${isEntityClass(record) ? "entity" : "record"} "${recordNameOf(record as object)}"`,
					},
				});
			}
		}
	}

	const repositories = new Set(
		[...registry.repositories.values()].map((entry) => entry.key),
	);
	const environments = new Set(
		[...registry.environments.values()].map((entry) => entry.key),
	);
	const unregistered = (repository: string, dependency: string): never => {
		throw new UnregisteredRepositoryDependency({
			source,
			details: { repository, dependency },
		});
	};
	for (const entry of registry.repositories.values()) {
		const info = inspectRepository(entry.value) as RepositoryInspection;
		if (!registered.has(info.entity)) {
			unregistered(entry.name, `entity "${info.entity.name}"`);
		}
		for (const relation of info.relations) {
			if (!repositories.has(relation)) {
				unregistered(
					entry.name,
					`the repository of "${recordNameOf((relation as { entity: object }).entity)}"`,
				);
			}
		}
		// The delete of a parent finds its children among the registered ones.
		for (const [key, parent] of Object.entries(info.parents)) {
			if (!repositories.has(parent.repository)) {
				unregistered(
					entry.name,
					`the repository of its parent "${key}" (${recordNameOf((parent.repository as { entity: object }).entity)})`,
				);
			}
		}
		for (const environment of info.environments) {
			if (!environments.has(environment)) {
				unregistered(entry.name, "an environment");
			}
		}
	}
	for (const entry of registry.entities.values()) {
		assertServedFilters(
			source,
			entry.name,
			entry.value as object,
			[...registry.repositories.values()]
				.map(({ value }) => inspectRepository(value) as RepositoryInspection)
				.filter((info) => info.entity === entry.value),
		);
	}
}

/** Checks that what each view is made of is registered: what describes it, by name. */
function validateViews(source: string, registry: Registry): void {
	const registered = new Set<object>(
		(["blueprints", "records", "entities"] as const).flatMap((collection) =>
			[...registry[collection].values()].map((entry) => entry.key),
		),
	);
	for (const entry of registry.blueprints.values()) {
		const definition = viewDefinitionOf(entry.value);
		const missing = definition && unregisteredInView(definition, registered);
		if (missing === undefined) continue;
		throw new UnregisteredApplicationReference({
			source,
			details: { holder: `view "${entry.name}"`, reference: missing },
		});
	}
}

/** `{ origin }` for what a formula declares, else nothing. */
function originOfDeclaration(declaration: unknown): {
	readonly origin?: FormulaOrigin;
} {
	const origin = formulaOfDeclaration(declaration);
	return origin === undefined ? {} : { origin };
}

/** `{ view }` for the blueprint of a view, else nothing. */
function describedView(
	blueprint: unknown,
	scope: Scope,
): { readonly view?: ViewDescription } {
	const view = viewDescriptionOf(blueprint, {
		nameOf: (key) =>
			(scope.entities.get(key) ??
				scope.records.get(key) ??
				scope.blueprints.get(key)) as string,
		field: (field) => fieldDescriptionOf(field, scope),
		fields: (params) =>
			fieldsDescriptionOf((params as AnyBlueprint).properties, scope),
	});
	return view === undefined ? {} : { view };
}

/** Checks that every environment of every command is registered (its use cases are registered with it). */
function validateCommands(source: string, registry: Registry): void {
	const environments = new Set(
		[...registry.environments.values()].map((entry) => entry.key),
	);
	for (const entry of registry.commands.values()) {
		const command = entry.value as AnyCommand;
		for (const environment of command.environments) {
			if (environments.has(environment)) continue;
			throw new UnregisteredApplicationReference({
				source,
				details: {
					holder: `command "${entry.name}"`,
					reference: "an environment",
					command: entry.name,
				} as { holder: string; reference: string },
			});
		}
	}
}

/** Checks that every output is named and every command of it is registered. */
function validateOutputs(source: string, registry: Registry): void {
	const commands = new Set(
		[...registry.commands.values()].map((entry) => entry.key),
	);
	for (const entry of registry.outputs.values()) {
		const output = entry.value as AnyOutput;
		if (!output.outputName) {
			invalid(
				source,
				`outputs.${entry.name} has no name (an output made by pipe cannot be registered).`,
			);
		}
		for (const command of output.commands) {
			if (commands.has(command)) continue;
			throw new UnregisteredApplicationReference({
				source,
				details: {
					holder: `output "${entry.name}"`,
					reference: `command "${command.commandName}"`,
					output: entry.name,
					command: command.commandName,
				} as { holder: string; reference: string },
			});
		}
	}
}

/** Whether `UseCase` counts its calls: one with `limits`, or a standard one with `attempts`. */
const countsCalls = (UseCase: AnyUseCaseClass): boolean =>
	useCaseLimitsOf(UseCase) !== undefined ||
	useCaseOriginOf(UseCase)?.options.attempts !== undefined;

/** Whether `UseCase`, or one it depends on, counts its calls. */
const reachesCounted = (UseCase: AnyUseCaseClass): boolean =>
	countsCalls(UseCase) ||
	Object.values(UseCase.dependencies).some(
		(dependency) => isUseCaseClass(dependency) && reachesCounted(dependency),
	);

const reachesReadiness = (UseCase: AnyUseCaseClass): boolean =>
	asksReadiness(UseCase) ||
	Object.values(UseCase.dependencies).some(
		(dependency) => isUseCaseClass(dependency) && reachesReadiness(dependency),
	);

/** Checks the use cases of the resolved set: dependencies, records and errors. */
function validateUseCases(
	source: string,
	registry: Registry,
	services: ServiceFactories,
): void {
	const registered = new Set<object>([
		...[...registry.records.values()].map((entry) => entry.key),
		...[...registry.entities.values()].map((entry) => entry.key),
	]);
	const known = (collection: ApplicationCollectionKey) =>
		new Set([...registry[collection].values()].map((entry) => entry.key));
	const useCases = known("useCases");
	const repositories = known("repositories");
	const environments = known("environments");
	const exceptions = known("exceptions");
	const blueprints = known("blueprints");
	teamsIn(registry.useCases.values(), (name) => {
		throw new InvalidApplicationDeclaration({
			source,
			details: { reason: `Two teams are named "${name}": rename one of them.` },
		});
	});
	for (const entry of registry.useCases.values()) {
		const UseCase = entry.value as AnyUseCaseClass;
		for (const [key, dependency] of Object.entries(UseCase.dependencies)) {
			// `Logger` is the core's own: nothing to register. A service is
			// bound by name in `services`.
			const found =
				isLoggerDeclaration(dependency) ||
				isCurrentDeliveryDeclaration(dependency) ||
				// Checked with the jobs, by name.
				isJobReference(dependency)
					? true
					: isService(dependency)
						? Object.hasOwn(services, dependency.name)
						: isUseCaseClass(dependency)
							? useCases.has(dependency)
							: isEnvironment(dependency)
								? environments.has(dependency)
								: repositories.has(
										(inspectRepository(dependency) as RepositoryInspection)
											.state,
									);
			if (!found) {
				throw new UnregisteredUseCaseDependency({
					source,
					details: {
						useCase: `"${entry.name}"`,
						dependency: isService(dependency)
							? `"${key}" (the service "${dependency.name}", not in its services)`
							: `"${key}"`,
					},
				});
			}
		}
		for (const [part, properties] of [
			["blueprint", UseCase.blueprint.properties],
			// A list response is walked as the one field it is.
			[
				"response",
				responsePropertiesOf(UseCase.response) ?? { "": UseCase.response },
			],
			["context", UseCase.context?.properties],
		] as const) {
			if (properties === undefined) continue;
			for (const record of recordsIn(properties as IBlueprintCollection)) {
				if (registered.has(record)) continue;
				throw new UnregisteredApplicationReference({
					source,
					details: {
						holder: `the ${part} of use case "${entry.name}"`,
						reference: `${isEntityClass(record) ? "entity" : "record"} "${recordNameOf(record as object)}"`,
					},
				});
			}
		}
		for (const Thrown of UseCase.errors) {
			if (exceptions.has(Thrown) || isExportedException(Thrown)) continue;
			throw new UnregisteredApplicationReference({
				source,
				details: {
					holder: `use case "${entry.name}"`,
					reference: `exception "${Thrown.name}"`,
				},
			});
		}
		for (const [position, step] of everyStep(
			interpretedStepsOf(UseCase) ?? [],
		)) {
			const holder = `step ${position.join("/")} of use case "${entry.name}"`;
			if (step.build !== undefined && !registered.has(step.build as object)) {
				throw new UnregisteredApplicationReference({
					source,
					details: {
						holder,
						reference: `${isEntityClass(step.build) ? "entity" : "record"} "${recordNameOf(step.build as object)}"`,
					},
				});
			}
			for (const view of viewsIn(step.return)) {
				if (blueprints.has(blueprintKeyOf(view))) continue;
				throw new UnregisteredApplicationReference({
					source,
					details: { holder, reference: "a view, in blueprints" },
				});
			}
			for (const Thrown of exceptionsOf(
				step,
			) as readonly AnyUseCaseClass["errors"][number][]) {
				if (exceptions.has(Thrown) || isExportedException(Thrown)) continue;
				throw new UnregisteredApplicationReference({
					source,
					details: { holder, reference: `exception "${Thrown.name}"` },
				});
			}
		}
	}
}

/** `value` as JSON: a `RegExp` as its source, what JSON cannot hold left out. */
function jsonOf<Value>(value: Value): Value {
	return JSON.parse(
		JSON.stringify(value, (_key, item) =>
			item instanceof RegExp ? item.source : item,
		),
	);
}

/** What a field is called in the application: the name of each registered class or blueprint. */
type References = ReadonlyMap<object, string>;

function referencesOf(
	registry: Registry,
	collection: ApplicationCollectionKey,
): References {
	return new Map(
		[...registry[collection].values()].map((entry) => [entry.key, entry.name]),
	);
}

interface Scope {
	readonly properties: References;
	readonly blueprints: References;
	readonly records: References;
	readonly entities: References;
}

function propertyReferenceOf(
	Property: BlueprintField,
	scope: Scope,
): PropertyReference {
	const ref = scope.properties.get(fieldOf(Property) as object);
	return ref === undefined ? propertyDescriptionOf(Property, scope) : { ref };
}

function lineageDescriptionOf(
	lineage: PropertyLineage,
	scope: Scope,
): PropertyLineageDescription {
	switch (lineage.kind) {
		case "refined":
			return {
				kind: "refined",
				base: propertyReferenceOf(lineage.base, scope),
				options: jsonOf(lineage.options),
			};
		case "optional":
			return {
				kind: "optional",
				base: propertyReferenceOf(lineage.base, scope),
			};
		case "factory":
			return {
				kind: "factory",
				factory: lineage.factory,
				args: jsonOf(lineage.args),
			};
	}
}

/** A property in full; it never throws, whatever the property is made of. */
function propertyDescriptionOf(
	Property: BlueprintField,
	scope: Scope,
): PropertyDescription {
	const { type } = Property as {
		readonly type: {
			readonly name: string;
			readonly optional?: boolean;
			readonly sensitive?: boolean;
			readonly unique?: boolean;
			readonly schema: ISchema<TSchema>;
		};
	};
	const lineage = propertyLineageOf(Property);
	return {
		name: type.name,
		optional: type.optional === true,
		sensitive: type.sensitive === true,
		unique: type.unique === true,
		schema: plainOf(rawTypeOf(type.schema)) as Record<string, unknown>,
		...(lineage ? { lineage: lineageDescriptionOf(lineage, scope) } : {}),
	};
}

function fieldDescriptionOf(field: unknown, scope: Scope): FieldDescription {
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) {
		return { ...fieldDescriptionOf(cleared, scope), clearable: true };
	}
	if (isProperty(field)) {
		const real = fieldOf(field);
		const ref = scope.properties.get(real as object);
		return ref === undefined
			? { kind: "property", ...propertyDescriptionOf(real, scope) }
			: { kind: "property", ref, optional: real.type.optional === true };
	}
	if (isBlueprintList(field)) {
		return {
			kind: "list",
			item: fieldDescriptionOf(field.item, scope),
			optional: field.optional,
			...(field.minItems === undefined ? {} : { minItems: field.minItems }),
			...(field.maxItems === undefined ? {} : { maxItems: field.maxItems }),
		};
	}
	if (isBlueprint(field)) {
		const ref = scope.blueprints.get(blueprintKeyOf(field));
		const localized = localizedInfoOf(field);
		return ref === undefined
			? {
					kind: "blueprint",
					optional: field.optional,
					fields: fieldsDescriptionOf(field.properties, scope),
					...(localized === undefined ? {} : { localized }),
				}
			: { kind: "blueprint", ref, optional: field.optional };
	}
	if (isBlueprintVariant(field)) {
		const variants: BlueprintVariants = field.variants;
		return {
			kind: "variant",
			key: field.key,
			optional: field.optional,
			variants: Object.fromEntries(
				Object.entries(variants).map(([tag, variant]) => [
					tag,
					fieldDescriptionOf(variant, scope),
				]),
			),
		};
	}
	const record = recordFieldOf(field);
	if (record) {
		const entity = scope.entities.get(record.record);
		const ref = entity ?? scope.records.get(record.record);
		return {
			kind: entity === undefined ? "record" : "entity",
			ref: ref ?? recordNameOf(record.record),
			optional: record.optional,
		};
	}
	// Not a field at all: nothing is known about it.
	return {
		kind: "property",
		name: "unknown",
		optional: false,
		sensitive: false,
		unique: false,
		schema: {},
	};
}

function fieldsDescriptionOf(
	properties: IBlueprintCollection,
	scope: Scope,
	skip: ReadonlySet<string> = new Set(),
): FieldsDescription {
	return Object.fromEntries(
		Object.entries(properties)
			.filter(([key]) => !skip.has(key))
			.map(([key, field]) => [key, fieldDescriptionOf(field, scope)]),
	);
}

/** `{ id }` of an entity declared with an `id` option, else nothing. */
function idDescriptionOf(entity: unknown): Pick<RecordDescription, "id"> {
	const strategy = (entity as { readonly [EntityIdStrategy]?: IdStrategy })[
		EntityIdStrategy
	];
	if (strategy === undefined) return {};
	return {
		id: {
			property: (strategy.property.type as { readonly name: string }).name,
			generated:
				strategy.generatedBy === "database"
					? "database"
					: strategy.generate !== undefined,
		},
	};
}

/** `{ derive }` of a record declared with some, a function as opaque, else nothing. */
function deriveDescriptionOf(
	Record: unknown,
): Pick<RecordDescription, "derive"> {
	const own = derivedKeysOf(Record)?.own;
	if (own === undefined || own.size === 0) return {};
	return {
		derive: Object.fromEntries(
			[...own].map(([key, source]) => [
				key,
				typeof source === "string" ? source : { kind: "opaque" as const },
			]),
		),
	};
}

/**
 * `{ payload }` of the event of `entity` declared with one, else nothing. The
 * events of an entity may be declared after the application, so what a payload
 * holds is only checked here.
 */
function payloadDescriptionOf(
	event: EventDefinition,
	entity: string,
	scope: Scope,
): { readonly payload?: EventPayloadDescription } {
	const payload = payloadOfEvent(event);
	if (payload === undefined) return {};
	const { blueprint, from } = payload;
	for (const record of recordsIn(blueprint.properties)) {
		if (scope.records.has(record) || scope.entities.has(record)) continue;
		throw new UnregisteredApplicationReference({
			source: entity,
			details: {
				holder: `the payload of the event "${event.name}" of entity "${entity}"`,
				reference: `${isEntityClass(record) ? "entity" : "record"} "${recordNameOf(record)}"`,
			},
		});
	}
	const named =
		typeof from === "function"
			? []
			: Object.entries(from).filter(([key, source]) => key !== source);
	const ref = scope.blueprints.get(blueprintKeyOf(blueprint));
	return {
		payload: {
			...(ref === undefined ? {} : { ref }),
			fields: fieldsDescriptionOf(blueprint.properties, scope),
			...(typeof from === "function"
				? { from: "opaque" as const }
				: named.length === 0
					? {}
					: { from: Object.fromEntries(named) }),
		},
	};
}

function recordDescriptionOf(entry: Entry, scope: Scope): RecordDescription {
	const Record = entry.value as {
		readonly blueprint: AnyBlueprint;
		readonly options: {
			readonly sensitive: readonly string[];
			readonly unique: readonly string[];
			readonly change: readonly string[];
		};
	};
	const formulas =
		entry.collection === "entities" ? formulaPlanOf(Record) : undefined;
	const plugins = pluginsOf(Record).map((plugin) => {
		const origin = formulas?.plugins[plugin.name];
		return origin === undefined
			? plugin.toJSON()
			: { ...plugin.toJSON(), origin };
	});
	const skip = new Set<string>(plugins.flatMap((plugin) => plugin.keys));
	const settings =
		entry.collection === "entities"
			? (Record as { readonly [EntitySettings]?: EntityStorageSettings })[
					EntitySettings
				]
			: undefined;
	const encryption = settings?.encryption;
	const expires = settings?.expires;
	const upgrade = Object.keys(settings?.upgrade ?? {})
		.map(Number)
		.sort((a, b) => a - b);
	if (entry.collection === "entities") {
		for (const key of identityKeysOf(Record)) skip.add(key);
	}
	// Keys the options list on their own: not those a property or a plugin implies.
	const own = (keys: readonly string[], flag?: "sensitive" | "unique") =>
		keys.filter((key) => {
			if (skip.has(key)) return false;
			const field = Record.blueprint.properties[key];
			return !(flag && isProperty(field) && field.type[flag] === true);
		});
	const lifecycle =
		entry.collection === "entities" ? lifecycleEventsOf(Record) : {};
	const emitted =
		entry.collection === "entities" ? emittedEventsOf(Record) : [];
	const describedEvent = (event: EventDefinition) => {
		const origin = formulaOfEvent(event);
		return {
			name: event.name,
			handler: eventHasHandler(event),
			...payloadDescriptionOf(event, entry.name, scope),
			...(origin === undefined ? {} : { origin }),
		};
	};
	const events = {
		...Object.fromEntries(
			Object.entries(lifecycle).map(([cycle, list]) => [
				cycle,
				list.map(describedEvent),
			]),
		),
		...(emitted.length > 0 ? { emits: emitted.map(describedEvent) } : {}),
	};
	return {
		from: entry.from,
		fields: fieldsDescriptionOf(Record.blueprint.properties, scope, skip),
		options: {
			sensitive: own(Record.options.sensitive, "sensitive"),
			unique: own(Record.options.unique, "unique"),
			change: own(Record.options.change),
		},
		// Those of its plugins too, which do not say that they are.
		...(encryption === undefined
			? {}
			: { encrypted: [...encryption.keys].sort() }),
		...(encryption === undefined || encryption.acceptPlain.size === 0
			? {}
			: { acceptPlain: [...encryption.acceptPlain].sort() }),
		plugins,
		...presentationEntryOf<EntityPresentation>(Record),
		...deriveDescriptionOf(Record),
		...(Object.keys(events).length > 0 ? { events } : {}),
		...(expires === undefined ? {} : { expires }),
		...(entry.collection === "entities" ? idDescriptionOf(Record) : {}),
		...(entry.collection === "entities" && isVersionedEntityClass(Record)
			? { versioned: true }
			: {}),
		...(settings?.schemaVersioned
			? { schemaVersion: settings.schemaVersion }
			: {}),
		...(upgrade.length > 0 ? { upgrade } : {}),
		...(settings !== undefined && settings.previousNames.length > 0
			? { previousNames: [...settings.previousNames] }
			: {}),
		...(declaresOwnMembers(Record) ? { implementation: "class" as const } : {}),
	};
}

/** The indexes of a repository, each with the formula it comes from, if one. */
function describedIndexes({
	entity,
	indexes,
}: RepositoryInspection): ApplicationDescription["repositories"][string]["indexes"] {
	const origins = indexOriginsOf(entity);
	return origins.size === 0
		? indexes
		: Object.fromEntries(
				Object.entries(indexes).map(([name, index]) => {
					const origin = origins.get(name);
					return [name, origin === undefined ? index : { ...index, origin }];
				}),
			);
}

/** What `describe` gives of what an application replaces: each key, opaque. */
function replacementsDescriptionOf(
	replaced: Replaced,
): NonNullable<ApplicationDescription["replacements"]> {
	const opaque = (names: Iterable<string>) => {
		const list = [...names];
		return list.length === 0
			? undefined
			: Object.fromEntries(
					list.map((key) => [key, { kind: "opaque" as const }]),
				);
	};
	const named = (map: ReadonlyMap<object, { readonly name: string }>) =>
		opaque([...map.values()].map((replacement) => replacement.name));
	const sections = {
		repositories: named(replaced.repositories),
		useCases: named(replaced.useCases),
		environments: named(replaced.environments),
		services: opaque(replaced.services),
		publishers: opaque(replaced.publishers),
	};
	return Object.fromEntries(
		Object.entries(sections).filter(([, section]) => section !== undefined),
	);
}

/** The `live` of the standard queries of `registry` that declare none. */
const liveQueriesOf = (registry: Registry) =>
	defaultLiveOf(
		[...registry.useCases.values()].map(
			(entry) => entry.value as AnyUseCaseClass,
		),
		[...registry.commands.values()].map((entry) => entry.value as AnyCommand),
		[...registry.outputs.values()].map((entry) => entry.value as AnyOutput),
	);

function describeRegistry(
	name: string,
	extended: readonly AnyApplication[],
	registry: Registry,
	provider: ProviderDescription | ProviderReference | undefined,
	named: ReadonlyMap<string, NamedProvider>,
	log: Required<LogSettings> | "opaque" | undefined,
	publishers: Readonly<Record<string, string>>,
	services: Readonly<Record<string, string>>,
	serviceFactories: ServiceFactories,
	traced: boolean,
	runtime: RuntimeServices | undefined,
	replaced: Replaced | undefined,
	delivery: ApplicationDelivery | undefined,
	subscriptions: ApplicationSubscriptions | undefined,
	idempotency: ApplicationIdempotency | undefined,
	audit: ApplicationAudit | undefined,
	jobs: ApplicationJobs,
	schedules: ApplicationSchedules,
	flags: ApplicationFlags | undefined,
): ApplicationDescription {
	const scope: Scope = {
		properties: referencesOf(registry, "properties"),
		blueprints: referencesOf(registry, "blueprints"),
		records: referencesOf(registry, "records"),
		entities: referencesOf(registry, "entities"),
	};
	const repositories = referencesOf(registry, "repositories");
	const environmentRefs = referencesOf(registry, "environments");
	const useCaseRefs = referencesOf(registry, "useCases");
	const exceptionRefs = referencesOf(registry, "exceptions");
	const describeImplementation = (UseCase: AnyUseCaseClass) => {
		const steps = interpretedStepsOf(UseCase);
		return steps === undefined
			? ({ kind: "opaque" } as const)
			: ({
					kind: "steps",
					steps: describeSteps(steps, {
						record: (Class) =>
							(scope.entities.get(Class as object) ??
								scope.records.get(Class as object)) as string,
						error: (Class) => {
							const ref = exceptionRefs.get(Class as object);
							return ref === undefined
								? { core: (Class as { name: string }).name }
								: ref;
						},
						params: (blueprint) =>
							fieldsDescriptionOf(
								(blueprint as AnyBlueprint).properties,
								scope,
							),
						returns: (field) => fieldDescriptionOf(field, scope),
						view: (view) =>
							scope.blueprints.get(blueprintKeyOf(view)) as string,
					}),
				} as const);
	};
	// The classes and dependencies among the options of a plugin, by name; the rest as it is.
	const describeOption = (value: unknown): unknown => {
		if (isLoggerDeclaration(value)) return "Logger";
		if (isCurrentDeliveryDeclaration(value)) return "CurrentDelivery";
		if (isJobReference(value)) return value.name;
		if (isService(value)) return value.name;
		if (isTeam(value)) return value.name;
		if (isUseCaseClass(value)) return useCaseRefs.get(value);
		if (isEnvironment(value)) return environmentRefs.get(value);
		if (isRepository(value)) {
			return repositories.get(
				(inspectRepository(value) as RepositoryInspection).state,
			);
		}
		if (typeof value === "function") {
			if (isDeclaredException(value)) {
				return (
					exceptionRefs.get(value) ?? { core: (value as { name: string }).name }
				);
			}
			return (
				scope.entities.get(value) ??
				scope.records.get(value) ?? { kind: "opaque" }
			);
		}
		if (Array.isArray(value)) return value.map(describeOption);
		if (typeof value === "object" && value !== null) {
			return Object.fromEntries(
				Object.entries(value)
					.filter(([, item]) => item !== undefined)
					.map(([key, item]) => [key, describeOption(item)]),
			);
		}
		return value;
	};
	/** What the entity lists in `formulas`, with the classes among the options by name. */
	const describeFormulas = (
		entity: unknown,
	): { formulas?: readonly FormulaDescriptor[] } => {
		const formulas = formulasOf(entity);
		return formulas.length === 0
			? {}
			: { formulas: describeOption(formulas) as readonly FormulaDescriptor[] };
	};
	/** The formula a use case comes from, or that added options to it. */
	const originOf = (
		UseCase: AnyUseCaseClass,
	): { origin?: FormulaOrigin; replaces?: FormulaReplaced } => {
		const instead = replacedBy(UseCase);
		const here = (
			instead === undefined ? [] : [...registry.commands.values()]
		).flatMap(({ value: command }) =>
			resourceBatchesOf(command as AnyCommand).flatMap(({ given }) =>
				Object.values(given).flatMap(({ useCase, replaces }) =>
					replaces !== undefined && replacedBy(useCase) === instead
						? [replaces]
						: [],
				),
			),
		);
		const formula =
			instead?.origin ??
			useCaseOriginOf(UseCase)?.formula ??
			formulaAddingTo(UseCase);
		if (formula === undefined) return {};
		const { formula: name, version, option } = formula;
		return {
			origin: {
				formula: name,
				version,
				...(option === undefined ? {} : { option }),
			},
			...(instead === undefined
				? {}
				: {
						replaces: joinedReplaced([here[0] ?? instead.described, ...here]),
					}),
		};
	};
	/** The resources of a command over entities with formulas, by repository. */
	const describeResources = (
		command: AnyCommand,
	): { resources?: NonNullable<CommandDescription["resources"]> } => {
		const batches = resourceBatchesOf(command);
		return batches.length === 0
			? {}
			: {
					resources: Object.fromEntries(
						batches.map((batch) => {
							const { repository, path, actions, access, made, given } = batch;
							const operationOf = (operation: string) =>
								servedAs(command.useCases, batch, operation);
							const names = Object.fromEntries(
								Object.keys(made).flatMap((operation) => {
									const name = operationOf(operation);
									return name === undefined || name === operation
										? []
										: [[operation, name]];
								}),
							);
							const replaces = Object.entries(given).flatMap(
								([operation, each]) =>
									each.replaces === undefined
										? []
										: [
												[
													operationOf(operation) ?? operation,
													each.replaces,
												] as const,
											],
							);
							return [
								repositories.get(
									(inspectRepository(repository) as RepositoryInspection).state,
								) as string,
								{
									path,
									// One written by hand over it is not of the resource.
									actions: actions.filter(
										(action) => operationOf(action) !== undefined,
									),
									...(access === undefined ? {} : { access }),
									...(Object.keys(names).length === 0 ? {} : { names }),
									...(replaces.length === 0
										? {}
										: { replaces: Object.fromEntries(replaces) }),
								},
							];
						}),
					),
				};
	};
	const describeGeneric = (
		UseCase: AnyUseCaseClass,
	): { generic?: NonNullable<UseCaseDescription["generic"]> } => {
		const origin = useCaseOriginOf(UseCase);
		// A class that extends one a plugin made and writes its own `execute`
		// is no longer what the plugin made.
		if (!origin || compiledRunOf(UseCase) === undefined) return {};
		const repository = repositories.get(
			(inspectRepository(origin.repository) as RepositoryInspection).state,
		);
		if (repository === undefined) return {};
		return {
			generic: {
				name: origin.plugin.name,
				version: origin.plugin.version,
				repository,
				options: describeOption(origin.options) as Readonly<
					Record<string, unknown>
				>,
				...(origin.index === undefined ? {} : { index: origin.index }),
			},
		};
	};
	const derivedLive = liveQueriesOf(registry);
	const describeLive = (
		UseCase: AnyUseCaseClass,
	): Pick<UseCaseDescription, "live"> => {
		const live = useCaseLiveOf(UseCase);
		if (live !== undefined) return { live };
		const derived = derivedLive.get(UseCase.useCaseName);
		return derived === undefined ? {} : { live: { ...derived, derived: true } };
	};
	const describeDeclared = (
		UseCase: AnyUseCaseClass,
	): Pick<UseCaseDescription, "declared"> => {
		const declared = declaredOf(UseCase);
		return declared === undefined ? {} : { declared };
	};
	const describeProbe = (
		UseCase: AnyUseCaseClass,
	): { probe?: NonNullable<UseCaseDescription["probe"]> } => {
		const probe = probeOf(UseCase);
		return probe === undefined ? {} : { probe: { ...probe } };
	};
	// The names of the registered blueprints a use case or command is typed with.
	const refsOf = (
		blueprints: Record<string, AnyBlueprint | undefined>,
	): { refs?: Record<string, string> } => {
		const refs: Record<string, string> = {};
		for (const [key, blueprint] of Object.entries(blueprints)) {
			const ref =
				blueprint === undefined
					? undefined
					: scope.blueprints.get(blueprintKeyOf(blueprint));
			if (ref !== undefined) refs[key] = ref;
		}
		return Object.keys(refs).length === 0 ? {} : { refs };
	};
	const each = <Result>(
		collection: ApplicationCollectionKey,
		describe: (entry: Entry) => Result,
	): Readonly<Record<string, Result>> =>
		Object.fromEntries(
			[...registry[collection].values()].map((entry) => [
				entry.name,
				describe(entry),
			]),
		);

	return {
		name,
		extends: extended.map((other) => other.name),
		...(provider === undefined ? {} : { provider }),
		...(named.size === 0
			? {}
			: {
					providers: Object.fromEntries(
						[...named].map(([key, { slot, from }]) => {
							const { value } = slotEntry(slot);
							return [
								key,
								{
									from,
									...(isProviderFactory(value)
										? { kind: "opaque" as const }
										: providerDescriptionOf(value)),
								},
							];
						}),
					),
				}),
		...(log === undefined
			? {}
			: log === "opaque"
				? { log: { kind: "opaque" as const } }
				: {
						log: {
							level: log.level,
							providers: log.providers.map((logProvider) => {
								const providerName = logProviderNameOf(logProvider);
								return providerName === undefined
									? { kind: "opaque" as const }
									: { kind: "log-provider" as const, name: providerName };
							}),
						},
					}),
		...(traced ? { trace: { kind: "opaque" as const } } : {}),
		...(runtime === undefined
			? {}
			: {
					runtime: Object.fromEntries(
						Object.keys(runtime).map((service) => [
							service,
							{ kind: "opaque" as const },
						]),
					),
				}),
		...(Object.keys(publishers).length === 0
			? {}
			: {
					publishers: Object.fromEntries(
						Object.entries(publishers).map(([key, from]) => [key, { from }]),
					),
				}),
		...(delivery === undefined
			? {}
			: { delivery: deliveryDescriptionOf(delivery) }),
		...(subscriptions === undefined
			? {}
			: { subscriptions: subscriptions.described }),
		...(idempotency === undefined
			? {}
			: { idempotency: idempotencyDescriptionOf(idempotency) }),
		...(audit === undefined ? {} : { audit: auditDescriptionOf(audit) }),
		...jobsDescriptionOf(jobs),
		...schedulesDescriptionOf(schedules),
		...(flags === undefined || Object.keys(flags.flags).length === 0
			? {}
			: {
					flags: Object.fromEntries(
						Object.values(flags.flags).map((flag) => [
							flag.name,
							{
								from: flags.from[flag.name] as string,
								field: fieldDescriptionOf(flag.field, scope),
								// An optional flag may have none.
								...(flag.default === undefined
									? {}
									: { default: JSON.parse(JSON.stringify(flag.default)) }),
								...(flag.visible ? { visible: true as const } : {}),
							},
						]),
					),
				}),
		...teamsDescriptionOf(teamsIn(registry.useCases.values()), repositories),
		...(Object.keys(services).length === 0
			? {}
			: {
					services: Object.fromEntries(
						Object.entries(services).map(([key, from]) => {
							const factory = serviceFactories[key];
							const catalog = catalogServiceOf(factory);
							if (catalog !== undefined) {
								return [key, { from, kind: "catalog" as const, ...catalog }];
							}
							const methods = declaredMethodsOf(factory);
							return [
								key,
								methods === undefined ? { from } : { from, methods },
							];
						}),
					),
				}),
		...(replaced === undefined
			? {}
			: { replacements: replacementsDescriptionOf(replaced) }),
		properties: each("properties", (entry) => ({
			from: entry.from,
			...propertyDescriptionOf(entry.value as BlueprintField, scope),
		})),
		blueprints: each("blueprints", (entry) => ({
			from: entry.from,
			fields: fieldsDescriptionOf(
				(entry.value as AnyBlueprint).properties,
				scope,
			),
			...describedView(entry.value, scope),
			...presentationEntryOf<BlueprintPresentation>(entry.value),
			...originOfDeclaration(entry.value),
		})),
		records: each("records", (entry) => recordDescriptionOf(entry, scope)),
		entities: each("entities", (entry) => ({
			...recordDescriptionOf(entry, scope),
			...describeFormulas(entry.value),
		})),
		environments: each("environments", (entry) => ({
			from: entry.from,
			fields: fieldsDescriptionOf(
				(entry.value as { blueprint: AnyBlueprint }).blueprint.properties,
				scope,
			),
		})),
		repositories: each("repositories", (entry) => {
			const info = inspectRepository(entry.value) as RepositoryInspection;
			return {
				from: entry.from,
				entity: scope.entities.get(info.entity) as string,
				actions: info.actions,
				deletion: info.deletion,
				indexes: describedIndexes(info),
				...(info.text.length === 0 ? {} : { text: info.text }),
				scans: info.scans,
				...(info.audit === "writes" ? { audit: true as const } : {}),
				relations: info.relations.map(
					(relation) => repositories.get(relation) as string,
				),
				...(Object.keys(info.parents).length === 0
					? {}
					: {
							parents: Object.fromEntries(
								Object.entries(info.parents).map(([key, parent]) => [
									key,
									{
										repository: repositories.get(parent.repository) as string,
										onDelete: parent.onDelete,
									},
								]),
							),
						}),
				...(info.scope === undefined ? {} : { scope: info.scope }),
				environments: info.environments.map(
					(environment) => environmentRefs.get(environment) as string,
				),
				...(info.provider === undefined
					? {}
					: {
							provider: isProviderSlot(info.provider)
								? referenceOf(info.provider)
								: providerDescriptionOf(info.provider),
						}),
			};
		}),
		useCases: each("useCases", (entry) => {
			const UseCase = entry.value as AnyUseCaseClass;
			const limits = useCaseLimitsOf(UseCase);
			return {
				from: entry.from,
				name: UseCase.useCaseName,
				...(UseCase.description === undefined
					? {}
					: { description: UseCase.description }),
				tags: UseCase.tags,
				deprecated: UseCase.deprecated,
				...presentationEntryOf<UseCasePresentation>(UseCase),
				...(UseCase.route === undefined ? {} : { route: UseCase.route }),
				...(UseCase.access === undefined ? {} : { access: UseCase.access }),
				...(UseCase.flags === undefined
					? {}
					: { flags: UseCase.flags.map((flag) => flag.name) }),
				...(limits === undefined ? {} : { limits }),
				...describeLive(UseCase),
				...(UseCase.idempotent ? { idempotent: true } : {}),
				...(isVersionedUseCase(UseCase) ? { versioned: true } : {}),
				input: fieldsDescriptionOf(UseCase.blueprint.properties, scope),
				...(isBlueprintList(UseCase.response)
					? {
							response: {},
							responseList: fieldDescriptionOf(
								UseCase.response,
								scope,
							) as Extract<FieldDescription, { readonly kind: "list" }>,
						}
					: {
							response: fieldsDescriptionOf(UseCase.response.properties, scope),
						}),
				...(UseCase.context === undefined
					? {}
					: {
							context: fieldsDescriptionOf(UseCase.context.properties, scope),
						}),
				...(UseCase.parts === undefined
					? {}
					: { parts: fieldsDescriptionOf(UseCase.parts.properties, scope) }),
				...refsOf({
					input: UseCase.blueprint,
					response: isBlueprintList(UseCase.response)
						? undefined
						: UseCase.response,
					context: UseCase.context,
					parts: UseCase.parts,
				}),
				errors: UseCase.errors.map((Thrown) => {
					const ref = exceptionRefs.get(Thrown);
					return ref === undefined
						? { kind: "core" as const, name: Thrown.name }
						: { kind: "exception" as const, ref };
				}),
				dependencies: Object.fromEntries(
					Object.entries(UseCase.dependencies).map(([key, dependency]) => [
						key,
						isLoggerDeclaration(dependency)
							? { kind: "logger", ref: "Logger" }
							: isCurrentDeliveryDeclaration(dependency)
								? { kind: "delivery", ref: "CurrentDelivery" }
								: isJobReference(dependency)
									? { kind: "job", ref: dependency.name }
									: isService(dependency)
										? { kind: "service", ref: dependency.name }
										: isUseCaseClass(dependency)
											? {
													kind: "use-case",
													ref: useCaseRefs.get(dependency) as string,
												}
											: isEnvironment(dependency)
												? {
														kind: "environment",
														ref: environmentRefs.get(dependency) as string,
													}
												: {
														kind: "repository",
														ref: repositories.get(
															(
																inspectRepository(
																	dependency,
																) as RepositoryInspection
															).state,
														) as string,
													},
					]),
				),
				implementation: describeImplementation(UseCase),
				...describeGeneric(UseCase),
				...describeProbe(UseCase),
				...describeDeclared(UseCase),
				...originOf(UseCase),
			};
		}),
		commands: each("commands", (entry) => {
			const command = entry.value as AnyCommand;
			return {
				from: entry.from,
				name: command.commandName,
				...(command.description === undefined
					? {}
					: { description: command.description }),
				tags: command.tags,
				...(command.context === undefined
					? {}
					: {
							context: fieldsDescriptionOf(command.context.properties, scope),
						}),
				...refsOf({ context: command.context }),
				operations: Object.fromEntries(
					Object.entries(command.useCases).map(([op, UseCase]) => [
						op,
						{ ref: useCaseRefs.get(UseCase) as string },
					]),
				),
				...describeResources(command),
				transaction: command.transaction,
				...(command.environments.length === 0
					? {}
					: {
							environments: command.environments.map(
								(environment) => environmentRefs.get(environment) as string,
							),
						}),
				events:
					typeof command.events === "function"
						? (eventPolicyDescriptionOf(command.events) ??
							({ kind: "opaque" } as const))
						: command.events,
				...(command.onEventError === undefined
					? {}
					: { onEventError: { kind: "opaque" } as const }),
			};
		}),
		outputs: each("outputs", (entry) => {
			const output = entry.value as AnyOutput;
			return {
				from: entry.from,
				name: output.outputName,
				commands: output.commands.map((command) => command.commandName),
				statuses: output.statuses,
				...(output.access === undefined ? {} : { access: output.access }),
				pipe: output.stages.map((stage) => stageDescriptionOf(stage)),
			};
		}),
		exceptions: each("exceptions", (entry) => {
			const Declared = entry.value as Parameters<typeof declaredMessageOf>[0];
			const message = declaredMessageOf(Declared);
			return {
				from: entry.from,
				layer: Declared.layer,
				...(message === undefined ? {} : { message }),
			};
		}),
	};
}

/**
 * A named, immutable manifest of what an application declares, so that all of
 * it runs in one place and can be introspected, e.g.
 * `applicationOf({ name: "blog", entities: { User, Post }, repositories: { Users, Posts } })`.
 *
 * Each collection is `{ Name: declaration }`. At declaration it checks the set
 * as a whole: the same object under two names, an entity or record held (at
 * any depth) by a registered blueprint, record, entity or repository that is
 * not registered, and a repository whose entity, relations or environments
 * are not. `extends` inherits the declarations of other applications: the
 * same object under the same name is registered once, and different objects
 * under one name (or one object under two names) throw `ApplicationConflict`.
 * `describe()` gives the graph. With a `provider` (or that of the last
 * application extended that has one), `repositories` are bound to it.
 *
 * @throws {@link DuplicateApplicationDeclaration} when one object is registered under two names.
 * @throws {@link ApplicationConflict} when extended applications register different objects under one name.
 * @throws {@link InvalidApplicationDeclaration} when a declaration is not of the kind its collection holds.
 * @throws {@link UnregisteredApplicationReference} when a registered declaration holds one that is not registered.
 *
 * @example
 * ```ts
 * import {
 * 	applicationOf,
 * 	blueprintOf,
 * 	entityOf,
 * 	inMemoryProvider,
 * 	repositoryOf,
 * } from "@afora/core";
 *
 * class User extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
 * const Users = repositoryOf({ entity: User, actions: ["create"] });
 *
 * const Blog = applicationOf({
 * 	name: "blog",
 * 	entities: { User },
 * 	repositories: { Users },
 * 	provider: inMemoryProvider(), // the default of its repositories
 * });
 *
 * await Blog.start();
 * await Blog.repositories.Users.create({ name: "Ana" });
 * await Blog.stop();
 * ```
 */
export function applicationOf<
	const Name extends string,
	const Extended extends readonly AnyApplication[] = readonly [],
	const Properties extends ApplicationCollections["properties"] = Record<
		never,
		never
	>,
	const Blueprints extends ApplicationCollections["blueprints"] = Record<
		never,
		never
	>,
	const Records extends ApplicationCollections["records"] = Record<
		never,
		never
	>,
	const Entities extends ApplicationCollections["entities"] = Record<
		never,
		never
	>,
	const Environments extends ApplicationCollections["environments"] = Record<
		never,
		never
	>,
	const Repositories extends ApplicationCollections["repositories"] = Record<
		never,
		never
	>,
	const UseCases extends ApplicationCollections["useCases"] = Record<
		never,
		never
	>,
	const Commands extends ApplicationCollections["commands"] = Record<
		never,
		never
	>,
	const Outputs extends ApplicationCollections["outputs"] = Record<
		never,
		never
	>,
	const Exceptions extends ApplicationCollections["exceptions"] = Record<
		never,
		never
	>,
	Services extends ServiceFactories = Record<never, never>,
	const Jobs extends JobCollection = Record<never, never>,
	const Schedules extends ScheduleCollection = Record<never, never>,
>(
	settings: ApplicationSettings<
		Name,
		Extended,
		{
			properties: Properties;
			blueprints: Blueprints;
			records: Records;
			entities: Entities;
			environments: Environments;
			repositories: Repositories;
			useCases: UseCases;
			commands: Commands;
			outputs: Outputs;
			exceptions: Exceptions;
		},
		Services,
		Jobs,
		Schedules
	>,
): IApplication<
	Name,
	MergedCollections<
		{
			properties: Properties;
			blueprints: Blueprints;
			records: Records;
			entities: Entities;
			environments: Environments;
			repositories: Repositories;
			useCases: UseCases;
			commands: Commands;
			outputs: Outputs;
			exceptions: Exceptions;
		},
		Extended
	>,
	MergedServices<Services, Extended>,
	JobHandles<Jobs, Commands & InheritedCommands<Extended>> &
		InheritedJobs<Extended>,
	ScheduleHandles<Schedules> & InheritedSchedules<Extended>
> {
	const { name } = settings ?? {};
	if (typeof name !== "string" || name === "") {
		invalid("applicationOf", "Expected a name.");
	}
	const extended = settings.extends ?? [];
	if (!Array.isArray(extended) || !extended.every(isApplication)) {
		invalid(name, "Expected `extends` to be a list of applications.");
	}
	const registry = resolve(settings);
	validate(name, registry);
	const { services, origins: serviceFrom } = servicesOf(
		name,
		settings.services,
		extended,
	);
	const hasServices = Object.keys(services).length > 0;
	validateUseCases(name, registry, services);
	validateCommands(name, registry);
	validateViews(name, registry);
	validateOutputs(name, registry);

	// The providers of `providersOf`, by key: those of the extended
	// applications (sharing their instances), then its own storage, whose
	// factories get instances of this application.
	if (
		settings.providers !== undefined &&
		!isProviderStorage(settings.providers)
	) {
		invalid(name, "Expected `providers` to be a storage made by providersOf.");
	}
	const named = new Map<string, NamedProvider>();
	const addNamed = (entry: NamedProvider) => {
		const { key } = slotEntry(entry.slot);
		const current = named.get(key);
		if (current !== undefined && current.slot !== entry.slot) {
			throw new ApplicationConflict({
				source: name,
				details: {
					reason: `The provider "${key}" is declared by different storages, in "${current.from}" and "${entry.from}".`,
					origins: [current.from, entry.from],
					declarations: [`provider ${key}`, `provider ${key}`],
				},
			});
		}
		named.set(key, entry);
	};
	for (const other of extended) {
		for (const entry of namedProviders.get(other)?.values() ?? []) {
			addNamed(entry);
		}
	}
	for (const slot of settings.providers ? slotsOf(settings.providers) : []) {
		const inherited = named.get(slotEntry(slot).key);
		if (inherited?.slot === slot) continue;
		const { value } = slotEntry(slot);
		addNamed({
			slot,
			from: name,
			instance: isProviderFactory(value)
				? deferredProvider(value, name)
				: value,
		});
	}
	// Made by `testApplicationOf` (or extending one): every provider, named,
	// default or declared by a repository, is its own.
	const test =
		(settings as { readonly [TestApplicationKey]?: TestApplicationSettings })[
			TestApplicationKey
		] ?? inherited(extended, testSettings);
	if (test !== undefined) {
		for (const [key, entry] of named) {
			named.set(key, { ...entry, instance: test.provider });
		}
	}
	const instances = new Map<object, IRepositoryProvider>(
		[...named.values()].map((entry) => [entry.slot, entry.instance]),
	);
	// What repositories are bound with: in a test application, the providers
	// they declare are replaced too.
	const bindingInstances = new Map(instances);
	if (test !== undefined) {
		for (const entry of registry.repositories.values()) {
			const declared = (inspectRepository(entry.value) as RepositoryInspection)
				.provider;
			if (declared !== undefined && !isProviderSlot(declared)) {
				bindingInstances.set(declared, test.provider);
			}
		}
	}
	const instanceOf = (slot: ProviderSlot, holder: string) => {
		const instance = instances.get(slot);
		if (instance === undefined) {
			throw new UnregisteredApplicationReference({
				source: name,
				details: {
					holder,
					reference: `provider "${slotEntry(slot).key}"`,
				},
			});
		}
		return instance;
	};
	for (const entry of registry.repositories.values()) {
		const declared = (inspectRepository(entry.value) as RepositoryInspection)
			.provider;
		if (isProviderSlot(declared)) {
			instanceOf(declared, `repository "${entry.name}"`);
		}
	}

	const inheritedFrom =
		settings.provider === undefined
			? [...extended].reverse().find((other) => other.provider)
			: undefined;
	const declaredProvider: unknown =
		test?.provider ?? settings.provider ?? inheritedFrom?.provider;
	if (declaredProvider !== undefined && typeof declaredProvider !== "object") {
		invalid(name, "Expected `provider` to be a repository provider.");
	}
	const defaultSlot: ProviderSlot | undefined = isProviderSlot(declaredProvider)
		? declaredProvider
		: inheritedFrom === undefined || test !== undefined
			? undefined
			: defaultSlots.get(inheritedFrom);
	// A provider of `providerFrom` is made on start: until then the
	// repositories are bound to one that forwards to it once it exists.
	const provider: IRepositoryProvider | undefined =
		defaultSlot !== undefined
			? instanceOf(defaultSlot, "the application")
			: isProviderFactory(declaredProvider)
				? deferredProvider(declaredProvider, name)
				: (declaredProvider as IRepositoryProvider | undefined);
	// Every provider it makes or closes: the default first, then the named ones.
	const allProviders = [
		...new Set(
			[provider, ...instances.values()].filter(
				(value): value is IRepositoryProvider => value !== undefined,
			),
		),
	];
	{
		const registered = new Set(
			[...registry.environments.values()].map((entry) => entry.key),
		);
		const holderOf = (instance: IRepositoryProvider) => {
			const entry = [...named.values()].find(
				(candidate) => candidate.instance === instance,
			);
			return entry === undefined || instance === provider
				? "the provider"
				: `provider "${slotEntry(entry.slot).key}"`;
		};
		for (const instance of allProviders) {
			for (const environment of deferredEnvironments(instance)) {
				if (registered.has(environment)) continue;
				throw new UnregisteredApplicationReference({
					source: name,
					details: {
						holder: holderOf(instance),
						reference: "an environment",
					},
				});
			}
		}
	}

	// The log: its own, else the one of the last extended application with one.
	const declaredLog: LogSettings | LogFactory | undefined =
		settings.log ?? inherited(extended, logSettings);
	const log = declaredLog === undefined ? undefined : applicationLogger(name);
	// A `log` of `logFrom` is made on start; until then nothing is written.
	if (declaredLog !== undefined && !isLogFactory(declaredLog)) {
		log?.set(checkLogSettings(declaredLog));
	}
	const logger = log?.logger;
	// The tracer, the same way: its own, else the one of the last extended one.
	const tracer: ITracer | undefined =
		settings.trace === undefined
			? inherited(extended, traceSettings)
			: checkTracer(settings.trace);
	// The runtime services: those of the extended applications, in order, then its own.
	if (settings.runtime !== undefined) {
		const problem = runtimeServicesProblem(settings.runtime);
		if (problem !== undefined) invalid(name, `runtime: ${problem}`);
	}
	const runtime = applicationRuntimeOf(
		extended.map((application) => runtimeSettings.get(application)),
		settings.runtime,
	);
	const { publishers: givenPublishers, origins } = publishersOf(
		name,
		settings.publishers,
		extended,
	);
	const hasPublishers = Object.keys(givenPublishers).length > 0;
	const declaredFlags = flagsOf(name, settings, extended, [
		...registry.useCases.values(),
	]);
	for (const entry of registry.commands.values()) {
		for (const key of eventPolicyPublishersOf(
			(entry.value as AnyCommand).events,
		)) {
			if (!Object.hasOwn(givenPublishers, key)) {
				throw new UnregisteredApplicationReference({
					source: name,
					details: {
						holder: `command "${entry.name}"`,
						reference: `publisher "${key}"`,
					},
				});
			}
		}
	}
	const delivery = deliveryOf(
		name,
		settings.delivery,
		extended,
		registry.repositories.values(),
	);
	const entities = [...registry.entities.values()];
	const formulaSubscriptions = withFormulaDeclarations(
		name,
		"subscription",
		settings.subscriptions,
		entities,
		[...registry.commands.values()],
		extended,
	);
	const formulaJobs = withFormulaDeclarations(
		name,
		"job",
		settings.jobs,
		entities,
		[...registry.commands.values()],
		extended,
	);
	const formulaParts = [formulaSubscriptions.parts, formulaJobs.parts];
	const subscriptions = applicationSubscriptionsOf(
		name,
		formulaSubscriptions.declared,
		extended,
		{
			entities: registry.entities,
			commands: registry.commands,
			delivery: delivery !== undefined,
		},
	);
	const idempotency = idempotencyOf(
		name,
		settings.idempotency,
		extended,
		registry.repositories.values(),
	);
	const audit = auditOfApplication(name, settings.audit, extended, [
		...registry.repositories.values(),
	]);
	const jobs = jobsOf({
		source: name,
		jobs: formulaJobs.declared,
		queues: settings.queues,
		delivery,
		extended,
		useCases: registry.useCases.values(),
		commands: registry.commands.values(),
		test: test !== undefined,
	});
	checkEventQueues(
		jobs.settings,
		[...registry.commands.values()].map(({ value }) => value as AnyCommand),
		subscriptions?.list ?? [],
		(reason) => invalid(name, reason),
	);
	checkTeamJobs(registry.useCases.values(), jobs.jobs, (reason) => {
		throw new InvalidApplicationDeclaration({
			source: name,
			details: { reason },
		});
	});
	const schedules = schedulesOf({
		source: name,
		schedules: settings.schedules,
		extended,
		jobs: jobs.jobs,
	});
	// What it replaces, made by `app.with`: its own and inherited.
	const replaced = replacedOf(
		extended,
		(settings as { readonly [ReplacedKey]?: Replaced })[ReplacedKey],
	);
	checkDeliveryReplaced(name, delivery, replaced?.repositories);
	checkIdempotencyReplaced(name, idempotency, replaced?.repositories);
	checkAuditReplaced(name, audit, replaced?.repositories);
	const replacedEnvironments = new Map<
		object,
		Readonly<Record<string, unknown>>
	>(
		[...(replaced?.environments ?? [])].map(([environment, { value }]) => [
			environment,
			value,
		]),
	);
	// What every use case it binds carries to its calls: the repositories
	// and environments replaced, under those a call replaces itself.
	const useCaseReplacements: ApplicationReplacements | undefined =
		replaced === undefined ||
		(replaced.repositories.size === 0 && replacedEnvironments.size === 0)
			? undefined
			: {
					replacements: new Map(
						[...replaced.repositories].map(([key, { value }]) => [key, value]),
					),
					environments: replacedEnvironments,
				};
	// Use cases, commands and outputs are rebound for a provider, a logger,
	// publishers, a delivery or replacements. Repositories are bound for a provider, its
	// own or one of `providersOf`.
	const bindsProviders = provider !== undefined || instances.size > 0;
	// A registered repository that declares parents: the repositories are
	// bound, so that each parent learns its children without its declaration
	// changing.
	const hasParents = [...registry.repositories.values()].some(
		(entry) =>
			Object.keys(
				(inspectRepository(entry.value) as RepositoryInspection).parents,
			).length > 0,
	);
	// The use cases that count run with a counter of this application, unless
	// something gives one: two applications of a process never share a count.
	const countingRuntime = [
		...[...registry.useCases.values()].map(({ value }) => value),
		...[...registry.commands.values()].flatMap(({ value }) =>
			Object.values((value as AnyCommand).useCases),
		),
	].some((UseCase) => reachesCounted(UseCase as AnyUseCaseClass))
		? Object.freeze({
				...runtime,
				[DefaultCounterKey]: memoryCounter(),
				[CountingApplicationKey]: name,
			})
		: undefined;
	// A readiness check gets the providers of the application that binds it.
	const needsReadiness = [
		...[...registry.useCases.values()].map(({ value }) => value),
		...[...registry.commands.values()].flatMap(({ value }) =>
			Object.values((value as AnyCommand).useCases),
		),
	].some((UseCase) => reachesReadiness(UseCase as AnyUseCaseClass));
	const rebinds =
		needsReadiness ||
		bindsProviders ||
		hasParents ||
		logger !== undefined ||
		tracer !== undefined ||
		runtime !== undefined ||
		countingRuntime !== undefined ||
		hasPublishers ||
		delivery !== undefined ||
		idempotency !== undefined ||
		audit !== undefined ||
		declaredFlags !== undefined ||
		hasServices ||
		replaced !== undefined;

	const collection = (key: ApplicationCollectionKey) =>
		Object.freeze(
			Object.fromEntries(
				[...registry[key].values()].map((entry) => [entry.name, entry.value]),
			),
		);

	const bound = new Map<unknown, unknown>();
	const boundByState = new Map<object, unknown>();
	const repositories: Record<string, unknown> = {};
	// What `app.repositories` shows: a replaced one with its fake methods.
	const shownRepositories: Record<string, unknown> = {};
	const environmentsOfProviders =
		replacedEnvironments.size === 0 ? undefined : replacedEnvironments;
	for (const entry of registry.repositories.values()) {
		// With only a `runtime` (or replaced environments), the declaration
		// stays usable: it reads the same store.
		const repository = bindsProviders
			? bindRepository(
					entry.value as object,
					provider,
					bindingInstances,
					{
						application: name,
						key: entry.name,
						logger,
						// A test application leaves the declarations to the application it extends.
						claim: test === undefined,
					},
					runtime,
					environmentsOfProviders,
				)
			: runtime !== undefined ||
					environmentsOfProviders !== undefined ||
					hasParents ||
					audit !== undefined
				? bindRepository(
						entry.value as object,
						undefined,
						undefined,
						undefined,
						runtime,
						environmentsOfProviders,
					)
				: entry.value;
		const fake = replaced?.repositories.get(entry.key)?.value;
		const shown =
			fake === undefined
				? repository
				: replacedRepositoryOf(repository as object, fake);
		// Registered by an application: strict mode leaves its writes alone,
		// unless the strict application binds it.
		if (test === undefined) markRegisteredRepository(entry.key);
		bound.set(entry.value, shown);
		boundByState.set(entry.key, repository);
		repositories[entry.name] = repository;
		shownRepositories[entry.name] = shown;
		// A provider made on start is checked once it exists.
		const through = providerOfRepository(repository);
		if (
			through !== undefined &&
			!isDeferredProvider(through) &&
			(inspectRepository(repository) as RepositoryInspection).actions.includes(
				"create",
			)
		) {
			assertGeneratedIds(
				name,
				(inspectRepository(repository) as RepositoryInspection).entity,
				through,
			);
			assertSequences(
				name,
				(inspectRepository(repository) as RepositoryInspection).entity,
				through,
			);
		}
	}
	const publishers = publishersOver(
		givenPublishers,
		(repository) =>
			(bound.get(repository) ??
				boundByState.get(repositoryDeclarationOf(repository) ?? repository)) as
				| object
				| undefined,
	);
	// A test application may give one provider to repositories that had two.
	if (test === undefined) {
		assertSharedCounters(
			name,
			Object.entries(repositories).map(([key, repository]) => ({
				name: key,
				inspection: inspectRepository(repository) as RepositoryInspection,
				provider: providerOfRepository(repository),
			})),
		);
	}

	// Each parent gets the registered repositories that declare it: what its
	// delete cascades to, or is restricted by.
	if (hasParents) {
		const children = new Map<object, RepositoryChild[]>();
		for (const entry of registry.repositories.values()) {
			const info = inspectRepository(entry.value) as RepositoryInspection;
			for (const [key, parent] of Object.entries(info.parents)) {
				const list = children.get(parent.repository) ?? [];
				list.push({
					repository: boundByState.get(entry.key) as object,
					key,
					onDelete: parent.onDelete,
				});
				children.set(parent.repository, list);
			}
		}
		for (const [declaration, list] of children) {
			const { actions } = declaration as {
				readonly actions: readonly string[];
			};
			if (actions.includes("deleteMany")) {
				invalid(
					name,
					`"deleteMany" of ${recordNameOf(declaration)} does not reach the children of what it deletes, and other repositories name it in parents: read them with findMany and delete each.`,
				);
			}
			setRepositoryChildren(boundByState.get(declaration) as object, list);
		}
	}
	bindAudit(name, audit, repositories);
	// The keys of a team, for the use case that makes one.
	for (const entry of registry.repositories.values()) {
		const { entity } = inspectRepository(entry.value) as RepositoryInspection;
		const keys = teamOfMembers(entity)?.keys;
		const bound =
			keys && boundByState.get(repositoryDeclarationOf(keys) as object);
		if (bound) {
			bindKeysOfTeam(boundByState.get(entry.key) as object, bound as object);
		}
	}
	/**
	 * Whether a delete of `repository` can be refused: a repository below it,
	 * through those it cascades to, restricts the delete.
	 */
	const restrictsDelete = (
		repository: unknown,
		seen = new Set<unknown>(),
	): boolean => {
		for (const child of findState(repository)?.children ?? []) {
			if (child.onDelete === "restrict") return true;
			if (seen.has(child.repository)) continue;
			seen.add(child.repository);
			if (restrictsDelete(child.repository, seen)) return true;
		}
		return false;
	};

	// The flags, read through the repository this application binds.
	const flags = declaredFlags && {
		...declaredFlags,
		provider: boundFlagProvider(declaredFlags.provider, boundByState),
	};

	// What stores and runs its jobs, over the use cases and commands bound below.
	const runner =
		delivery === undefined || jobs.jobs.size === 0
			? undefined
			: jobRunnerOf({
					source: name,
					jobs: jobs.jobs,
					queues: jobs.settings,
					repository: boundByState.get(delivery.state) as DeliveryRepository,
					runtime,
					boundUseCase: (useCase) =>
						boundUseCaseOf.get(useCase) as AnyUseCaseClass,
					boundCommand: (command) => boundCommandOf.get(command) as AnyCommand,
				});
	const scheduler =
		runner === undefined || schedules.size === 0
			? undefined
			: schedulerOf(schedules, runner, runtime);

	// What a readiness check asks: the default provider, those of
	// `providersOf`, then those only a repository declares, each by name.
	const ask = async (timeoutMs: number): Promise<readonly string[]> => {
		const asked = new Map<IRepositoryProvider, string>();
		if (provider !== undefined) {
			asked.set(
				provider,
				defaultSlot === undefined ? "default" : slotEntry(defaultSlot).key,
			);
		}
		for (const [key, { instance }] of named) {
			if (!asked.has(instance)) asked.set(instance, key);
		}
		for (const [key, repository] of Object.entries(repositories)) {
			const own = providerOfRepository(repository);
			if (own !== undefined && !asked.has(own)) asked.set(own, key);
		}
		const answers = await Promise.all(
			[...asked].map(async ([instance, key]) =>
				(await pingProvider(instance, timeoutMs)) ? undefined : key,
			),
		);
		const failed = answers.filter((key) => key !== undefined);
		if (failed.length > 0) {
			logger?.warn("readiness.failed", { failed });
		}
		return failed;
	};
	// A result is kept for a moment, so that /ready, which is public, asks the
	// providers once a second at most however often it is called.
	const results = new Map<
		number,
		{ until: number; failed: Promise<readonly string[]> }
	>();
	const readiness = async (timeoutMs: number): Promise<readonly string[]> => {
		if (!started) {
			results.clear();
			return ["application"];
		}
		const held = results.get(timeoutMs);
		if (held !== undefined && performance.now() < held.until) {
			return held.failed;
		}
		const next = { until: Number.POSITIVE_INFINITY, failed: ask(timeoutMs) };
		results.set(timeoutMs, next);
		void next.failed.then(() => {
			next.until = performance.now() + READINESS_KEPT_MS;
		});
		return next.failed;
	};

	// A use case is bound once: a subclass whose dependencies are the bound
	// repositories and the bound use cases, never mutating the declared class.
	const boundUseCases = new Map<AnyUseCaseClass, AnyUseCaseClass>();
	const bindUseCase = (UseCase: AnyUseCaseClass): AnyUseCaseClass => {
		if (!rebinds) return UseCase;
		const done = boundUseCases.get(UseCase);
		if (done) return done;
		const Declared = UseCase as unknown as new (...args: never[]) => object;
		class Bound extends Declared {}
		Object.defineProperty(Bound, "name", { value: Declared.name });
		// Replaced by `app.with`: the function runs in place of `execute`,
		// its response checked as that of `execute` is.
		const fake = replaced?.useCases.get(UseCase)?.value;
		if (fake !== undefined) {
			Object.defineProperty(Bound.prototype, "execute", {
				value(this: { readonly input: unknown }) {
					return fake(this.input);
				},
				writable: true,
				configurable: true,
			});
		}
		boundUseCases.set(UseCase, Bound as unknown as AnyUseCaseClass);
		// A `replace` names the declared use case: it replaces the bound one too.
		markBoundUseCase(Bound as unknown as AnyUseCaseClass, UseCase);
		if (asksReadiness(UseCase)) setReadinessProbe(Bound, readiness);
		if (keepsWrites(UseCase)) keepWrites(Bound);
		const dependencies = Object.fromEntries(
			Object.entries(UseCase.dependencies).map(([key, dependency]) => [
				key,
				isUseCaseClass(dependency)
					? bindUseCase(dependency)
					: isEnvironment(dependency) ||
							isLoggerDeclaration(dependency) ||
							isCurrentDeliveryDeclaration(dependency) ||
							isJobReference(dependency) ||
							isService(dependency)
						? dependency
						: (boundByState.get(
								(inspectRepository(dependency) as RepositoryInspection).state,
							) ?? dependency),
			]),
		);
		Object.defineProperty(Bound, "dependencies", {
			value: Object.freeze(dependencies),
		});
		// A step deleting through a repository a child restricts can end in
		// `RepositoryDeleteRestricted`, and one that writes many rows in
		// `RepositoryLimitExceeded`: listed with its errors (an output answers
		// each with 409).
		const steps = everyStep(interpretedStepsOf(UseCase) ?? []);
		const thrown = [
			...(hasParents &&
			steps.some(
				([, step]) =>
					typeof step.delete === "string" &&
					restrictsDelete(dependencies[step.delete]),
			)
				? [RepositoryDeleteRestricted]
				: []),
			...(steps.some(([, step]) => manyKindOf(step) !== undefined)
				? [RepositoryLimitExceeded]
				: []),
		].filter((error) => !UseCase.errors.includes(error));
		if (thrown.length > 0) {
			Object.defineProperty(Bound, "errors", {
				value: Object.freeze([...UseCase.errors, ...thrown]),
			});
		}
		if (logger)
			Object.defineProperty(Bound, ApplicationLoggerKey, { value: logger });
		if (tracer)
			Object.defineProperty(Bound, ApplicationTracerKey, { value: tracer });
		const boundRuntime =
			countingRuntime !== undefined && countsCalls(UseCase)
				? countingRuntime
				: runtime;
		if (boundRuntime)
			Object.defineProperty(Bound, ApplicationRuntimeKey, {
				value: boundRuntime,
			});
		if (test?.strict)
			Object.defineProperty(Bound, StrictWritesKey, {
				value: () => runningStrictWrites,
			});
		if (runner)
			Object.defineProperty(Bound, ApplicationJobsKey, {
				value: runner.enqueue,
			});
		if (hasServices)
			Object.defineProperty(Bound, ApplicationServicesKey, { value: services });
		if (flags)
			Object.defineProperty(Bound, ApplicationFlagsKey, { value: flags });
		if (useCaseReplacements)
			Object.defineProperty(Bound, ApplicationReplacementsKey, {
				value: useCaseReplacements,
			});
		return Bound as unknown as AnyUseCaseClass;
	};
	const useCases: Record<string, unknown> = {};
	const boundUseCaseOf = new Map<unknown, unknown>();
	for (const entry of registry.useCases.values()) {
		const bound = bindUseCase(entry.value as AnyUseCaseClass);
		boundUseCaseOf.set(entry.value, bound);
		useCases[entry.name] = bound;
	}
	const refusedInclude = boundIncludeRefusal(
		Object.values(useCases) as AnyUseCaseClass[],
	);
	if (refusedInclude !== undefined) invalid(name, refusedInclude);

	// With a provider a command is rebuilt over the bound use cases, with the
	// same settings, and its transaction check runs now, on the bound providers.
	const commands: Record<string, unknown> = {};
	const boundCommandOf = new Map<unknown, unknown>();
	for (const entry of registry.commands.values()) {
		const declared = entry.value as AnyCommand;
		const rebuilt = !rebinds
			? declared
			: commandOf({
					name: declared.commandName,
					description: declared.description,
					tags: declared.tags,
					context: declared.context,
					useCases: Object.fromEntries(
						Object.entries(declared.useCases).map(([op, UseCase]) => [
							op,
							boundUseCaseOf.get(UseCase) as AnyUseCaseClass,
						]),
					),
					transaction: declared.transaction,
					environmentDependencies: declared.environments,
					events: declared.events,
					onEventError: declared.onEventError,
				} as never);
		bindOutbox(
			rebuilt,
			delivery && (boundByState.get(delivery.state) as object),
		);
		subscribeCommand(
			name,
			rebuilt,
			subscriptions,
			delivery && (boundByState.get(delivery.state) as object),
		);
		bindIdempotentOperations(
			rebuilt,
			idempotency,
			idempotency && (boundByState.get(idempotency.state) as object),
			name,
		);
		if (bindsProviders || delivery !== undefined || idempotency !== undefined) {
			verifyCommand(rebuilt);
		}
		auditCommand(rebuilt, audit);
		if (hasPublishers) bindPublishers(rebuilt, publishers);
		boundCommandOf.set(entry.value, rebuilt);
		commands[entry.name] = rebuilt;
	}

	// With a provider an output is rebuilt over the bound commands, with the
	// same name, statuses and stages (the transforms run again on them).
	const outputs: Record<string, unknown> = {};
	const followsLive = [...registry.outputs.values()].some((entry) =>
		servesLive(entry.value as AnyOutput),
	);
	const liveOfQueries = () => liveQueriesOf(registry);
	const boundOutputOf = new Map<unknown, unknown>();
	for (const entry of registry.outputs.values()) {
		const declared = entry.value as AnyOutput;
		const rebuilt = !rebinds
			? declared
			: outputOf({
					name: declared.outputName,
					commands: declared.commands.map(
						(command) => boundCommandOf.get(command) as AnyCommand,
					),
					statuses: declared.statuses,
					...(declared.access === undefined ? {} : { access: declared.access }),
					pipe: declared.stages,
				});
		// A sink that names a repository (auth.check, auth.apiKey, auth.team) reads the one this
		// application registers under that name, bound as its use cases are.
		const served =
			readsRepositories(declared) || followsLive
				? servedOutputOf(rebuilt as AnyOutput, {
						repositories: Object.freeze({ ...shownRepositories }),
						publishers,
						live: liveOfQueries,
						...(delivery === undefined
							? {}
							: {
									storedEvents: storedEventsOf(
										boundByState.get(delivery.state) as DeliveryRepository,
										delivery.retentionMs,
									),
								}),
					})
				: rebuilt;
		boundOutputOf.set(entry.value, served);
		outputs[entry.name] = served;
	}

	const environmentEntries = [...registry.environments.values()];
	const registeredEnvironments = new Set<unknown>(
		environmentEntries.map((entry) => entry.value),
	);
	const deliveries =
		delivery === undefined
			? withoutDeliveries(name)
			: applicationDeliveriesOf({
					source: name,
					repository: boundByState.get(delivery.state) as DeliveryRepository,
					retention: delivery.retentionMs,
					declared: withSubscriptionQueues(subscriptions, jobs.settings),
					...(scheduler === undefined
						? {}
						: { beforeDrain: scheduler.beforeDrain }),
					publishers,
					targets: {
						subscription: subscriptionTargets(subscriptions, commands),
						...(runner === undefined ? {} : { job: runner.targetOf }),
					},
					commands: [...registry.commands.values()].map(
						(entry) => entry.value as AnyCommand,
					),
					logger,
					tracer,
					runtime,
					isStopping: () => stops > 0 && (holding > 0 || !started),
					checkReady: () => checkFormulaDeclarations(name, formulaParts),
				});
	const queues = applicationQueuesOf({
		source: name,
		queues: jobs.settings,
		runOf: runner?.runOf ?? (() => undefined),
		messages: messageQueuesOf(
			Object.entries(outputs) as [string, AnyOutput][],
			jobs.settings,
			jobs.jobs.values(),
			(reason) => invalid(name, reason),
		),
		logger,
		tracer,
		runtime,
		isStopping: () => stops > 0 && (holding > 0 || !started),
		checkReady: () => checkFormulaDeclarations(name, formulaParts),
	});
	const context: ApplicationContext = Object.freeze({
		name,
		env(environment: AnyEnvironment) {
			if (!registeredEnvironments.has(environment)) {
				throw new UnregisteredApplicationReference({
					source: name,
					details: { holder: "the context", reference: "an environment" },
				});
			}
			return replacedEnvironments.get(environment) ?? environment.load();
		},
		logger: logger ?? silentLogger,
	}) as ApplicationContext;

	let starting: Promise<unknown> | undefined;
	/** Resolves once every `stop()` under way let go of what a start made. */
	let stopping: Promise<unknown> | undefined;
	/** The `stop()` calls that have not let go yet, and those that have not ended. */
	let holding = 0;
	let stops = 0;
	let started = false;
	// In strict mode, ends the check of writes once it stops.
	let leaveStrict: (() => void) | undefined;
	// In strict mode, the check while it runs, for its use cases.
	let runningStrictWrites: StrictWrites | undefined;
	const start = async (lock: unknown) => {
		checkFormulaDeclarations(name, formulaParts);
		if (lock !== undefined) {
			if (!isLock(lock)) {
				invalid(
					name,
					"Expected lock to be a schema lock ({ lockVersion: 1, entities }).",
				);
			}
			const problems = schemaLockProblemsOf(
				lock,
				schemaLockOf(application.describe()),
			);
			if (problems.length > 0) {
				throw new SchemaLockMismatch({ source: name, details: { problems } });
			}
		}
		// Every environment at once, so one start reports all that is missing.
		const failures: Record<string, string[]> = {};
		let cause: unknown;
		for (const entry of environmentEntries) {
			// Replaced by `app.with`: checked by its blueprint already.
			if (replacedEnvironments.has(entry.value as object)) continue;
			try {
				(entry.value as AnyEnvironment).load();
			} catch (error) {
				if (!(error instanceof Exception) || !error.is(InvalidEnvironment)) {
					throw error;
				}
				cause ??= error;
				failures[entry.name] = [
					...((
						error.find(InvalidEnvironment)?.details as
							| { keys?: string[] }
							| undefined
					)?.keys ?? []),
				];
			}
		}
		if (Object.keys(failures).length > 0) {
			throw new InvalidApplicationEnvironment({
				source: name,
				details: { environments: failures },
				cause,
			});
		}
		await checkCiphers(Object.values(repositories));
		// The log first, so that whoever makes the provider can log.
		if (isLogFactory(declaredLog)) {
			log?.set(checkLogSettings(await declaredLog.create(context)));
		}
		warnUndeclaredEvents(subscriptions, logger);
		for (const instance of allProviders) {
			if (!isDeferredProvider(instance)) continue;
			const made = (await startDeferred(
				instance,
				context,
			)) as IRepositoryProvider;
			checkTransactions(
				name,
				made,
				Object.entries(commands)
					.filter(
						([, command]) =>
							(command as AnyCommand).transaction &&
							commandTransactionProvider(command as object) === instance,
					)
					.map(([key]) => key),
			);
			checkIncludes(
				name,
				made,
				includesOf(Object.values(useCases) as AnyUseCaseClass[]).filter(
					({ repository }) => repository.provider === instance,
				),
			);
			checkLocks(
				name,
				made,
				locksOf(Object.values(useCases) as AnyUseCaseClass[]).filter(
					({ repository }) => repository.provider === instance,
				),
			);
			checkCapabilities(
				name,
				made,
				Object.entries(repositories)
					.filter(
						([, repository]) => providerOfRepository(repository) === instance,
					)
					.map(([key, repository]) => ({
						key,
						actions: (inspectRepository(repository) as RepositoryInspection)
							.actions,
					})),
			);
			for (const [key, repository] of Object.entries(repositories)) {
				if (providerOfRepository(repository) !== instance) continue;
				const inspection = inspectRepository(
					repository,
				) as RepositoryInspection;
				if (inspection.actions.includes("create")) {
					assertGeneratedIds(name, inspection.entity, made);
					assertSequences(name, inspection.entity, made);
				}
				if (inspection.scope !== undefined) assertScopes(key, made);
				assertLocalizedIndexes(
					key,
					inspection.entity,
					inspection.indexes,
					made,
				);
			}
		}
		results.clear();
		started = true;
	};

	/** Undoes what a start made, at once, and gives what closes its providers. */
	const letGo = (): (() => Promise<void>)[] => {
		started = false;
		leaveStrict?.();
		leaveStrict = undefined;
		if (startedApplication() === application) setStartedApplication(undefined);
		return allProviders.map(releaseProvider);
	};
	/** Forgets the log made on start, unless another start came after. */
	const forgetLog = () => {
		if (isLogFactory(declaredLog) && starting === undefined)
			log?.set(undefined);
	};

	const stopApplication = async (
		wasStarting: Promise<unknown> | undefined,
		end: () => void,
	) => {
		try {
			let closes: (() => Promise<void>)[] = [];
			let settings: NonNullable<typeof log>["settings"];
			try {
				// Before those, the events of aborted calls, which may write to them.
				await settledAftermaths(Object.values(commands), logger);
				// First, while the providers it marks its deliveries in are open.
				await Promise.all([
					queues.stop(),
					...(delivery === undefined ? [] : [deliveries.stop()]),
				]);
				started = false;
				if (wasStarting) await wasStarting.catch(() => undefined);
				closes = letGo();
				// Those of a start that comes while the providers close are its own.
				settings = log?.settings;
			} finally {
				if (--holding === 0) stopping = undefined;
				end();
			}
			await closeAll(closes);
			await log?.flush(settings);
			forgetLog();
		} finally {
			stops--;
		}
	};

	const application = Object.freeze({
		[Kind]: "application" as const,
		name,
		extends: Object.freeze([...extended]),
		provider,
		logger: logger ?? silentLogger,
		context,
		deliveries,
		queues,
		jobs: runner?.handles ?? Object.freeze({}),
		schedules: scheduler?.handles ?? Object.freeze({}),
		...(logger ? { [ApplicationLoggerKey]: logger } : {}),
		...(tracer ? { [ApplicationTracerKey]: tracer } : {}),
		...(hasPublishers ? { [ApplicationPublishersKey]: publishers } : {}),
		// `await using app = await testApplicationOf(App)` stops it.
		...(test === undefined ? {} : { [asyncDispose]: () => application.stop() }),
		properties: collection("properties"),
		blueprints: collection("blueprints"),
		records: collection("records"),
		entities: collection("entities"),
		environments: collection("environments"),
		repositories: Object.freeze(shownRepositories),
		useCases: Object.freeze(useCases),
		commands: Object.freeze(commands),
		outputs: Object.freeze(outputs),
		exceptions: collection("exceptions"),
		useCase(useCase: unknown) {
			if (!boundUseCaseOf.has(useCase)) {
				invalid(name, "Expected a use case registered in the application.");
			}
			return boundUseCaseOf.get(useCase);
		},
		async run(
			useCase: unknown,
			input: unknown = {},
			options?: {
				readonly context?: unknown;
				readonly dependencies?: unknown;
				readonly replace?: unknown;
			},
		) {
			if (!boundUseCaseOf.has(useCase)) {
				invalid(name, "Expected a use case registered in the application.");
			}
			const Bound = boundUseCaseOf.get(useCase) as AnyUseCaseClass & {
				run(input: unknown, options: object): Promise<unknown>;
			};
			// The response only: the events are left to a command.
			return Bound.run(input, {
				context: options?.context,
				dependencies: options?.dependencies,
				replace: options?.replace,
			});
		},
		command(command: unknown) {
			if (!boundCommandOf.has(command)) {
				invalid(name, "Expected a command registered in the application.");
			}
			return boundCommandOf.get(command);
		},
		output(output: unknown) {
			if (!boundOutputOf.has(output)) {
				invalid(name, "Expected an output registered in the application.");
			}
			return boundOutputOf.get(output);
		},
		repository(repository: unknown) {
			if (!bound.has(repository)) {
				invalid(name, "Expected a repository registered in the application.");
			}
			return bound.get(repository);
		},
		extend(...others: readonly AnyApplication[]) {
			return applicationOf({
				name,
				extends: [application, ...others],
				...(provider === undefined
					? {}
					: { provider: defaultSlot ?? provider }),
				...(declaredLog === undefined ? {} : { log: declaredLog }),
				...(tracer === undefined ? {} : { trace: tracer }),
				...(runtime === undefined ? {} : { runtime }),
			} as never);
		},
		with(given: unknown, options?: unknown) {
			if (!isObjectOf(given)) {
				invalid(
					name,
					"Expected app.with to take the replacements by collection: { repositories, useCases, environments, services, publishers }.",
				);
			}
			const collections = [
				"repositories",
				"useCases",
				"environments",
				"services",
				"publishers",
			];
			for (const key of Object.keys(given)) {
				if (!collections.includes(key)) {
					invalid(
						name,
						`app.with replaces repositories, useCases, environments, services and publishers, not ${key}.`,
					);
				}
			}
			const entriesOf = (collection: string): [string, unknown][] => {
				const value = given[collection];
				if (value === undefined) return [];
				if (!isObjectOf(value)) {
					invalid(
						name,
						`Expected ${collection} of app.with to be an object of replacements by key.`,
					);
				}
				return Object.entries(value);
			};
			const unregistered = (reference: string): never => {
				throw new UnregisteredApplicationReference({
					source: name,
					details: { holder: "app.with", reference },
				});
			};
			const replacedRepositories = new Map<object, Replacement<object>>();
			for (const [key, fake] of entriesOf("repositories")) {
				const entry =
					registry.repositories.get(key) ?? unregistered(`repository "${key}"`);
				const repository = repositories[key] as object;
				if (!isObjectOf(fake)) {
					invalid(
						name,
						`repositories.${key} of app.with must be an object of some methods of the repository.`,
					);
				}
				for (const [method, implementation] of Object.entries(fake)) {
					if (
						typeof implementation !== "function" ||
						!isRepositoryMethod(repository, method)
					) {
						invalid(
							name,
							`repositories.${key}.${method} of app.with is not a method of the repository: a replacement gives some of its methods.`,
						);
					}
				}
				const lost = scopeLostBy(repository, fake);
				if (lost !== undefined) {
					invalid(name, `repositories.${key} of app.with: ${lost}`);
				}
				replacedRepositories.set(entry.key, { name: key, value: fake });
			}
			checkDeliveryReplaced(name, delivery, replacedRepositories);
			checkIdempotencyReplaced(name, idempotency, replacedRepositories);
			checkAuditReplaced(name, audit, replacedRepositories);
			checkComplete(name, options, given.repositories, (key) => {
				if (!registry.repositories.has(key)) {
					unregistered(`repository "${key}"`);
				}
				return repositories[key] as object;
			});
			const replacedUseCases = new Map<
				object,
				Replacement<(input: unknown) => unknown>
			>();
			for (const [key, fake] of entriesOf("useCases")) {
				const entry =
					registry.useCases.get(key) ?? unregistered(`use case "${key}"`);
				if (typeof fake !== "function") {
					invalid(
						name,
						`useCases.${key} of app.with must be a function of the input that gives the response.`,
					);
				}
				replacedUseCases.set(entry.value as object, {
					name: key,
					value: fake as (input: unknown) => unknown,
				});
			}
			const replacedVariables = new Map<
				object,
				Replacement<Readonly<Record<string, unknown>>>
			>();
			for (const [key, variables] of entriesOf("environments")) {
				const entry =
					registry.environments.get(key) ??
					unregistered(`environment "${key}"`);
				if (!isObjectOf(variables)) {
					invalid(
						name,
						`environments.${key} of app.with must be an object of the variables of the environment.`,
					);
				}
				const parsed = (entry.value as AnyEnvironment).blueprint.safeParse(
					variables,
				);
				if (parsed.issues) {
					throw new InvalidApplicationEnvironment({
						source: name,
						details: {
							environments: {
								[key]: [
									...new Set(
										parsed.issues.map((issue) => String(issue.path[0] ?? "")),
									),
								],
							},
						},
						cause: parsed.issues.find((issue) => issue.cause)?.cause,
					});
				}
				replacedVariables.set(entry.value as object, {
					name: key,
					value: Object.freeze(parsed.value) as Readonly<
						Record<string, unknown>
					>,
				});
			}
			const ownServices: Record<string, unknown> = {};
			for (const [key, factory] of entriesOf("services")) {
				if (!Object.hasOwn(services, key)) unregistered(`service "${key}"`);
				ownServices[key] = factory;
			}
			const ownPublishers: Record<string, unknown> = {};
			for (const [key, publisher] of entriesOf("publishers")) {
				if (!Object.hasOwn(publishers, key)) {
					unregistered(`publisher "${key}"`);
				}
				ownPublishers[key] = publisher;
			}
			const own: Replaced = {
				repositories: replacedRepositories,
				useCases: replacedUseCases,
				environments: replacedVariables,
				services: new Set(Object.keys(ownServices)),
				publishers: new Set(Object.keys(ownPublishers)),
			};
			// An application that extends this one, as `extend` makes it; its
			// services and publishers checked as those of `applicationOf` are.
			return applicationOf({
				name,
				extends: [application],
				...(provider === undefined
					? {}
					: { provider: defaultSlot ?? provider }),
				...(declaredLog === undefined ? {} : { log: declaredLog }),
				...(tracer === undefined ? {} : { trace: tracer }),
				...(runtime === undefined ? {} : { runtime }),
				...(Object.keys(ownServices).length === 0
					? {}
					: { services: ownServices }),
				...(Object.keys(ownPublishers).length === 0
					? {}
					: { publishers: ownPublishers }),
				[ReplacedKey]: own,
			} as never);
		},
		describe: () =>
			describeRegistry(
				name,
				extended,
				registry,
				defaultSlot !== undefined
					? referenceOf(defaultSlot)
					: provider === undefined
						? undefined
						: providerDescriptionOf(provider),
				named,
				isLogFactory(declaredLog) ? "opaque" : log?.settings,
				origins,
				serviceFrom,
				services,
				tracer !== undefined,
				runtime,
				replaced,
				delivery,
				subscriptions,
				idempotency,
				audit,
				jobs,
				schedules,
				declaredFlags,
			),
		get started() {
			return started;
		},
		migrate(options: SchemaMigrationOptions) {
			return migrateApplication(
				{
					name,
					entities: new Map(
						[...registry.entities.values()].map((entry) => [
							entry.name,
							entry.value as object,
						]),
					),
					repositories: Object.values(repositories) as object[],
					describe: () => application.describe(),
				},
				options,
			);
		},
		start(
			options: { replace?: boolean; register?: boolean; lock?: unknown } = {},
		) {
			const { replace = false, register = true, lock } = options ?? {};
			// In strict mode, the check is entered here, synchronously, so that
			// it covers the async context of the caller (the test).
			const strictWrites =
				starting === undefined && test?.strict
					? strictWritesOf(name)
					: undefined;
			if (starting !== undefined) return starting;
			const before = stopping;
			const own: Promise<unknown> = (async () => {
				// A stop would let go of what this start makes.
				if (before !== undefined) await before;
				if (register) {
					const current = startedApplication();
					if (current !== undefined && current !== application) {
						if (!replace) {
							throw new ApplicationAlreadyStarted({
								source: name,
								details: { current: current.name, attempted: name },
							});
						}
						await current.stop();
					}
				}
				await start(lock);
				if (register) setStartedApplication(application as never);
				if (strictWrites !== undefined) {
					leaveStrict?.();
					strictWrites.start(
						[...registry.repositories.values()].map((entry) => entry.key),
					);
					runningStrictWrites = strictWrites;
					leaveStrict = () => {
						strictWrites.stop();
						if (runningStrictWrites === strictWrites) {
							runningStrictWrites = undefined;
						}
					};
				}
			})().then(
				() => application,
				async (error: unknown) => {
					const closes = allProviders
						.filter(isDeferredProvider)
						.map(releaseProvider);
					// Unless a stop took its place, and another start came after.
					if (starting === own) starting = undefined;
					await closeAll(closes);
					forgetLog();
					throw error;
				},
			);
			starting = own;
			return own;
		},
		stop() {
			// Before anything else: a start from now on is another one.
			const wasStarting = starting;
			starting = undefined;
			stops++;
			holding++;
			// Not made of the promise it returns: a failure that nobody awaits
			// stays an unhandled rejection.
			let end = () => {};
			const ended = new Promise<void>((resolve) => {
				end = resolve;
			});
			stopping = Promise.all([stopping, ended]);
			return stopApplication(wasStarting, end);
		},
		get(declaration: unknown) {
			if (isEnvironment(declaration)) {
				if (!registeredEnvironments.has(declaration)) {
					invalid(
						name,
						"Expected an environment registered in the application.",
					);
				}
				return replacedEnvironments.get(declaration) ?? declaration.load();
			}
			if (isCommand(declaration)) return application.command(declaration);
			if (isOutput(declaration)) return application.output(declaration);
			if (isUseCaseClass(declaration)) return application.useCase(declaration);
			if (isRepository(declaration)) {
				return application.repository(declaration);
			}
			if (isProviderSlot(declaration)) {
				const instance = instances.get(declaration);
				if (instance === undefined) {
					invalid(
						name,
						"Expected a provider of a storage registered in the application.",
					);
				}
				return instance;
			}
			return invalid(
				name,
				"Expected a repository, use case, command, output, environment or provider registered in the application.",
			);
		},
	});
	internals.set(application, registry);
	namedProviders.set(application, named);
	if (defaultSlot !== undefined) defaultSlots.set(application, defaultSlot);
	if (declaredLog !== undefined) logSettings.set(application, declaredLog);
	if (tracer !== undefined) traceSettings.set(application, tracer);
	if (declaredFlags !== undefined) flagSettings.set(application, declaredFlags);
	if (runtime !== undefined) runtimeSettings.set(application, runtime);
	if (replaced !== undefined) replacedSettings.set(application, replaced);
	if (test !== undefined) testSettings.set(application, test);
	setDelivery(application, delivery);
	setSubscriptions(application, subscriptions);
	setIdempotency(application, idempotency);
	setAudit(application, audit);
	setJobs(application, jobs);
	setSchedules(application, schedules);
	publisherOrigins.set(application, Object.freeze(origins));
	serviceSettings.set(application, services);
	setFormulaDeclarations(application, formulaParts);
	serviceOrigins.set(application, Object.freeze(serviceFrom));
	return application as never;
}
