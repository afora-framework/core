import type {
	AnyEnvironment,
	EnvironmentValue,
} from "../environment/environment";
import { frozenJson, type JsonValue } from "../json";
import type { ILogger } from "../logger/logger";
import { Kind } from "../symbols/kind";
import type { TraceAttributes } from "../tracing/tracing";
import { type ServiceSpan, serviceTrace } from "./service-trace";
import type { Principal } from "./types/access.interface";
import { InvalidUseCaseDeclaration } from "./use-case";

/** Carries the type of the value of a service; never set at run time. */
declare const ServiceValue: unique symbol;

/**
 * A service a use case depends on by name, made by {@link serviceOf}: a
 * cache, a storage, a client of another API. An application gives its value
 * per call (`applicationOf({ services })`); `execute` can replace it.
 */
export interface ServiceDeclaration<Value = unknown> {
	readonly [Kind]: "service";
	/** The name the application binds it under. */
	readonly name: string;
	/** @internal The type of its value. */
	readonly [ServiceValue]?: Value;
}

/** Any service made by {@link serviceOf}. */
export type AnyService = ServiceDeclaration<unknown>;

/** The value a service gives a use case. */
export type ServiceValueOf<Service> =
	Service extends ServiceDeclaration<infer Value> ? Value : never;

/**
 * What the factory of a service gets, once per call: the name of the
 * service, the context of the call and who calls, its logger, the variables
 * of an environment, and what the sink that received the call gives as
 * `native` (the Hono context, a Request), if any.
 */
export interface ServiceScope {
	/** The name of the service being made. */
	readonly name: string;
	/** The context of the call: that of the command, else that of the use case. */
	readonly context: unknown;
	/** Who calls, as the sink authenticated it; `null` or `undefined` without one. */
	readonly principal: Principal | null | undefined;
	/** The logger of the call. */
	readonly logger: ILogger;
	/** The native request of the sink that received the call (e.g. the Hono context), if any. */
	readonly native: unknown;
	/**
	 * The request id of the call, the same for every service it makes: the
	 * `requestId` of its context when it is a string of visible ASCII of at
	 * most 200 characters, else one made for the call. An application always
	 * gives it; a scope made by hand may leave it out.
	 */
	readonly requestId?: string;
	/**
	 * The `signal` of the call, the one `this.signal` of its use cases gives,
	 * for a service to abort its own work. An application always gives it; a
	 * scope made by hand may leave it out.
	 *
	 * @experimental
	 */
	readonly signal?: AbortSignal;
	/**
	 * Starts a span that is a child of the span of the call, that of the use
	 * case that asked for the service first. Absent when nothing traces. Its attributes are strings, numbers and booleans;
	 * anything else is dropped. One left open ends with the call. It never
	 * throws. Put no value of the call in it: no input, answer or key.
	 *
	 * @experimental
	 */
	startSpan?(name: string, attributes?: TraceAttributes): ServiceSpan;
	/** The variables of `environment` for this call. */
	environment<Environment extends AnyEnvironment>(
		environment: Environment,
	): EnvironmentValue<Environment>;
}

/**
 * A request id worth sending: visible ASCII, at most 200 characters (as the HTTP sinks read it).
 * @internal
 */
export const REQUEST_ID = /^[\x21-\x7e]{1,200}$/;

/**
 * The `requestId` of `context` when it is one worth sending, else a new one.
 * @internal
 */
export function requestIdOf(context: unknown): string {
	const given =
		typeof context === "object" && context !== null
			? (context as { readonly requestId?: unknown }).requestId
			: undefined;
	return typeof given === "string" && REQUEST_ID.test(given)
		? given
		: crypto.randomUUID();
}

/** Makes the value of a service for a call; may be async. */
export type ServiceFactory<Value = unknown> = (
	scope: ServiceScope,
) => Value | Promise<Value>;

/** Key of the tracing of a service, on its declaration. */
export const ServiceTraceKey: unique symbol = Symbol("afora.service.trace");

/** A service declaration with its tracing, as `serviceOf` makes it. */
export interface TracedServiceDeclaration {
	readonly [ServiceTraceKey]?: typeof serviceTrace;
}

/** The factories of the services of an application, by service name. */
export type ServiceFactories = Readonly<Record<string, ServiceFactory>>;

/**
 * Key of the factories an application binds to its use cases. Not exported
 * by the package: only the core sets it.
 */
export const ApplicationServicesKey: unique symbol = Symbol(
	"afora.application.services",
);

/** The service factories `owner` (a use case class bound by an application) carries. */
export function serviceFactoriesOf(
	owner: unknown,
): ServiceFactories | undefined {
	return (owner as { readonly [ApplicationServicesKey]?: ServiceFactories })?.[
		ApplicationServicesKey
	];
}

