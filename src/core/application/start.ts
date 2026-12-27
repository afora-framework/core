import { InvalidCommandDeclaration } from "../command/exceptions";
import {
	type AnyEnvironment,
	type EnvironmentDependencies,
	isEnvironment,
	loadEnvironments,
	type MergedEnvironment,
} from "../environment/environment";
import type { LogSettings } from "../logger/logger";
import type { IRepositoryProvider } from "../repository/types/repository.interface";
import { Kind } from "../symbols/kind";
import type { StepInclude } from "../use-case/steps/includes";
import type { StepLock } from "../use-case/steps/locks";
import {
	ApplicationNotStarted,
	InvalidApplicationDeclaration,
} from "./exceptions";
import type { ApplicationContext } from "./types/application.interface";

/**
 * A provider an application creates when it starts, from the variables of
 * its environments: what `providerFrom` makes.
 */
export interface ProviderFactory<
	Environment extends EnvironmentDependencies = EnvironmentDependencies,
> {
	readonly [Kind]: "provider-factory";
	/** The environments whose variables `create` gets, as a list. */
	readonly environments: readonly AnyEnvironment[];
	readonly create: (
		env: MergedEnvironment<Environment>,
	) => IRepositoryProvider | Promise<IRepositoryProvider>;
	/** Whether `create` takes the context of the application instead of variables. */
	readonly withContext: boolean;
}

/**
 * A provider made on `app.start()`: `create` gets the variables of
 * `environmentDependencies` (one environment or a list, merged in order),
 * read and validated then, e.g.
 * `providerFrom(Database, (env) => drizzleProvider({ db: connect(env.DATABASE_URL), tables }))`.
 */
export function providerFrom<const Environment extends EnvironmentDependencies>(
	environmentDependencies: Environment,
	create: (
		env: MergedEnvironment<Environment>,
	) => IRepositoryProvider | Promise<IRepositoryProvider>,
): ProviderFactory<Environment>;
/**
 * A provider made on `app.start()` from the context of the application:
 * `ctx.env(Database)` gives the variables of a registered environment and
 * `ctx.logger` its logger, e.g.
 * `providerFrom((ctx) => drizzleProvider({ db: connect(ctx.env(Database).DATABASE_URL), tables }))`.
 */
export function providerFrom(
	create: (
		context: ApplicationContext,
	) => IRepositoryProvider | Promise<IRepositoryProvider>,
): ProviderFactory<readonly []>;
export function providerFrom(
	environmentDependencies: unknown,
	create?: unknown,
): ProviderFactory {
	if (typeof environmentDependencies === "function" && create === undefined) {
		return Object.freeze({
			[Kind]: "provider-factory" as const,
			environments: Object.freeze([]),
			create: environmentDependencies as ProviderFactory["create"],
			withContext: true,
		});
	}
	const list: unknown[] = isEnvironment(environmentDependencies)
		? [environmentDependencies]
		: Array.isArray(environmentDependencies)
			? [...environmentDependencies]
			: [null];
	if (
		!list.every(isEnvironment) ||
		new Set(list).size !== list.length ||
		typeof create !== "function"
	) {
		throw new InvalidApplicationDeclaration({
			source: "providerFrom",
			details: {
				reason:
					"Expected distinct environments made by environmentOf and a create function.",
			},
		});
	}
	return Object.freeze({
		[Kind]: "provider-factory" as const,
		environments: Object.freeze(list as AnyEnvironment[]),
		create: create as ProviderFactory["create"],
		withContext: false,
	});
}

/** A `log` an application makes on `app.start()`: what `logFrom` makes. */
export interface LogFactory {
	readonly [Kind]: "log-factory";
	readonly create: (
		context: ApplicationContext,
	) => LogSettings | Promise<LogSettings>;
}

/**
 * A `log` made on `app.start()` from the context of the application, before
 * its provider, e.g. `logFrom((ctx) => ({ level: ctx.env(Logging).LOG_LEVEL,
 * providers: [jsonLogProvider()] }))`. Until then the application logs nothing.
 */
export function logFrom(
	create: (context: ApplicationContext) => LogSettings | Promise<LogSettings>,
): LogFactory {
	if (typeof create !== "function") {
		throw new InvalidApplicationDeclaration({
			source: "logFrom",
			details: { reason: "Expected logFrom to take a create function." },
		});
	}
	return Object.freeze({ [Kind]: "log-factory" as const, create });
}

/** Whether `value` was made by `logFrom`. */
export function isLogFactory(value: unknown): value is LogFactory {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "log-factory"
	);
}

/** Whether `value` was made by `providerFrom`. */
export function isProviderFactory(value: unknown): value is ProviderFactory {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "provider-factory"
	);
}

/** What an application keeps of the provider it makes on start. */
interface Deferred {
	readonly factory: ProviderFactory;
	/** The application that declared the factory, for the messages. */
	readonly application: string;
	provider: IRepositoryProvider | undefined;
	starting: Promise<IRepositoryProvider> | undefined;
}

const deferred = new WeakMap<object, Deferred>();

const METHODS = [
	"findOne",
	"findMany",
	"insert",
	"update",
	"remove",
	"count",
] as const;

