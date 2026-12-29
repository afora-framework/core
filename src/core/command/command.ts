import { isAuditedCommand } from "../audit/command";
import { keepingEntries } from "../audit/transaction";
import { isBlueprint } from "../blueprint/is-blueprint";
import type { IBlueprintCollection } from "../blueprint/types/blueprint.interface";
import { boundDeliveries, deliveriesIn } from "../delivery/bound";
import type { CurrentDeliveryInfo } from "../delivery/current";
import {
	holdsDeliveries,
	subscriptionsOfCommand,
} from "../delivery/subscribed";
import type { DeliveryDraft } from "../delivery/types/delivery.interface";
import type { DeliveryRepository } from "../delivery/types/engine.interface";
import { type EntityEvent, occurrenceHasHandler } from "../entity/event";
import {
	type AnyEnvironment,
	type EnvironmentDependencies,
	isEnvironment,
	loadEnvironments,
} from "../environment/environment";
import { eventPolicyTransactionOf } from "../event-policy/event-policy";
import { resolvePublisher } from "../event-policy/publishers";
import { isAbortedCall } from "../exception/aborted";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception } from "../exception/exception";
import { guard } from "../exception/guard";
import type { FlagsHeld } from "../flags/key";
import {
	checkFormulaOperations,
	checkResourceBatches,
	resourceBatchesIn,
	setResourceBatches,
} from "../formula/resource";
import {
	clock,
	elapsed,
	type ILogger,
	logFailure,
	resolveLogger,
	silentLogger,
	writeLog,
} from "../logger/logger";
import { parseField } from "../parse/parse";
import { isRepository } from "../repository/repository";
import { findState, type RepositoryState } from "../repository/state";
import type { IRepositoryProvider } from "../repository/types/repository.interface";
import { Kind } from "../symbols/kind";
import {
	endSpan,
	failSpan,
	type ITracer,
	type ITraceSpan,
	resolveTracer,
	runInSpan,
	startSpan,
	traced,
} from "../tracing/tracing";
import { partsReachedBy, partsSinkOf } from "../use-case/parts";
import { keepsWrites } from "../use-case/plugin";
import { isUseCaseCatalog } from "../use-case/plugin-catalog";
import {
	applicationReplacementsOf,
	CallerSpanKey,
	type CallOrigin,
	CurrentDeliveryKey,
	type ExecutionScope,
	FlagsKey,
	OriginKey,
	PartsKey,
	ScopeKey,
	SettleKey,
	StatusKey,
} from "../use-case/scope";
import { serviceFactoriesOf } from "../use-case/service";
import { cannotLock, locksOf } from "../use-case/steps/locks";
import type { OnPart, PartsCall } from "../use-case/types/parts.interface";
import type {
	IUseCaseCatalog,
	UseCasePluginContext,
} from "../use-case/types/plugin.interface";
import {
	type AnyUseCaseClass,
	closingOf,
	executionStatusOf,
	isUseCaseClass,
	replacementsOf,
} from "../use-case/use-case";
import { trackAftermath } from "./aftermath";
import {
	CommandEventFailed,
	InvalidCommandContext,
	InvalidCommandDeclaration,
	InvalidCommandEnvironment,
	UnknownCommandOperation,
} from "./exceptions";
import { boundIdempotency, type CallOutcome } from "./idempotency";
import type {
	AnyCommand,
	CommandBuilder,
	CommandBuilderSettings,
	CommandEventErrorHandler,
	CommandEventInfo,
	CommandEvents,
	CommandExecution,
	CommandOf,
	CommandSettings,
	CommandTransactionInfo,
	CommandUseCases,
} from "./types/command.interface";

/** The check of the providers of each command, run on its first call or by `verifyCommand`. */
const verifiers = new WeakMap<object, () => unknown>();

/**
 * Checks now that the repositories of `command` share a provider that has
 * `transaction`, as its first call would; an application calls it when it
 * binds the command to its provider.
 * @internal
 */
export function verifyCommand(command: object): void {
	verifiers.get(command)?.();
}

/**
 * The provider whose transaction runs the calls of `command`, or `undefined`
 * without a transaction or a repository.
 * @internal
 */
