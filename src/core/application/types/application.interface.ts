import type {
	AnyBlueprint,
	BlueprintInput,
	IBlueprint,
} from "../../blueprint/types/blueprint.interface";
import type { AnyCommand } from "../../command/types/command.interface";
import type { DeliveryEngine } from "../../delivery/types/engine.interface";
import type { QueueConsumer } from "../../delivery/types/queue.interface";
import type {
	EntityDuration,
	EntityExpires,
} from "../../entity/types/entity.interface";
import type {
	AnyEnvironment,
	EnvironmentValue,
} from "../../environment/environment";
import type {
	EventPolicyDescription,
	IEventPublisher,
} from "../../event-policy/types/event-policy.interface";
import type { ExceptionLayers } from "../../exception/enums/exception-layers";
import type { AnyFlag, FlagProvider } from "../../flags/types/flags.interface";
import type {
	FormulaDescriptor,
	FormulaOrigin,
	FormulaReplaced,
} from "../../formula/types/formula.interface";
import type { ILogger, LogLevel, LogSettings } from "../../logger/logger";
import type {
	AnyOutput,
	StageDescription,
} from "../../output/types/output.interface";
import type {
	BlueprintPresentation,
	EntityPresentation,
	UseCasePresentation,
} from "../../presentation/types/presentation.interface";
import type { RecordPluginDescriptor } from "../../record/types/plugin.interface";
import type {
	ProviderDescription,
	RepositoryIndex,
	RepositoryScans,
} from "../../repository/types/query.interface";
import type {
	AnyRepository,
	IRepositoryProvider,
	RepositoryScope,
} from "../../repository/types/repository.interface";
import type {
	SchemaLock,
	SchemaMigrationOptions,
	SchemaMigrationReport,
} from "../../repository/types/schema.interface";
import type { RuntimeServices } from "../../runtime-scope";
import type { Kind } from "../../symbols/kind";
import type { TeamDescription } from "../../team/types/team.interface";
import type { ITracer } from "../../tracing/tracing";
import type {
	DeclaredServiceMethods,
	ServiceFactories,
	ServiceOptions,
} from "../../use-case/service";
import type { UseCaseStepDescription } from "../../use-case/steps/types/steps.interface";
import type { AccessDeclaration } from "../../use-case/types/access.interface";
import type { UseCaseLimit } from "../../use-case/types/limits.interface";
import type { LiveDeclaration } from "../../use-case/types/live.interface";
import type { RouteDeclaration } from "../../use-case/types/route.interface";
import type {
	AnyExceptionClass,
	AnyUseCaseClass,
	ReplacementOf,
	UseCaseInput,
	UseCaseReplacements,
	UseCaseResponse,
} from "../../use-case/use-case";
import type { ProviderSlot, ProviderStorage } from "../providers";
import type { LogFactory, ProviderFactory } from "../start";
import type {
	JobCollection,
	JobDescription,
	QueueDescription,
	QueueSettings,
} from "./jobs.interface";
import type {
	ScheduleCollection,
	ScheduleDescription,
} from "./schedules.interface";

type Named<Value> = Readonly<Record<string, Value>>;

/**
 * The options of `app.run`: the `context` of the use case, required when it
 * declares one, `dependencies`, what its `execute` takes to replace them,
 * and `replace`, declarations replaced in every use case of the call that
 * declares them (see `UseCaseReplacements`).
 */
export type ApplicationRunOptions<
	UseCase extends AnyUseCaseClass,
	Declarations extends readonly unknown[] = [],
> = (UseCase["context"] extends IBlueprint<infer Properties>
	? { readonly context: BlueprintInput<Properties> }
	: { readonly context?: undefined }) & {
	readonly dependencies?: Parameters<InstanceType<UseCase>["execute"]>[0];
	readonly replace?: UseCaseReplacements<Declarations>;
};

/**
 * What `app.run` takes after the use case: its input, optional when no key
 * of it is required, and the options, required when it declares a context.
 */
export type ApplicationRunArgs<
	UseCase extends AnyUseCaseClass,
	Declarations extends readonly unknown[] = [],
> = UseCase["context"] extends AnyBlueprint
	? [
			input: UseCaseInput<UseCase>,
			options: ApplicationRunOptions<UseCase, Declarations>,
		]
	: // biome-ignore lint/complexity/noBannedTypes: whether every key is optional
		{} extends UseCaseInput<UseCase>
		? [
				input?: UseCaseInput<UseCase>,
				options?: ApplicationRunOptions<UseCase, Declarations>,
			]
		: [
				input: UseCaseInput<UseCase>,
				options?: ApplicationRunOptions<UseCase, Declarations>,
			];

/** The declarations of an application, by name, one collection for each kind. */
export interface ApplicationCollections {
	readonly properties: Named<unknown>;
	readonly blueprints: Named<unknown>;
	readonly records: Named<unknown>;
	readonly entities: Named<unknown>;
	readonly environments: Named<AnyEnvironment>;
	readonly repositories: Named<AnyRepository>;
	readonly useCases: Named<AnyUseCaseClass>;
	readonly commands: Named<AnyCommand>;
	readonly outputs: Named<AnyOutput>;
	readonly exceptions: Named<AnyExceptionClass>;
}

/**
 * The keys of `ApplicationCollections`.
 * @internal
 */
export type ApplicationCollectionKey = keyof ApplicationCollections;

/** What `applicationOf` takes. */
export interface ApplicationSettings<
	Name extends string,
	Extended extends readonly AnyApplication[],
	Collections extends ApplicationCollections,
	Services extends ServiceFactories = ServiceFactories,
	Jobs extends JobCollection = JobCollection,
	Schedules extends ScheduleCollection = ScheduleCollection,