/**
 * The provider the repositories of an application are bound to when it was
 * declared with `providerFrom`: each call goes to the provider made on start,
 * and throws `ApplicationNotStarted` before it.
 * @internal
 */
export function deferredProvider(
	factory: ProviderFactory,
	application: string,
): IRepositoryProvider {
	const state: Deferred = {
		factory,
		application,
		provider: undefined,
		starting: undefined,
	};
	const real = (method: string): IRepositoryProvider => {
		const { provider } = state;
		if (!provider) {
			throw new ApplicationNotStarted({
				source: application,
				details: { application },
			});
		}
		if (
			typeof (provider as unknown as Record<string, unknown>)[method] !==
			"function"
		) {
			throw new InvalidApplicationDeclaration({
				source: application,
				details: {
					reason: `The provider made on start has no "${method}".`,
				},
			});
		}
		return provider;
	};
	const proxy: Record<string, unknown> = {};
	for (const method of [
		...METHODS,
		"increment",
		"patch",
		"aggregate",
		"writeMany",
	]) {
		proxy[method] = (...args: unknown[]) =>
			(
				real(method) as unknown as Record<
					string,
					(...args: unknown[]) => unknown
				>
			)[method]?.(...args);
	}
	proxy.transaction = (...args: unknown[]) =>
		(
			real("transaction") as unknown as {
				transaction(...args: unknown[]): unknown;
			}
		).transaction(...args);
	// Optional: nothing to apply when the provider made on start has none.
	proxy.migrate = async (
		...args: Parameters<NonNullable<IRepositoryProvider["migrate"]>>
	) => {
		const { provider } = state;
		if (!provider) real("migrate");
		return provider?.migrate?.(...args);
	};
	// Optional too, and not a member of IRepositoryProvider: the count a
	// provider that adopted a table gives app.migrate, `undefined` without it.
	proxy.legacyRemaining = async (context: unknown) => {
		const { provider } = state;
		if (!provider) real("legacyRemaining");
		const counting = (provider as { readonly legacyRemaining?: unknown })
			.legacyRemaining;
		return typeof counting === "function"
			? counting.call(provider, context)
			: undefined;
	};
	proxy.fillText = async (...args: unknown[]) => {
		const { provider } = state;
		if (!provider) real("fillText");
		const fill = (provider as { readonly fillText?: unknown }).fillText;
		return typeof fill === "function" ? fill.apply(provider, args) : undefined;
	};
	proxy.copiesInClear = async (...args: unknown[]) => {
		const { provider } = state;
		if (!provider) real("copiesInClear");
		const copies = (provider as { readonly copiesInClear?: unknown })
			.copiesInClear;
		return typeof copies === "function"
			? copies.apply(provider, args)
			: undefined;
	};
	Object.defineProperty(proxy, "capabilities", {
		get: () => state.provider?.capabilities,
		enumerable: true,
	});
	Object.defineProperty(proxy, "journal", {
		get: () => state.provider?.journal,
		enumerable: true,
	});
	// What it can do is known on start.
	Object.defineProperty(proxy, Kind, { value: "provider-deferred" });
	Object.freeze(proxy);
	deferred.set(proxy, state);
	return proxy as unknown as IRepositoryProvider;
}

/** Whether `provider` was made by `deferredProvider`. @internal */
export function isDeferredProvider(provider: unknown): boolean {
	return (
		typeof provider === "object" && provider !== null && deferred.has(provider)
	);
}

/** The answers being waited for, so that calls that overlap ask once. */
const pinging = new WeakMap<
	object,
	{ answer: Promise<boolean>; since: number }
>();
/** After this long, a ping that has not settled is abandoned and another is sent. */
const PING_ABANDONED_MS = 30_000;

/**
 * Whether `provider` answers within `timeoutMs`: its `ping`, of the one made
 * on start for a deferred provider. One without `ping` has nothing to ask.
 * A call that comes while a ping has not settled waits for that one, so a
 * database that hangs is asked again only once in 30 s. @internal
 */
