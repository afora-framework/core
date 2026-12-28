import { leavesEntries } from "../audit/append-only";
import { keepingEntries } from "../audit/transaction";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { isRecordClass, recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	BlueprintInput,
	BlueprintValue,
	IBlueprint,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant, variantOfValue } from "../blueprint/variant";
import { isContract } from "../contract/contract";
import type { UseCaseContract } from "../contract/types/contract.interface";
import {
	type CurrentDeliveryDeclaration,
	type CurrentDeliveryInfo,
	isCurrentDeliveryDeclaration,
	isCurrentDeliveryInfo,
} from "../delivery/current";
import {
	isJobHandle,
	isJobReference,
	type JobEnqueueOptions,
	type JobHandleOf,
	type JobReference,
	jobEnqueuerOf,
} from "../delivery/job";
import type { DeliveryReceipt } from "../delivery/types/delivery.interface";
import { type EntityEvent, eventMark, returnEvents } from "../entity/event";
import { keepEventStates } from "../entity/event-state";
import { isEntity } from "../entity/is-entity";
import { attemptRecords, type RecordsAttempt } from "../entity/snapshot";
import {
	type AnyEnvironment,
	type EnvironmentValue,
	isEnvironment,
} from "../environment/environment";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import {
	type DeclaredExceptionClass,
	Exception,
	exceptionOf,
	isDeclaredException,
} from "../exception/exception";
import { guard } from "../exception/guard";
import {
	ApplicationFlagsKey,
	engineOf,
	type FlagsHeld,
	type FlagsHolder,
} from "../flags/key";
import type { AnyFlag, FlagValues } from "../flags/types/flags.interface";
import {
	clock,
	elapsed,
	type ILogger,
	isLogger,
	isLoggerDeclaration,
	type LoggerDeclaration,
	logFailure,
	resolveLogger,
	silentLogger,
	writeLog,
} from "../logger/logger";
import { parseField } from "../parse/parse";
import type { Issue } from "../parse/types/parse.interface";
import {
	declaredPresentationOf,
	presented,
} from "../presentation/presentation";
import type { UseCasePresentation } from "../presentation/types/presentation.interface";
import { recordNameOf } from "../record/name";
import { keyReaderFor } from "../repository/conditions";
import { keepConflictFrame } from "../repository/current";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	TenantMismatch,
} from "../repository/exceptions";
import { keepIncludeView } from "../repository/include";
import { keepKeyReader } from "../repository/key-reader";
import { isHeld } from "../repository/lock";
import { MANY_ACTIONS } from "../repository/many";
import { AbstractRepository, isRepository } from "../repository/repository";
import {
	actionGetters,
	findState,
	type RepositoryState,
	repositoryDeclarationOf,
	type StrictWritesHolder,
	StrictWritesKey,
} from "../repository/state";
import {
	assertTenant,
	scopeKeysOf,
	scopeLostBy,
	tenantOf,
} from "../repository/tenant";
import type { RepositoryFakeOf } from "../repository/types/include.interface";
import type {
	AnyRepository,
	IRepositoryProvider,
	RepositoryData,
} from "../repository/types/repository.interface";
import {
	ApplicationRuntimeKey,
	type RuntimeHolder,
	withApplicationRuntime,
} from "../runtime-scope";
import { Kind } from "../symbols/kind";
import {
	endSpan,
	failSpan,
	type ITracer,
	type ITraceSpan,
	resolveTracer,
	runInSpan,
	skipSpan,
	startSpan,
	type TraceAttributes,
	traced,
} from "../tracing/tracing";
import { accessDeclarationOf } from "./access";
import { type Atomic, setAtomic } from "./atomic";
import { keepBoundView } from "./bound-view";
import { assertTenantOfCall, rememberCaller } from "./caller";
import {
	InvalidUseCaseDeclaration,
	ServiceNotBound,
	ServiceOutsideExecution,
	UnusedUseCaseReplacement,
} from "./exceptions";
import { idempotentDeclarationOf } from "./idempotent-input";
import { limitsDeclarationOf, setUseCaseLimits } from "./limits";
import { setUseCaseLive } from "./live";
import { liveInputOf } from "./live-input";
import {
	callAborted,
	generatorIssue,
	type PartsHost,
	partsAnswerOf,
	refuseGenerator,
} from "./parts";
import { partsDeclarationOf } from "./parts-declaration";
import {
	type AnyUseCaseResponse,
	isUseCaseResponse,
	parseResponse,
	type ResponseBlueprint,
	type ResponseOf,
	type ResponseSetting,
	type ResponseValue,
	type UseCaseOutput,
} from "./response";
import { routeDeclarationOf } from "./route";
import {
	applicationReplacementsOf,
	CallerKey,
	type ExecutionScope,
	PartsKey,
	ScopeKey,
	withApplicationReplacements,
} from "./scope";
import {
	type AnyService,
	isService,
	requestIdOf,
	type ServiceDeclaration,
	type ServiceScope,
	ServiceTraceKey,
	serviceFactoriesOf,
	type TracedServiceDeclaration,
} from "./service";
import { takeStatus } from "./status";
import type { Step } from "./steps/actions";
import {
	type CompiledSteps,
	StepsEngineKey,
	stepsEngineOf,
} from "./steps/engine";
import { type StepEnding, setStepHost } from "./steps/host";
import { freezeData } from "./steps/references";
import { executeSteps } from "./steps/run";
import type { CheckedSteps } from "./steps/types/check.interface";
import type { UseCaseStep } from "./steps/types/steps.interface";
import { validateSteps } from "./steps/validate";
import {
	missingScopeContext,
	scopeContextKeysOf,
	tenantAccessIssue,
} from "./tenant";
import type { AccessDeclaration } from "./types/access.interface";
import type { UseCaseLimit } from "./types/limits.interface";
import type { LiveDeclaration } from "./types/live.interface";
import type { PartsCall } from "./types/parts.interface";
import type { RouteDeclaration, RouteSettings } from "./types/route.interface";

/** A concrete UseCase declaration, usable as a dependency. */
export interface AnyUseCaseClass {
	readonly [Kind]: "use-case";
	readonly useCaseName: string;
	readonly blueprint: AnyBlueprint;
	readonly response: AnyUseCaseResponse;
	readonly dependencies: UseCaseCollection;
	readonly context: AnyBlueprint | undefined;
	readonly description: string | undefined;
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	readonly errors: readonly AnyExceptionClass[];
	/** Where it is served over HTTP, if it says so (see `RouteDeclaration`). */
	readonly route: RouteDeclaration | undefined;
	/** Who may call it, if it says so (see `AccessDeclaration`). */
	readonly access: AccessDeclaration | undefined;
	/** Whether a call repeated with the same key is answered once. */
	readonly idempotent: boolean;
	/** What each part it yields must be, if it answers in parts. @experimental */
	readonly parts: AnyBlueprint | undefined;
	/** The flags it reads in `this.flags`, if it declares some. @experimental */
	readonly flags?: readonly AnyFlag[] | undefined;
	new (
		// biome-ignore lint/suspicious/noExplicitAny: heterogeneous concrete UseCase constructors
		input: any,
		// biome-ignore lint/suspicious/noExplicitAny: with or without a context
		...options: any[]
	): {
		execute(): Promise<unknown> | AsyncGenerator<unknown, unknown, unknown>;
		pullEvents(): EntityEvent[];
	};
}

/** Any class made by `exceptionOf`. */
// biome-ignore lint/suspicious/noExplicitAny: exceptions with any details
export type AnyExceptionClass = DeclaredExceptionClass<any>;

/**
 * What a use case can depend on: another use case, a repository made by
 * `repositoryOf`, an environment made by `environmentOf`, `Logger`, a job
 * made by `jobOf`, or a service made by `serviceOf`.
 */
export type UseCaseDependency =
	| AnyUseCaseClass
	| AnyRepository
	| AnyEnvironment
	| LoggerDeclaration
	| CurrentDeliveryDeclaration
	| JobReference
	| AnyService;

/**
 * The `dependencies` of a use case, by name: use case classes, repositories,
 * environments, the {@link Logger} or services.
 */
export type UseCaseCollection = Readonly<Record<string, UseCaseDependency>>;

type Declaration = {
	readonly blueprint: AnyBlueprint;
	readonly response: AnyUseCaseResponse;
	readonly dependencies: UseCaseCollection;
};

/**
 * The input of a use case class, as its constructor takes it: the input of its
 * `blueprint`.
 */
export type UseCaseInput<Class extends Declaration> = BlueprintInput<
	Class["blueprint"]["properties"]
>;
/**
 * The value `execute` of a use case class resolves with: the value of its
 * `response` blueprint, or an array of the items of its `response` list.
 */
export type UseCaseResponse<Class extends Declaration> = ResponseOf<
	Class["response"]
>;
/**
 * The dependencies of a use case class as `this.dependencies` gives them: a
 * function for a use case, the repository itself, the variables of an
 * environment or an {@link ILogger} (see {@link DependencyOf}).
 */
export type UseCaseDependencies<Class extends Declaration> =
	DependencyFunctions<Class["dependencies"]>;
/** The context of a use case class, as `this.context` gives it; `undefined` without one. */
export type UseCaseContext<Class extends { readonly context: unknown }> =
	Class["context"] extends IBlueprint<infer Properties>
		? Readonly<BlueprintValue<Properties>>
		: undefined;

/**
 * The second argument of the constructor of a use case: `{ context }`,
 * required when the use case declares a context, not accepted otherwise.
 */
export type UseCaseOptions<
	Context extends IBlueprintCollection | undefined = undefined,
> = Context extends IBlueprintCollection
	? { readonly context: BlueprintInput<Context> }
	: { readonly context?: undefined };

/** @internal */
type OptionsArgs<Context extends IBlueprintCollection | undefined> =
	Context extends IBlueprintCollection
		? [options: UseCaseOptions<Context>]
		: [];

/**
 * What a use case gets for a dependency: a function for a use case, the
 * repository itself, the variables of an environment, an `ILogger`, or the
 * value of a service.
 */
export type DependencyOf<Dependency> = Dependency extends AnyUseCaseClass
	? (input: UseCaseInput<Dependency>) => Promise<UseCaseResponse<Dependency>>
	: Dependency extends AnyEnvironment
		? EnvironmentValue<Dependency>
		: Dependency extends LoggerDeclaration
			? ILogger
			: Dependency extends CurrentDeliveryDeclaration
				? CurrentDeliveryInfo | undefined
				: Dependency extends JobReference<infer UseCase>
					? JobHandleOf<UseCase>
					: Dependency extends ServiceDeclaration<infer Value>
						? Value
						: Dependency;

/**
 * A collection of dependencies as a use case receives them: each one as {@link
 * DependencyOf} gives it.
 */
export type DependencyFunctions<Dependencies extends UseCaseCollection> = {
	readonly [Key in keyof Dependencies]: DependencyOf<Dependencies[Key]>;
};

/**
 * What `execute` takes to replace dependencies: a function for a use case,
 * some of the methods of a repository, the variables of an environment, or
 * the value of a service.
 */
export type DependencyOverrides<Dependencies extends UseCaseCollection> = {
	readonly [Key in keyof Dependencies]?: Dependencies[Key] extends AnyRepository
		? RepositoryFakeOf<Dependencies[Key]>
		: DependencyOf<Dependencies[Key]>;
};

/**
 * What replaces `Declaration` in a `replace`: a function for a use case,
 * some of the methods of a repository, the variables of an environment, an
 * `ILogger` or the value of a service, as an override of `execute` gives it.
 */
export type ReplacementOf<Declaration> = Declaration extends AnyRepository
	? RepositoryFakeOf<Declaration>
	: DependencyOf<Declaration>;

/** @internal */
type ReplacedDeclaration<Declaration> = Declaration extends UseCaseDependency
	? Declaration
	: UseCaseDependency;