> {
	/** The name of the application; the `from` of each declaration it registers. */
	readonly name: Name;
	/** Applications whose declarations it inherits, which stay usable alone. */
	readonly extends?: Extended;
	readonly properties?: Collections["properties"];
	readonly blueprints?: Collections["blueprints"];
	readonly records?: Collections["records"];
	readonly entities?: Collections["entities"];
	readonly environments?: Collections["environments"];
	readonly repositories?: Collections["repositories"];
	/** Use cases, keyed by their `useCaseName`. */
	readonly useCases?: Collections["useCases"];
	/** Commands, keyed by their `commandName`; the use cases of each are registered with it. */
	readonly commands?: Collections["commands"];
	/** Outputs, keyed by their `outputName`; every command of each must be in `commands`. */
	readonly outputs?: Collections["outputs"];
	/** Exceptions made by `exceptionOf`, keyed by their `name`. */
	readonly exceptions?: Collections["exceptions"];
	/**
	 * The provider of the repositories that did not declare one; the
	 * repositories of the application read and write through it. With
	 * `providerFrom`, it is made by `app.start()` from the variables of its
	 * environments, and calls before that throw `ApplicationNotStarted`. A
	 * provider of `providers` (`Providers.main`) names the instance this
	 * application makes of it.
	 */
	readonly provider?: IRepositoryProvider | ProviderFactory;
	/**
	 * Named providers made by `providersOf`, which repositories name
	 * (`repositoryOf({ provider: Providers.audit })`). The application makes
	 * its own instance of each `providerFrom` on `start()` and binds the
	 * repositories to it; an application that extends it shares them.
	 */
	readonly providers?: ProviderStorage;
	/**
	 * How it logs: the providers its lines go to and the lowest level kept.
	 * Use cases, commands and repository calls of the application are logged
	 * through it, and a use case gets it as its `Logger` dependency. Without
	 * it, the one of the last extended application that has one; none by default.
	 */
	readonly log?: LogSettings | LogFactory;
	/**
	 * What traces it: a span per command operation, use case and repository
	 * call made through a use case, nested as the calls are, with names and
	 * outcomes and never a value (see `docs/tracing.md`). `otelTracer()` of
	 * `@afora/otel` gives one for OpenTelemetry. Without it, the one of the
	 * last extended application that has one; none by default.
	 */
	readonly trace?: ITracer;
	/**
	 * The flags of the application, each under its name: every flag a use case
	 * declares in `flags` is one of them. An application that extends it
	 * inherits them.
	 *
	 * @experimental
	 */
	readonly flags?: Readonly<Record<string, AnyFlag>>;
	/**
	 * Where the rules of the flags are read from: `inMemoryFlags()`,
	 * `repositoryFlags(repository)` or your own `FlagProvider`. Without one,
	 * every flag has its default. A repository it reads that is registered in
	 * `repositories` is bound as the others are.
	 *
	 * @experimental
	 */
	readonly flagProvider?: FlagProvider;
	/**
	 * The runtime services of everything it runs: its use cases, commands and
	 * outputs, the entities they build, its repositories. Each service given
	 * (`clock`, `idGenerator`, `random`, `hasher`, `counter`) replaces the one of `configure` for
	 * them; one not given falls back to `configure`, then to the default, and
	 * `withRuntime` comes before all. An application that extends it inherits
	 * them, its own winning each service (see `docs/runtime.md`).
	 */
	readonly runtime?: RuntimeServices;
	/**
	 * Where event policies such as `publishEvents` publish, by key: a
	 * WebSocket hub, a queue, a broker. Commands of the application find them
	 * by key, those of the extended applications included; a command whose
	 * policy names a key that is not here throws `UnregisteredApplicationReference`.
	 */
	readonly publishers?: Readonly<Record<string, IEventPublisher>>;
	/**
	 * Where deliveries are stored: what the event policies that write in the
	 * transaction of a command (`outboxEvents`) need. An application that
	 * extends it inherits it, unless it declares its own.
	 *
	 * @experimental
	 */
	readonly delivery?: DeliverySettings;
	/**
	 * The operations that run when an event is raised, by name:
	 * `{ confirmOnPaid: { on: "Payment.paid", run: "Bookings.confirm", input: { paymentId: "$event.id" } } }`.
	 * Each event is stored in the transaction of the command that raised it,
	 * and `app.deliveries` runs the operation later, at least once. It needs
	 * `delivery`, and `transaction: true` on the commands that may raise the
	 * event. The name is stored with each delivery, so keep it between deploys.
	 * Those of the extended applications are inherited.
	 *
	 * @experimental
	 */
	readonly subscriptions?: Readonly<Record<string, SubscriptionSettings>>;
	/**
	 * Where the answers of its `idempotent` operations are kept: needed as soon
	 * as a command has one. An application that extends it inherits it, unless
	 * it declares its own.
	 *
	 * @experimental
	 */
	readonly idempotency?: IdempotencySettings;
	/**
	 * Where the entries of its repositories with `audit: true` are kept: who
	 * changed what, and when. Needed as soon as it has one. An application that
	 * extends it inherits it, unless it declares its own.
	 *
	 * @experimental
	 */
	readonly audit?: AuditSettings;
	/**
	 * Its named queues: how many deliveries of each run at once in a process,
	 * so that a slow job does not hold the others. `default` and `events` are
	 * always there. One named in `delivery.queues` too must say the same. An
	 * application that extends it inherits them, its own winning a name. Needs
	 * `delivery`.
	 *
	 * @experimental
	 */
	readonly queues?: Readonly<Record<string, QueueSettings>>;
	/**
	 * Its jobs: use cases, or operations of its commands, run outside the
	 * request by the engine of `deliveries`. `app.jobs.<name>.enqueue(input)`
	 * stores one, as does a use case that depends on it (`jobOf`). An
	 * application that extends it inherits them. Needs `delivery`.
	 *
	 * @experimental
	 */
	readonly jobs?: Jobs;
	/**
	 * When it enqueues its jobs by itself, by name: `every` so often, or by a
	 * `cron` expression in UTC. Each pass of `deliveries` enqueues the last tick
	 * of each, once however many processes run; nothing ticks while none does.
	 * An application that extends it inherits them.
	 *
	 * @experimental
	 */
	readonly schedules?: Schedules;
	/**
	 * What gives the services of its use cases (see `serviceOf`), by service
	 * name: a function of the `ServiceScope` of a call (its context, who
	 * calls, its logger, its environments, the native request of the sink)
	 * that makes the value, maybe async. Run once per call, before the use
	 * cases that declare it execute; `execute` can replace the value. Those of
	 * the extended applications are inherited, a later one winning a name. A
	 * use case that depends on a service not here throws
	 * `UnregisteredUseCaseDependency`. The application keeps what each makes:
	 * `ServiceOf<typeof App, "cache">` is the value of `cache`.
	 */
	readonly services?: Services & ServiceFactories;
}

