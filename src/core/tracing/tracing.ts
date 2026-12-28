import { startedApplication } from "../application/registry";
import { isAbortedCall } from "../exception/aborted";
import type { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception, UNEXPECTED_ERROR } from "../exception/exception";
import { InvalidTraceDeclaration } from "./exceptions";
import { developmentTracer } from "./recent";

/**
 * What a span carries: names and outcomes only, never an input, an argument,
 * a response or any value of a record.
 */
export type TraceAttributes = Readonly<
	Record<string, string | number | boolean>
>;

/** How a span ended. */
export type TraceStatus = "ok" | "error";

/** A span afora started; it ends it once, with the attributes of the outcome. */
export interface ITraceSpan {
	/**
	 * What finds the span later, from another process too: visible ASCII, 256
	 * characters at most (a `traceparent` for OpenTelemetry). A delivery is
	 * stored with that of the span that stored it, and gives it as the `link`
	 * of its own. Without one, nothing is linked.
	 */
	readonly id?: string;
	end(status: TraceStatus, attributes: TraceAttributes): void;
}

/**
 * What traces an application: a span per output operation, command operation,
 * use case, step of one made of steps, repository or service call made through
 * a use case, and event handler. `@afora/otel` adapts an
 * OpenTelemetry `Tracer` to it; `memoryTracer()` keeps the spans for tests.
 */
export interface ITracer {
	/**
	 * Starts a span. `parent` is the span of the call that made this one (the
	 * command of a use case, the use case of a repository call), `undefined`
	 * for a call that starts a trace. `link` is the `id` of a span that ended
	 * long ago, maybe in another process: the one that stored a delivery.
	 */
	startSpan(
		name: string,
		attributes: TraceAttributes,
		parent: ITraceSpan | undefined,
		link?: string,
	): ITraceSpan;
	/**
	 * Runs `run` with `span` as the current span, when the tracer has a notion
	 * of one (an OpenTelemetry context): what your code and the instrumented
	 * drivers start inside the call is nested in its span.
	 */
	withSpan?<Result>(span: ITraceSpan, run: () => Result): Result;
}

/** Throws unless `value` can trace an application. */
export function checkTracer(value: unknown): ITracer {
	if (
		typeof value !== "object" ||
		value === null ||
		typeof (value as ITracer).startSpan !== "function" ||
		((value as ITracer).withSpan !== undefined &&
			typeof (value as ITracer).withSpan !== "function")
	) {
		throw new InvalidTraceDeclaration({
			source: "trace",
			details: {
				reason:
					"Expected `trace` to be a tracer: { startSpan(name, attributes, parent), withSpan? }.",
			},
		});
	}
	return value as ITracer;
}

/**
 * Carries the tracer of an application, when it has a `trace`: on the
 * application and on the use case classes it binds.
 */
export const ApplicationTracerKey: unique symbol = Symbol(
	"afora.application.tracer",
);

type TracerHolder = { readonly [ApplicationTracerKey]?: ITracer } | undefined;

/**
 * The tracer of a call: the one its scope carries, else the one of the
 * application its class was bound by, else the started application's, else
 * that of `afora dev --trace`.
 */
export function resolveTracer(
	scoped: ITracer | undefined,
	owner: unknown,
): ITracer | undefined {
	return (
		scoped ??
		(owner as TracerHolder)?.[ApplicationTracerKey] ??
		(startedApplication() as TracerHolder)?.[ApplicationTracerKey] ??
		developmentTracer()
	);
}

/** Starts a span; a tracer that throws never breaks the call it traces. */
export function startSpan(
	tracer: ITracer,
	name: string,
	attributes: TraceAttributes,
	parent: ITraceSpan | undefined,
	link?: string,
): ITraceSpan | undefined {
	try {
		return link === undefined
			? tracer.startSpan(name, attributes, parent)
			: tracer.startSpan(name, attributes, parent, link);
	} catch {
		// Tracing is bookkeeping.
		return undefined;
	}
}

const SPAN_ID = /^[\x21-\x7e]{1,256}$/;

/** The `id` of `span` when it is one that can be stored. */
export function spanIdOf(span: ITraceSpan | undefined): string | undefined {
	try {
		const id = span?.id;
		return typeof id === "string" && SPAN_ID.test(id) ? id : undefined;
	} catch {
		// Tracing is bookkeeping.
		return undefined;
	}
}

/** Runs `run` inside `span`, if the tracer can make it current. */
export function runInSpan<Result>(
	tracer: ITracer,
	span: ITraceSpan,
	run: () => Result,
): Result {
	if (tracer.withSpan === undefined) return run();
	// A `withSpan` that throws breaks nothing: `run` runs once, and what it
	// throws goes up unchanged.
	let ran = "no" as "no" | "returned" | "threw";
	let result: Result | undefined;
	let thrown: unknown;
	const once = (): Result => {
		try {
			result = run();
			ran = "returned";
			return result;
		} catch (error) {
			ran = "threw";
			thrown = error;
			throw error;
		}
	};
	try {
		return tracer.withSpan(span, once);
	} catch {
		if (ran === "threw") throw thrown;
		return ran === "returned" ? (result as Result) : run();
	}
}

const ABORTED: TraceAttributes = Object.freeze({
	"afora.outcome": "aborted",
});