/**
 * The `replace` of a call, from the declarations it replaces: each entry is
 * `[declaration, replacement]`, the replacement typed by {@link ReplacementOf}.
 * Every use case of the call that declares `declaration` gets `replacement`.
 */
export type UseCaseReplacements<Declarations extends readonly unknown[]> = {
	readonly [Index in keyof Declarations]: readonly [
		declaration: ReplacedDeclaration<Declarations[Index]>,
		replacement: ReplacementOf<NoInfer<Declarations[Index]>>,
	];
};

/** What the static `run` of a use case gives with `events: true`: its response and the events it collected. */
export interface UseCaseExecution<Value> {
	readonly value: Value;
	readonly events: EntityEvent[];
}

/**
 * The options of the static `run` of a use case: its `context`, required
 * when it declares one, the `dependencies` its `execute` takes, the
 * `replace` of declarations at any depth, and `events: true` to get the
 * events with the response.
 */
export type UseCaseRunOptions<
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined,
	Declarations extends readonly unknown[] = [],
	Events extends boolean = false,
> = UseCaseOptions<Context> & {
	readonly dependencies?: DependencyOverrides<Dependencies>;
	readonly replace?: UseCaseReplacements<Declarations>;
} & (Events extends true
		? { readonly events: true }
		: { readonly events?: false });

/**
 * What the static `run` of a use case takes: its input, optional when no key
 * of it is required, and the options, required when it declares a context
 * (or with `events: true`).
 */
export type UseCaseRunArgs<
	Input extends IBlueprintCollection,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined,
	Declarations extends readonly unknown[] = [],
	Events extends boolean = false,
> = Context extends IBlueprintCollection
	? [
			input: BlueprintInput<Input>,
			options: UseCaseRunOptions<Dependencies, Context, Declarations, Events>,
		]
	: Events extends true
		? [
				input: BlueprintInput<Input>,
				options: UseCaseRunOptions<Dependencies, Context, Declarations, Events>,
			]
		: // biome-ignore lint/complexity/noBannedTypes: whether every key is optional
			{} extends BlueprintInput<Input>
			? [
					input?: BlueprintInput<Input>,
					options?: UseCaseRunOptions<Dependencies, Context, Declarations>,
				]
			: [
					input: BlueprintInput<Input>,
					options?: UseCaseRunOptions<Dependencies, Context, Declarations>,
				];

/**
 * What {@link useCaseOf} takes: the `name`, the `blueprint` of the input, the
 * `response` blueprint, the `dependencies` and the `context`, with the
 * documentation of the operation (`description`, `tags`, `deprecated`,
 * `errors`) and where it is served and who may call it (`route`, `access`),
 * and what it answers in while it runs (`parts`).
 */
export interface UseCaseSettings<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined = undefined,
	Parts extends IBlueprintCollection | undefined = undefined,
	Flags extends readonly AnyFlag[] = readonly AnyFlag[],
> {
	readonly name: string;
	readonly blueprint: IBlueprint<Input>;
	/** What `execute` gives: an object blueprint, or a list (`listOf(Article)`). */
	readonly response: ResponseSetting<Output>;
	readonly dependencies?: Dependencies;
	/** What the caller supplies with each call, e.g. the user and the request; validated by this blueprint. */
	readonly context?: IBlueprint<Exclude<Context, undefined>>;
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly deprecated?: boolean;
	/** The exceptions (made by `exceptionOf`) a caller should expect; documentation only. */
	readonly errors?: readonly AnyExceptionClass[];
	/**
	 * How its input is shown: data for interfaces only, checked against its
	 * keys. It opens no access.
	 *
	 * @experimental
	 */
	readonly presentation?: UseCasePresentation;
	/**
	 * Where the use case is served over HTTP: method, path and where each
	 * input key is read from (see `RouteDeclaration`). A decorated class says
	 * the same with `@Route`. Read by the sinks that serve or document HTTP;
	 * the `route` option of a sink overrides the method, path and status.
	 */
	readonly route?: RouteSettings;
	/**
	 * Who may call the use case through an output: anyone (`{ public: true }`),
	 * or an authenticated caller with these `scopes`, that is the `owner`
	 * named by an input key, and whose values fill the `context` (see
	 * `AccessDeclaration`). A decorated class says the same with `@Access`.
	 * Enforced before the use case runs; a call made in process, with
	 * `execute` or `command.run`, is trusted and not checked.
	 */
	readonly access?: AccessDeclaration;
	/**
	 * `true` answers a call repeated with the same key once: the caller sends
	 * the header `Idempotency-Key` (or `idempotencyKey` in a WebSocket
	 * message), and a repeat gets the stored answer without running the use
	 * case again. The application says where the answers are kept, in its
	 * `idempotency`. Not for an input that holds a sensitive value, nor for a
	 * route that sets cookies. `false` by default.
	 *
	 * @experimental
	 */
	readonly idempotent?: boolean;
	/**
	 * How many times the use case may be called in a window of time, by who
	 * calls or by a value of the call (see `UseCaseLimit`):
	 * `[{ max: 4, per: ["subject", "input.eventId"], window: { days: 1 } }]`.
	 * Enforced by every output after `access` and before the use case runs,
	 * with a 429 (`UseCaseLimitReached`); a call made in process is not
	 * counted. The counts live in the `counter` of the runtime.
	 *
	 * @experimental
	 */
	readonly limits?: readonly UseCaseLimit[];
	/**
	 * The topics whose events may change the answer of a use case that only
	 * reads: `{ topics: ["orders", "orders/{input.id}"] }`. A client that
	 * follows it (the option `live` of the stage `sse` or `websocket` of
	 * `@afora/ws`) is told when its own answer changed.
	 *
	 * @experimental
	 */
	readonly live?: LiveDeclaration;
	/**
	 * What each part of an answer given in parts must be: with it, `execute`
	 * may be `async *execute()`, which yields the parts and returns the
	 * response. Not with `steps`, `idempotent`, `live` or a route that sets
	 * cookies, and not in a command with `transaction: true`.
	 *
	 * @experimental
	 */
	readonly parts?: IBlueprint<Exclude<Parts, undefined>>;
	/**
	 * The flags it reads, made by `flagOf`: each is evaluated for the caller
	 * before `execute`, once per call, and read as `this.flags.<name>`, or
	 * `$flags.<name>` in a step.
	 *
	 * @experimental
	 */
	readonly flags?: Flags;
}

/** `UseCaseSettings` with the `steps` that are its `execute`. */
export interface UseCaseStepsSettings<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined = undefined,
> extends UseCaseSettings<Input, Output, Dependencies, Context> {
	/**
	 * What the use case does, as data (see `UseCaseStep`): validated here,
	 * interpreted by its `execute`, and described by `describe()`.
	 */
	readonly steps: readonly UseCaseStep<NoInfer<Dependencies>>[];
	/** Checks the references and values of the steps at compile time (see `CheckedSteps`). */
	readonly strictSteps?: boolean;
}

/**
 * What `useCaseOf` takes: `UseCaseSettings`, and the `steps` that make the
 * class concrete, if any.
 */
export interface UseCaseDeclaration<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined = undefined,
	Steps extends readonly UseCaseStep<Dependencies>[] | undefined = undefined,
	Strict extends boolean = false,
	Parts extends IBlueprintCollection | undefined = undefined,
	Flags extends readonly AnyFlag[] = readonly [],
> extends UseCaseSettings<Input, Output, Dependencies, Context, Parts, Flags> {
	/**
	 * What the use case does, as data (see `UseCaseStep`), which makes the
	 * class concrete: validated here, interpreted by its `execute`, and
	 * described by `describe()`. TypeScript checks the kinds of the steps and
	 * the names of dependencies and actions; with `strictSteps`, also their
	 * references and values, and the `return` against the response (see
	 * `CheckedSteps`).
	 */
	readonly steps?: [Strict] extends [true]
		? CheckedSteps<
				Steps,
				NoInfer<Input>,
				NoInfer<Context>,
				NoInfer<Dependencies>,
				NoInfer<Output>,
				NoInfer<Flags>
			>
		: Steps;
	/**
	 * `true` checks the steps, written inline, at compile time: each reference
	 * must name a value in scope (the input, the context, an environment or the
	 * result of an earlier step, at any depth), and the `args`, `values`,
	 * `value` and `input` of a step must fit what it calls or builds. It costs
	 * the editor more than the default checks. Without effect at run time.
	 */
	readonly strictSteps?: Strict;
}

/**
 * What `implementationOf(contract, settings)` takes besides the contract: what the
 * use case runs with (`dependencies`, `context`, `access`) and, to make the
 * class concrete, its `steps`. The name, the blueprints, the route and the
 * documentation come from the contract.
 */
export interface UseCaseImplementation<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined = undefined,
	Steps extends readonly UseCaseStep<Dependencies>[] | undefined = undefined,
	Strict extends boolean = false,
	Flags extends readonly AnyFlag[] = readonly [],
> {
	readonly dependencies?: Dependencies;
	/** The flags it reads, as the `flags` setting of `useCaseOf`. @experimental */
	readonly flags?: Flags;
	/** What the caller supplies with each call, e.g. the user and the request; validated by this blueprint. */
	readonly context?: IBlueprint<Exclude<Context, undefined>>;
	/** Who may call the use case through an output, as the `access` setting of `useCaseOf`. */
	readonly access?: AccessDeclaration;
	/**
	 * How many times it may be called, as the `limits` setting of `useCaseOf`.
	 *
	 * @experimental
	 */
	readonly limits?: readonly UseCaseLimit[];
	/** What the use case does, as data, as the `steps` setting of `useCaseOf`. */
	readonly steps?: [Strict] extends [true]
		? CheckedSteps<
				Steps,
				NoInfer<Input>,
				NoInfer<Context>,
				NoInfer<Dependencies>,
				NoInfer<Output>,
				NoInfer<Flags>
			>
		: Steps;
	/** Checks the steps at compile time, as the `strictSteps` setting of `useCaseOf`. */
	readonly strictSteps?: Strict;
}

/** The settings a contract declares, which `implementationOf` does not take again. */
const CONTRACT_SETTINGS = [
	"name",
	"blueprint",
	"response",
	"route",
	"idempotent",
	"live",
	"parts",
	"versioned",
	"description",
	"tags",
	"deprecated",
	"errors",
];

/** `execute` was called twice on one instance of a use case, which runs only once. */
export const UseCaseAlreadyExecuted = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UseCaseAlreadyExecuted",
	message: "A UseCase instance can execute only once.",
});
/**
 * The overrides given to `execute` name a dependency the use case does not
 * declare, or give the wrong kind of value for one; or a dependency was called
 * after `execute` ended.
 */
export const InvalidUseCaseDependencies = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidUseCaseDependencies",
	message:
		"Dependency overrides must contain only declared names: functions for use cases, objects of methods for repositories, valid variables for environments, and values for services.",
});

interface RuntimeDeclaration extends Declaration {
	readonly flags?: readonly AnyFlag[] | undefined;
	readonly parts?: AnyBlueprint | undefined;
	readonly useCaseName: string;
	readonly context: AnyBlueprint | undefined;
	readonly steps?: unknown;
}
interface ExecutionState {
	/** The values of the flags it declares, once `execute` read them. */
	flags?: Readonly<Record<string, unknown>>;
	/** The execution that called this one as a dependency. */
	caller?: ExecutionState;
	/** The signal of the outermost execution, when the call gave none. */
	idle?: AbortSignal;
	/** A generator of parts left running by an abort, resolved once closed. */
	closing?: Promise<void>;
	readonly context: object | undefined;
	/** Given by the caller; `execute` adds the services of the call, if it needs them. */
	scope: ExecutionScope | undefined;
	started: boolean;
	active: boolean;
	readonly events: EntityEvent[];
	readonly dependencies: Record<string, unknown>;
	resolved?: Record<string, unknown>;
	/** The class the use case was made from (bound by an application, maybe). */
	readonly owner: object;
	/** While it executes with a tracer: the tracer and its span. */
	tracer?: ITracer;
	span?: ITraceSpan;
	/** The scope its children get: `scope`, with its span as their parent when traced. */
	childScope?: ExecutionScope;
	/** The scope its repositories get (`repositoryScopeOf`), with the one it was made from. */
	repositoryScope?: {
		readonly from: ExecutionScope | undefined;
		readonly scope: ExecutionScope;
	};
	/** The status `execute` chose with `withStatus`, once it resolved. */
	status?: number;
}