/** The `delivery` of an application. @experimental */
export interface DeliverySettings {
	/**
	 * The repository of the deliveries, registered in `repositories` too. A
	 * command whose policy writes in its transaction needs it on the provider
	 * of its other repositories.
	 */
	readonly repository: AnyRepository;
	/**
	 * How long a delivery that is done is kept, from one day to 100 years.
	 *
	 * @default { days: 7 }
	 */
	readonly retention?: EntityDuration;
	/**
	 * The settings of its queues, by name. `concurrency` is how many
	 * deliveries of the queue run at once in each process, 5 by default. A
	 * queue an event policy names needs no entry here; one that was renamed
	 * does, while it holds deliveries.
	 */
	readonly queues?: {
		readonly [name: string]: { readonly concurrency?: number };
	};
}

/** The `idempotency` of an application. @experimental */
export interface IdempotencySettings {
	/**
	 * The repository made by `idempotencyKeysOf`, registered in `repositories`
	 * too. A command with `transaction: true` and an `idempotent` operation
	 * needs it on the provider of its other repositories.
	 */
	readonly repository: AnyRepository;
	/**
	 * How long an answer is kept, and its key refuses another input: from one
	 * minute to 100 years.
	 *
	 * @default { days: 1 }
	 */
	readonly retention?: EntityDuration;
}

/** The `audit` of an application. @experimental */
export interface AuditSettings {
	/**
	 * The repository made by `auditEntriesOf`, registered in `repositories`
	 * too, on the provider of the repositories it tells of.
	 */
	readonly repository: AnyRepository;
	/**
	 * How long an entry is kept, from one day to 100 years: past it, no read
	 * gives it. Nothing else removes one. Kept for good without it.
	 */
	readonly retention?: EntityDuration;
}

/** How `describe` gives the `audit` of an application. @experimental */
export interface AuditDescription {
	/** The application that declared it. */
	readonly from: string;
	/** The name of its repository. */
	readonly repository: string;
	/** Present only when declared. */
	readonly retention?: EntityDuration;
}

/** How `describe` gives the `idempotency` of an application. @experimental */
export interface IdempotencyDescription {
	/** The application that declared it. */
	readonly from: string;
	/** The name of its repository. */
	readonly repository: string;
	/** Present only when declared. */
	readonly retention?: EntityDuration;
}

/** How `describe` gives the `delivery` of an application. @experimental */
export interface DeliveryDescription {
	/** The application that declared it. */
	readonly from: string;
	/** The name of its repository. */
	readonly repository: string;
	/** Present only when declared. */
	readonly retention?: EntityDuration;
	/** Present only when declared. */
	readonly queues?: DeliverySettings["queues"];
}

/** One of the `subscriptions` of an application. @experimental */
export interface SubscriptionSettings {
	/** The event, as `"<Entity>.<event>"`: the entity is what precedes the first dot. */
	readonly on: string;
	/** The operation, as `"<Command>.<operation>"`. */
	readonly run: string;
	/**
	 * The input of the operation, as JSON: `"$event.<key>"` is a value of the
	 * payload the event declares, else of the entity that raised it, and
	 * `{ literal: x }` a text that starts with `$`.
	 */
	readonly input?: Readonly<Record<string, unknown>>;
	/**
	 * The context of the operation, written as `input`: no user calls it, so
	 * each key it requires is given here, such as the tenant
	 * (`{ shopId: "$event.shopId" }`).
	 */
	readonly context?: Readonly<Record<string, unknown>>;
	/**
	 * The queue its deliveries wait in.
	 *
	 * @default "default"
	 */
	readonly queue?: string;
}

/** How `describe` gives one of the `subscriptions` of an application. @experimental */
export interface SubscriptionDescription extends SubscriptionSettings {
	/** The application that declared it. */
	readonly from: string;
	/** The formula it comes from; present only for one of a formula. @experimental */
	readonly origin?: FormulaOrigin;
}

/**
 * What an application gives the factories it runs on start (`providerFrom`,
 * `logFrom`) and your code (`app.context`).
 */
export interface ApplicationContext {
	/** The name of the application. */
	readonly name: string;
	/**
	 * The variables of an environment registered in the application, typed by
	 * its blueprint; one that is not registered throws `UnregisteredApplicationReference`.
	 */
	env<Environment extends AnyEnvironment>(
		environment: Environment,
	): EnvironmentValue<Environment>;
	/** Its logger; a `log` of `logFrom` writes nothing before `start()`. */
	readonly logger: ILogger;
}

type UnionToIntersection<Union> = (
	Union extends unknown
		? (value: Union) => void
		: never
) extends (value: infer Intersection) => void
	? Intersection
	: never;

/**
 * `Own` with the declarations of `Extended` merged in.
 * @internal
 */
export type MergedCollections<
	Own extends ApplicationCollections,
	Extended extends readonly AnyApplication[],
> = {
	readonly [Key in ApplicationCollectionKey]: Own[Key] &
		UnionToIntersection<Extended[number][Key]>;
};

/**
 * What `app.with` takes: the registrations it replaces, by collection and by
 * the key they are registered under. A repository gets some of its methods
 * (the others stay its own), a use case a function of its input that gives
 * its response, an environment its variables, a service a factory and a
 * publisher an `IEventPublisher`, as `applicationOf` takes them.
 */
export interface ApplicationReplacementSettings<
	Collections extends ApplicationCollections,
> {
	readonly repositories?: {
		readonly [Key in keyof Collections["repositories"]]?: ReplacementOf<
			Collections["repositories"][Key]
		>;
	};
	readonly useCases?: {
		readonly [Key in keyof Collections["useCases"]]?: ReplacementOf<
			Collections["useCases"][Key]
		>;
	};
	readonly environments?: {
		readonly [Key in keyof Collections["environments"]]?: ReplacementOf<
			Collections["environments"][Key]
		>;
	};
	readonly services?: ServiceFactories;
	readonly publishers?: Readonly<Record<string, IEventPublisher>>;
}

/**
 * The options of `app.with`. `complete: true` holds the fake of each
 * repository it replaces to every action the repository declares, and
 * `complete: ["Payments"]` only those of the keys named; a fake that lacks
 * one throws `InvalidApplicationDeclaration`. Without it, an action a fake
 * leaves out runs on the real repository.
 */
export interface ApplicationReplacementOptions<
	Collections extends ApplicationCollections,
> {
	readonly complete?:
		| boolean
		| readonly (keyof Collections["repositories"] & string)[];
}

/** Carries the types of the service factories of an application; never set at run time. */
declare const ApplicationServiceTypes: unique symbol;

/** A named, immutable manifest of what an application declares. */
export interface IApplication<
	Name extends string,
	Collections extends ApplicationCollections,
	Services extends ServiceFactories = ServiceFactories,
	Jobs = unknown,
	Schedules = unknown,
