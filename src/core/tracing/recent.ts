import { clock, elapsed } from "../logger/logger";
import { InvalidTraceDeclaration } from "./exceptions";
import type {
	ITracer,
	ITraceSpan,
	TraceAttributes,
	TraceStatus,
} from "./tracing";

/** A span as `recentTracer` keeps it, with those it made. */
export interface RecentSpan {
	readonly name: string;
	/** Those it started with, then those it ended with. */
	readonly attributes: TraceAttributes;
	/** `undefined` until it ends. */
	readonly status: TraceStatus | undefined;
	/** How long it took, in milliseconds; `undefined` until it ends. */
	readonly ms: number | undefined;
	/** In the order they started. */
	readonly children: readonly RecentSpan[];
}

/** A request as `recentTracer` keeps it: its first span, with the tree under it. */
export interface RecentRequest extends RecentSpan {
	/** How many spans were left out, past `maxSpans`. */
	readonly dropped: number;
	/** The request that stored the delivery this one runs, by the name of its first span, while it is kept here. */
	readonly from: string | undefined;
	/** The tree as text: a line per span, with its outcome, its duration and why it failed. */
	toString(): string;
}

/** What {@link recentTracer} takes. */
export interface RecentTracerOptions {
	/** How many requests it keeps, 1 to 1,000; 50 by default. */
	readonly limit?: number;
	/** How many spans it keeps of each, 1 to 10,000; 500 by default. */
	readonly maxSpans?: number;
	/** Called with each request once it ends. What it throws is ignored. */
	readonly onRequest?: (request: RecentRequest) => void;
}

/** A tracer that keeps the last requests in memory. */
export interface RecentTracer extends ITracer {
	/** The last requests, the oldest first; one that has not ended is there too. */
	readonly requests: readonly RecentRequest[];
	clear(): void;
}

interface Kept {
	name: string;
	attributes: TraceAttributes;
	status: TraceStatus | undefined;
	ms: number | undefined;
	children: Kept[];
}
interface KeptRequest extends Kept {
	dropped: number;
	from: string | undefined;
}

/** A name for a line of a terminal: with no control character, nor one that is not seen, reorders the text or breaks the line. */
const lineOf = (name: string) =>
	name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");

/** The outcome of `span`: `ok`, `skipped`, `running`, or `error` with what failed. */
function outcomeOf({ status, attributes, ms }: RecentSpan): string {
	if (status === undefined) return "running";
	const outcome = String(attributes["afora.outcome"] ?? status);
	if (outcome === "skipped") return outcome;
	const took = `${outcome.padEnd(5)} ${`${ms ?? 0}ms`.padStart(7)}`;
	if (status === "ok") return took;
	const name = attributes["afora.exception.name"];
	const layer = attributes["afora.exception.layer"];
	return name === undefined
		? took
		: `${took}  ${lineOf(String(name))} (${lineOf(String(layer))})`;
}

/** The tree of `request`, a line per span. */
function textOf(request: KeptRequest): string {
	const lines: [name: string, outcome: string][] = [];
	const add = (span: Kept, first: string, rest: string): void => {
		lines.push([`${first}${lineOf(span.name)}`, outcomeOf(span)]);
		for (const [index, child] of span.children.entries()) {
			const last = index === span.children.length - 1;
			add(
				child,
				`${rest}${last ? "└─ " : "├─ "}`,
				`${rest}${last ? "   " : "│  "}`,
			);
		}
	};
	add(request, "", "");
	const width = Math.max(...lines.map(([name]) => name.length));
	const text = lines.map(
		([name, outcome]) => `${name.padEnd(width)}  ${outcome}`,
	);
	if (request.from !== undefined) text[0] += `  from ${lineOf(request.from)}`;
	if (request.dropped > 0) text.push(`(${request.dropped} more spans)`);
	return text.join("\n");
}

function boundOf(
	name: string,
	given: number | undefined,
	otherwise: number,
	most: number,
): number {
	if (given === undefined) return otherwise;
	if (!Number.isInteger(given) || given < 1 || given > most) {
		throw new InvalidTraceDeclaration({
			source: "recentTracer",
			details: {
				reason: `Expected \`${name}\` to be an integer from 1 to ${most}.`,
			},
		});
	}
	return given;
}

