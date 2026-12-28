import { currentTime } from "../clock";
import { callAborted } from "../use-case/parts";
import type { Principal } from "../use-case/types/access.interface";
import type { OnPart } from "../use-case/types/parts.interface";
import { accessGuardOf } from "./access";
import {
	EVENT_STREAM_MEDIA_TYPE,
	eventStreamComment,
	eventStreamFrame,
} from "./event-stream";
import { InvalidOutputStage } from "./exceptions";
import type {
	HttpRequest,
	HttpResult,
	RouteTable,
} from "./types/http.interface";
import type { OperationDescriptor } from "./types/output.interface";
import type {
	StageStream,
	StreamCaller,
	StreamOperation,
	StreamRequest,
} from "./types/stream.interface";

/** Who calls, and when what they called with ends, in epoch milliseconds. */
export interface KnownCaller {
	readonly principal: Principal | null | undefined;
	readonly expiresAt?: number | undefined;
}

/** What the route table lends to the streams it serves. */
interface StreamHost {
	readonly source: string;
	readonly callerOf: (
		request: HttpRequest,
		operation: OperationDescriptor,
	) => Promise<KnownCaller>;
	readonly fail: (
		error: unknown,
		operation: OperationDescriptor,
		request: HttpRequest,
		fallback?: number,
	) => HttpResult;
	readonly headersOf: (
		headers: Readonly<Record<string, string>>,
		request: HttpRequest,
	) => Readonly<Record<string, string>>;
	/** The operation named so, and a call of it for the caller of a request. */
	readonly operationOf: (name: string) =>
		| {
				readonly operation: OperationDescriptor;
				readonly read: (
					request: HttpRequest,
					input: unknown,
					again: boolean,
				) => Promise<unknown>;
		  }
		| undefined;
	/** The other route a GET of `path` reaches, if any. */
	readonly taken: (path: string) => string | undefined;
}

type Stream = NonNullable<RouteTable["streams"]>[number];

/** A path with no parameters, as it is written. */
const PATH = /^(?:\/[A-Za-z0-9._~-]+)+$/;

/** The headers of every stream of events. @internal */
export const EVENT_STREAM_HEADERS = Object.freeze({
	"content-type": `${EVENT_STREAM_MEDIA_TYPE}; charset=utf-8`,
	// `no-transform`: a proxy that compresses would hold the events back.
	"cache-control": "no-store, no-transform",
	"x-accel-buffering": "no",
});

/**
 * `request`, whose headers are kept as they are first read: a server may
 * drop those of a request it already answered, and a stream reads them again.
 */
function keptRequestOf(request: HttpRequest): HttpRequest {
	const headers = new Map<string, string | undefined>();
	return {
		param: (name) => request.param(name),
		query: () => request.query(),
		text: () => request.text(),
		header(name) {
			if (!headers.has(name)) headers.set(name, request.header(name));
			return headers.get(name);
		},
		native: request.native,
		...(request.variable === undefined
			? {}
			: { variable: (name: string) => request.variable?.(name) }),
	};
}