> {
	readonly [Kind]: "application";
	/** @internal The types of its service factories, inherited ones included. */
	readonly [ApplicationServiceTypes]?: Services;
	readonly name: Name;
	/** The applications it extends directly. */
	readonly extends: readonly AnyApplication[];
	/** The default provider of its repositories, if any. */
	readonly provider: IRepositoryProvider | undefined;
	/** Logs through the providers of its `log`; writes nothing without one. */
	readonly logger: ILogger;
	/** Its context: its name, the variables of its environments and its logger. */
	readonly context: ApplicationContext;
	readonly properties: Collections["properties"];
	readonly blueprints: Collections["blueprints"];
	readonly records: Collections["records"];
	readonly entities: Collections["entities"];
	readonly environments: Collections["environments"];
	/**
	 * Its repositories, inherited ones included. With a `provider` (or
	 * `providers`) they are bound to it: they share the declaration of the
	 * original but read and write through that provider (unless they declared
	 * their own).
	 */
	readonly repositories: Collections["repositories"];
	/**
	 * Its use cases. With a `provider`, `providers` or `log` they are
	 * subclasses whose repositories are the bound ones, through child use
	 * cases too; the same subclass every time. Without any of them they are
	 * the declared classes.
	 */
	readonly useCases: Collections["useCases"];
	/**
	 * Its commands. With a `provider`, `providers` or `log` they are rebuilt
	 * over the bound use cases (same settings), memoized; without any of them,
	 * the declared commands.
	 */
	readonly commands: Collections["commands"];
	/**
	 * Its outputs. With a `provider`, `providers` or `log` they are rebuilt
	 * over the bound commands (same name, statuses and stages), memoized;
	 * without any of them, the declared outputs.
	 */
	readonly outputs: Collections["outputs"];
	/** Its exceptions. */
	readonly exceptions: Collections["exceptions"];
	/** The bound version of a repository registered in the application. */
	repository<Repository extends AnyRepository>(
		repository: Repository,
	): Repository;
	/** The bound version of a use case registered in the application. */
	useCase<UseCase extends AnyUseCaseClass>(useCase: UseCase): UseCase;
	/**
	 * Runs a use case registered in the application over its bound
	 * repositories: `new (app.useCase(UseCase))(input, { context }).execute(dependencies)`,
	 * with the declarations of `replace` replaced at any depth (see
	 * `UseCase.run`). It rejects with what the constructor or `execute`
	 * throw. The events the use case collected are not handled; a command is
	 * what dispatches them.
	 */
	run<
		UseCase extends AnyUseCaseClass,
		const Declarations extends readonly unknown[] = [],
	>(
		useCase: UseCase,
		...args: ApplicationRunArgs<UseCase, Declarations>
	): Promise<UseCaseResponse<UseCase>>;
	/** The bound version of a command registered in the application. */
	command<Command extends AnyCommand>(command: Command): Command;
	/** The bound version of an output registered in the application. */
	output<Output extends AnyOutput>(output: Output): Output;
	/** A new application with the declarations of `others` too; this one is left as it is. */
	extend<const Others extends readonly AnyApplication[]>(
		...others: Others
	): IApplication<
		Name,
		MergedCollections<Collections, Others>,
		Services & InheritedServices<Others>,
		Jobs & InheritedJobs<Others>,
		Schedules & InheritedSchedules<Others>
	>;
	/**
	 * A new application that extends this one with the registrations of
	 * `replacements` replaced, by key, everywhere: in its use cases at any
	 * depth, its commands and outputs, `repositories`, `context.env` and
	 * `get`. This one is left as it is; `extend` keeps the replacements.
	 *
	 * @throws {@link UnregisteredApplicationReference} when a key is not registered.
	 * With `options.complete`, the fake of a repository it names must give
	 * every action the repository declares.
	 *
	 * @throws {@link InvalidApplicationDeclaration} when a replacement is of the wrong kind, or lacks an action `complete` asks for.
	 * @throws {@link InvalidApplicationEnvironment} when the variables of an environment do not satisfy its blueprint.
	 */
	with(
		replacements: ApplicationReplacementSettings<Collections>,
		options?: ApplicationReplacementOptions<Collections>,
	): IApplication<Name, Collections, Services, Jobs, Schedules>;
	/** A format-neutral, JSON-serializable graph of its declarations. */
	describe(): ApplicationDescription;
	/**
	 * Validates every environment it registers at once
	 * (`InvalidApplicationEnvironment`), makes the provider of `providerFrom`
	 * and checks the transactions of its commands against it. Idempotent: the
	 * same promise until it fails or `stop()` is called.
	 */
	start(
		options?: ApplicationStartOptions,
	): Promise<IApplication<Name, Collections, Services, Jobs, Schedules>>;
	/**
	 * Runs what is stored in its `delivery`, such as the events of
	 * `outboxEvents`: `drain()` for one pass, `start()` for a process that
	 * stays up. Nothing runs until one is called. Without a `delivery` they
	 * throw `InvalidDeliveryRequest`.
	 *
	 * @experimental
	 */
	readonly deliveries: DeliveryEngine;
	/**
	 * Runs the jobs of its `queues` that have a `backend`, which `deliveries`
	 * only sends to: `start()` for a process that stays up, `drain()` for one
	 * pass, `deliver(event)` for a platform that receives the messages itself.
	 *
	 * @experimental
	 */
	readonly queues: QueueConsumer;
	/**
	 * Its jobs by name, inherited ones included:
	 * `app.jobs.sendReceipt.enqueue(input, { delay, at, key })` checks the
	 * input and stores the job on its own. A use case depends on `jobOf`
	 * instead, which stores it in the transaction of the call.
	 *
	 * @experimental
	 */
	readonly jobs: Jobs;
	/**
	 * Its schedules by name, inherited ones included:
	 * `app.schedules.nightly.run()` enqueues the job of one now, as a route of
	 * the staff or a test does. It is empty without `schedules`.
	 *
	 * @experimental
	 */
	readonly schedules: Schedules;
	/**
	 * Stops the workers of its `deliveries` and `queues`, waiting for what they run, then
	 * closes its provider (`close`, if it has one); a provider of
	 * `providerFrom` is made again by the next `start()`. It stops being the
	 * started application of the process.
	 */
	stop(): Promise<void>;
	/**
	 * Brings the stored rows of its entities up to their current shape,
	 * walking each provider directly: in `check` it only reports, in `apply`
	 * it gives each provider the plan of its entity (`provider.migrate`, the
	 * changes from `lock`), then rewrites the rows below the current
	 * `schemaVersion` or with a `fill` or `renamedFrom` pending, and moves the
	 * rows stored under `previousNames`. Keys no longer declared, and the
	 * rows of the previous names, are only removed with `destructive: true`.
	 * A provider with a `journal` records each plan it applied, and a later
	 * run finds it there and skips `provider.migrate` for it.
	 * Idempotent and resumable.
	 */
	migrate(options: SchemaMigrationOptions): Promise<SchemaMigrationReport>;
	/** The variables of an environment registered in the application. */
	get<Environment extends AnyEnvironment>(
		environment: Environment,
	): EnvironmentValue<Environment>;
	/** The bound version of a command registered in the application. */
	get<Command extends AnyCommand>(command: Command): Command;
	/** The bound version of an output registered in the application. */
	get<Output extends AnyOutput>(output: Output): Output;
	/** The bound version of a use case registered in the application. */
	get<UseCase extends AnyUseCaseClass>(useCase: UseCase): UseCase;
	/** The bound version of a repository registered in the application. */
	get<Repository extends AnyRepository>(repository: Repository): Repository;
	/** The instance this application reads and writes through for a provider of its `providers`. */
	get(provider: ProviderSlot): IRepositoryProvider;
	/** Whether `start()` completed and `stop()` was not called since. */
	readonly started: boolean;
}

