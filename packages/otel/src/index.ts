import type {
	ITracer,
	ITraceSpan,
	TraceAttributes,
	TraceStatus,
} from "@afora/core";
import {
	context,
	isSpanContextValid,
	type Span,
	type SpanContext,
	SpanStatusCode,
	type Tracer,
	trace,
} from "@opentelemetry/api";

/** The instrumentation scope of the default tracer. */
export const AFORA_TRACER_NAME = "@afora/otel";

/** A span of afora over one OpenTelemetry span. */
class OtelSpan implements ITraceSpan {
	constructor(readonly span: Span) {}

	/** The W3C `traceparent` of the span. */
	get id(): string | undefined {
		const context = this.span.spanContext();
		if (!isSpanContextValid(context)) return undefined;
		const { traceId, spanId, traceFlags } = context;
		return `00-${traceId}-${spanId}-${traceFlags.toString(16).padStart(2, "0")}`;
	}

	end(status: TraceStatus, attributes: TraceAttributes): void {
		this.span.setAttributes(attributes);
		// Success leaves the status unset, as OpenTelemetry asks of libraries.
		if (status === "error") {
			const name = attributes["afora.exception.name"];
			this.span.setStatus({
				code: SpanStatusCode.ERROR,
				...(typeof name === "string" ? { message: name } : {}),
			});
		}
		this.span.end();
	}
}

/** The span a `traceparent` names, or `undefined` for anything else. */
function spanContextOf(id: string): SpanContext | undefined {
	const [, traceId, spanId, flags] =
		/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(id) ?? [];
	if (!traceId || !spanId || !flags) return undefined;
	const found = {
		traceId,
		spanId,
		traceFlags: Number.parseInt(flags, 16),
		isRemote: true,
	};
	return isSpanContextValid(found) ? found : undefined;
}

/**
 * The `trace` of an application, over an OpenTelemetry `Tracer` (by default
 * `trace.getTracer("@afora/otel")`, of the global tracer provider):
 *
 * ```ts
 * applicationOf({ name: "blog", trace: otelTracer(), ... });
 * ```
 *
 * A delivery stored with its trace links to the span that stored it.
 *
 * A command span is a child of the active span (an HTTP server span of your
 * instrumentation, say); a use case span a child of its command or of the use
 * case that ran it; a repository span a child of its use case, whether or not
 * a context manager is registered. With one, each call also runs with its
 * span active, so the spans of your code and of instrumented drivers nest in it.
 */
export function otelTracer(
	tracer: Tracer = trace.getTracer(AFORA_TRACER_NAME),
): ITracer {
	return Object.freeze({
		startSpan(
			name: string,
			attributes: TraceAttributes,
			parent: ITraceSpan | undefined,
			link?: string,
		): ITraceSpan {
			const active = context.active();
			const linked = link === undefined ? undefined : spanContextOf(link);
			return new OtelSpan(
				tracer.startSpan(
					name,
					linked === undefined
						? { attributes }
						: { attributes, links: [{ context: linked }] },
					parent instanceof OtelSpan
						? trace.setSpan(active, parent.span)
						: active,
				),
			);
		},
		withSpan<Result>(span: ITraceSpan, run: () => Result): Result {
			return span instanceof OtelSpan
				? context.with(trace.setSpan(context.active(), span.span), run)
				: run();
		},
	});
}