/** The logger a call writes to, if any (see `resolveLogger`). */
function loggerOfCall(state: ExecutionState): ILogger | undefined {
	return resolveLogger(state.scope?.logger, state.owner);
}
const states = new WeakMap<object, ExecutionState>();

/** The repository methods that write. */
const WRITES = new Set([
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	...Object.keys(MANY_ACTIONS),
]);

/**
 * The transactions a call wrote in, by the providers it gives the call, which
 * every use case the call runs shares.
 */
const written = new WeakSet<ExecutionScope["providers"]>();

/** Says that the call writes in its transaction, if it has one. */
function markWritten(state: ExecutionState): void {
	const providers = state.scope?.providers;
	if (providers !== undefined && providers.size > 0) written.add(providers);
}

/** Why what `what` does cannot be undone in the transaction of the call, if so. */
function nestingRefusalOf(
	state: ExecutionState,
	what: "retry" | "try",
): string | undefined {
	const [provider] = state.scope?.providers.values() ?? [];
	return provider === undefined || typeof provider.transaction === "function"
		? undefined
		: `${what} in a transaction needs a provider that runs a transaction inside another.`;
}

/** Why no step of the call may run again, if so (see `StepHost.retryRefusal`). */
function retryRefusalOf(state: ExecutionState): string | undefined {
	const providers = state.scope?.providers;
	return providers !== undefined && written.has(providers)
		? "a step with retry cannot run in a transaction after a write: put it before the writes, or run the use case in a command without a transaction."
		: nestingRefusalOf(state, "retry");
}

/**
 * Runs one attempt of a step (see `StepHost.attempt`). In a transaction it has
 * one of its own, a savepoint in SQL: a statement that fails on Postgres
 * aborts the transaction it is in, and the next attempt would fail with it.
 * The events queued before the attempt go back to their entities, and in a
 * transaction the entities it changed are as they were, as their rows are
 * (without `AsyncLocalStorage`, those reached from `held`).
 */
async function attemptIn<Result>(
	state: ExecutionState,
	run: () => Promise<Result>,
	held: () => readonly unknown[],
): Promise<Result> {
	const { scope, childScope } = state;
	const collected = state.events.length;
	const mark = eventMark();
	const [only] = scope?.providers ?? [];
	let records: RecordsAttempt | undefined;
	try {
		const [declared, provider] = only ?? [];
		if (
			scope === undefined ||
			declared === undefined ||
			provider?.transaction === undefined
		) {
			return await run();
		}
		const attempted = attemptRecords(held);
		records = attempted;
		const providers = new Map(scope.providers);
		// A `try` may come after a write, which the steps in it come after too.
		if (written.has(scope.providers)) written.add(providers);
		const attempt = async (nested: typeof provider) => {
			providers.set(declared, nested);
			state.scope = { ...scope, providers };
			if (childScope) state.childScope = { ...childScope, providers };
			try {
				// In here, as a driver may call this from a context of its own.
				return await attempted.run(run);
			} finally {
				state.scope = scope;
				state.childScope = childScope;
			}
		};
		const result = await provider.transaction(
			keepingEntries(provider, attempt),
		);
		if (written.has(providers)) written.add(scope.providers);
		return result;
	} catch (error) {
		returnEvents(state.events.splice(collected), mark);
		records?.undo();
		throw error;
	} finally {
		records?.end();
	}
}

/**
 * What `atomicOf` gives for the repository of `provider`: an attempt, which in
 * a call with no transaction opens one over that provider.
 */
function atomicFor(
	state: ExecutionState,
	provider: IRepositoryProvider | undefined,
): Atomic {
	const [called] = state.scope?.providers.values() ?? [];
	return {
		transactional: (called ?? provider)?.transaction !== undefined,
		run: async (run) => {
			const { scope, childScope } = state;
			if (scope?.providers.size || provider?.transaction === undefined) {
				return attemptIn(state, run, () => []);
			}
			state.scope = { ...scope, providers: new Map([[provider, provider]]) };
			try {
				return await attemptIn(state, run, () => []);
			} finally {
				state.scope = scope;
				state.childScope = childScope;
			}
		},
	};
}

/** Stores a job of the application that bound the use case, in the scope of the call. */
async function enqueueJob(
	state: ExecutionState,
	source: string,
	job: string,
	input: unknown,
	options: JobEnqueueOptions | undefined,
): Promise<DeliveryReceipt> {
	markWritten(state);
	// With a trace, the scope of its children says which span stores it.
	const scope = state.childScope ?? state.scope;
	return jobEnqueuerOf(state.owner, source)(job, input, options, scope);
}

/**
 * `: "user.email" must match format "email" (and 2 more).` for the first of
 * `issues`, or `.` when there are none: the end of the message of an
 * invalid input, context or response. @internal
 */
export function issuesSummaryOf(issues: readonly Issue[]): string {
	const [first] = issues;
	if (first === undefined) return ".";
	const path = first.path.join(".");
	const more = issues.length > 1 ? ` (and ${issues.length - 1} more)` : "";
	return `: ${path === "" ? "" : `"${path}" `}${first.message}${more}.`;
}

/** Throws what an invalid input, context, part or response of `source` is. @internal */
export function invalidUseCaseValue(
	issues: readonly Issue[],
	source: string,
	phase: string,
): never {
	throw new Exception({
		layer: ExceptionLayers.UseCase,
		name:
			phase === "input"
				? "InvalidUseCaseInput"
				: phase === "context"
					? "InvalidUseCaseContext"
					: phase === "part"
						? "InvalidUseCasePart"
						: "InvalidUseCaseResponse",
		source,
		message: `Invalid UseCase ${phase}${issuesSummaryOf(issues)}`,
		details: { issues },
		cause: issues.find((issue) => issue.cause)?.cause,
	});
}

/** The scoped repositories a use case reaches, by its class. */
const scopedRepositories = new WeakMap<object, readonly RepositoryState[]>();

/**
 * The repositories with a `scope` that `owner` reaches: its dependencies,
 * those of the use cases it calls, and their relations and children.
 */
function scopedRepositoriesOf(owner: object): readonly RepositoryState[] {
	const known = scopedRepositories.get(owner);
	if (known !== undefined) return known;
	const seen = new Set<unknown>();
	const found: RepositoryState[] = [];
	const add = (state: RepositoryState | undefined): void => {
		if (state === undefined || seen.has(state)) return;
		seen.add(state);
		if (state.scope !== undefined) found.push(state);
		for (const related of state.relations.values()) add(related);
		for (const child of state.children ?? []) add(findState(child.repository));
	};
	const visit = (UseCase: object): void => {
		if (seen.has(UseCase)) return;
		seen.add(UseCase);
		const { dependencies } = UseCase as Partial<RuntimeDeclaration>;
		for (const dependency of Object.values(dependencies ?? {})) {
			if (isRepository(dependency)) add(findState(dependency));
			else if (typeof dependency === "function") visit(dependency);
		}
	};
	visit(owner);
	scopedRepositories.set(owner, found);
	return found;
}

/**
 * Throws `TenantMismatch` when `entity`, kept with an event, is not of the
 * tenant of the call: what the event starts would run in another one.
 * `collector` is the repository whose call collected it, when one did, and
 * `values` what is checked: the entity now, unless given.
 */
function assertEventTenant(
	entity: object,
	state: ExecutionState,
	collector: RepositoryState | undefined,
	values: object = entity,
): void {
	// The repository that collected it, else the last one that wrote it: an
	// unscoped repository of its class says no tenant.
	const writer = collector ?? lastWriters.get(entity);
	const repositories =
		writer !== undefined && entity instanceof writer.entity
			? [writer]
			: scopedRepositoriesOf(state.owner).filter(
					(repository) => entity instanceof repository.entity,
				);
	for (const repository of repositories) {
		try {
			assertTenant(
				repository.name,
				tenantOf(repository, repositoryScopeOf(state)),
				values as RepositoryData,
			);
		} catch (error) {
			if (!(error instanceof TenantMismatch)) throw error;
			throw new TenantMismatch({
				source: repository.name,
				details: error.details,
				message: `"${repository.name}" refused to store an event of an entity whose "${error.details.key}" is not the one of the call.`,
			});
		}
	}
}

/** The repository whose call last took the events of each entity. */
const lastWriters = new WeakMap<object, RepositoryState>();

/**
 * Takes the events of `entity`. When the command will store one, the entity
 * is kept as it is now, since it may change before the call ends, and has to
 * be of the tenant of the call.
 */
function takeEvents(
	entity: { pullEvents(): EntityEvent[] },
	state: ExecutionState,
	collector?: RepositoryState,
): void {
	const pulled = entity.pullEvents();
	const stores = state.scope?.storesEvent;
	if (stores !== undefined) {
		keepEventStates(pulled, stores, (raised, emitted) => {
			assertEventTenant(raised, state, collector);
			if (emitted) assertEventTenant(raised, state, collector, emitted);
		});
	}
	state.events.push(...pulled);
}

/**
 * The signal of the execution `state`: that of its call, else one of the
 * outermost use case of it, made when first read.
 */
function signalOf(state: ExecutionState): AbortSignal {
	if (state.scope?.signal !== undefined) return state.scope.signal;
	if (state.caller !== undefined) return signalOf(state.caller);
	state.idle ??= new AbortController().signal;
	return state.idle;
}

/**
 * Resolves once the generator an abort left running in `useCase` has closed,
 * after which `pullEvents` gives all it raised. @internal
 */
export const closingOf = (useCase: object): Promise<void> | undefined =>
	states.get(useCase)?.closing;

/** The `PartsHost` of an execution of the use case `source`, whose events go to `state`. */
function partsHostOf(
	source: string,
	parts: AnyBlueprint,
	state: ExecutionState,
	call: PartsCall | undefined,
): PartsHost {
	return {
		source,
		onPart: call?.onPart,
		signal: call?.signal,
		abandon: (closing) => {
			state.closing = closing;
			call?.onAbandoned?.(closing);
		},
		collect: (part) => collectEvents(parts, part, state),
		invalid: (issues) => invalidUseCaseValue(issues, source, "part"),
	};
}

/** Drains entities by their declared shape. */
function collectEvents(
	blueprint: AnyUseCaseResponse,
	value: unknown,
	state: ExecutionState,
): void {
	const visited = new WeakSet<object>();
	const visit = (field: BlueprintField, current: unknown): void => {
		if (typeof current !== "object" || current === null || visited.has(current))
			return;
		visited.add(current);
		if (isEntity(current)) takeEvents(current, state);
		if (isBlueprintList(field)) {
			for (const item of current as unknown[]) visit(field.item, item);
			return;
		}
		// A variant is walked by the class of the record it holds, or by the
		// blueprint its key names.
		const shape = isBlueprint(field)
			? field
			: isBlueprintVariant(field)
				? isRecordClass(current.constructor)
					? current.constructor.blueprint
					: variantOfValue(field, current)
				: recordFieldOf(field)?.record.blueprint;
		if (!shape) return;
		for (const [key, child] of Object.entries(shape.properties)) {
			visit(child as BlueprintField, (current as Record<string, unknown>)[key]);
		}
	};
	visit(blueprint, value);
}