/**
 * The service factories of `Application` by name, those it inherits through
 * `extends` included.
 * @internal
 */
export type ApplicationServices<Application extends AnyApplication> =
	NonNullable<Application[typeof ApplicationServiceTypes]>;

/**
 * The service factories the applications of `Extended` give, merged; a name
 * two of them give has the intersection of their types.
 * @internal
 */
export type InheritedServices<Extended extends readonly AnyApplication[]> =
	UnionToIntersection<ApplicationServices<Extended[number]>>;

/** The commands of the applications of `Extended`, merged. @internal */
export type InheritedCommands<Extended extends readonly AnyApplication[]> =
	UnionToIntersection<Extended[number]["commands"]>;

/** The jobs of the applications of `Extended`, merged. @internal */
export type InheritedJobs<Extended extends readonly AnyApplication[]> =
	UnionToIntersection<Extended[number]["jobs"]>;

/** The schedules of the applications of `Extended`, merged. @internal */
export type InheritedSchedules<Extended extends readonly AnyApplication[]> =
	UnionToIntersection<Extended[number]["schedules"]>;

/**
 * `Own` with the services of `Extended` merged in, its own winning a name.
 * @internal
 */
export type MergedServices<
	Own extends ServiceFactories,
	Extended extends readonly AnyApplication[],
> = Own & Omit<InheritedServices<Extended>, keyof Own>;

/**
 * What the factory of the service `Name` of `Application` makes, awaited:
 * the value a use case that depends on it reads. A service the application
 * gets through `extends` is found too; a name it does not have is an error.
 *
 * @example
 * ```ts
 * import { applicationOf, type ServiceOf, serviceOf } from "@afora/core";
 *
 * const App = applicationOf({
 * 	name: "content",
 * 	services: { cache: () => new Map<string, string>() },
 * });
 * // Map<string, string>
 * const Cache = serviceOf<ServiceOf<typeof App, "cache">>("cache");
 * ```
 */
export type ServiceOf<
	Application extends AnyApplication,
	Name extends keyof ApplicationServices<Application> & string,
> = Awaited<ReturnType<ApplicationServices<Application>[Name]>>;

/** What `app.start()` takes. */
export interface ApplicationStartOptions {
	/**
	 * Become the started application of the process (what `useApplication()`
	 * gives). Another one already started throws `ApplicationAlreadyStarted`.
	 *
	 * @default true
	 */
	readonly register?: boolean;
	/**
	 * Stop the started application of the process and take its place, e.g. on hot
	 * reload.
	 *
	 * @default false
	 */
	readonly replace?: boolean;
	/**
	 * The committed schema lock (`afora.lock.json`): start throws
	 * `SchemaLockMismatch` when an entity of the lock is no longer named, and
	 * no entity lists it in `previousNames`, or when the `schemaVersion` of
	 * an entity is lower than the lock's.
	 */
	readonly lock?: SchemaLock;
}

/** Any application. */
// biome-ignore lint/suspicious/noExplicitAny: any application, whatever it declares
export type AnyApplication = IApplication<string, any>;

/** How a property was made, as `describe` gives it. */
export type PropertyLineageDescription =
	| {
			readonly kind: "refined";
			readonly base: PropertyReference;
			readonly options: Readonly<Record<string, unknown>>;
	  }
	| { readonly kind: "optional"; readonly base: PropertyReference }
	| {
			readonly kind: "factory";
			readonly factory: string;
			readonly args: Readonly<Record<string, unknown>>;
	  };

/**
 * A property: its `name` (that of `propertyOf`, which identifies a root
 * property), its flags and JSON Schema, and `lineage` when it was refined,
 * made optional or made by a factory. A root property that is not in the
 * standard catalog can only be referenced, never recreated.
 */
export interface PropertyDescription {
	readonly name: string;
	readonly optional: boolean;
	readonly sensitive: boolean;
	readonly unique: boolean;
	readonly schema: Readonly<Record<string, unknown>>;
	readonly lineage?: PropertyLineageDescription;
}

/** A registered property by name, or described in full. */
export type PropertyReference = { readonly ref: string } | PropertyDescription;

/**
 * What a key of a blueprint, record or environment holds. `clearable` when it
 * takes `null` too, as `clearableOf` makes it.
 */
export type FieldDescription =
	| {
			readonly kind: "property";
			readonly ref: string;
			readonly optional: boolean;
			readonly clearable?: true;
	  }
	| ({
			readonly kind: "property";
			readonly clearable?: true;
	  } & PropertyDescription)
	| {
			readonly kind: "list";
			readonly item: FieldDescription;
			readonly optional: boolean;
			readonly clearable?: true;
			readonly minItems?: number;
			readonly maxItems?: number;
	  }
	| {
			readonly kind: "blueprint";
			readonly ref: string;
			readonly optional: boolean;
			readonly clearable?: true;
	  }
	| {
			readonly kind: "blueprint";
			readonly optional: boolean;
			readonly clearable?: true;
			readonly fields: Readonly<Record<string, FieldDescription>>;
			/** The languages of a localized field (`localizedOf`), one key of `fields` each. */
			readonly localized?: {
				readonly default: string;
				readonly others: readonly string[];
				readonly fallback: Readonly<Record<string, readonly string[]>>;
			};
	  }
	| {
			readonly kind: "record" | "entity";
			readonly ref: string;
			readonly optional: boolean;
			readonly clearable?: true;
	  }
	| {
			/** One of several blueprints, told apart by the value of `key`, the name of the variant. */
			readonly kind: "variant";
			readonly key: string;
			readonly optional: boolean;
			readonly clearable?: true;
			readonly variants: Readonly<Record<string, FieldDescription>>;
	  };