/** The routes of the streams the stages of an output add, compiled once. @internal */
export function compileStreams(
	streams: readonly StageStream[],
	{ source, callerOf, fail, headersOf, operationOf, taken }: StreamHost,
): readonly Stream[] {
	const paths = new Set<string>();
	return streams.map(({ path, operation, statuses = {}, open }) => {
		const invalid = (reason: string) =>
			new InvalidOutputStage({
				source,
				details: { reason: `The path "${path}" of a stream ${reason}.` },
			});
		if (typeof path !== "string" || !PATH.test(path)) {
			throw invalid('is not one such as "/events", with no parameters');
		}
		const other = paths.has(path) ? "another stream" : taken(path);
		if (other !== undefined) throw invalid(`collides with ${other}`);
		paths.add(path);
		// A stream of a stage has no use case to read a flag with: never open.
		if (operation.access?.flag !== undefined) {
			throw invalid("asks for a flag, which a stream of a stage cannot check");
		}
		const guard = accessGuardOf(
			operation.id,
			operation.access ?? {},
			undefined,
			undefined,
			operation.input,
		);

		const callerFor = async (request: HttpRequest): Promise<StreamCaller> => {
			const { principal, expiresAt } = await callerOf(request, operation);
			guard.check(undefined, { principal: principal ?? null });
			return {
				principal: principal ?? null,
				...(expiresAt === undefined
					? {}
					: { expiresIn: Math.max(0, expiresAt - currentTime()) }),
			};
		};

		const handle = async (given: HttpRequest): Promise<HttpResult> => {
			/** The operation a call of which failed so, whose problem it is. */
			const failed = new Map<unknown, OperationDescriptor>();
			const called = (
				request: HttpRequest,
				name: string,
			): StreamOperation | undefined => {
				const found = operationOf(name);
				return (
					found && {
						operation: found.operation,
						async read(input, { again = false } = {}) {
							try {
								return await found.read(request, input, again);
							} catch (error) {
								if (opening) failed.set(error, found.operation);
								throw error;
							}
						},
					}
				);
			};
			let opening = true;
			try {
				const request = keptRequestOf(given);
				const asked: StreamRequest = {
					header: (name) => request.header(name),
					query: (name) => {
						const all = given.queryAll?.(name);
						if (all !== undefined) return all;
						const one = given.query()[name];
						return one === undefined ? [] : [one];
					},
					caller: await callerFor(request),
					signal: given.signal,
					again: () => callerFor(request),
					operation: (name) => called(request, name),
				};
				const stream = await open(asked);
				const headers = headersOf(EVENT_STREAM_HEADERS, given);
				// A HEAD is answered as its GET, and nothing would read the stream.
				if (given.method === "HEAD") {
					await stream.cancel();
					return { status: 200, headers, cookies: [], body: null };
				}
				return { status: 200, headers, cookies: [], body: null, stream };
			} catch (error) {
				const query = failed.get(error);
				if (query !== undefined) return fail(error, query, given);
				const name = (error as { readonly name?: unknown } | undefined)?.name;
				return fail(
					error,
					operation,
					given,
					typeof name === "string" && Object.hasOwn(statuses, name)
						? statuses[name]
						: undefined,
				);
			} finally {
				opening = false;
				failed.clear();
			}
		};
		return Object.freeze({ path, handle });
	});
}

type Paths = Readonly<Record<string, Record<string, unknown>>>;

/**
 * `document` with the routes of `streams`, which any of the `schemes` lets in
 * when the output declares none of its own. @internal
 */
export function withStreams<Document extends { readonly paths: Paths }>(
	document: Document,
	streams: readonly StageStream[],
	schemes: readonly string[],
): Document {
	if (streams.length === 0) return document;
	const paths: Record<string, Record<string, unknown>> = { ...document.paths };
	for (const { path, operation, query = {} } of streams) {
		const { access } = operation;
		const isPublic = access !== undefined && access.public === true;
		const scopes =
			access !== undefined && !isPublic ? access.scopes : undefined;
		paths[path] = {
			...paths[path],
			get: {
				operationId: operation.id,
				summary: operation.id,
				...(operation.description === undefined
					? {}
					: { description: operation.description }),
				parameters: Object.entries(query).map(
					([name, { description, required = false }]) => ({
						name,
						in: "query",
						description,
						required,
						schema: { type: "array", items: { type: "string" } },
						style: "form",
						explode: true,
					}),
				),
				responses: {
					200: {
						description: "A stream of events.",
						content: {
							[EVENT_STREAM_MEDIA_TYPE]: { schema: { type: "string" } },
						},
					},
					default: {
						description: "The stream was refused.",
						content: {
							"application/problem+json": {
								schema: { $ref: "#/components/schemas/Problem" },
							},
						},
					},
				},
				...(isPublic
					? { security: [] }
					: schemes.length === 0
						? {}
						: { security: schemes.map((name) => ({ [name]: scopes ?? [] })) }),
			},
		};
	}
	return { ...document, paths };
}

// #675: a use case that answers in parts, as server-sent events.

/** How long a stream is quiet before a comment keeps it open. */
const HEARTBEAT_MS = 15_000;

/** The highest q `accept` gives `media` where it names it: a range with `*` does not. */
function qOf(accept: string, media: string): number | undefined {
	let highest: number | undefined;
	for (const range of accept.split(",")) {
		const [type = "", ...parameters] = range.split(";");
		if (type.trim().toLowerCase() !== media) continue;
		const given = parameters
			.map((parameter) => parameter.trim())
			.find((parameter) => /^q\s*=/i.test(parameter));
		const q =
			given === undefined ? 1 : Number(given.slice(given.indexOf("=") + 1));
		if (q >= 0) highest = Math.max(q, highest ?? 0);
	}
	return highest;
}

/**
 * Whether `accept` asks for a stream: it names `text/event-stream` with a q
 * above 0, and not below the one of `application/json` when it names that too.
 */
export function acceptsEventStream(accept: string | undefined): boolean {
	if (accept === undefined) return false;
	const stream = qOf(accept, EVENT_STREAM_MEDIA_TYPE);
	return (
		stream !== undefined &&
		stream > 0 &&
		stream >= (qOf(accept, "application/json") ?? 0)
	);
}

