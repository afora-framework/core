import { ExceptionLayers } from "../exception/enums/exception-layers";
import {
	endSpan,
	failSpan,
	type ITracer,
	type ITraceSpan,
	runInSpan,
	startSpan,
	type TraceAttributes,
} from "../tracing/tracing";

/** The tracer and the current span of the use case that calls, while it executes. */
interface ServiceCaller {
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
function tracedService(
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

/** A span a service started, a child of the span of the call. @experimental */
export interface ServiceSpan {
	/** Ends it as ok, with more attributes. Only the first `end` or `fail` counts. */
	end(attributes?: TraceAttributes): void;
	/** Ends it as failed, with the layer and name of `error`, never its message. */
	fail(error: unknown): void;
}

type StartServiceSpan = (
	name: string,
	attributes?: TraceAttributes,
) => ServiceSpan;

/** The strings, numbers and booleans of `attributes`: anything else can hold what a span must not. */
function scalarsOf(attributes: unknown): TraceAttributes {
	const kept: Record<string, string | number | boolean> = {};
	try {
		for (const [key, value] of Object.entries(attributes ?? {})) {
			const type = typeof value;
			if (type === "string" || type === "number" || type === "boolean") {
				kept[key] = value as string;
			}
		}
	} catch {
		// Tracing is bookkeeping.
	}
	return kept;
}

/**
 * The `startSpan` of the services of one call, whose values `made` holds, and
 * what ends the spans they left open: the outermost use case of the call
 * finds it under `""`, a name no service can have.
 */
function startSpanOf(
	made: Map<string, unknown>,
	caller: () => ServiceCaller,
): StartServiceSpan | undefined {
	const { tracer, span: first } = caller();
	if (tracer === undefined) return undefined;
	let known = spansOfCalls.get(made);
	if (known === undefined) {
		const open = new Set<() => void>();
		const calls = { open, over: false };
		known = calls;
		spansOfCalls.set(made, calls);
		made.set("", () => {
			calls.over = true;
			for (const close of open) close();
			open.clear();
		});
	}
	const calls = known;
	return (name, attributes) => {
		// After the call there is nothing left to be a child of.
		const span = calls.over
			? undefined
			: startSpan(tracer, name, scalarsOf(attributes), caller().span ?? first);
		let ended = false;
		const once = (end: () => void) => {
			if (ended) return;
			ended = true;
			calls.open.delete(close);
			end();
		};
		const close = () => once(() => endSpan(span));
		if (span !== undefined) calls.open.add(close);
		return Object.freeze({
			end: (more?: TraceAttributes) =>
				once(() => endSpan(span, scalarsOf(more))),
			fail: (error: unknown) =>
				once(() => failSpan(span, error, ExceptionLayers.Service)),
		});
	};
}

const spansOfCalls = new WeakMap<
	object,
	{ readonly open: Set<() => void>; over: boolean }
>();

/**
 * What tracing does for services. `serviceOf` puts it on what it declares, so
 * that an application with no service does not load it.
 */
export const serviceTrace = Object.freeze({
	view: tracedService,
	startSpanOf,
});