export function commandTransactionProvider(
	command: object,
): IRepositoryProvider | undefined {
	return verifiers.get(command)?.() as IRepositoryProvider | undefined;
}

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/**
 * The providers of every repository the use cases reach, and of those `bound`
 * to the command, with the names of the repositories. With `declared`, only the providers the repositories
 * declared: the others are bound later by an application.
 */
function repositoryProvidersOf(
	useCases: CommandUseCases,
	declared: boolean,
	bound: readonly (object | undefined)[],
): Map<IRepositoryProvider, string[]> {
	const providers = new Map<IRepositoryProvider, string[]>();
	const seen = new Set<unknown>();
	const add = (state: RepositoryState) => {
		if (declared && !state.explicitProvider) return;
		const { provider, name } = state;
		const names = providers.get(provider) ?? [];
		if (!names.includes(name)) names.push(name);
		providers.set(provider, names);
	};
	const visit = (UseCase: AnyUseCaseClass): void => {
		if (seen.has(UseCase)) return;
		seen.add(UseCase);
		for (const dependency of Object.values(UseCase.dependencies)) {
			if (isUseCaseClass(dependency)) {
				visit(dependency);
			} else if (isRepository(dependency)) {
				const state = findState(dependency);
				if (!state) continue;
				add(state);
				for (const related of state.relations.values()) add(related);
				// What its delete cascades to, as an application bound it.
				const below = [...(state.children ?? [])];
				for (const child of below) {
					const childState = findState(child.repository);
					if (childState === undefined) continue;
					add(childState);
					for (const next of childState.children ?? []) {
						if (!below.includes(next)) below.push(next);
					}
				}
			}
		}
	};
	for (const UseCase of Object.values(useCases)) visit(UseCase);
	for (const repository of bound) {
		const stored = findState(repository);
		if (stored) add(stored);
	}
	return providers;
}

/**
 * The provider whose transaction runs a call, or `undefined` when no
 * repository is reachable. Throws if the repositories do not share one that
 * has `transaction`.
 */
function transactionProviderOf(
	name: string,
	useCases: CommandUseCases,
	declared = false,
	bound: readonly (object | undefined)[] = [],
): IRepositoryProvider | undefined {
	const providers = repositoryProvidersOf(useCases, declared, bound);
	const invalid = (reason: string, repositories: readonly string[]): never => {
		throw new InvalidCommandDeclaration({
			source: name,
			details: { reason, repositories } as { reason: string },
		});
	};
	if (providers.size > 1) {
		const repositories = [...providers.values()].flat();
		invalid(
			`A transaction needs every repository to share one provider; found ${providers.size} (${repositories.join(", ")}).`,
			repositories,
		);
	}
	const [entry] = providers;
	if (!entry) return undefined;
	const [provider, repositories] = entry;
	if (
		typeof provider.transaction !== "function" ||
		provider.capabilities?.transactions === false
	) {
		invalid(
			`The provider of ${repositories.join(", ")} does not support transactions.`,
			repositories,
		);
	}
	return provider;
}

/** The keys of `UseCase.context` picked from the validated context of the command. */
function narrowed(
	UseCase: AnyUseCaseClass,
	context: unknown,
): object | undefined {
	if (!UseCase.context || typeof context !== "object" || context === null) {
		return undefined;
	}
	const picked: Record<string, unknown> = {};
	for (const key of Object.keys(UseCase.context.properties)) {
		if (Object.hasOwn(context, key)) {
			picked[key] = (context as Record<string, unknown>)[key];
		}
	}
	return picked;
}

/** What the `env` of a call gives: the variables of each environment, and all merged. */
interface CallEnvironment {
	readonly byEnvironment: ReadonlyMap<
		object,
		Readonly<Record<string, unknown>>
	>;
	readonly merged: Readonly<Record<string, unknown>>;
}

/**
 * The variables of each of `environments` with `given` over them, validated
 * by its blueprint. An environment whose every key is given is not loaded;
 * one `replaced` holds gives those variables instead.
 */