/**
 * Every entity of the class `Entity` in `value`, or in the list it is, at its
 * first level; the others are not the business of the repository.
 */
function pullEntities(
	value: unknown,
	Entity: abstract new (...args: never[]) => object,
	state: ExecutionState,
	repository: RepositoryState | undefined,
): void {
	for (const item of Array.isArray(value) ? value : [value]) {
		if (isEntity(item) && item instanceof Entity) {
			if (repository !== undefined) lastWriters.set(item, repository);
			takeEvents(item, state, repository);
		}
	}
}

/** The names of the public methods of `repository`, its own and those of its classes. */
function methodNamesOf(repository: object): string[] {
	const names = new Set<string>();
	for (
		let current: object | null = repository;
		current !== null &&
		current !== AbstractRepository.prototype &&
		current !== Object.prototype;
		current = Object.getPrototypeOf(current)
	) {
		for (const name of Object.getOwnPropertyNames(current)) {
			const descriptor = Object.getOwnPropertyDescriptor(current, name);
			if (
				name !== "constructor" &&
				(typeof descriptor?.value === "function" ||
					(descriptor?.get !== undefined && actionGetters.has(descriptor.get)))
			) {
				names.add(name);
			}
		}
	}
	return [...names];
}

/**
 * Starts the span of a use case, child of the span of its caller, and keeps
 * it on `state` for the repository calls and the use cases it runs.
 */
function traceUseCase(
	tracer: ITracer,
	state: ExecutionState,
	source: string,
): ITraceSpan | undefined {
	const span = startSpan(
		tracer,
		`use-case ${source}`,
		{ "afora.use_case": source },
		state.scope?.span,
	);
	if (span === undefined) return undefined;
	state.tracer = tracer;
	state.span = span;
	state.childScope = {
		...state.scope,
		providers: state.scope?.providers ?? new Map(),
		tracer,
		span,
	};
	return span;
}

/** Forgets the tracer and the span of an execution that ended. */
function untrace(state: ExecutionState): void {
	state.tracer = undefined;
	state.span = undefined;
	state.childScope = undefined;
}

/**
 * Runs a step in a span of its own, a child of the span of its use case or of
 * the step it is nested in, and the parent of what it calls meanwhile: the
 * steps of a call run one at a time. `ending` says what the span tells of what
 * it gave.
 */
async function tracedStep<Result>(
	state: ExecutionState,
	name: string,
	attributes: TraceAttributes,
	run: () => Promise<Result>,
	ending: (result: Result) => StepEnding,
): Promise<Result> {
	const { tracer, span: parent, childScope } = state;
	const span =
		tracer === undefined
			? undefined
			: startSpan(tracer, name, attributes, parent);
	if (tracer === undefined || span === undefined) return run();
	state.span = span;
	if (childScope) state.childScope = { ...childScope, span };
	try {
		const result = await runInSpan(tracer, span, run);
		const { skipped, handled } = ending(result);
		if (skipped) skipSpan(span);
		else {
			endSpan(
				span,
				handled === undefined ? undefined : { "afora.step.handled": handled },
			);
		}
		return result;
	} catch (error) {
		failSpan(span, error, ExceptionLayers.UseCase);
		throw error;
	} finally {
		state.span = parent;
		state.childScope = childScope;
	}
}

/**
 * What the repositories of an execution get as its scope: that of the call,
 * with the context of the use case, which its blueprint validated, as the
 * one their `scope` reads (the call's may hold keys it does not declare).
 */
function repositoryScopeOf(state: ExecutionState): ExecutionScope | undefined {
	const { scope, context } = state;
	if (scope?.context === context) return scope;
	const known = state.repositoryScope;
	if (known !== undefined && known.from === scope) return known.scope;
	const made: ExecutionScope = {
		...scope,
		providers: scope?.providers ?? new Map(),
		context,
	};
	state.repositoryScope = { from: scope, scope: made };
	return made;
}

/**
 * `repositoryScopeOf` for the repository of `declared`: with the name of the
 * use case, `source`, when its writes leave entries in the audit log.
 */
function scopeReaderOf(
	declared: RepositoryState | undefined,
	state: ExecutionState,
	source: string,
): () => ExecutionScope | undefined {
	if (!leavesEntries(declared, findState)) {
		return () => repositoryScopeOf(state);
	}
	let known: { from: ExecutionScope | undefined; scope: ExecutionScope };
	return () => {
		const from = repositoryScopeOf(state);
		if (known === undefined || known.from !== from) {
			known = {
				from,
				scope: {
					...from,
					providers: from?.providers ?? new Map(),
					audit: { ...from?.audit, useCase: source },
				},
			};
		}
		return known.scope;
	};
}

/**
 * What the methods of `overrides` get as `this`: `overrides` itself, or, for
 * a repository that a scope keeps apart or that is audited, a view of it in
 * this execution.
 */
function overridesView(
	overrides: object,
	state: ExecutionState,
	source: string,
): object {
	const declared = findState(overrides);
	if (
		declared === undefined ||
		(scopeKeysOf(declared).size === 0 && !leavesEntries(declared, findState))
	) {
		return overrides;
	}
	const scopeOf = scopeReaderOf(declared, state, source);
	return writingThrough(overrides, (key, receiver) =>
		key === ScopeKey ? scopeOf() : Reflect.get(overrides, key, receiver),
	);
}

/** A view of `target` that reads with `get` and writes to `target` itself. */
function writingThrough(
	target: object,
	get: (key: PropertyKey, receiver: unknown) => unknown,
): object {
	return new Proxy(Object.create(target), {
		get: (_view, key, receiver) => get(key, receiver),
		set: (_view, key, value) => Reflect.set(target, key, value),
		defineProperty: (_view, key, descriptor) =>
			Reflect.defineProperty(target, key, descriptor),
		deleteProperty: (_view, key) => Reflect.deleteProperty(target, key),
	});
}

/**
 * The methods of `repository`, with those of `overrides` in their place, that
 * run only while the use case executes, and hand the events of the entities
 * of the repository they take and give to it. The methods of the repository
 * run with a view of it as `this`, so that what they call on `this` (and the
 * overrides) goes through the same methods; the events of each call go up
 * once, as every call drains the entities it handles. The methods of
 * `overrides` run with `overrides` as `this`.
 */
function bindRepository(
	repository: AnyRepository,
	overrides: object | undefined,
	state: ExecutionState,
	source: string,
): object {
	const Entity = repository.entity;
	const repositoryName = recordNameOf(Entity);
	const declared = findState(repository);
	const scopeOf = scopeReaderOf(declared, state, source);
	const bound: Record<string, unknown> = Object.create(null);
	keepKeyReader(bound, keyReaderFor(Entity));
	// What the methods of the repository get as `this`: the bound methods, and the
	// repository for the rest, as the receiver, so that its getters see the view.
	const view = writingThrough(repository, (key, receiver) => {
		if (typeof key === "string" && Object.hasOwn(bound, key)) {
			return bound[key];
		}
		if (key === ScopeKey) return scopeOf();
		const value = Reflect.get(repository, key, receiver);
		// The provider of the call, if its scope replaces the declared one.
		return key === "provider" && state.scope
			? (state.scope.providers.get(value) ?? value)
			: value;
	});
	keepBoundView(bound, view);
	// Each method by name, with the span its call is a child of.
	const calls: Record<
		string,
		(args: unknown[], parent: ITraceSpan | undefined) => Promise<unknown>
	> = Object.create(null);
	// With a tracer, what a traced call of the repository gets as `this`: the
	// view, whose methods are children of the span of that call.
	const nestedView = (span: ITraceSpan): object =>
		new Proxy(view, {
			get: (_target, key, receiver) =>
				typeof key === "string" && Object.hasOwn(calls, key)
					? (...args: unknown[]) => (calls[key] as Call)(args, span)
					: Reflect.get(view, key, receiver),
		});
	type Call = (
		args: unknown[],
		parent: ITraceSpan | undefined,
	) => Promise<unknown>;
	/**
	 * A `findBy<Key>` asked to lock gives the entity of a locked read, or none:
	 * an override that leaves the options out would hold nothing. What a test
	 * gives `execute` in place of the method, with no transaction, is its own.
	 */
	const assertHeld = (
		name: string,
		[, options]: unknown[],
		result: unknown,
		target: object,
	) => {
		if (
			!name.startsWith("findBy") ||
			(options as { lock?: unknown } | null | undefined)?.lock !== true ||
			typeof result !== "object" ||
			result === null
		)
			return;
		const providers = state.scope?.providers;
		if (!providers?.size && !(target instanceof AbstractRepository)) return;
		// With `include` the entity comes beside its children.
		const read =
			(options as { include?: unknown }).include === undefined
				? result
				: (result as { entity?: unknown }).entity;
		if (isHeld(Object(read), providers?.values() ?? [])) return;
		throw new InvalidRepositoryQuery({
			source: declared?.name ?? repositoryName,
			details: {
				reason: `"${name}" with lock gave an entity whose row is not held: its override must give the options to the method it calls (docs/repositories.md#lock-a-row).`,
			},
		});
	};
	const bind = (target: object, name: string, receiver: object) => {
		const method = (target as Record<string, (...args: unknown[]) => unknown>)[
			name
		] as (...args: unknown[]) => unknown;
		const call: Call = async (args, parent) => {
			if (!state.active) throw new InvalidUseCaseDependencies({ source });
			if (WRITES.has(name)) markWritten(state);
			const started = clock();
			// Traced only when the use case is: its span, or the span of the
			// repository call that made this one, is the parent.
			const result =
				parent === undefined
					? await method.apply(receiver, args)
					: await traced(
							state.tracer as ITracer,
							`repository ${repositoryName}.${name}`,
							{
								"afora.repository": repositoryName,
								"afora.method": name,
								"afora.use_case": source,
							},
							parent,
							ExceptionLayers.Repository,
							(span) =>
								method.apply(
									span !== undefined && receiver === view
										? nestedView(span)
										: receiver,
									args,
								),
						);
			assertHeld(name, args, result, target);
			writeLog(loggerOfCall(state), "debug", "repository", {
				repository: repositoryName,
				method: name,
				useCase: source,
				ms: elapsed(started),
			});
			for (const arg of args) pullEntities(arg, Entity, state, declared);
			pullEntities(result, Entity, state, declared);
			return result;
		};
		calls[name] = call;
		bound[name] = (...args: unknown[]) => call(args, state.span);
	};
	for (const name of methodNamesOf(repository)) bind(repository, name, view);
	if (overrides) {
		const receiver = overridesView(overrides, state, source);
		for (const name of new Set([
			...methodNamesOf(repository),
			...methodNamesOf(overrides),
		])) {
			if (typeof (overrides as Record<string, unknown>)[name] === "function") {
				bind(overrides, name, receiver);
			}
		}
	}
	bound.entity = Entity;
	bound.actions = repository.actions;
	if (declared?.scope !== undefined) bound.scope = declared.scope;
	keepIncludeView(
		bound,
		overrides === undefined
			? view
			: findState(overrides) && overridesView(overrides, state, source),
	);
	return Object.freeze(bound);
}

/**
 * The context a child gets: the keys of its own context blueprint picked from
 * the one of its parent. A child without a context gets none.
 */
function narrowedContext(
	Child: AnyUseCaseClass,
	parent: object | undefined,
): object | undefined {
	if (!Child.context || parent === undefined) return undefined;
	const picked: Record<string, unknown> = {};
	for (const key of Object.keys(Child.context.properties)) {
		if (Object.hasOwn(parent, key)) {
			picked[key] = (parent as Record<string, unknown>)[key];
		}
	}
	return picked;
}

/** A getter that throws `ServiceNotBound` for `service`. */
function unboundService(service: AnyService, source: string): () => never {
	return () => {
		throw new ServiceNotBound({
			source,
			details: { service: service.name },
		});
	};
}