/** The fields of a blueprint, record or entity in a description, by name. */
export type FieldsDescription = Readonly<Record<string, FieldDescription>>;

/** The payload an event declares, in place of the entity whole. */
export interface EventPayloadDescription {
	/** The name of the registered blueprint that is the payload, if it is one. */
	readonly ref?: string;
	readonly fields: FieldsDescription;
	/**
	 * The key or the path of the entity each key of the payload is copied
	 * from, for those whose name differs, or `"opaque"` for a function, which
	 * a spec cannot hold. Absent when every key has the name of
	 * the one it takes.
	 */
	readonly from?: Readonly<Record<string, string>> | "opaque";
}

/** A record or an entity: its fields (an entity's identity and its plugins' keys left out), options and plugins. */
export interface RecordDescription {
	readonly from: string;
	readonly fields: FieldsDescription;
	readonly options: {
		readonly sensitive: readonly string[];
		readonly unique: readonly string[];
		readonly change: readonly string[];
	};
	/**
	 * The keys an entity stores encrypted, which are masked as well; present
	 * only when it has some.
	 *
	 * @experimental
	 */
	readonly encrypted?: readonly string[];
	/**
	 * Those of `encrypted` that may still be stored in clear; present only when
	 * it has some.
	 *
	 * @experimental
	 */
	readonly acceptPlain?: readonly string[];
	readonly plugins: readonly (RecordPluginDescriptor & {
		/** The formula of the entity that applies it; present only for one of a formula. @experimental */
		readonly origin?: FormulaOrigin;
	})[];
	/** How an entity is shown, as it declares (`presentation`); present only then. @experimental */
	readonly presentation?: EntityPresentation;
	/** The `formulas` of an entity, in order; present only when it has some. @experimental */
	readonly formulas?: readonly FormulaDescriptor[];
	/**
	 * What fills each key of the `derive` option when a new record is given
	 * none: the key or the path it is copied from, or `{ kind: "opaque" }` for
	 * a function, which a spec cannot hold. Present only when it has some.
	 */
	readonly derive?: Readonly<
		Record<string, string | { readonly kind: "opaque" }>
	>;
	/**
	 * The events of an entity: those of each lifecycle cycle and those its
	 * methods declare with `emits`, each with its name and whether `eventOf`
	 * was given a handler. Present only when it has some.
	 */
	readonly events?: Readonly<
		Partial<
			Record<
				"onCreate" | "onUpdate" | "onDelete" | "onRestore" | "emits",
				readonly {
					readonly name: string;
					readonly handler: boolean;
					/** The formula it comes from; present only for one of a formula. @experimental */
					readonly origin?: FormulaOrigin;
					/** Present only when the event declares one. */
					readonly payload?: EventPayloadDescription;
				}[]
			>
		>
	>;
	/**
	 * The `id` option of an entity (made by `idOf`): the name of its property
	 * and whether it makes ids; present only when it has one.
	 */
	readonly id?: {
		readonly property: string;
		/** `true` when the entity makes its id, `"database"` when the database assigns it (`Serial`). */
		readonly generated: boolean | "database";
	};
	/** Whether the entity is versioned (`entityOf(..., { versioned: true })`); present only when it is. */
	readonly versioned?: true;
	/**
	 * When the records of an entity expire, as `entityOf` was given it:
	 * `{ after: duration }` (kept in its `expiresAt` identity key, left out of
	 * `fields`) or `{ at: key }`. Present only when it has one.
	 */
	readonly expires?: EntityExpires;
	/** The `schemaVersion` of an entity; present only when declared. */
	readonly schemaVersion?: number;
	/** The versions the `upgrade` of an entity has a step to, ascending; present only when it has some. */
	readonly upgrade?: readonly number[];
	/** The `previousNames` of an entity; present only when it has some. */
	readonly previousNames?: readonly string[];
	/**
	 * `"class"` when the registered class of an entity or a record extends the
	 * class `entityOf` or `recordOf` made with members of its own (methods,
	 * getters); absent for that class itself or an empty subclass of it.
	 */
	readonly implementation?: "class";
}

/** What a use case depends on, by the name it has in the application. */
export interface UseCaseDependencyDescription {
	/**
	 * `logger` is the core's `Logger`, whose `ref` is always `"Logger"`; the
	 * `ref` of a `service` is its name, a key of `services`, and that of a
	 * `job` a key of `jobs`.
	 */
	readonly kind:
		| "use-case"
		| "repository"
		| "environment"
		| "logger"
		| "delivery"
		| "job"
		| "service";
	readonly ref: string;
}

/** A flag of an application, as `describe()` gives it. @experimental */
export interface FlagDescription {
	/** The application that declares it. */
	readonly from: string;
	/** What its value is. */
	readonly field: FieldDescription;
	/** Absent for an optional flag that has no value without a rule. */
	readonly default?: unknown;
	/** Present when a client may be told of it. */
	readonly visible?: true;
}