function callEnvironment(
	source: string,
	environments: readonly AnyEnvironment[],
	given: unknown,
	replaced: ReadonlyMap<object, Readonly<Record<string, unknown>>> | undefined,
): CallEnvironment {
	if (typeof given !== "object" || given === null || Array.isArray(given)) {
		throw new InvalidCommandEnvironment({
			source,
			details: { keys: [], issues: [] },
		});
	}
	const values = given as Record<string, unknown>;
	const unknownKeys = Object.keys(values).filter(
		(key) =>
			!environments.some((environment) =>
				Object.hasOwn(environment.blueprint.properties, key),
			),
	);
	if (unknownKeys.length > 0) {
		throw new InvalidCommandEnvironment({
			source,
			details: { keys: unknownKeys, issues: [] },
		});
	}
	const byEnvironment = new Map<object, Readonly<Record<string, unknown>>>();
	const merged: Record<string, unknown> = {};
	for (const environment of environments) {
		const keys = Object.keys(environment.blueprint.properties);
		const picked: Record<string, unknown> = {};
		for (const key of keys) {
			if (Object.hasOwn(values, key)) picked[key] = values[key];
		}
		const complete = keys.every((key) => Object.hasOwn(picked, key));
		const base =
			Object.keys(picked).length === 0 || !complete
				? (replaced?.get(environment) ?? environment.load())
				: {};
		if (Object.keys(picked).length === 0) {
			Object.assign(merged, base);
			continue;
		}
		const parsed = parseField(
			environment.blueprint,
			{ ...base, ...picked },
			[],
			"blueprint",
			true,
		);
		if (parsed.issues) {
			throw new InvalidCommandEnvironment({
				source,
				details: {
					keys: [
						...new Set(
							parsed.issues.map((issue) => String(issue.path[0] ?? "")),
						),
					],
					issues: parsed.issues,
				},
				cause: parsed.issues.find((issue) => issue.cause)?.cause,
			});
		}
		const value = parsed.value as Readonly<Record<string, unknown>>;
		byEnvironment.set(environment, value);
		Object.assign(merged, value);
	}
	return { byEnvironment, merged: Object.freeze(merged) };
}

/**
 * Declares a command: `settings.useCases` is the object of use case classes,
 * or a function of `generics`, the context of the catalogs, that gives it.
 */
function declareCommand<
	const UseCases extends CommandUseCases,
	Context extends IBlueprintCollection | undefined = undefined,
	Environment extends EnvironmentDependencies | undefined = undefined,