/** The request id of each call, by the services it makes (shared by its use cases). */
const requestIds = new WeakMap<object, string>();

/**
 * The value of `service` for the call of `state`: made by the factory its
 * application binds, once per call (the scope keeps it for the use cases the
 * call runs). `undefined` when no application binds it.
 */
function serviceOfCall(
	state: ExecutionState,
	service: AnyService,
): Promise<unknown> | undefined {
	const factory = serviceFactoriesOf(state.owner)?.[service.name];
	const made = state.scope?.services;
	if (factory === undefined || made === undefined) return undefined;
	let value = made.get(service.name);
	if (value === undefined) {
		const scope = state.scope as ExecutionScope;
		const context = scope.context ?? state.context;
		let requestId = requestIds.get(made);
		if (requestId === undefined) {
			requestId = requestIdOf(context);
			requestIds.set(made, requestId);
		}
		const serviceScope: ServiceScope = {
			name: service.name,
			context,
			requestId,
			principal: scope.origin?.principal,
			native: scope.origin?.native,
			logger: loggerOfCall(state) ?? silentLogger,
			// Made only if it is read.
			get signal() {
				return signalOf(state);
			},
			environment: (environment) =>
				(scope.environments?.get(environment) ?? environment.load()) as never,
		};
		const startSpan = (service as TracedServiceDeclaration)[
			ServiceTraceKey
		]?.startSpanOf(made, () => state);
		if (startSpan) Object.assign(serviceScope, { startSpan });
		value = Promise.resolve().then(() => factory(serviceScope));
		// Awaited by the use cases that read it; never an unhandled rejection.
		value.catch(() => {});
		made.set(service.name, value);
	}
	return value;
}

/**
 * Gives the call the flags it evaluates, once: those an `access.flag` already
 * read, else its own, from the provider of the application. Every use case the call
 * runs reads them, so a flag has one value in it.
 */
function holdFlags(state: ExecutionState, declaration: RuntimeDeclaration) {
	if (state.scope?.flags !== undefined) return;
	const application = (state.owner as FlagsHolder)[ApplicationFlagsKey];
	const engine = engineOf(
		declaration.flags?.[0] ??
			(application && Object.values(application.flags)[0]),
	);
	if (engine === undefined) return;
	const origin = state.scope?.origin;
	const [key, ...others] = scopeContextKeysOf(declaration.dependencies);
	state.scope = {
		...state.scope,
		providers: state.scope?.providers ?? new Map(),
		flags: engine.hold(application?.provider, {
			principal: origin?.principal,
			tenant:
				origin?.tenant?.value ??
				(key !== undefined && others.length === 0
					? (state.context as Record<string, unknown> | undefined)?.[key]
					: undefined),
		}),
	};
}

/** The value of each of `flags` for the call of `state`, by name. */
async function flagValuesOf(
	state: ExecutionState,
	flags: readonly AnyFlag[],
): Promise<Readonly<Record<string, unknown>>> {
	const held = state.scope?.flags as FlagsHeld;
	const values = await Promise.all(
		flags.map((flag) => held.read(flag, loggerOfCall(state))),
	);
	return Object.freeze(
		Object.fromEntries(
			flags.map((flag, index) => [flag.name, values[index]?.value]),
		),
	);
}

/** Whether `value` can replace `dependency` in `execute`. */
function isOverrideOf(dependency: UseCaseDependency, value: unknown): boolean {
	if (isService(dependency)) return value !== undefined;
	if (isLoggerDeclaration(dependency)) return isLogger(value);
	if (isCurrentDeliveryDeclaration(dependency)) {
		// `undefined` is what it gives outside a delivery.
		return value === undefined || isCurrentDeliveryInfo(value);
	}
	if (isJobReference(dependency)) return isJobHandle(value);
	if (isRepository(dependency) || isEnvironment(dependency)) {
		return typeof value === "object" && value !== null && !Array.isArray(value);
	}
	return typeof value === "function";
}

/**
 * Throws `InvalidUseCaseDependencies` when `value`, a repository given in
 * place of `dependency`, would not keep the tenants it keeps apart.
 */
function assertKeepsScope(
	source: string,
	dependency: unknown,
	value: unknown,
): void {
	if (!isRepository(dependency)) return;
	const reason = scopeLostBy(dependency, value);
	if (reason === undefined) return;
	throw new InvalidUseCaseDependencies({
		source,
		cause: new InvalidRepositoryDeclaration({ source, details: { reason } }),
	});
}

/** The declared use case each class an application bound comes from. */
const boundFrom = new WeakMap<object, AnyUseCaseClass>();

/** Keeps `Declared` as the use case `Bound` (made by an application) comes from. @internal */
export function markBoundUseCase(
	Bound: AnyUseCaseClass,
	Declared: AnyUseCaseClass,
): void {
	boundFrom.set(Bound, Declared);
}

/**
 * What identifies `dependency` in a `replace`: the declared use case of a
 * bound one, the declaration of a repository (shared by the repositories
 * that extend it or are bound from it), or the environment, the `Logger` or
 * the service itself. `undefined` for what cannot be a dependency.
 */
function replacementKeyOf(dependency: unknown): object | undefined {
	if (isUseCaseClass(dependency)) {
		let Declared: AnyUseCaseClass = dependency;
		for (
			let from = boundFrom.get(Declared);
			from !== undefined;
			from = boundFrom.get(Declared)
		) {
			Declared = from;
		}
		return Declared;
	}
	if (isRepository(dependency)) return repositoryDeclarationOf(dependency);
	return isEnvironment(dependency) ||
		isLoggerDeclaration(dependency) ||
		isCurrentDeliveryDeclaration(dependency) ||
		isJobReference(dependency) ||
		isService(dependency)
		? (dependency as object)
		: undefined;
}

/** How an unused replacement of `dependency` is named in `UnusedUseCaseReplacement`. */
function replacementNameOf(dependency: UseCaseDependency): string {
	if (isUseCaseClass(dependency))
		return `the use case "${dependency.useCaseName}"`;
	if (isRepository(dependency)) {
		return `the repository of "${recordNameOf(dependency.entity)}"`;
	}
	if (isService(dependency)) return `the service "${dependency.name}"`;
	if (isLoggerDeclaration(dependency)) return "Logger";
	if (isCurrentDeliveryDeclaration(dependency)) return "CurrentDelivery";
	if (isJobReference(dependency)) return `the job "${dependency.name}"`;
	return `the environment of ${Object.keys(
		(dependency as AnyEnvironment).blueprint.properties,
	).join(", ")}`;
}

/**
 * The replacements of a call of `UseCase`, by the declaration they replace
 * (see `replacementKeyOf`), each checked as an override of it is (an
 * environment's variables parsed once); `undefined` without any. Every one
 * must be declared by a use case the call runs: `UseCase`, and the use
 * cases it declares at any depth, except those replaced, by `replace` or by
 * the direct `overrides` of `UseCase`.
 *
 * @throws {@link InvalidUseCaseDependencies} when `replace` is not a list of `[declaration, replacement]` pairs, names one twice, or gives the wrong kind of value.
 * @throws {@link UnusedUseCaseReplacement} when no use case of the call declares one.
 * @internal
 */
export function replacementsOf(
	UseCase: AnyUseCaseClass,
	replace: unknown,
	overrides?: unknown,
): ReadonlyMap<object, unknown> | undefined {
	if (replace === undefined) return undefined;
	const source = UseCase.useCaseName;
	const invalid = (): never => {
		throw new InvalidUseCaseDependencies({ source });
	};
	if (!Array.isArray(replace)) invalid();
	const replacements = new Map<object, unknown>();
	const declarations = new Map<object, UseCaseDependency>();
	for (const entry of replace as unknown[]) {
		if (!Array.isArray(entry) || entry.length !== 2) invalid();
		const [declaration, replacement] = entry as [unknown, unknown];
		const key = replacementKeyOf(declaration);
		if (
			key === undefined ||
			replacements.has(key) ||
			!isOverrideOf(declaration as UseCaseDependency, replacement)
		) {
			invalid();
		}
		assertKeepsScope(source, declaration, replacement);
		let value = replacement;
		if (isEnvironment(declaration)) {
			const parsed = declaration.blueprint.safeParse(replacement);
			if (parsed.issues) return invalid();
			value = Object.freeze(parsed.value);
		}
		replacements.set(key as object, value);
		declarations.set(key as object, declaration as UseCaseDependency);
	}
	if (replacements.size === 0) return undefined;
	// The declarations the call can reach: a replaced use case runs no other.
	const used = new Set<object>();
	const visited = new Set<object>();
	const visit = (Class: AnyUseCaseClass, skipped: object | undefined) => {
		visited.add(Class);
		for (const [name, dependency] of Object.entries(Class.dependencies)) {
			if (skipped !== undefined && Object.hasOwn(skipped, name)) continue;
			const key = replacementKeyOf(dependency);
			if (key !== undefined && replacements.has(key)) {
				used.add(key);
			} else if (isUseCaseClass(dependency) && !visited.has(dependency)) {
				visit(dependency, undefined);
			}
		}
	};
	visit(
		UseCase,
		typeof overrides === "object" && overrides !== null ? overrides : undefined,
	);
	if (used.size !== replacements.size) {
		throw new UnusedUseCaseReplacement({
			source,
			details: {
				replacements: [...declarations]
					.filter(([key]) => !used.has(key))
					.map(([, declaration]) => replacementNameOf(declaration)),
			},
		});
	}
	return replacements;
}

/**
 * What the static `run` of a use case does: a new instance over the
 * replacements of `options.replace`, executed with `options.dependencies`;
 * its response, or with `events: true` the response and the events.
 */
async function runUseCase(
	UseCase: AnyUseCaseClass,
	input: unknown,
	options: unknown,
): Promise<unknown> {
	const given = (options ?? {}) as {
		readonly context?: unknown;
		readonly dependencies?: unknown;
		readonly replace?: unknown;
		readonly events?: unknown;
	};
	const replacements = replacementsOf(
		UseCase,
		given.replace,
		given.dependencies,
	);
	const instance = new UseCase(input, {
		context: given.context,
		...(replacements === undefined
			? {}
			: { [ScopeKey]: { providers: new Map(), replacements } }),
	}) as unknown as {
		execute(dependencies?: unknown): Promise<unknown>;
		pullEvents(): EntityEvent[];
	};
	const value = await instance.execute(given.dependencies);
	return given.events === true
		? { value, events: instance.pullEvents() }
		: value;
}