const SERVICE_NAME = /^[A-Za-z_$][\w$]*$/;

/**
 * Declares a service named `name`, a dependency of use cases whose value an
 * application gives per call: `dependencies: { cache: Cache }` makes
 * `this.dependencies.cache` a `Value`. A use case reads it as it is (no
 * `await`): the factories of the services it declares run before its
 * `execute`, once per call.
 *
 * @throws {@link InvalidUseCaseDeclaration} when `name` is not an identifier.
 *
 * @example
 * ```ts
 * import { serviceOf } from "@afora/core";
 *
 * interface CacheClient {
 * 	get(key: string): Promise<string | null>;
 * }
 * const Cache = serviceOf<CacheClient>("cache");
 * ```
 */
export function serviceOf<Value>(name: string): ServiceDeclaration<Value> {
	if (typeof name !== "string" || !SERVICE_NAME.test(name)) {
		throw new InvalidUseCaseDeclaration({
			source: "serviceOf",
			details: {
				reason: "Expected the name of a service to be an identifier.",
			},
		});
	}
	return Object.freeze({
		[Kind]: "service" as const,
		name,
		[ServiceTraceKey]: serviceTrace,
	});
}

/** Whether `value` is a service made by {@link serviceOf}. */
export function isService(value: unknown): value is AnyService {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "service" &&
		typeof (value as { name?: unknown }).name === "string"
	);
}

/** The JSON options a service of a catalog was made with, as `describe()` keeps them. */
export type ServiceOptions = { readonly [key: string]: JsonValue };

/** What {@link serviceFactoryOf} takes. */
export interface ServiceFactorySettings<
	Value,
	Options extends object = ServiceOptions,
> {
	/**
	 * The name of the service in a catalog: what `"use"` names in an
	 * `afora.json` and what `describe()` reports as `use`. An identifier, the
	 * same as the `name` of its catalog entry.
	 */
	readonly name: string;
	/**
	 * The JSON options it was made with (an object), exactly as the spec
	 * gives them: `describe()` reports them and extraction writes them back,
	 * so defaults are applied inside `create`, never merged in here. Keys
	 * whose value is `undefined` are dropped. They are public: a secret goes
	 * through `scope.environment(...)`. `{}` by default.
	 */
	readonly options?: Options;
	/**
	 * Makes the value of the service for a call, from the scope and a frozen
	 * copy of `options`; may be async.
	 */
	create(
		scope: ServiceScope,
		options: Readonly<Options>,
	): Value | Promise<Value>;
}

/** What `describe()` keeps of a factory made by {@link serviceFactoryOf}. */
const catalogServices = new WeakMap<
	object,
	{ readonly use: string; readonly options: ServiceOptions }
>();

/** `value` without the object keys whose value is `undefined`, at any depth. */
function withoutUndefined(value: unknown, seen = new Set<object>()): unknown {
	if (typeof value !== "object" || value === null || seen.has(value)) {
		return value;
	}
	if (Array.isArray(value)) {
		seen.add(value);
		const result = value.map((item) => withoutUndefined(item, seen));
		seen.delete(value);
		return result;
	}
	const proto = Object.getPrototypeOf(value);
	if (proto !== Object.prototype && proto !== null) return value;
	seen.add(value);
	const result: Record<string, unknown> = {};
	for (const [key, item] of Object.entries(value)) {
		if (item !== undefined) result[key] = withoutUndefined(item, seen);
	}
	seen.delete(value);
	return result;
}

/**
 * A service factory that says where it comes from: the name of its builder
 * in a catalog and the JSON options it was made with. An application that
 * binds it describes the service as `{ kind: "catalog", use, options }`
 * instead of an opaque factory, so it can be written in an `afora.json`
 * (`{ "use": name, "options": {...} }`) and extracted back. A package that
 * offers a service exports a builder that calls it, and applies its
 * defaults inside `create`:
 *
 * ```ts
 * export const smtpMail = (options: { host: string; port?: number }) =>
 * 	serviceFactoryOf({
 * 		name: "smtpMail",
 * 		options,
 * 		create: (scope, { host, port = 587 }) => connect(host, port),
 * 	});
 * ```
 *
 * @throws {@link InvalidUseCaseDeclaration} when `name` is not an identifier,
 * `options` is not a JSON object or `create` is not a function.
 */
export function serviceFactoryOf<
	Value,
	Options extends object = ServiceOptions,