>(
	given: CommandBuilderSettings<UseCases, Context, Environment, never>,
	generics: object,
): CommandOf<UseCases, Context, Environment> {
	const { name, description, context, onEventError } = given;
	const source = typeof name === "string" ? name : "commandOf";
	// A use case plugin that cannot make its use case throws its own
	// exception, which gains the frame of the command.
	const picked: unknown = given.useCases;
	const { useCases: made, batches } = resourceBatchesIn(
		typeof picked === "function" && !isUseCaseClass(picked)
			? guard({ layer: ExceptionLayers.Command, source }, () =>
					(picked as (ctx: object) => unknown)(generics),
				)
			: picked,
	);
	const useCases = made as UseCases;
	const settings = given as unknown as CommandSettings<
		UseCases,
		Context,
		Environment
	>;
	const invalid = (reason: string): never => {
		throw new InvalidCommandDeclaration({ source, details: { reason } });
	};
	if (typeof name !== "string" || !name.trim()) {
		invalid("Expected name to be a non-empty string.");
	}
	if (description !== undefined && typeof description !== "string") {
		invalid("Expected description to be a string.");
	}
	const tags = settings.tags === undefined ? [] : settings.tags;
	if (
		!Array.isArray(tags) ||
		tags.some((tag) => typeof tag !== "string") ||
		new Set(tags).size !== tags.length
	) {
		invalid("Expected tags to be distinct strings.");
	}
	if (context !== undefined && (!isBlueprint(context) || context.optional)) {
		invalid("Expected context to be a non-optional blueprint.");
	}
	if (
		typeof useCases !== "object" ||
		useCases === null ||
		Array.isArray(useCases) ||
		Reflect.ownKeys(useCases).length === 0
	) {
		invalid(
			"Expected useCases to be a non-empty object of use case classes, or a function returning one.",
		);
	}
	for (const key of Reflect.ownKeys(useCases)) {
		if (
			typeof key !== "string" ||
			!IDENTIFIER.test(key) ||
			!isUseCaseClass((useCases as Record<string, unknown>)[key])
		) {
			invalid(
				"Expected the operations to be identifiers holding use case classes.",
			);
		}
	}
	checkResourceBatches(source, useCases, batches);
	checkFormulaOperations(source, useCases);
	const transaction =
		settings.transaction === undefined ? false : settings.transaction;
	if (typeof transaction !== "boolean") {
		invalid("Expected transaction to be a boolean.");
	}
	const declaredEnvironments: unknown = settings.environmentDependencies;
	const environments: readonly AnyEnvironment[] = Object.freeze(
		declaredEnvironments === undefined
			? []
			: isEnvironment(declaredEnvironments)
				? [declaredEnvironments]
				: Array.isArray(declaredEnvironments)
					? [...declaredEnvironments]
					: [null as never],
	);
	if (
		!environments.every(isEnvironment) ||
		new Set(environments).size !== environments.length
	) {
		invalid(
			"Expected environmentDependencies to be distinct environments made by environmentOf.",
		);
	}
	const events: CommandEvents =
		settings.events === undefined ? "after-commit" : settings.events;
	if (
		events !== "after-commit" &&
		events !== "manual" &&
		typeof events !== "function"
	) {
		invalid('Expected events to be "after-commit", "manual" or a function.');
	}
	// What the policy stores in the transaction of a call, if it does.
	const inTransaction = eventPolicyTransactionOf(events);
	if (inTransaction !== undefined && !transaction) {
		invalid(
			`The event policy ${(events as { readonly name: string }).name} stores the events in the transaction of the call: it needs transaction: true.`,
		);
	}
	if (onEventError !== undefined) {
		if (typeof onEventError !== "function") {
			invalid("Expected onEventError to be a function.");
		}
		if (events !== "after-commit") {
			invalid('onEventError only applies to the "after-commit" policy.');
		}
	}
	// At declaration only the providers the repositories declared are checked:
	// an application binds the others to its provider later. All of them are
	// checked on the first call, or when an application binds the command.
	const streamed = transaction ? partsReachedBy(useCases) : undefined;
	if (streamed !== undefined) {
		invalid(
			`${streamed.useCase} answers in parts, and a transaction would be held open for the whole stream: a command with transaction: true cannot hold it, nor a use case that depends on it (operation "${streamed.operation}").`,
		);
	}
	if (transaction) transactionProviderOf(source, useCases, true);
	const locks = locksOf(Object.values(useCases));
	const [lock] = locks;
	if (lock !== undefined && !transaction) {
		invalid(
			`The lock of "${lock.find}" in ${lock.useCase} holds a row until the transaction ends: it needs transaction: true.`,
		);
	}
	const assertLocks = (bound: boolean) => {
		for (const { find, useCase, repository } of locks) {
			if (!cannotLock(repository, bound)) continue;
			invalid(
				`The provider of ${repository.name} does not hold a row until the transaction ends (capabilities.locks), which the lock of "${find}" in ${useCase} needs.`,
			);
		}
	};
	assertLocks(false);
	let resolved: { provider: IRepositoryProvider | undefined } | undefined;
	const providerOfCall = (): IRepositoryProvider | undefined => {
		if (!transaction) return undefined;
		if (resolved === undefined) {
			assertLocks(true);
			// Those of its event policy, of the jobs its use cases enqueue or of
			// the subscriptions to what it may raise.
			const deliveries =
				subscriptionsOfCommand(command)?.stores === false
					? undefined
					: boundDeliveries(command);
			if (inTransaction !== undefined && deliveries === undefined) {
				invalid(
					`The event policy ${(events as { readonly name: string }).name} stores deliveries: run the command of an application that declares delivery (applicationOf({ delivery })).`,
				);
			}
			resolved = {
				provider: transactionProviderOf(source, useCases, false, [
					deliveries,
					boundIdempotency(command)?.repository,
				]),
			};
		}
		return resolved.provider;
	};
	const operations = Object.freeze(Object.keys(useCases));
	const frozenUseCases = Object.freeze({ ...useCases });

	/**
	 * Steps 1 to 5: validates, runs (in a transaction if declared) and drains
	 * the events. With a tracer, the span of the call starts before the
	 * validation; `keepSpan` leaves it open on success for `run`, which ends it
	 * after the policy. With `applies`, what the policy and the subscriptions
	 * store in the transaction is written before the commit: `execute` applies
	 * no policy. `late` are the deliveries of subscriptions no transaction holds.
	 */
	const perform = async (
		op: string,
		input: unknown,
		options:
			| {
					context?: unknown;
					env?: unknown;
					replace?: unknown;
					[OriginKey]?: CallOrigin;
					[FlagsKey]?: FlagsHeld;
					[CallerSpanKey]?: ITraceSpan;
					[CurrentDeliveryKey]?: CurrentDeliveryInfo;
					[SettleKey]?: (outcome: CallOutcome) => Promise<void>;
					[PartsKey]?: PartsCall;
			  }
			| undefined,
		keepSpan: boolean,
		applies: boolean,
	): Promise<{
		value: unknown;
		status: number | undefined;
		events: EntityEvent[];
		late: readonly DeliveryDraft[];
		context: unknown;
		env: () => Readonly<Record<string, unknown>>;
		logger: ILogger;
		tracer: ITracer | undefined;
		span: ITraceSpan | undefined;
	}> => {
		if (typeof op !== "string" || !Object.hasOwn(frozenUseCases, op)) {
			throw new UnknownCommandOperation({
				source,
				details: { operation: String(op) },
			});
		}
		const where = `${source}.${op}`;
		const UseCase = frozenUseCases[op] as AnyUseCaseClass;
		// The tracer of the application that bound the use case: the span of
		// the call is the parent of the span of the use case, which its scope
		// carries. It starts before the checks, so that their failures show.
		const tracer = resolveTracer(undefined, UseCase);
		const span =
			tracer === undefined
				? undefined
				: startSpan(
						tracer,
						`command ${where}`,
						{ "afora.command": where, "afora.operation": op },
						options?.[CallerSpanKey],
					);
		let callContext: unknown = options?.context;
		let given: unknown = callContext;
		let overrides: ReturnType<typeof callEnvironment> | undefined;
		let replacements: ReadonlyMap<object, unknown> | undefined;
		try {
			if (context) {
				const checked = context.safeParse(callContext);
				if (checked.issues) {
					throw new InvalidCommandContext({
						source: where,
						details: { issues: checked.issues },
						cause: checked.issues.find((issue) => issue.cause)?.cause,
					});
				}
				callContext = checked.value;
				given = narrowed(UseCase, callContext);
			}
			overrides =
				options?.env === undefined
					? undefined
					: callEnvironment(
							where,
							environments,
							options.env,
							applicationReplacementsOf(UseCase)?.environments,
						);
			replacements = replacementsOf(UseCase, options?.replace);
		} catch (error) {
			failSpan(span, error, ExceptionLayers.Command);
			throw error;
		}
		// The application that bound the use case logs the call, and every use
		// case it runs, bound or not, gets its logger through the scope.
		const logger = resolveLogger(undefined, UseCase);
		const withEnvironments = (
			scope: ExecutionScope | undefined,
		): ExecutionScope | undefined => {
			const environmentsOfCall =
				overrides === undefined || overrides.byEnvironment.size === 0
					? scope?.environments
					: overrides.byEnvironment;
			// The services of the call, made once for every use case it runs.
			const services = serviceFactoriesOf(UseCase) !== undefined;
			const delivery = options?.[CurrentDeliveryKey];
			const subscribed = subscriptionsOfCommand(command);
			const storesEvent = !applies
				? undefined
				: inTransaction !== undefined
					? () => true
					: subscribed?.hears;
			// Who calls: for the services, and for the steps that check a scope.
			const origin = options?.[OriginKey];
			const flags = options?.[FlagsKey];
			const signal = options?.[PartsKey]?.signal;
			const audit = isAuditedCommand(command)
				? { operation: where }
				: undefined;
			if (
				!environmentsOfCall &&
				!logger &&
				!tracer &&
				!services &&
				!delivery &&
				!storesEvent &&
				!origin &&
				!flags &&
				!audit &&
				!signal &&
				!replacements
			) {
				return scope;
			}
			return {
				...scope,
				providers: scope?.providers ?? new Map(),
				...(replacements ? { replacements } : {}),
				...(environmentsOfCall ? { environments: environmentsOfCall } : {}),
				...(logger ? { logger } : {}),
				...(tracer ? { tracer, ...(span ? { span } : {}) } : {}),
				...(delivery ? { delivery } : {}),
				...(storesEvent ? { storesEvent } : {}),
				...(origin ? { origin } : {}),
				...(flags ? { flags } : {}),
				...(audit ? { audit } : {}),
				...(signal ? { signal } : {}),
				...(services ? { services: new Map(), context: callContext } : {}),
			};
		};
		const env = () =>
			overrides?.merged ??
			loadEnvironments(
				environments,
				applicationReplacementsOf(UseCase)?.environments,
			);
		// `run` names what the call raised as `events` too.
		const policy = events;
		const run = async (declared: ExecutionScope | undefined) => {
			const scope = withEnvironments(declared);
			const useCase = new UseCase(input, {
				context: given,
				[ScopeKey]: scope,
				[PartsKey]: options?.[PartsKey],
			});
			// An abort keeps the writes, so it keeps their events: the caller has
			// its rejection now, and they follow once the generator closed.
			const followAbort = async () => {
				try {
					await closingOf(useCase);
					const raised = useCase.pullEvents();
					if (raised.length === 0) return;
					await applyPolicy(
						command as unknown as AnyCommand,
						policy,
						onEventError,
						{
							operation: op,
							raised,
							late: subscriptionsOfCommand(command)?.draftsOf(raised, op) ?? [],
							context: callContext,
							env,
							logger: logger ?? silentLogger,
							tracer,
							span,
						},
					);
				} catch (error) {
					logFailure(logger, "command-failed", { command: where }, error);
				}
			};
			let value: unknown;
			try {
				value = await useCase.execute();
			} catch (error) {
				if (
					applies &&
					options?.[PartsKey]?.signal?.aborted &&
					isAbortedCall(error)
				) {
					trackAftermath(command, followAbort());
				}
				throw error;
			}
			const events = useCase.pullEvents();
			if (applies && inTransaction !== undefined) {
				// Its failure rolls the call back and is passed up as it is.
				const deliveries = deliveriesIn(
					boundDeliveries(command) as DeliveryRepository,
					scope,
				);
				const info = eventInfoOf(command as unknown as AnyCommand, {
					operation: op,
					context: callContext,
					env,
					logger: logger ?? silentLogger,
				});
				await inTransaction(
					events,
					Object.defineProperty(info, "deliveries", {
						value: deliveries,
						enumerable: true,
					}) as CommandTransactionInfo,
				);
			}
			let late = applies
				? (subscriptionsOfCommand(command)?.draftsOf(events, op) ?? [])
				: [];
			if (late.length > 0 && holdsDeliveries(command, scope)) {
				await deliveriesIn(
					boundDeliveries(command) as DeliveryRepository,
					scope,
				).write(late);
				late = [];
			}
			const status = executionStatusOf(useCase);
			await options?.[SettleKey]?.({
				value,
				status,
				transaction: declared,
				logger,
			});
			return { value, status, events, late };
		};
		// Asked for whatever the use case, since it checks the command too.
		const shared = providerOfCall();
		// A refusal must not roll back what such a use case wrote.
		const provider = keepsWrites(UseCase) ? undefined : shared;
		const started = clock();
		const outcome = await guard(
			{ layer: ExceptionLayers.Command, source: where },
			span === undefined || tracer === undefined
				? () =>
						provider?.transaction
							? provider.transaction(
									keepingEntries(provider, (scoped) =>
										run({ providers: new Map([[provider, scoped]]) }),
									),
								)
							: run(undefined)
				: () =>
						runInSpan(tracer, span, () =>
							provider?.transaction
								? provider.transaction(
										keepingEntries(provider, (scoped) =>
											run({ providers: new Map([[provider, scoped]]) }),
										),
									)
								: run(undefined),
						),
		).catch((error: unknown) => {
			// Logged once: a use case that failed inside has logged it already.
			logFailure(
				logger,
				"command-failed",
				{ command: where, ms: elapsed(started) },
				error,
			);
			failSpan(span, error, ExceptionLayers.Command);
			throw error;
		});
		writeLog(logger, "debug", "command", {
			command: where,
			ms: elapsed(started),
		});
		if (!keepSpan) endSpan(span);
		return {
			...outcome,
			context: callContext,
			env,
			logger: logger ?? silentLogger,
			tracer,
			span,
		};
	};

	const command = {
		[Kind]: "command",
		commandName: name,
		description,
		tags: Object.freeze([...tags]),
		context,
		useCases: frozenUseCases,
		transaction,
		environments,
		get env() {
			// The use cases of a command an application rebuilt share its replacements.
			return loadEnvironments(
				environments,
				applicationReplacementsOf(Object.values(frozenUseCases)[0])
					?.environments,
			);
		},
		events,
		onEventError,
		operations,
		async execute(
			op: string,
			input: unknown,
			options?: { context?: unknown; env?: unknown; replace?: unknown },
		) {
			const { value, events } = await perform(op, input, options, false, false);
			return { value, events } satisfies CommandExecution<unknown>;
		},
		async run(
			op: string,
			input: unknown,
			options?: {
				context?: unknown;
				env?: unknown;
				replace?: unknown;
				onPart?: OnPart;
				signal?: AbortSignal;
				onAbandoned?: (closing: Promise<void>) => void;
			},
		) {
			const sink =
				options?.onPart === undefined && options?.signal === undefined
					? undefined
					: partsSinkOf(options.onPart, options.signal, options.onAbandoned);
			const performed = perform(
				op,
				input,
				sink === undefined ? options : { ...options, [PartsKey]: sink.call },
				true,
				true,
			);
			const {
				value,
				status,
				events: raised,
				late,
				context: callContext,
				env,
				logger,
				tracer,
				span,
			} = await (sink === undefined
				? performed
				: performed.catch(sink.rethrow));
			// The status the use case chose, for the output that asked for it.
			if (status !== undefined) {
				(options as { [StatusKey]?: (status: number) => void } | undefined)?.[
					StatusKey
				]?.(status);
			}
			const call = {
				operation: op,
				raised,
				late,
				context: callContext,
				env,
				logger,
				tracer,
				span,
			};
			if (span === undefined || tracer === undefined) {
				await applyPolicy(
					command as unknown as AnyCommand,
					events,
					onEventError,
					call,
				);
				return value;
			}
			// The span of the call covers its policy: a handler or a publisher
			// that fails fails it, and what the policy runs nests in it, or in the
			// span of the handler, when the tracer has a current span (`withSpan`).
			try {
				await runInSpan(tracer, span, () =>
					applyPolicy(
						command as unknown as AnyCommand,
						events,
						onEventError,
						call,
					),
				);
			} catch (error) {
				failSpan(span, error, ExceptionLayers.Command);
				throw error;
			}
			endSpan(span);
			return value;
		},
	};
	Object.freeze(command);
	verifiers.set(command, providerOfCall);
	setResourceBatches(command, batches);
	return command as unknown as CommandOf<UseCases, Context, Environment>;
}