export async function pingProvider(
	provider: IRepositoryProvider,
	timeoutMs: number,
): Promise<boolean> {
	const state = deferred.get(provider);
	const made = state ? state.provider : provider;
	if (made === undefined) return false;
	if (typeof made.ping !== "function") return true;
	let running = pinging.get(made);
	if (!running || performance.now() - running.since >= PING_ABANDONED_MS) {
		const answer = (async () => made.ping?.())()
			.then(
				() => true,
				() => false,
			)
			.finally(() => {
				// An abandoned ping that settles late leaves the newer one.
				if (pinging.get(made)?.answer === answer) pinging.delete(made);
			});
		running = { answer, since: performance.now() };
		pinging.set(made, running);
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			running.answer,
			new Promise<boolean>((resolve) => {
				timer = setTimeout(resolve, timeoutMs, false);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** The environments the factory behind `provider` reads, if it is deferred. @internal */
export function deferredEnvironments(
	provider: unknown,
): readonly AnyEnvironment[] {
	return (
		(typeof provider === "object" && provider !== null
			? deferred.get(provider)?.factory.environments
			: undefined) ?? []
	);
}

/**
 * Makes the provider behind `provider` once, from the variables of its
 * environments (already validated by the caller); later calls give the same.
 * @internal
 */
export function startDeferred(
	provider: IRepositoryProvider,
	context: ApplicationContext,
): Promise<IRepositoryProvider> | undefined {
	const state = deferred.get(provider);
	if (!state) return undefined;
	state.starting ??= (async () => {
		const made = await state.factory.create(
			(state.factory.withContext
				? context
				: loadEnvironments(state.factory.environments)) as never,
		);
		if (typeof made !== "object" || made === null) {
			state.starting = undefined;
			throw new InvalidApplicationDeclaration({
				source: state.application,
				details: {
					reason:
						"Expected providerFrom's create to give a repository provider.",
				},
			});
		}
		state.provider = made;
		return made;
	})();
	return state.starting;
}

/**
 * Forgets the provider made on start, so that calls throw
 * `ApplicationNotStarted` again and the next start makes another, and gives
 * what closes it; a provider that is not deferred is only closed.
 * @internal
 */
export function releaseProvider(
	provider: IRepositoryProvider,
): () => Promise<void> {
	const state = deferred.get(provider);
	const made = state ? state.provider : provider;
	if (state) {
		state.provider = undefined;
		state.starting = undefined;
	}
	return async () => {
		await made?.close?.();
	};
}

/** Runs `closes` in order, every one, then throws the first failure. @internal */
export async function closeAll(
	closes: readonly (() => Promise<void>)[],
): Promise<void> {
	const failures: unknown[] = [];
	for (const close of closes) {
		try {
			await close();
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length > 0) throw failures[0];
}

/**
 * Throws `InvalidCommandDeclaration` when `provider` cannot run the
 * transactions of `commands` (it has no `transaction`, or says it has none).
 * @internal
 */
export function checkTransactions(
	source: string,
	provider: IRepositoryProvider,
	commands: readonly string[],
): void {
	if (commands.length === 0) return;
	if (
		typeof provider.transaction !== "function" ||
		provider.capabilities?.transactions === false
	) {
		throw new InvalidCommandDeclaration({
			source,
			details: {
				reason: `The provider made on start does not support transactions, which ${commands.join(", ")} declare.`,
			},
		});
	}
}

/**
 * Throws `InvalidApplicationDeclaration` when `provider` does not hold a row
 * until its transaction ends (`capabilities.locks`) and some of `finds`, the
 * steps over it with `lock`, need it.
 * @internal
 */
export function checkLocks(
	source: string,
	provider: IRepositoryProvider,
	finds: readonly StepLock[],
): void {
	const [first] = finds;
	if (first === undefined || provider.capabilities?.locks === true) return;
	throw new InvalidApplicationDeclaration({
		source,
		details: {
			reason: `The provider made on start does not hold a row until the transaction ends (capabilities.locks), which the lock of "${first.find}" in ${first.useCase} needs.`,
		},
	});
}

/**
 * Throws `InvalidApplicationDeclaration` when `provider` does not read by
 * group (`capabilities.groups`) and some of `includes`, those of the steps
 * over it, need it.
 * @internal
 */
export function checkIncludes(
	source: string,
	provider: IRepositoryProvider,
	[first]: readonly StepInclude[],
): void {
	if (first === undefined || provider.capabilities?.groups === true) return;
	throw new InvalidApplicationDeclaration({
		source,
		details: {
			reason: `The provider made on start cannot read the children of many parents in one query (capabilities.groups), which the include "${first.name}" of ${first.useCase} needs.`,
		},
	});
}

const MANY = "does not write many rows in one atomic write";
/** The actions a provider made on start may not have, by the capability that tells. */
const CAPABLE = [
	["findCursor", "keyset", "does not read by cursor"],
	["aggregate", "aggregates", "does not add up its rows"],
	["search", "search", "does not search the words of its rows"],
	["patchMany", "many", MANY],
	["incrementMany", "many", MANY],
	["deleteMany", "many", MANY],
] as const;

/**
 * Throws `InvalidApplicationDeclaration` when `provider` lacks what an action
 * of some of `repositories` needs: `findCursor` reads by cursor
 * (`capabilities.keyset`), `aggregate` adds up (`capabilities.aggregates`),
 * `search` looks for words (`capabilities.search`), and the writes over many rows are one (`capabilities.many`).
 * @internal
 */
export function checkCapabilities(
	source: string,
	provider: IRepositoryProvider,
	repositories: readonly {
		readonly key: string;
		readonly actions: readonly string[];
	}[],
): void {
	for (const [action, capability, lacks] of CAPABLE) {
		if (provider.capabilities?.[capability] === true) continue;
		const needing = repositories.filter(({ actions }) =>
			actions.includes(action),
		);
		if (needing.length === 0) continue;
		throw new InvalidApplicationDeclaration({
			source,
			details: {
				reason: `The provider made on start ${lacks} (capabilities.${capability}), which the ${action} of ${needing.map(({ key }) => key).join(", ")} needs.`,
			},
		});
	}
}