/** An operation with validated input, dependency functions and a drainable event queue. */
export abstract class AbstractUseCase<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
> {
	readonly input: Readonly<BlueprintValue<Input>>;

	constructor(input: BlueprintInput<Input>, ...args: unknown[]) {
		const declaration = this.constructor as unknown as RuntimeDeclaration;
		const source = declaration.useCaseName;
		const parsed = declaration.blueprint.safeParse(input);
		if (parsed.issues) invalidUseCaseValue(parsed.issues, source, "input");
		this.input = parsed.value as BlueprintValue<Input>;
		const options = args[0] as
			| {
					context?: unknown;
					[ScopeKey]?: ExecutionScope;
					[PartsKey]?: PartsCall;
					[CallerKey]?: ExecutionState;
			  }
			| undefined;
		// Bound by an application made by `app.with`: its replacements reach
		// every use case of the call, under those of the call itself.
		const ofApplication = applicationReplacementsOf(this.constructor);
		const scope =
			ofApplication === undefined
				? options?.[ScopeKey]
				: withApplicationReplacements(options?.[ScopeKey], ofApplication);
		let context: object | undefined;
		if (declaration.context) {
			// The context is shared by the use case and those it runs: frozen at every depth.
			const checked = parseField(
				declaration.context,
				options?.context,
				[],
				"blueprint",
				true,
			);
			if (checked.issues)
				invalidUseCaseValue(checked.issues, source, "context");
			context = checked.value as object;
			assertTenantOfCall(source, scope?.origin?.tenant, context);
		}
		// `context` is typed by `UseCaseConstructor`, which knows the declaration.
		Object.defineProperty(this, "context", {
			value: context,
			enumerable: true,
		});
		Object.defineProperty(this, "input", {
			writable: false,
			configurable: false,
		});

		if (declaration.flags !== undefined) {
			Object.defineProperty(this, "flags", {
				get: () => states.get(this)?.flags,
				enumerable: true,
			});
		}

		const implementation = this.execute;
		if (typeof implementation !== "function") {
			throw new InvalidUseCaseDeclaration({
				source,
				details: { reason: "Implement execute as a prototype method." },
			});
		}
		const generator = generatorIssue(implementation, declaration.parts);
		if (generator !== undefined) {
			throw new InvalidUseCaseDeclaration({
				source,
				details: { reason: generator },
			});
		}
		rememberCaller(this, scope?.origin?.principal);
		const state: ExecutionState = {
			context,
			scope,
			started: false,
			active: false,
			events: [],
			dependencies: Object.create(null),
			owner: this.constructor,
			...(options?.[CallerKey] === undefined
				? {}
				: { caller: options[CallerKey] }),
		};
		states.set(this, state);
		for (const [key, dependency] of Object.entries(declaration.dependencies)) {
			if (isRepository(dependency)) {
				state.dependencies[key] = bindRepository(
					dependency,
					undefined,
					state,
					source,
				);
				continue;
			}
			if (isService(dependency)) {
				// Made when `execute` starts: until then, and after, it is not read.
				Object.defineProperty(state.dependencies, key, {
					get:
						serviceFactoriesOf(state.owner)?.[dependency.name] === undefined
							? unboundService(dependency, source)
							: () => {
									throw new ServiceOutsideExecution({
										source,
										details: { service: dependency.name },
									});
								},
					enumerable: true,
				});
				continue;
			}
			if (isLoggerDeclaration(dependency)) {
				// The logger of the call, resolved on use: a started application
				// can give one after the use case was built.
				Object.defineProperty(state.dependencies, key, {
					get: () => loggerOfCall(state) ?? silentLogger,
					enumerable: true,
				});
				continue;
			}
			if (isCurrentDeliveryDeclaration(dependency)) {
				Object.defineProperty(state.dependencies, key, {
					get: () => state.scope?.delivery,
					enumerable: true,
				});
				continue;
			}
			if (isJobReference(dependency)) {
				const { name } = dependency;
				state.dependencies[key] = Object.freeze({
					enqueue: async (value?: unknown, options?: JobEnqueueOptions) => {
						if (!state.active) throw new InvalidUseCaseDependencies({ source });
						return enqueueJob(state, source, name, value, options);
					},
				});
				continue;
			}
			if (isEnvironment(dependency)) {
				// Read on use, so that a use case is built without its environment;
				// a command running the call may give its variables instead.
				Object.defineProperty(state.dependencies, key, {
					get: () =>
						state.scope?.environments?.get(dependency) ?? dependency.load(),
					enumerable: true,
				});
				continue;
			}
			const Child = dependency as AnyUseCaseClass;
			state.dependencies[key] = async (value: unknown) => {
				if (!state.active) throw new InvalidUseCaseDependencies({ source });
				const child = new Child(value, {
					context: narrowedContext(Child, state.context),
					[ScopeKey]: state.childScope ?? state.scope,
					[CallerKey]: state,
				});
				try {
					return await child.execute();
				} finally {
					state.events.push(...child.pullEvents());
				}
			};
		}
		Object.freeze(state.dependencies);
		// Own, immutable wrapper: subclasses implement only the prototype method.
		const run = async (overrides: unknown = {}) => {
			if (state.started) throw new UseCaseAlreadyExecuted({ source });
			state.started = true;
			// The services of the call are made once for every use case it
			// runs: the first that can make one keeps them in the scope.
			if (
				state.scope?.services === undefined &&
				serviceFactoriesOf(state.owner) !== undefined
			) {
				state.scope = {
					...state.scope,
					providers: state.scope?.providers ?? new Map(),
					services: new Map(),
					context: state.scope?.context ?? state.context,
				};
			}
			holdFlags(state, declaration);
			// The outermost use case of a call ends the spans its services
			// left open: it marks the values of the services under `""`.
			const made = state.scope?.services as Map<string, unknown> | undefined;
			const outermost = made?.has("") === false;
			if (outermost) made?.set("", undefined);
			const endServiceSpans = () => {
				if (outermost) (made?.get("") as (() => void) | undefined)?.();
			};
			// Its span starts before the dependencies are resolved, so that
			// their failures show.
			const tracer = resolveTracer(state.scope?.tracer, state.owner);
			const span =
				tracer === undefined ? undefined : traceUseCase(tracer, state, source);
			let resolved: Record<string, unknown> | undefined;
			/** The repositories given in place of those declared, by key. */
			let substituted: Map<string, unknown> | undefined;
			const services: [string, Promise<unknown>][] = [];
			try {
				// Before anything of a use case that answers in parts is made.
				const signal = options?.[PartsKey]?.signal;
				if (declaration.parts !== undefined && signal?.aborted) {
					throw callAborted(source, signal);
				}
				if (
					typeof overrides !== "object" ||
					overrides === null ||
					Array.isArray(overrides) ||
					Reflect.ownKeys(overrides).some(
						(key) =>
							typeof key !== "string" ||
							!Object.hasOwn(declaration.dependencies, key) ||
							!isOverrideOf(
								declaration.dependencies[key] as UseCaseDependency,
								(overrides as Record<string, unknown>)[key],
							),
					)
				) {
					throw new InvalidUseCaseDependencies({ source });
				}
				const replaced = overrides as Record<string, unknown>;
				for (const [key, value] of Object.entries(replaced)) {
					assertKeepsScope(source, declaration.dependencies[key], value);
				}
				const dependencies: Record<string, unknown> = {};
				// What the `replace` of the call gives for a declaration, checked
				// already: after the direct overrides, which win.
				const replacements = state.scope?.replacements;
				const substitutes: [string, unknown, boolean][] = Object.entries(
					replaced,
				).map(([key, value]) => [key, value, false]);
				for (const [key, dependency] of Object.entries(
					declaration.dependencies,
				)) {
					if (Object.hasOwn(replaced, key)) continue;
					if (replacements !== undefined) {
						const replacementKey = replacementKeyOf(dependency);
						if (
							replacementKey !== undefined &&
							replacements.has(replacementKey)
						) {
							substitutes.push([key, replacements.get(replacementKey), true]);
							continue;
						}
					}
					if (isService(dependency)) {
						const value = serviceOfCall(state, dependency);
						if (value === undefined) {
							Object.defineProperty(dependencies, key, {
								get: unboundService(dependency, source),
								enumerable: true,
							});
						} else {
							services.push([key, value]);
						}
						continue;
					}
					dependencies[key] = state.dependencies[key];
				}
				for (const [key, substitute, checked] of substitutes) {
					const dependency = declaration.dependencies[key] as UseCaseDependency;
					if (isRepository(dependency)) {
						substituted ??= new Map();
						substituted.set(key, substitute);
						dependencies[key] = bindRepository(
							dependency,
							substitute as object,
							state,
							source,
						);
						continue;
					}
					if (
						isLoggerDeclaration(dependency) ||
						isCurrentDeliveryDeclaration(dependency) ||
						isJobReference(dependency) ||
						isService(dependency)
					) {
						dependencies[key] = substitute;
						continue;
					}
					if (isEnvironment(dependency)) {
						if (checked) {
							dependencies[key] = substitute;
							continue;
						}
						const parsed = dependency.blueprint.safeParse(substitute);
						if (parsed.issues) throw new InvalidUseCaseDependencies({ source });
						dependencies[key] = Object.freeze(parsed.value);
						continue;
					}
					const Child = dependency as AnyUseCaseClass;
					dependencies[key] = async (value: unknown) => {
						if (!state.active) throw new InvalidUseCaseDependencies({ source });
						const childSource = Child.useCaseName;
						const input = Child.blueprint.safeParse(value);
						if (input.issues)
							invalidUseCaseValue(input.issues, childSource, "input");
						const given = await guard(
							{ layer: ExceptionLayers.UseCase, source: childSource },
							() => {
								const answer = (substitute as (input: unknown) => unknown)(
									input.value,
								);
								return Child.parts === undefined
									? answer
									: partsAnswerOf(
											answer,
											Child.parts,
											partsHostOf(childSource, Child.parts, state, undefined),
										);
							},
						);
						// A child gives its body only, whatever status it chose.
						const output = parseResponse(
							Child.response,
							takeStatus(given).body,
						);
						if (output.issues)
							invalidUseCaseValue(output.issues, childSource, "response");
						collectEvents(Child.response, output.value, state);
						return output.value;
					};
				}
				resolved = dependencies;
			} catch (error) {
				if (tracer !== undefined) {
					endServiceSpans();
					failSpan(span, error, ExceptionLayers.UseCase);
					untrace(state);
				}
				throw error;
			}
			state.active = true;
			const started = clock();
			// The values of the services, then the implementation.
			const perform = async () => {
				for (const [key, value] of services) {
					const made = await value;
					(resolved as Record<string, unknown>)[key] =
						span === undefined
							? made
							: ((declaration.dependencies[key] as TracedServiceDeclaration)[
									ServiceTraceKey
								]?.view(
									made,
									(declaration.dependencies[key] as AnyService).name,
									source,
									() => (state.active ? state : undefined),
								) ?? made);
				}
				state.resolved = Object.freeze(resolved);
				if (declaration.flags !== undefined) {
					state.flags = await flagValuesOf(state, declaration.flags);
				}
				if (declaration.steps !== undefined) {
					setAtomic(state.resolved as object, (key) => {
						return atomicFor(
							state,
							(
								findState(substituted?.get(key)) ??
								findState(declaration.dependencies[key])
							)?.provider,
						);
					});
					setStepHost(this, {
						delivery: state.scope?.delivery,
						enqueue: (name, value, options) =>
							enqueueJob(state, source, name, value, options),
						attempt: (run, held) => attemptIn(state, run, held),
						retryRefusal: () => retryRefusalOf(state),
						guarded: (run, held) =>
							state.scope?.providers.size ? attemptIn(state, run, held) : run(),
						tryRefusal: () => nestingRefusalOf(state, "try"),
						trace:
							span === undefined
								? undefined
								: (...step) => tracedStep(state, ...step),
					});
				}
				const returned = implementation.call(
					this,
					state.resolved as DependencyOverrides<Dependencies>,
				);
				return declaration.parts === undefined
					? returned
					: partsAnswerOf(
							returned,
							declaration.parts,
							partsHostOf(
								source,
								declaration.parts,
								state,
								options?.[PartsKey],
							),
						);
			};
			try {
				const returned = await guard(
					{ layer: ExceptionLayers.UseCase, source },
					() =>
						span === undefined
							? perform()
							: runInSpan(tracer as ITracer, span, perform),
				).catch((error: unknown) => {
					keepConflictFrame(error);
					throw error;
				});
				if (declaration.parts === undefined) {
					refuseGenerator(returned, source);
				}
				// The view `withStatus` made carries the status of this call.
				const { status, body } = takeStatus(returned);
				const parsed = parseResponse(declaration.response, body);
				if (parsed.issues)
					invalidUseCaseValue(parsed.issues, source, "response");
				collectEvents(declaration.response, parsed.value, state);
				writeLog(loggerOfCall(state), "debug", "use-case", {
					useCase: source,
					outcome: "ok",
					ms: elapsed(started),
				});
				endServiceSpans();
				endSpan(span);
				// Read by the command that runs it for an output; `execute`
				// gives the body only.
				state.status = status;
				return parsed.value;
			} catch (error) {
				logFailure(
					loggerOfCall(state),
					"use-case-failed",
					{ useCase: source, ms: elapsed(started) },
					error,
				);
				endServiceSpans();
				failSpan(span, error, ExceptionLayers.UseCase);
				throw error;
			} finally {
				const release = () => {
					state.active = false;
					state.resolved = undefined;
					if (tracer !== undefined) untrace(state);
				};
				// A generator an abort left running cleans up with what it had.
				if (state.closing === undefined) release();
				else state.closing.then(release);
			}
		};
		// Bound by an application with a `runtime`: the call runs with its services.
		const runtime = (state.owner as RuntimeHolder)[ApplicationRuntimeKey];
		const withRuntime =
			runtime === undefined
				? run
				: (...args: [unknown?]) =>
						withApplicationRuntime(runtime, () => run(...args));
		// Bound by a strict test application: its writes are checked, from
		// whatever async context the use case is called.
		const strict = (state.owner as StrictWritesHolder)[StrictWritesKey];
		Object.defineProperty(this, "execute", {
			value:
				strict === undefined
					? withRuntime
					: (...args: [unknown?]) => {
							const writes = strict();
							return writes === undefined
								? withRuntime(...args)
								: writes.run(() => withRuntime(...args));
						},
		});
	}

	/** Default parameter for implementations: `execute(deps = this.dependencies)`. */
	get dependencies(): DependencyFunctions<Dependencies> {
		const state = states.get(this);
		return (state?.resolved ??
			state?.dependencies) as DependencyFunctions<Dependencies>;
	}

	/**
	 * The `signal` of the call, that of its caller and of its services: the
	 * one given to `command.run`, else one that never aborts. It asks, and
	 * does not undo: give it to what can stop (a request to a model), and what
	 * was already done stays done. A use case without `parts`, and a
	 * dependency with them, is not interrupted by it: read it to stop.
	 *
	 * @experimental
	 */
	get signal(): AbortSignal {
		return signalOf(states.get(this) as ExecutionState);
	}

	/**
	 * Runs the operation and gives its response. `dependencies` replace the
	 * declared ones for this call: a function for a use case, some methods of a
	 * repository, the variables of an environment. An implementation may
	 * return `withStatus(status, body)` to choose the HTTP status of the
	 * response; the call resolves with the validated body, without it.
	 *
	 * @throws {@link UseCaseAlreadyExecuted} when this instance already executed.
	 * @throws {@link InvalidUseCaseDependencies} when an override names an undeclared dependency or is of the wrong kind.
	 */
	abstract execute(
		dependencies?: DependencyOverrides<Dependencies>,
	): Promise<ResponseValue<Output>>;

	/** Immediately drains collected events; never executes their handlers. */
	pullEvents(): EntityEvent[] {
		return states.get(this)?.events.splice(0) ?? [];
	}
}