/**
 * A `commandOf` whose `useCases` may be a function of the use case plugins
 * of `catalogs`, by name, a later catalog winning a name:
 * `useCases: (ctx) => ({ create: ctx.create(Posts), custom: MyUseCase })`.
 * Throws `InvalidCommandDeclaration` for what is not a catalog made by
 * `useCaseCatalogOf`.
 */
export function commandBuilderOf<
	const Catalogs extends readonly IUseCaseCatalog[] = [],
>(...catalogs: Catalogs): CommandBuilder<UseCasePluginContext<Catalogs>> {
	if (!catalogs.every(isUseCaseCatalog)) {
		throw new InvalidCommandDeclaration({
			source: "commandBuilderOf",
			details: {
				reason: "Expected catalogs made by useCaseCatalogOf.",
			},
		});
	}
	const generics = Object.freeze(
		Object.assign({}, ...catalogs.map((catalog) => catalog.context)),
	);
	return ((settings: never) =>
		declareCommand(settings, generics)) as unknown as CommandBuilder<
		UseCasePluginContext<Catalogs>
	>;
}

/**
 * Groups use cases under operation names and is the boundary of a call: the
 * context is validated once, a transaction can wrap the use case, and the
 * events it raised are handled by a policy once it succeeded.
 */
export const commandOf: CommandBuilder<Record<never, never>> =
	commandBuilderOf();