const OK: TraceAttributes = Object.freeze({ "afora.outcome": "ok" });

/** Ends a span that succeeded; `attributes` tell more of how. */
export function endSpan(
	span: ITraceSpan | undefined,
	attributes?: TraceAttributes,
): void {
	if (span === undefined) return;
	try {
		span.end("ok", attributes === undefined ? OK : { ...OK, ...attributes });
	} catch {
		// Tracing is bookkeeping.
	}
}

/** The first exception of `error` that is not an unexpected one, else where it started. */
function raisedIn(error: Exception): Exception {
	const { origin } = error;
	if (origin.name !== UNEXPECTED_ERROR) return origin;
	let raised = origin;
	for (let one: unknown = error; one instanceof Exception; one = one.cause) {
		if (one.name !== UNEXPECTED_ERROR) raised = one;
	}
	return raised;
}

/**
 * Ends a span that failed, with the layer and name of the exception where it
 * was first raised (`layer` and `UnexpectedError` for anything else thrown).
 * A declared exception thrown over an unexpected one, as the `catch` of a step
 * does, counts as where it was raised.
 * Never its message, details or cause: they can hold values.
 */
export function failSpan(
	span: ITraceSpan | undefined,
	error: unknown,
	layer: ExceptionLayers,
): void {
	if (span === undefined) return;
	// Whoever called asked to stop: the span ends as what did not fail.
	if (isAbortedCall(error)) {
		endSpan(span, ABORTED);
		return;
	}
	const origin = error instanceof Exception ? raisedIn(error) : undefined;
	const name = origin?.name ?? UNEXPECTED_ERROR;
	try {
		span.end("error", {
			"afora.outcome": "error",
			"afora.exception.layer": origin?.layer ?? layer,
			"afora.exception.name": name,
			"afora.exception.unexpected": name === UNEXPECTED_ERROR,
		});
	} catch {
		// Tracing is bookkeeping.
	}
}

const SKIPPED: TraceAttributes = Object.freeze({ "afora.outcome": "skipped" });

/** Ends the span of what did not run, by its own declaration (a step whose `when` does not hold). */
export function skipSpan(span: ITraceSpan | undefined): void {
	try {
		span?.end("ok", SKIPPED);
	} catch {
		// Tracing is bookkeeping.
	}
}

/**
 * Ends the span of a call its output refused with no exception, such as a
 * body that is not JSON. `name` is that of the problem it answered.
 */
export function refuseSpan(span: ITraceSpan, name: string): void {
	try {
		span.end("error", {
			"afora.outcome": "error",
			"afora.exception.layer": "output",
			"afora.exception.name": name,
			"afora.exception.unexpected": false,
		});
	} catch {
		// Tracing is bookkeeping.
	}
}

/** Runs `run`, which gets the span, in a span of its own: a child of `parent` that ends as it does. */
export async function traced<Result>(
	tracer: ITracer,
	name: string,
	attributes: TraceAttributes,
	parent: ITraceSpan | undefined,
	layer: ExceptionLayers,
	run: (span: ITraceSpan | undefined) => Result | Promise<Result>,
): Promise<Result> {
	const span = startSpan(tracer, name, attributes, parent);
	try {
		const result = await (span === undefined
			? run(undefined)
			: runInSpan(tracer, span, () => run(span)));
		endSpan(span);
		return result;
	} catch (error) {
		failSpan(span, error, layer);
		throw error;
	}
}

/** A span as `memoryTracer` keeps it. */
export interface MemorySpan {
	readonly name: string;
	/** Those it started with, then those it ended with. */
	readonly attributes: TraceAttributes;
	readonly parent: MemorySpan | undefined;
	/** What a delivery is stored with, to link to it. */
	readonly id: string;
	/** The `id` of the span that stored what this one runs, when it is known. */
	readonly link: string | undefined;
	/** `undefined` until it ends. */
	readonly status: TraceStatus | undefined;
}

/** A tracer that keeps the spans, for tests. */
export interface MemoryTracer extends ITracer {
	/** Every span, in the order they started. */
	readonly spans: readonly MemorySpan[];
	clear(): void;
}

/** Keeps every span in `spans`, with its parent, for tests. */
export function memoryTracer(): MemoryTracer {
	const spans: MemorySpan[] = [];
	const recorded = new WeakMap<ITraceSpan, MemorySpan>();
	let started = 0;
	return Object.freeze({
		spans,
		clear: () => {
			spans.length = 0;
		},
		startSpan(
			name: string,
			attributes: TraceAttributes,
			parent: ITraceSpan | undefined,
			link?: string,
		): ITraceSpan {
			const span: {
				name: string;
				attributes: TraceAttributes;
				parent: MemorySpan | undefined;
				id: string;
				link: string | undefined;
				status: TraceStatus | undefined;
			} = {
				name,
				attributes: { ...attributes },
				parent: parent === undefined ? undefined : recorded.get(parent),
				id: `memory-${++started}`,
				link,
				status: undefined,
			};
			spans.push(span);
			const handle: ITraceSpan = {
				id: span.id,
				end(status, ended) {
					if (span.status !== undefined) return;
					span.status = status;
					span.attributes = { ...span.attributes, ...ended };
				},
			};
			recorded.set(handle, span);
			return handle;
		},
	});
}