>(settings: ServiceFactorySettings<Value, Options>): ServiceFactory<Value> {
	const fail = (reason: string): never => {
		throw new InvalidUseCaseDeclaration({
			source: "serviceFactoryOf",
			details: { reason },
		});
	};
	const name = settings?.name;
	if (typeof name !== "string" || !SERVICE_NAME.test(name)) {
		fail("Expected the name of the service to be an identifier.");
	}
	if (typeof settings.create !== "function") {
		fail("Expected create to be a function that makes the value.");
	}
	const options = frozenJson(
		withoutUndefined(settings.options ?? {}),
		"Service options",
		fail,
	);
	if (
		options === null ||
		typeof options !== "object" ||
		Array.isArray(options)
	) {
		fail("Service options must be an object.");
	}
	const { create } = settings;
	const factory: ServiceFactory<Value> = (scope) =>
		create(scope, options as unknown as Readonly<Options>);
	catalogServices.set(factory, {
		use: name,
		options: options as ServiceOptions,
	});
	return factory;
}

/**
 * The name and options of a factory made by {@link serviceFactoryOf};
 * `undefined` for a factory written by hand. @internal
 */
export function catalogServiceOf(
	factory: unknown,
): { readonly use: string; readonly options: ServiceOptions } | undefined {
	return typeof factory === "function"
		? catalogServices.get(factory)
		: undefined;
}

/** How many arguments a method takes: a count, or `[fewest, most]`. */
type ArgumentCount = number | readonly [fewest: number, most: number];

/**
 * The methods of a service and how many arguments each takes: a count, or
 * `[fewest, most]`. Only the functions the value has, and of a union those
 * every member has; an optional one counts, and so does one that only some
 * object literals of an inferred return have, which TypeScript makes
 * optional. A value that is `any` or `unknown` accepts any name.
 *
 * @experimental
 */
export type DeclaredServiceMethods<Value = unknown> = unknown extends Value
	? Readonly<Record<string, ArgumentCount>>
	: // With no key at all, `{}` would accept every name.
		[keyof NonNullable<Value> & string] extends [never]
		? Readonly<Record<string, never>>
		: {
				readonly [Method in keyof NonNullable<Value> & string]?: NonNullable<
					NonNullable<Value>[Method]
				> extends (...args: never[]) => unknown
					? ArgumentCount
					: never;
			};

/** What `describe()` keeps of a factory made by {@link serviceWithMethodsOf}. */
const declaredServices = new WeakMap<object, DeclaredServiceMethods>();

/** A name a `service` step can give a method: nothing every object has. */
const isMethodName = (name: string): boolean =>
	/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !(name in Object.prototype);

const isCount = (count: unknown): boolean =>
	Number.isSafeInteger(count) && (count as number) >= 0;

const isMethodCount = (count: unknown): boolean =>
	isCount(count) ||
	(Array.isArray(count) &&
		count.length === 2 &&
		count.every(isCount) &&
		count[0] <= count[1]);

/**
 * A service factory written by hand that says which methods its value has
 * and how many arguments each takes. It makes the same value as `factory`,
 * and `describe()` gives the service as `{ from, methods }`, so it can be
 * written in an `afora.json` (`{ "import": ..., "methods": {...} }`), where
 * `check` verifies each `service` step against them. A factory of
 * {@link serviceFactoryOf} is described this way too, not as one of the
 * catalog.
 *
 * @throws {@link InvalidUseCaseDeclaration} when `factory` is not a function,
 * or `methods` is not an object of counts by method name.
 *
 * @experimental
 *
 * @example
 * ```ts
 * import { serviceWithMethodsOf } from "@afora/core/experimental";
 *
 * const search = serviceWithMethodsOf(
 * 	() => ({ index: (title: string) => title }),
 * 	{ index: 1 },
 * );
 * ```
 */
export function serviceWithMethodsOf<Value>(
	factory: ServiceFactory<Value>,
	methods: DeclaredServiceMethods<Awaited<Value>>,
): ServiceFactory<Value> {
	const fail = (reason: string): never => {
		throw new InvalidUseCaseDeclaration({
			source: "serviceWithMethodsOf",
			details: { reason },
		});
	};
	if (typeof factory !== "function") {
		fail("Expected the factory to be a function that makes the value.");
	}
	const kept = frozenJson(
		withoutUndefined(methods),
		"Service methods",
		fail,
	) as unknown;
	if (
		typeof kept !== "object" ||
		kept === null ||
		Array.isArray(kept) ||
		!Object.entries(kept).every(
			([name, count]) => isMethodName(name) && isMethodCount(count),
		)
	) {
		fail(
			"Expected methods to give, by method name, a count of arguments or [fewest, most].",
		);
	}
	// A function of its own, so that one factory can make two services.
	const declared: ServiceFactory<Value> = (scope) => factory(scope);
	declaredServices.set(declared, kept as DeclaredServiceMethods);
	return declared;
}

/**
 * The methods of a factory made by {@link serviceWithMethodsOf}; `undefined`
 * for any other. @internal
 */
export function declaredMethodsOf(
	factory: unknown,
): DeclaredServiceMethods | undefined {
	return typeof factory === "function"
		? declaredServices.get(factory)
		: undefined;
}