/** What a policy gets next to the events of a call. */
function eventInfoOf(
	command: AnyCommand,
	call: {
		readonly operation: string;
		readonly context: unknown;
		readonly env: () => Readonly<Record<string, unknown>>;
		readonly logger: ILogger;
	},
): CommandEventInfo {
	return {
		command,
		operation: call.operation,
		context: call.context,
		// The variables are read only when a handler reads them.
		get env() {
			return call.env();
		},
		logger: call.logger,
		publisher: (name) =>
			resolvePublisher(
				command,
				name,
				`${command.commandName}.${call.operation}`,
			),
	};
}

/** What the steps after a call that succeeded read of it. */
interface SucceededCall {
	readonly operation: string;
	readonly raised: readonly EntityEvent[];
	readonly late: readonly DeliveryDraft[];
	readonly context: unknown;
	readonly env: () => Readonly<Record<string, unknown>>;
	readonly logger: ILogger;
	readonly tracer: ITracer | undefined;
	readonly span: ITraceSpan | undefined;
}

/** Runs the handler of `event`, in a span of its own when the call is traced and there is one. */
function handleEvent(
	event: EntityEvent,
	{ logger, tracer, span }: SucceededCall,
): Promise<void> {
	const handle = () => event.handle({ logger });
	return tracer === undefined ||
		span === undefined ||
		!occurrenceHasHandler(event)
		? handle()
		: traced(
				tracer,
				`event ${event.name}`,
				{ "afora.event": event.name },
				span,
				ExceptionLayers.Event,
				handle,
			);
}