/**
 * An instance of a use case that declares `parts`: as any other, and its
 * `execute` may be `async *execute()`, yielding parts and returning the
 * response. A type only: no class of this name exists at run time.
 *
 * @experimental
 */
export declare abstract class AbstractPartsUseCase<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Parts extends IBlueprintCollection,
> {
	readonly input: Readonly<BlueprintValue<Input>>;
	get dependencies(): DependencyFunctions<Dependencies>;
	/** The `signal` of the call, else one that never aborts. */
	get signal(): AbortSignal;
	/** Immediately drains collected events; never executes their handlers. */
	pullEvents(): EntityEvent[];
	abstract execute(
		dependencies?: DependencyOverrides<Dependencies>,
	):
		| Promise<ResponseValue<Output>>
		| AsyncGenerator<BlueprintInput<Parts>, ResponseValue<Output>, unknown>;
}

/** What every use case class carries, abstract or not. */
type UseCaseStatics<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined,
	Parts extends IBlueprintCollection | undefined = undefined,
> = {
	readonly [Kind]: "use-case";
	readonly useCaseName: string;
	readonly blueprint: IBlueprint<Input>;
	readonly response: ResponseBlueprint<Output>;
	readonly dependencies: Dependencies;
	/** The blueprint of the context of each call, or `undefined`. */
	readonly context: Context extends IBlueprintCollection
		? IBlueprint<Context>
		: undefined;
	readonly description: string | undefined;
	readonly tags: readonly string[];
	readonly deprecated: boolean;
	/** The exceptions a caller should expect. */
	readonly errors: readonly AnyExceptionClass[];
	/** Where it is served over HTTP, from the `route` setting or `@Route`. */
	readonly route: RouteDeclaration | undefined;
	/** Who may call it, from the `access` setting or `@Access`. */
	readonly access: AccessDeclaration | undefined;
	/** Whether a call repeated with the same key is answered once, from the `idempotent` setting. */
	readonly idempotent: boolean;
	/** What each part of its answer must be, from the `parts` setting. @experimental */
	readonly parts: Parts extends IBlueprintCollection
		? IBlueprint<Parts>
		: undefined;
	/**
	 * Runs a new instance and gives its response:
	 * `new UseCase(input, { context }).execute(dependencies)`, with every
	 * declaration of `replace` replaced in each use case of the call that
	 * declares it, at any depth. With `events: true`, gives
	 * `{ value, events }`. Called on a concrete class.
	 *
	 * @throws {@link InvalidUseCaseDependencies} when an override or a replacement is of the wrong kind.
	 * @throws {@link UnusedUseCaseReplacement} when no use case of the call declares a replaced declaration.
	 */
	run<const Declarations extends readonly unknown[] = []>(
		...args: UseCaseRunArgs<Input, Dependencies, Context, Declarations, true>
	): Promise<UseCaseExecution<ResponseValue<Output>>>;
	run<const Declarations extends readonly unknown[] = []>(
		...args: UseCaseRunArgs<Input, Dependencies, Context, Declarations>
	): Promise<ResponseValue<Output>>;
};

/** What a use case instance carries beyond `AbstractUseCase`. */
type UseCaseInstanceContext<Context extends IBlueprintCollection | undefined> =
	{
		/** What the caller supplied with the call, parsed and frozen; `undefined` without a declared context. */
		readonly context: Context extends IBlueprintCollection
			? Readonly<BlueprintValue<Context>>
			: undefined;
	};

/**
 * What {@link useCaseOf} gives without `steps`: an abstract class to extend,
 * implementing an async `execute`. Its constructor takes the input and, when
 * the use case declares a context, `{ context }`.
 */
export type UseCaseConstructor<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined = undefined,
> = (abstract new (
	input: BlueprintInput<Input>,
	...options: OptionsArgs<Context>
) => AbstractUseCase<Input, Output, Dependencies> &
	UseCaseInstanceContext<Context>) &
	UseCaseStatics<Input, Output, Dependencies, Context>;

/**
 * What `useCaseOf` gives with `parts`: an abstract class to extend,
 * implementing `execute` as an `async *` generator or as an async method.
 *
 * @experimental
 */
export type PartsUseCaseConstructor<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined,
	Parts extends IBlueprintCollection,
> = (abstract new (
	input: BlueprintInput<Input>,
	...options: OptionsArgs<Context>
) => AbstractPartsUseCase<Input, Output, Dependencies, Parts> &
	UseCaseInstanceContext<Context>) &
	UseCaseStatics<Input, Output, Dependencies, Context, Parts>;

/**
 * What `useCaseOf` gives with `steps`: concrete, its `execute` interprets the
 * steps. A subclass may still override `execute`.
 */
export type StepsUseCaseConstructor<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Dependencies extends UseCaseCollection,
	Context extends IBlueprintCollection | undefined = undefined,
> = (new (
	input: BlueprintInput<Input>,
	...options: OptionsArgs<Context>
) => Omit<AbstractUseCase<Input, Output, Dependencies>, "execute"> &
	UseCaseInstanceContext<Context> & {
		execute(
			dependencies?: DependencyOverrides<Dependencies>,
		): Promise<ResponseValue<Output>>;
	}) &
	UseCaseStatics<Input, Output, Dependencies, Context>;

/** `Class` whose instances have `this.flags`, when the use case declares flags. */
export type WithFlags<Class, Flags extends readonly AnyFlag[]> = [
	Flags,
] extends [readonly []]
	? Class
	: Class &
			// A mixin takes `any[]`, so that its instance type joins that of the class.
			(abstract new (
				// biome-ignore lint/suspicious/noExplicitAny: the signature of a mixin
				...args: any[]
			) => {
				/** The flags of the call, evaluated before `execute`. */
				readonly flags: FlagValues<Flags>;
			});

/**
 * Declares an operation. With `steps` the class is concrete: its `execute`
 * interprets them. Without, it is abstract: extend it and implement an async
 * execute method.
 *
 * @throws {@link InvalidUseCaseDeclaration} when the name, the blueprints or the dependencies are missing or of the wrong kind, or a setting is not valid.
 *
 * @example
 * ```ts
 * import { blueprintOf, useCaseOf } from "@afora/core";
 *
 * class Greet extends useCaseOf({
 * 	name: "Greet",
 * 	blueprint: blueprintOf((ctx) => ({ name: ctx.text })),
 * 	response: blueprintOf((ctx) => ({ message: ctx.string })),
 * }) {
 * 	override async execute() {
 * 		return { message: `Hello, ${this.input.name}!` };
 * 	}
 * }
 *
 * const { message } = await new Greet({ name: "Ana" }).execute();
 * ```
 */
export function useCaseOf<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	const Dependencies extends UseCaseCollection = Record<never, never>,
	Context extends IBlueprintCollection | undefined = undefined,
	const Steps extends
		| readonly UseCaseStep<NoInfer<Dependencies>>[]
		| undefined = undefined,
	Strict extends boolean = false,
	Parts extends IBlueprintCollection | undefined = undefined,
	const Flags extends readonly AnyFlag[] = readonly [],
>(
	settings: UseCaseDeclaration<
		Input,
		Output,
		Dependencies,
		Context,
		Steps,
		Strict,
		Parts,
		Flags
	>,
): WithFlags<
	[Steps] extends [undefined]
		? [Parts] extends [IBlueprintCollection]
			? PartsUseCaseConstructor<Input, Output, Dependencies, Context, Parts>
			: UseCaseConstructor<Input, Output, Dependencies, Context>
		: StepsUseCaseConstructor<Input, Output, Dependencies, Context>,
	Flags
>;
export function useCaseOf(
	settings: Parameters<typeof declareUseCase>[0],
): unknown {
	return declareUseCase(settings);
}

/**
 * A use case implementing `contract`, made by `contractOf`: its name,
 * blueprints, route and documentation are those of the contract, and it runs
 * with `settings` (`dependencies`, `context`, `access`, `steps`). It is the
 * class `useCaseOf` gives for those settings written inline, so it is served,
 * documented and generated the same way; without `steps`, extend it and
 * implement `execute`.
 *
 * @throws {@link InvalidUseCaseDeclaration} when `contract` is not made by `contractOf`, `settings` repeat what the contract declares, or a setting is not valid.
 *
 * @example
 * ```ts
 * import { blueprintOf, contractOf, implementationOf } from "@afora/core";
 *
 * const GreetContract = contractOf({
 * 	name: "Greet",
 * 	route: { method: "post", path: "/greet" },
 * 	blueprint: blueprintOf((ctx) => ({ name: ctx.text })),
 * 	response: blueprintOf((ctx) => ({ message: ctx.string })),
 * });
 *
 * class Greet extends implementationOf(GreetContract) {
 * 	override async execute() {
 * 		return { message: `Hello, ${this.input.name}!` };
 * 	}
 * }
 * ```
 */
export function implementationOf<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	Parts extends IBlueprintCollection,
	const Dependencies extends UseCaseCollection = Record<never, never>,
	Context extends IBlueprintCollection | undefined = undefined,
	const Flags extends readonly AnyFlag[] = readonly [],
