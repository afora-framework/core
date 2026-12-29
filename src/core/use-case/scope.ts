import type { AuditedCall } from "../audit/types/audit.interface";
import type { CurrentDeliveryInfo } from "../delivery/current";
import type { EntityEvent } from "../entity/event";
import type { FlagsHeld } from "../flags/key";
import type { ILogger } from "../logger/logger";
import type { IRepositoryProvider } from "../repository/types/repository.interface";
import type { ITracer, ITraceSpan } from "../tracing/tracing";
import type { Principal } from "./types/access.interface";

/** The tenant an output checked the caller in: a context key, and its value once handled. */
export interface CheckedTenant {
	readonly key: string;
	readonly value: unknown;
}

/**
 * What the caller of a command gives beyond its input and context: who calls
 * and the native request of the sink. Read by the factories of services, and
 * the caller by the steps that check a scope (`ensure: "holds"`).
 */
export interface CallOrigin {
	readonly principal?: Principal | null;
	readonly native?: unknown;
	/** The tenant of the call, which every use case it runs must work in (see `assertTenantOfCall`). */
	readonly tenant?: CheckedTenant;
}

/**
 * What a call carries to its repositories, internal: the providers that
 * replace the ones the repositories declared (e.g. one inside a transaction).
 */
export interface ExecutionScope {
	/** Provider used by the call for each provider the repositories declared. */
	readonly providers: ReadonlyMap<IRepositoryProvider, IRepositoryProvider>;
	/**
	 * The variables a command gives the call in place of those an environment
	 * loads, by environment: a use case that declares it gets these.
	 */
	readonly environments?: ReadonlyMap<
		object,
		Readonly<Record<string, unknown>>
	>;
	/** The logger of the application running the call, given by its command. */
	readonly logger?: ILogger;
	/** The tracer of the application running the call, given by its command. */
	readonly tracer?: ITracer;
	/** The span of the caller (a command, a use case): the parent of the next. */
	readonly span?: ITraceSpan;
	/**
	 * The values of the services of the call, by service name, made once and
	 * shared by every use case the call runs.
	 */
	readonly services?: Map<string, Promise<unknown>>;
	/** The flags of the call, shared by every use case it runs. */
	readonly flags?: FlagsHeld;
	/** The context of the call (that of the command), for the factories of services. */
	readonly context?: unknown;
	/** The `signal` the caller of the command gave, read by every use case and service. */
	readonly signal?: AbortSignal;
	/** Who calls and the native request, when an output runs the command. */
	readonly origin?: CallOrigin;
	/** The delivery the call runs for, read by the `CurrentDelivery` dependency. */
	readonly delivery?: CurrentDeliveryInfo;
	/** What the call tells the audit log, when it may write what is audited. */
	readonly audit?: AuditedCall;
	/**
	 * Whether the command will store an event: its entity is then kept as it
	 * is when the event is collected. Absent when the command stores none.
	 */
	readonly storesEvent?: (event: EntityEvent) => boolean;
	/**
	 * What the `replace` of the call gives in place of each declaration, by
	 * the declaration it replaces (see `replacementKeyOf`): every use case
	 * of the call that declares it gets the replacement. Validated already.
	 */
	readonly replacements?: ReadonlyMap<object, unknown>;
}

/**
 * Key of the constructor options (and of the repository view) that carries
 * the `ExecutionScope`. Not exported by the package: only the core passes it.
 */
export const ScopeKey: unique symbol = Symbol("afora.use-case.scope");

/**
 * Key of the options of `command.run` (and `execute`) that carries the
 * `CallOrigin` an output gives. Not exported by the package.
 */
export const OriginKey: unique symbol = Symbol("afora.call.origin");

/**
 * Key of the options of an operation call and of `command.run` that carries
 * the span of who calls (an output), the parent of the span of the command.
 * Not exported by the package.
 */
export const CallerSpanKey: unique symbol = Symbol("afora.call.span");

/** Gives a caller the scopes they hold in `tenant`, read from the store. */
export type TenantScopesReader = (
	principal: Principal,
	tenant: string | number,
) => Promise<Principal>;

/**
 * Key of the options of an operation call that carries the reader of the
 * scopes of the caller in the tenant of the call (`auth.team`). The tenant is
 * known only once the operation has read its context. Not exported by the
 * package.
 */