/**
 * Step 6: stores the deliveries no transaction held, then applies the event
 * policy. Each runs even when the other fails, and what failed is thrown.
 */
async function applyPolicy(
	command: AnyCommand,
	policy: CommandEvents,
	onEventError: CommandEventErrorHandler | undefined,
	call: SucceededCall,
): Promise<void> {
	const { operation, raised, late } = call;
	if (late.length === 0) {
		return handleEvents(command, policy, onEventError, call);
	}
	const source = `${command.commandName}.${operation}`;
	const subscriptions = [...new Set(late.map(({ target }) => target))];
	writeLog(call.logger, "warn", "subscription-not-atomic", {
		command: source,
		subscriptions,
	});
	let failure: { readonly cause: unknown } | undefined;
	// First, so that a handler that fails leaves the subscriptions stored.
	try {
		await deliveriesIn(
			boundDeliveries(command) as DeliveryRepository,
			undefined,
			call.span,
		).write(late);
	} catch (cause) {
		failure = { cause };
	}
	if (failure === undefined) {
		return handleEvents(command, policy, onEventError, call);
	}
	let { cause } = failure;
	let handled = policy === "manual" ? 0 : raised.length;
	let remaining = raised.length - handled;
	try {
		await handleEvents(command, policy, onEventError, call);
	} catch (error) {
		cause = new AggregateError(
			[cause, error],
			"The deliveries could not be stored, and the event policy failed.",
		);
		({ handled, remaining } = (
			error as {
				readonly details: {
					readonly handled: number;
					readonly remaining: number;
				};
			}
		).details);
	}
	throw new CommandEventFailed({
		source,
		cause,
		details: { operation, handled, remaining, subscriptions },
	});
}