/** A use case: its metadata, fields and what it depends on. */
export interface UseCaseDescription {
	readonly from: string;
	/** The `useCaseName`, equal to its key. */
	readonly name: string;
	readonly description?: string;
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	/** Where it is served over HTTP, from the `route` setting or `@Route`. */
	readonly route?: RouteDeclaration;
	/** How its input is shown, from the `presentation` setting. @experimental */
	readonly presentation?: UseCasePresentation;
	/** Who may call it, from the `access` setting or `@Access`. */
	readonly access?: AccessDeclaration;
	/** The names of the flags it reads, from the `flags` setting. @experimental */
	readonly flags?: readonly string[];
	/** How many times it may be called, from the `limits` setting. */
	readonly limits?: readonly UseCaseLimit[];
	/**
	 * The topics that change its answer, from the `live` setting; `derived` for
	 * a standard query that takes those of the events of its entity.
	 */
	readonly live?: LiveDeclaration & { readonly derived?: true };
	/** Present when a call repeated with the same key is answered once. */
	readonly idempotent?: true;
	/**
	 * Present when it takes the version of the entity it expects, as its
	 * input `version` or in If-Match.
	 */
	readonly versioned?: true;
	readonly input: FieldsDescription;
	/** The fields of the response blueprint; `{}` when the response is a list (see `responseList`). */
	readonly response: FieldsDescription;
	/** The response, when it is a list made by `listOf` rather than a blueprint. */
	readonly responseList?: Extract<FieldDescription, { readonly kind: "list" }>;
	readonly context?: FieldsDescription;
	/** What each part of its answer holds, when it declares `parts`. @experimental */
	readonly parts?: FieldsDescription;
	/**
	 * The names of the registered blueprints that are the `input`, `response`,
	 * `context` or `parts` (their fields stay described above). Absent for the ones
	 * that are not registered.
	 */
	readonly refs?: {
		readonly input?: string;
		readonly response?: string;
		readonly context?: string;
		readonly parts?: string;
	};
	/** A registered exception, or one exported by the package, by name. */
	readonly errors: readonly (
		| { readonly kind: "exception"; readonly ref: string }
		| { readonly kind: "core"; readonly name: string }
	)[];
	readonly dependencies: Readonly<Record<string, UseCaseDependencyDescription>>;
	/**
	 * How it runs: `steps` when `execute` is the interpreter of the declared
	 * steps, `opaque` for a hand-written `execute`.
	 */
	readonly implementation:
		| {
				readonly kind: "steps";
				readonly steps: readonly UseCaseStepDescription[];
		  }
		| { readonly kind: "opaque" };
	/**
	 * The use case plugin that made it, the registered repository it was made
	 * for and the options given, with classes by name as in the steps; absent
	 * for a use case declared by hand.
	 */
	readonly generic?: {
		readonly name: string;
		readonly version: string;
		readonly repository: string;
		readonly options: Readonly<Record<string, unknown>>;
		/** The declared index of the repository that serves what it reads, when it says one does. */
		readonly index?: string;
	};
	/** What a package declared it as, with `declareAs`: data a tool reads back. @experimental */
	readonly declared?: {
		readonly kind: string;
		readonly name: string;
		readonly value: unknown;
	};
	/** For a probe of `healthCheckOf` or `readinessCheckOf`: which one, and the time limit of readiness. */
	readonly probe?: {
		readonly kind: "health" | "ready";
		readonly timeoutMs?: number;
	};
	/** The formula it comes from, or the first that added options to it; present only for one of a formula. @experimental */
	readonly origin?: FormulaOrigin;
	/** The use case of that formula it takes the place of, and how it is not as it in any command of the application (each tells its own in `resources`); present only for one that does. @experimental */
	readonly replaces?: FormulaReplaced;
}

/** A command: its metadata, context, operations and policies. */
export interface CommandDescription {
	readonly from: string;
	readonly name: string;
	readonly description?: string;
	readonly tags: readonly string[];
	readonly context?: FieldsDescription;
	/** The name of the registered blueprint that is the `context`, if it is one. */
	readonly refs?: { readonly context?: string };
	/** Each operation and the name of its use case in the application. */
	readonly operations: Readonly<Record<string, { readonly ref: string }>>;
	/**
	 * The resources (`resourceOf`) it serves over entities with formulas, by
	 * repository, as they were declared; present only when it has some.
	 *
	 * @experimental
	 */
	readonly resources?: Readonly<
		Record<
			string,
			{
				readonly path: string;
				readonly actions: readonly string[];
				readonly access?:
					| AccessDeclaration
					| Readonly<Record<string, AccessDeclaration | undefined>>;
				/** The name the command has an operation as, by operation; present only for those it renames. */
				readonly names?: Readonly<Record<string, string>>;
				/** The use case of a formula that each operation of the command takes the place of, and how it is not as it there; present only when one does. */
				readonly replaces?: Readonly<Record<string, FormulaReplaced>>;
			}
		>
	>;
	readonly transaction: boolean;
	/** The names of its environments, when it declares any. */
	readonly environments?: readonly string[];
	/** The policy: a name, a policy made by `eventPolicyOf` by name and options, else opaque. */
	readonly events:
		| "after-commit"
		| "manual"
		| EventPolicyDescription
		| { readonly kind: "opaque" };
	readonly onEventError?: { readonly kind: "opaque" };
}

/** An output: its commands, statuses and pipe. */
export interface OutputDescription {
	readonly from: string;
	readonly name: string;
	readonly commands: readonly string[];
	readonly statuses: Readonly<Record<string, number>>;
	/** Present when the output requires every operation to declare an `access`. */
	readonly access?: { readonly required: true };
	readonly pipe: readonly StageDescription[];
}

/** An exception: its layer and, when declared as a string, its message. */
export interface ExceptionDescription {
	readonly from: string;
	readonly layer: ExceptionLayers;
	readonly message?: string;
}

/** How `describe` gives the `log` of an application. */
export interface LogDescription {
	readonly level: LogLevel;
	/** The name of each provider made by `logProviderOf` with one; `opaque` otherwise (and for a `logFrom` before start). */
	readonly providers: readonly (
		| { readonly kind: "log-provider"; readonly name: string }
		| { readonly kind: "opaque" }
	)[];
}

/**
 * How `describe` gives a service: the application that declared it and,
 * for a factory made by `serviceFactoryOf`, `kind: "catalog"` with the name
 * a catalog knows it by (`use`) and its JSON options. A factory written by
 * hand has no `kind`, and has `methods` when `serviceWithMethodsOf` made it.
 */
export type ServiceDescription =
	| {
			readonly from: string;
			readonly kind?: undefined;
			/** Experimental. */
			readonly methods?: DeclaredServiceMethods;
	  }
	| {
			readonly from: string;
			readonly kind: "catalog";
			readonly use: string;
			readonly options: ServiceOptions;
	  };

/** How `describe` names a provider of `providersOf`: by its key. */
export interface ProviderReference {
	readonly kind: "ref";
	readonly key: string;
}

/** What a view of `viewOf` was declared with. */
export interface ViewDescription {
	/** The registered record, entity or blueprint it is of. */
	readonly of: string;
	/** The children of its source, for a view of what a read with `include` gives. */
	readonly include?: Readonly<
		Record<string, string | { readonly count: true }>
	>;
	/** Each field: a path of the source, a registered view of a value there, or a function. */
	readonly fields: Readonly<
		Record<
			string,
			| string
			| { readonly view: string; readonly of: string }
			| {
					readonly run: string;
					readonly args?: readonly unknown[];
					readonly params?: FieldsDescription;
					readonly returns: FieldDescription;
			  }
		>
	>;
}