/**
 * A tracer that keeps the last requests in memory, each as a tree that
 * `String(request)` prints: the way to see what a request did with nothing to
 * set up. A request is what starts a trace: the call of an output, a command
 * run without one, an attempt of a delivery.
 *
 * @throws {@link InvalidTraceDeclaration} when a limit is not in its bounds.
 *
 * @example
 * ```ts
 * import { applicationOf } from "@afora/core";
 * import { recentTracer } from "@afora/core/experimental";
 *
 * const tracer = recentTracer({ onRequest: (request) => console.error(`${request}`) });
 * const App = applicationOf({ name: "blog", trace: tracer });
 * ```
 */
export function recentTracer(options: RecentTracerOptions = {}): RecentTracer {
	const limit = boundOf("limit", options.limit, 50, 1000);
	const maxSpans = boundOf("maxSpans", options.maxSpans, 500, 10_000);
	const { onRequest } = options;
	const requests: KeptRequest[] = [];
	/** Each span with the request it is of; one that was left out has no `span`. */
	const known = new WeakMap<
		ITraceSpan,
		{ readonly span: Kept | undefined; readonly request: KeptRequest }
	>();
	const sizes = new WeakMap<KeptRequest, number>();
	/** The id of each request that has one, shared by its spans. */
	const ids = new WeakMap<KeptRequest, string>();
	const idOf = (request: KeptRequest): string => {
		const id = ids.get(request) ?? crypto.randomUUID();
		ids.set(request, id);
		return id;
	};
	const linkedBy = (link: string): string | undefined =>
		requests.find((request) => ids.get(request) === link)?.name;
	const keptOf = (name: string, attributes: TraceAttributes): Kept => ({
		name,
		attributes: { ...attributes },
		status: undefined,
		ms: undefined,
		children: [],
	});
	return Object.freeze({
		requests: requests as readonly RecentRequest[],
		clear: () => {
			requests.length = 0;
		},
		startSpan(
			name: string,
			attributes: TraceAttributes,
			parent: ITraceSpan | undefined,
			link?: string,
		): ITraceSpan {
			const within = parent === undefined ? undefined : known.get(parent);
			let span: Kept | undefined;
			let request: KeptRequest;
			if (within === undefined) {
				const root: KeptRequest = Object.assign(keptOf(name, attributes), {
					dropped: 0,
					from: link === undefined ? undefined : linkedBy(link),
				});
				Object.defineProperty(root, "toString", { value: () => textOf(root) });
				span = root;
				request = root;
				sizes.set(root, 1);
				requests.push(root);
				if (requests.length > limit) requests.shift();
			} else {
				request = within.request;
				const size = sizes.get(request) ?? 0;
				if (within.span === undefined || size >= maxSpans) request.dropped++;
				else {
					span = keptOf(name, attributes);
					within.span.children.push(span);
					sizes.set(request, size + 1);
				}
			}
			const started = clock();
			const handle: ITraceSpan = {
				// Made only when a delivery is stored: the span is not told apart
				// from the others of its request.
				get id() {
					return idOf(request);
				},
				end(status, ended) {
					if (span === undefined || span.status !== undefined) return;
					span.status = status;
					span.ms = elapsed(started);
					span.attributes = { ...span.attributes, ...ended };
					if (span !== request) return;
					try {
						onRequest?.(request as RecentRequest);
					} catch {
						// Tracing is bookkeeping.
					}
				},
			};
			known.set(handle, { span, request });
			return handle;
		},
	});
}

/** `undefined` until it was looked for. */
let development: { readonly tracer: ITracer | undefined } | undefined;

/**
 * The tracer of an application without a `trace` that `afora dev --trace`
 * started, which prints each request to standard error; `undefined` for any
 * other, and with `NODE_ENV=production` whatever the variable says. Both are
 * read once.
 */
export function developmentTracer(): ITracer | undefined {
	if (development === undefined) {
		const { process } = globalThis as {
			readonly process?: { readonly env?: Record<string, string | undefined> };
		};
		development = {
			tracer:
				process?.env?.AFORA_DEV_TRACE === "1" &&
				process.env.NODE_ENV !== "production"
					? recentTracer({
							onRequest: (request) => console.error(`${request}\n`),
						})
					: undefined,
		};
	}
	return development.tracer;
}