/** What the event policy of the command does with the events of a call; fails with `CommandEventFailed`. */
async function handleEvents(
	command: AnyCommand,
	policy: CommandEvents,
	onEventError: CommandEventErrorHandler | undefined,
	call: SucceededCall,
): Promise<void> {
	const { operation, raised } = call;
	const source = `${command.commandName}.${operation}`;
	if (policy === "manual") return;
	const info = eventInfoOf(command, call);
	if (typeof policy === "function") {
		try {
			await policy(raised, info);
		} catch (cause) {
			// A policy that says which event failed (such as `publishEvents`) is passed up as it is.
			if (cause instanceof Exception && cause.name === "CommandEventFailed") {
				throw cause;
			}
			throw new CommandEventFailed({
				source,
				cause,
				details: { operation, handled: 0, remaining: raised.length },
			});
		}
		return;
	}
	for (const [index, event] of raised.entries()) {
		try {
			await handleEvent(event, call);
		} catch (cause) {
			if (!onEventError) {
				throw new CommandEventFailed({
					source,
					cause,
					details: {
						operation,
						event: event.name,
						handled: index,
						remaining: raised.length - index - 1,
					},
				});
			}
			try {
				await onEventError(cause, event, info);
			} catch (failure) {
				throw new CommandEventFailed({
					source,
					cause: failure,
					details: {
						operation,
						event: event.name,
						handled: index,
						remaining: raised.length - index - 1,
					},
				});
			}
		}
	}
}

/** Whether `value` is a command made by `commandOf`. */
export function isCommand(value: unknown): value is AnyCommand {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "command"
	);
}