/** The graph `describe` gives: every declaration by name, with its origin in `from`. */
export interface ApplicationDescription {
	readonly name: string;
	/** The names of the applications it extends directly. */
	readonly extends: readonly string[];
	/** The provider of the application (or of the last extended one), present only when configured. */
	readonly provider?: ProviderDescription | ProviderReference;
	/** Its providers of `providersOf` (inherited ones included), by key; present only when it has some. */
	readonly providers?: Readonly<
		Record<string, ProviderDescription & { readonly from: string }>
	>;
	/** Its `log` (or the one of the last extended application), present only when configured. */
	readonly log?: LogDescription | { readonly kind: "opaque" };
	/** Present, and opaque, only when it has a `trace` (its own or inherited). */
	readonly trace?: { readonly kind: "opaque" };
	/** Present only when it has runtime services (its own or inherited): each one given, opaque. */
	readonly runtime?: {
		readonly clock?: { readonly kind: "opaque" };
		readonly idGenerator?: { readonly kind: "opaque" };
		readonly random?: { readonly kind: "opaque" };
		readonly hasher?: { readonly kind: "opaque" };
		readonly counter?: { readonly kind: "opaque" };
	};
	/** Its publishers (inherited ones included), by key, with the application that declared each; present only when it has some. */
	readonly publishers?: Readonly<Record<string, { readonly from: string }>>;
	/** Its `queues` (inherited ones included), by name; present only when it has some. */
	readonly queues?: Readonly<Record<string, QueueDescription>>;
	/** Its jobs (inherited ones included), by name; present only when it has some. */
	readonly jobs?: Readonly<Record<string, JobDescription>>;
	/** Its schedules (inherited ones included), by name; present only when it has some. */
	readonly schedules?: Readonly<Record<string, ScheduleDescription>>;
	/**
	 * Its flags (inherited ones included), by name; present only when it has
	 * some.
	 *
	 * @experimental
	 */
	readonly flags?: Readonly<Record<string, FlagDescription>>;
	/**
	 * The teams of its standard use cases (inherited ones included), by name;
	 * present only when it has some.
	 *
	 * @experimental
	 */
	readonly teams?: Readonly<Record<string, TeamDescription>>;
	/** Its `delivery` (or the one of the last extended application), present only when it has one. */
	readonly delivery?: DeliveryDescription;
	/** Its subscriptions (inherited ones included), by name; present only when it has some. */
	readonly subscriptions?: Readonly<Record<string, SubscriptionDescription>>;
	/** Its `idempotency` (or the one of the last extended application), present only when it has one. */
	readonly idempotency?: IdempotencyDescription;
	/** Its `audit` (or the one of the last extended application), present only when it has one. */
	readonly audit?: AuditDescription;
	/**
	 * Its services (inherited ones included), by name, with the application
	 * that declared each; present only when it has some. One made by
	 * `serviceFactoryOf` also gives its catalog name and options.
	 */
	readonly services?: Readonly<Record<string, ServiceDescription>>;
	/** Present only on an application made by `app.with` (or extending one): what it replaces, by collection and key, each opaque. */
	readonly replacements?: {
		readonly repositories?: Readonly<
			Record<string, { readonly kind: "opaque" }>
		>;
		readonly useCases?: Readonly<Record<string, { readonly kind: "opaque" }>>;
		readonly environments?: Readonly<
			Record<string, { readonly kind: "opaque" }>
		>;
		readonly services?: Readonly<Record<string, { readonly kind: "opaque" }>>;
		readonly publishers?: Readonly<Record<string, { readonly kind: "opaque" }>>;
	};
	readonly properties: Readonly<
		Record<string, PropertyDescription & { readonly from: string }>
	>;
	readonly blueprints: Readonly<
		Record<
			string,
			{
				readonly from: string;
				readonly fields: FieldsDescription;
				/** What it was declared with, for a view made by `viewOf`. */
				readonly view?: ViewDescription;
				/** How it is shown, when `presented` said. @experimental */
				readonly presentation?: BlueprintPresentation;
				/** The formula it comes from; present only for one of a formula. @experimental */
				readonly origin?: FormulaOrigin;
			}
		>
	>;
	readonly records: Readonly<Record<string, RecordDescription>>;
	readonly entities: Readonly<Record<string, RecordDescription>>;
	readonly environments: Readonly<
		Record<
			string,
			{ readonly from: string; readonly fields: FieldsDescription }
		>
	>;
	readonly repositories: Readonly<
		Record<
			string,
			{
				readonly from: string;
				readonly entity: string;
				readonly actions: readonly string[];
				readonly deletion: "hard" | "soft";
				/** Its declared indexes, by name. */
				readonly indexes: Readonly<
					Record<
						string,
						RepositoryIndex & {
							/** The formula of the entity that gives it; present only for one of a formula. @experimental */
							readonly origin?: FormulaOrigin;
						}
					>
				>;
				/** The keys it searches regardless of case and accents; absent when it has none. @experimental */
				readonly text?: readonly string[];
				/** What it does with a query only a scan serves. */
				readonly scans: RepositoryScans;
				/** Present only when each of its writes leaves an entry in the audit log. @experimental */
				readonly audit?: true;
				/** The names of the repositories of the entities its entity holds. */
				readonly relations: readonly string[];
				/**
				 * Its parents, present only when it declares some: by the key of
				 * its entity holding the id of the parent, the name of the parent
				 * repository and what its delete does to the entities.
				 */
				readonly parents?: Readonly<
					Record<
						string,
						{
							readonly repository: string;
							readonly onDelete: "cascade" | "restrict";
						}
					>
				>;
				/**
				 * Its scope, present only when it declares one: the key of its
				 * entity holding the tenant and the context key giving it.
				 */
				readonly scope?: RepositoryScope;
				/** The names of its `environmentDependencies`. */
				readonly environments: readonly string[];
				/** Its own provider, present only when it declared one; a provider of `providersOf` by its key. */
				readonly provider?: ProviderDescription | ProviderReference;
			}
		>
	>;
	readonly useCases: Readonly<Record<string, UseCaseDescription>>;
	readonly commands: Readonly<Record<string, CommandDescription>>;
	readonly outputs: Readonly<Record<string, OutputDescription>>;
	readonly exceptions: Readonly<Record<string, ExceptionDescription>>;
}
