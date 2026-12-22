import { ExceptionLayers } from "../exception/enums/exception-layers";
import {
	endSpan,
	failSpan,
	type ITracer,
	type ITraceSpan,
	runInSpan,
	startSpan,
} from "../tracing/tracing";

/** The tracer and the current span of the use case that calls, while it executes. */
export interface ServiceCaller {
	readonly tracer?: ITracer | undefined;
	readonly span?: ITraceSpan | undefined;
}

type Method = (...args: unknown[]) => unknown;

/**
 * Whether a view can stand for `value`: not for an instance of a class of the
 * runtime (a `Map`, a `Request`, a binding of Workers), whose own functions
 * refuse anything but the real one.
 */
function canBeViewed(value: object): boolean {
	for (
		let prototype = Object.getPrototypeOf(value);
		prototype !== null && prototype !== Object.prototype;
		prototype = Object.getPrototypeOf(prototype)
	) {
		const maker = Object.getOwnPropertyDescriptor(
			prototype,
			"constructor",
		)?.value;
		if (
			typeof maker === "function" &&
			Function.prototype.toString.call(maker).includes("[native code]")
		) {
			return false;
		}
	}
	return !Array.isArray(value);
}

/**
 * Whether `value` is a promise and nothing more. Something else with a `then`
 * may start its work when that is called, as a query of `Bun.SQL` does, or
 * have members of its own that a promise made from it would lack.
 */
function isPlainPromise(value: unknown): value is Promise<unknown> {
	return (
		value instanceof Promise &&
		Object.getPrototypeOf(value) === Promise.prototype &&
		Object.getOwnPropertyNames(value).length === 0
	);
}

/**
 * `value`, the service `service` as a use case reads it, with a span for each
 * call to one of its methods, or to itself when it is a function. The methods
 * run on `value` itself and give what they gave; for a plain promise, one that
 * settles as it does. A value that is not an object, or is of a class of the runtime, is given as it is.
 */
export function tracedService(
	value: unknown,
	service: string,
	useCase: string,
	caller: () => ServiceCaller | undefined,
): unknown {
	const call = (method: string | undefined, run: () => unknown): unknown => {
		const { tracer, span: parent } = caller() ?? {};
		if (tracer === undefined || parent === undefined) return run();
		const span = startSpan(
			tracer,
			method === undefined
				? `service ${service}`
				: `service ${service}.${method}`,
			{
				"afora.service": service,
				...(method === undefined ? {} : { "afora.method": method }),
				"afora.use_case": useCase,
			},
			parent,
		);
		if (span === undefined) return run();
		const failed = (error: unknown) =>
			failSpan(span, error, ExceptionLayers.Service);
		try {
			const result = runInSpan(tracer, span, run);
			if (!isPlainPromise(result)) {
				endSpan(span);
				return result;
			}
			// The promise given is the one that follows, and not `result`: a
			// rejection nobody handles is then reported, as without a trace.
			return result.then(
				(given) => {
					endSpan(span);
					return given;
				},
				(error) => {
					failed(error);
					throw error;
				},
			);
		} catch (error) {
			failed(error);
			throw error;
		}
	};
	if (typeof value === "function") {
		return new Proxy(value as Method, {
			apply: (target, self, args) =>
				call(undefined, () => Reflect.apply(target, self, args)),
		});
	}
	if (typeof value !== "object" || value === null || !canBeViewed(value)) {
		return value;
	}
	const target = value;
	const views = new Map<unknown, unknown>();
	const methodOf = (name: string, method: Method): unknown => {
		const known = views.get(method);
		if (known !== undefined) return known;
		const view = new Proxy(method, {
			apply: (_method, self, args) =>
				call(name, () =>
					Reflect.apply(method, self === facade ? target : self, args),
				),
		});
		views.set(method, view);
		return view;
	};
	// Over an empty object with its prototype and not over `target`: a frozen
	// one would have to give its own functions.
	const facade: object = new Proxy(
		Object.create(Object.getPrototypeOf(target)) as object,
		{
			get: (_view, key) => {
				const member = Reflect.get(target, key, target);
				return typeof member === "function" &&
					typeof key === "string" &&
					key !== "constructor"
					? methodOf(key, member as Method)
					: member;
			},
			set: (_view, key, given) => Reflect.set(target, key, given, target),
			has: (_view, key) => Reflect.has(target, key),
			ownKeys: () => Reflect.ownKeys(target),
			getOwnPropertyDescriptor: (_view, key) => {
				const found = Reflect.getOwnPropertyDescriptor(target, key);
				return found && { ...found, configurable: true };
			},
			deleteProperty: (_view, key) => Reflect.deleteProperty(target, key),
		},
	);
	return facade;
}