export const TenantScopesKey: unique symbol = Symbol(
	"afora.call.tenant-scopes",
);

/**
 * Key of the options of an operation call that is not counted in the `limits`
 * of its use case. A symbol: nothing a client sends can be one.
 */
export const UncountedKey: unique symbol = Symbol("afora.call.uncounted");

/**
 * Key of the options of `command.run` that carries the flags an `access.flag`
 * already read for the call, so that its use cases see the same values. Not
 * exported by the package.
 */
export const FlagsKey: unique symbol = Symbol("afora.call.flags");

/**
 * Key of the options of `command.run` that carries the delivery the call
 * runs for. Not exported by the package: only the engine of an application
 * gives it.
 */
export const CurrentDeliveryKey: unique symbol = Symbol("afora.call.delivery");

/**
 * Key of the options of `command.run` that takes a function to call with
 * the status the use case chose with `withStatus`, if it chose one: how an
 * output learns it. Not exported by the package.
 */
export const StatusKey: unique symbol = Symbol("afora.call.status");

/**
 * Key of the options of the constructor of the use case a command runs that
 * takes its `PartsCall`. Not part of the scope: a use case it calls gets none.
 */
export const PartsKey: unique symbol = Symbol("afora.call.parts");

/**
 * Key of the options of the constructor of a use case run as a dependency,
 * that holds the execution of who calls it: where its `signal` comes from
 * when the call gave none.
 */
export const CallerKey: unique symbol = Symbol("afora.use-case.caller");

/**
 * Key of the options of `command.run` that takes a function to call with
 * what the use case gave (a `CallOutcome`), after its events are stored and
 * before its transaction commits: what it throws rolls the call back. Not
 * exported by the package.
 */
export const SettleKey: unique symbol = Symbol("afora.call.settle");

/**
 * What an application made by `app.with` (or extending one) replaces for
 * the use cases it binds: the repositories, by the declaration they replace
 * (as `ExecutionScope.replacements`), and the variables of the
 * environments, by environment (as `ExecutionScope.environments`).
 * Validated already.
 */
export interface ApplicationReplacements {
	readonly replacements: ReadonlyMap<object, unknown>;
	readonly environments: ReadonlyMap<object, Readonly<Record<string, unknown>>>;
}

/**
 * Key of the `ApplicationReplacements` a use case class bound by an
 * application carries. Not exported by the package: only the core sets it.
 */
export const ApplicationReplacementsKey: unique symbol = Symbol(
	"afora.application.replacements",
);

/** The `ApplicationReplacements` `owner` (a use case class bound by an application) carries. */
export function applicationReplacementsOf(
	owner: unknown,
): ApplicationReplacements | undefined {
	return (
		owner as {
			readonly [ApplicationReplacementsKey]?: ApplicationReplacements;
		}
	)?.[ApplicationReplacementsKey];
}

/**
 * `scope` with the replacements of the application under those of the call:
 * what the call replaces itself (its `replace`, the variables a command
 * was given) wins. `scope` itself when it holds them all already.
 */
export function withApplicationReplacements(
	scope: ExecutionScope | undefined,
	replaced: ApplicationReplacements,
): ExecutionScope {
	const missing = <Value>(
		own: ReadonlyMap<object, Value>,
		current: ReadonlyMap<object, Value> | undefined,
	): ReadonlyMap<object, Value> | undefined => {
		if (own.size === 0) return current;
		let merged: Map<object, Value> | undefined;
		for (const [key, value] of own) {
			if (current?.has(key)) continue;
			merged ??= new Map(current);
			merged.set(key, value);
		}
		return merged ?? current;
	};
	const replacements = missing(replaced.replacements, scope?.replacements);
	const environments = missing(replaced.environments, scope?.environments);
	if (
		scope !== undefined &&
		replacements === scope.replacements &&
		environments === scope.environments
	) {
		return scope;
	}
	return {
		...scope,
		providers: scope?.providers ?? new Map(),
		...(replacements === undefined ? {} : { replacements }),
		...(environments === undefined ? {} : { environments }),
	};
}

/** The provider `scope` gives the call in place of `provider`. */
export function scopedProvider<Provider extends IRepositoryProvider>(
	scope: ExecutionScope | undefined,
	provider: Provider,
): Provider {
	return (scope?.providers.get(provider) as Provider | undefined) ?? provider;
}