>(
	contract: UseCaseContract<Input, Output, RouteDeclaration | undefined> & {
		readonly parts: IBlueprint<Parts>;
	},
	settings?: UseCaseImplementation<
		Input,
		Output,
		Dependencies,
		Context,
		undefined,
		false,
		Flags
	> & {
		readonly steps?: undefined;
	},
): WithFlags<
	PartsUseCaseConstructor<Input, Output, Dependencies, Context, Parts>,
	Flags
>;
export function implementationOf<
	Input extends IBlueprintCollection,
	Output extends UseCaseOutput,
	const Dependencies extends UseCaseCollection = Record<never, never>,
	Context extends IBlueprintCollection | undefined = undefined,
	const Steps extends
		| readonly UseCaseStep<NoInfer<Dependencies>>[]
		| undefined = undefined,
	Strict extends boolean = false,
	const Flags extends readonly AnyFlag[] = readonly [],
>(
	contract: UseCaseContract<Input, Output, RouteDeclaration | undefined>,
	settings?: UseCaseImplementation<
		Input,
		Output,
		Dependencies,
		Context,
		Steps,
		Strict,
		Flags
	>,
): WithFlags<
	[Steps] extends [undefined]
		? UseCaseConstructor<Input, Output, Dependencies, Context>
		: StepsUseCaseConstructor<Input, Output, Dependencies, Context>,
	Flags
>;
export function implementationOf(
	contract: unknown,
	settings: unknown = {},
): unknown {
	if (!isContract(contract)) {
		throw new InvalidUseCaseDeclaration({
			source: "implementationOf",
			details: { reason: "Expected a contract made by contractOf." },
		});
	}
	return declareUseCase(
		settingsOfContract(contract, settings) as Parameters<
			typeof declareUseCase
		>[0],
	);
}

/**
 * The settings of a use case implementing `contract` with `implementation`:
 * those of the contract, and what runs it.
 */
function settingsOfContract(
	contract: UseCaseContract<
		IBlueprintCollection,
		UseCaseOutput,
		RouteDeclaration | undefined
	>,
	implementation: unknown,
): unknown {
	const fail = (reason: string): never => {
		throw new InvalidUseCaseDeclaration({
			source: contract.name,
			details: { reason },
		});
	};
	if (
		typeof implementation !== "object" ||
		implementation === null ||
		Array.isArray(implementation)
	) {
		fail(
			"Expected the settings that implement the contract: { dependencies?, context?, access?, limits?, steps? }.",
		);
	}
	for (const key of Object.keys(implementation as object)) {
		if (CONTRACT_SETTINGS.includes(key)) {
			fail(
				`The contract declares "${key}": a use case implementing it does not declare it again.`,
			);
		}
	}
	const { name, blueprint, response, route } = contract;
	const { description, tags, deprecated, errors, idempotent, live } = contract;
	const { parts } = contract as { readonly parts?: AnyBlueprint };
	const presentation = declaredPresentationOf(contract);
	return {
		...(presentation === undefined ? {} : { presentation }),
		...(implementation as object),
		name,
		blueprint,
		response,
		...(route === undefined ? {} : { route }),
		...(description === undefined ? {} : { description }),
		tags,
		deprecated,
		errors,
		idempotent,
		...(live === undefined ? {} : { live }),
		...(parts === undefined ? {} : { parts }),
	};
}

/** The use case of `settings`, written inline (`useCaseOf`) or taken from a contract (`implementationOf`). */
function declareUseCase(
	settings: UseCaseSettings<
		IBlueprintCollection,
		UseCaseOutput,
		UseCaseCollection,
		IBlueprintCollection | undefined,
		IBlueprintCollection | undefined
	> & { readonly steps?: unknown; readonly strictSteps?: unknown },
): unknown {
	type Input = IBlueprintCollection;
	type Output = UseCaseOutput;
	type Dependencies = UseCaseCollection;
	type Context = IBlueprintCollection | undefined;
	const { name, blueprint, response, context } = settings;
	const { description, deprecated = false } = settings;
	const tags = settings.tags === undefined ? [] : settings.tags;
	const errors = settings.errors === undefined ? [] : settings.errors;
	const dependencies =
		settings.dependencies === undefined ? {} : settings.dependencies;
	if (
		typeof name !== "string" ||
		!name.trim() ||
		!isBlueprint(blueprint) ||
		blueprint.optional ||
		!isUseCaseResponse(response) ||
		typeof dependencies !== "object" ||
		dependencies === null ||
		Array.isArray(dependencies) ||
		Reflect.ownKeys(dependencies).some(
			(key) =>
				typeof key !== "string" ||
				!isDependency((dependencies as UseCaseCollection)[key]),
		)
	) {
		throw new InvalidUseCaseDeclaration({
			source: typeof name === "string" ? name : "useCaseOf",
			details: {
				reason:
					"Expected a name, an input blueprint, a response blueprint or list, and UseCase classes, repositories, environments, Logger or services as dependencies.",
			},
		});
	}
	const invalidSetting = (reason: string): never => {
		throw new InvalidUseCaseDeclaration({ source: name, details: { reason } });
	};
	if (context !== undefined && (!isBlueprint(context) || context.optional)) {
		invalidSetting("Expected context to be a non-optional blueprint.");
	}
	const missing = missingScopeContext(context, dependencies);
	if (missing !== undefined) invalidSetting(missing);
	if (description !== undefined && typeof description !== "string") {
		invalidSetting("Expected description to be a string.");
	}
	if (typeof deprecated !== "boolean") {
		invalidSetting("Expected deprecated to be a boolean.");
	}
	if (
		settings.strictSteps !== undefined &&
		typeof settings.strictSteps !== "boolean"
	) {
		invalidSetting("Expected strictSteps to be a boolean.");
	}
	if (
		!Array.isArray(tags) ||
		tags.some((tag) => typeof tag !== "string" || tag === "") ||
		new Set(tags).size !== tags.length
	) {
		invalidSetting("Expected tags to be distinct, non-empty strings.");
	}
	if (
		!Array.isArray(errors) ||
		!errors.every(isDeclaredException) ||
		new Set(errors).size !== errors.length
	) {
		invalidSetting(
			"Expected errors to be distinct classes made by exceptionOf.",
		);
	}
	let route: RouteDeclaration | undefined;
	if (settings.route !== undefined) {
		const declared = routeDeclarationOf(settings.route, blueprint, response);
		route = typeof declared === "string" ? invalidSetting(declared) : declared;
	}
	const { flags } = settings;
	if (
		flags !== undefined &&
		(!Array.isArray(flags) ||
			!flags.every((flag) => engineOf(flag) !== undefined) ||
			new Set(flags.map((flag) => flag.name)).size !== flags.length)
	) {
		invalidSetting(
			"Expected flags to be a list of flags made by flagOf, each name once.",
		);
	}
	let access: AccessDeclaration | undefined;
	if (settings.access !== undefined) {
		const declared = accessDeclarationOf(settings.access, blueprint);
		access = typeof declared === "string" ? invalidSetting(declared) : declared;
		const tenant = tenantAccessIssue(access, dependencies);
		if (tenant !== undefined) invalidSetting(tenant);
		const asked = flags?.find((flag) => flag.name === access?.flag);
		if (asked && typeof asked.default !== "boolean") {
			invalidSetting("Expected access.flag to name a boolean flag.");
		}
	}
	let limits: readonly UseCaseLimit[] | undefined;
	if (settings.limits !== undefined) {
		const declared = limitsDeclarationOf(settings.limits, blueprint, access);
		limits = typeof declared === "string" ? invalidSetting(declared) : declared;
	}
	const declaredIdempotent = idempotentDeclarationOf(settings.idempotent, {
		blueprint,
		context,
		route,
	});
	const idempotent =
		typeof declaredIdempotent === "string"
			? invalidSetting(declaredIdempotent)
			: declaredIdempotent;
	let live: LiveDeclaration | undefined;
	if (settings.live !== undefined) {
		const declared = liveInputOf(settings.live, {
			blueprint,
			route,
			idempotent,
		});
		live = typeof declared === "string" ? invalidSetting(declared) : declared;
	}
	const declaredParts = partsDeclarationOf(settings.parts, {
		steps: settings.steps,
		idempotent,
		live,
		route,
	});
	const parts =
		typeof declaredParts === "string"
			? invalidSetting(declaredParts)
			: declaredParts;
	if (settings.steps !== undefined) {
		validateSteps(
			{ name, blueprint, context, dependencies, errors, access, flags },
			settings.steps,
		);
	}
	abstract class DeclaredUseCase extends AbstractUseCase<
		Input,
		Output,
		Dependencies
	> {
		static readonly [Kind] = "use-case" as const;
		static readonly useCaseName = name;
		static readonly blueprint = blueprint;
		static readonly response = response;
		static readonly dependencies = Object.freeze({
			...dependencies,
		}) as Dependencies;
		static readonly context = context as Context extends IBlueprintCollection
			? IBlueprint<Context>
			: undefined;
		static readonly description = description;
		static readonly tags = Object.freeze([...tags]);
		static readonly deprecated = deprecated;
		static readonly errors = Object.freeze([
			...errors,
		]) as readonly AnyExceptionClass[];
		static readonly route = route;
		static readonly access = access;
		static readonly idempotent = idempotent;
		static readonly parts = parts;
		static readonly flags = flags && Object.freeze([...flags]);
		static run(input: unknown = {}, options?: unknown): Promise<unknown> {
			// biome-ignore lint/complexity/noThisInStatic: the class it is called on, a subclass
			return runUseCase(this as unknown as AnyUseCaseClass, input, options);
		}
	}
	Object.defineProperty(DeclaredUseCase, "name", { value: name });
	if (settings.presentation !== undefined) {
		presented(DeclaredUseCase, settings.presentation);
	}
	if (limits !== undefined) setUseCaseLimits(DeclaredUseCase, limits);
	if (live !== undefined) setUseCaseLive(DeclaredUseCase, live);
	if (settings.steps !== undefined) {
		const steps = freezeData(settings.steps) as readonly Step[];
		Object.defineProperty(DeclaredUseCase, "steps", { value: steps });
		const engine = stepsEngineOf(settings.steps);
		if (engine !== undefined) {
			Object.defineProperty(DeclaredUseCase, StepsEngineKey, {
				value: { steps, run: engine(name, steps) } satisfies CompiledSteps,
			});
		}
		Object.defineProperty(DeclaredUseCase.prototype, "execute", {
			value: executeSteps,
			writable: true,
			configurable: true,
		});
	}
	return DeclaredUseCase;
}

/** Whether `value` can be a dependency of a use case. */
function isDependency(value: unknown): value is UseCaseDependency {
	return (
		isUseCaseClass(value) ||
		isRepository(value) ||
		isEnvironment(value) ||
		isLoggerDeclaration(value) ||
		isCurrentDeliveryDeclaration(value) ||
		isJobReference(value) ||
		isService(value)
	);
}

/**
 * Whether `value` is a use case class made by {@link useCaseOf}, abstract or
 * concrete, or a subclass of one.
 */
export function isUseCaseClass(value: unknown): value is AnyUseCaseClass {
	return (
		typeof value === "function" &&
		value.prototype instanceof AbstractUseCase &&
		(value as unknown as { [Kind]?: string })[Kind] === "use-case" &&
		typeof value.prototype.execute === "function"
	);
}

/**
 * The status the last `execute` of `useCase` chose with `withStatus`, or
 * `undefined`. Internal: read by the command that runs it for an output.
 */
export function executionStatusOf(useCase: object): number | undefined {
	return states.get(useCase)?.status;
}

/** Whether `value` is an instance of a use case class. */
export function isUseCase(
	value: unknown,
): value is AbstractUseCase<
	IBlueprintCollection,
	UseCaseOutput,
	UseCaseCollection
> {
	return value instanceof AbstractUseCase;
}

export { InvalidUseCaseDeclaration };
