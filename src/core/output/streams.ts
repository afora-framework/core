import { currentTime } from "../clock";
import type { Principal } from "../use-case/types/access.interface";
import { accessGuardOf } from "./access";
import { EVENT_STREAM_MEDIA_TYPE } from "./event-stream";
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

const HEADERS = Object.freeze({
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
				const headers = headersOf(HEADERS, given);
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