/** `headers` with `Accept` among what they vary on. */
export function variesOnAccept(
	headers: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
	const name =
		Object.keys(headers).find((key) => key.toLowerCase() === "vary") ?? "vary";
	const given = headers[name];
	return { ...headers, [name]: given ? `${given}, Accept` : "Accept" };
}

interface PartsStreamCall {
	/** The text of the `part` event of a part, masked. */
	readonly part: (part: unknown) => string;
	/** Aborted when the client goes away. */
	readonly signal: AbortSignal | undefined;
	/** Calls the operation; resolves with the text of the `result` event. */
	readonly run: (call: {
		readonly onPart: OnPart;
		readonly signal: AbortSignal;
	}) => Promise<string>;
	/** The text of the `problem` event for what `run` rejected with. */
	readonly problem: (error: unknown) => string;
}

interface PartsStream {
	readonly stream: ReadableStream<Uint8Array>;
	/** Settles with the call: what failed it, a `CallAborted` if the client left. */
	readonly done: Promise<{ readonly error: unknown } | undefined>;
}

/**
 * Calls an operation with `parts` and gives the stream of its events, once it
 * has a first part or its final value: it rejects with what fails before. The
 * next part is asked for when the reader took the one before. A cancelled
 * stream, or the abort of `signal`, aborts the call, and nothing is written
 * after.
 */
export async function partsStreamOf({
	part: partOf,
	signal,
	run,
	problem,
}: PartsStreamCall): Promise<PartsStream> {
	const encoder = new TextEncoder();
	const aborter = new AbortController();
	const leave = () => aborter.abort(signal?.reason);
	if (signal?.aborted) leave();
	else signal?.addEventListener("abort", leave);

	/** The one frame the reader has not taken yet. */
	let next:
		| {
				readonly frame: Uint8Array;
				readonly taken?: () => void;
				readonly dropped?: (reason: unknown) => void;
		  }
		| undefined;
	/** No frame comes after `next`. */
	let ended = false;
	/** Answers the read that waits. */
	let wake: (() => void) | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let started = false;
	let open: () => void = () => {};
	const opening = new Promise<void>((resolve) => {
		open = () => {
			started = true;
			resolve();
		};
	});

	const frameOf = (event: string, data: string) =>
		encoder.encode(eventStreamFrame({ event, data }));
	const last = (event: string, data: string): void => {
		if (aborter.signal.aborted) return;
		next = { frame: frameOf(event, data) };
		ended = true;
		open();
		wake?.();
	};
	const onPart: OnPart = (part) => {
		const data = partOf(part);
		return new Promise<void>((taken, dropped) => {
			if (aborter.signal.aborted) return dropped(aborter.signal.reason);
			next = { frame: frameOf("part", data), taken, dropped };
			open();
			wake?.();
		});
	};

	aborter.signal.addEventListener("abort", () => {
		next?.dropped?.(aborter.signal.reason);
		next = undefined;
		ended = true;
		wake?.();
	});

	let finished = false;
	const stream = new ReadableStream<Uint8Array>(
		{
			pull(controller) {
				return new Promise<void>((resolve) => {
					const answer = () => {
						if (next === undefined && !ended) return;
						clearTimeout(timer);
						wake = undefined;
						if (next === undefined) controller.close();
						else {
							controller.enqueue(next.frame);
							next.taken?.();
							next = undefined;
						}
						resolve();
					};
					wake = answer;
					timer = setTimeout(() => {
						wake = undefined;
						controller.enqueue(encoder.encode(eventStreamComment()));
						resolve();
					}, HEARTBEAT_MS);
					answer();
				});
			},
			cancel(reason) {
				// The stream takes nothing more: no read is answered.
				clearTimeout(timer);
				wake = undefined;
				if (!finished) aborter.abort(reason);
			},
		},
		// Nothing is taken before it is read.
		{ highWaterMark: 0 },
	);

	const settle = () => {
		finished = true;
		signal?.removeEventListener("abort", leave);
	};
	const left = () => ({ error: callAborted("output", aborter.signal) });
	const done = run({ onPart, signal: aborter.signal }).then(
		(data) => {
			settle();
			if (aborter.signal.aborted) return left();
			last("result", data);
			return undefined;
		},
		(error: unknown) => {
			settle();
			if (!started) throw error;
			if (aborter.signal.aborted) return left();
			last("problem", problem(error));
			return { error };
		},
	);
	// `done` rejects only before the stream opens, and then it wins this race.
	await Promise.race([opening, done]);
	return { stream, done };
}
