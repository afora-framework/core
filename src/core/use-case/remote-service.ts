import { clientOf } from "../client/client";
import {
	ContractCallFailed,
	InvalidClientDeclaration,
} from "../client/exceptions";
import type {
	ClientOf,
	Transport,
	TransportRequest,
} from "../client/types/client.interface";
import type { AnyContract } from "../contract/types/contract.interface";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { Exception, RemoteTrace } from "../exception/exception";
import type { ExceptionFrame } from "../exception/types/exception.interface";
import { clock, elapsed, writeLog } from "../logger/logger";
import { HEADER_NAME } from "./route";
import {
	REQUEST_ID,
	requestIdOf,
	type ServiceDeclaration,
	type ServiceFactory,
	type ServiceScope,
	serviceOf,
} from "./service";

/** What {@link remoteServiceOf} takes besides the name and the contracts. */
export interface RemoteServiceOptions {
	/**
	 * Where the calls go: a transport of `@afora/core/client`
	 * (`fetchTransport`, `handlerTransport`), or a function that makes one
	 * for each call of a use case from the scope of the service, to read the
	 * address of the callee from an environment (`scope.environment(Env)`).
	 */
	readonly transport:
		| Transport
		| ((scope: ServiceScope) => Transport | Promise<Transport>);
	/**
	 * The header the request id of the call is sent in: `true` is
	 * `x-request-id` (as the `requestId` of the HTTP sinks), a string names
	 * another header, and `false` sends none.
	 *
	 * @default true
	 */
	readonly requestId?: boolean | string;
}

/**
 * A service made by {@link remoteServiceOf}: a declaration whose value is
 * the typed client of `Contracts`, which a use case lists in its
 * `dependencies`, plus the `factory` an application binds it with
 * (`services: { payments: Payments.factory }`).
 */
export interface RemoteService<
	Contracts extends Readonly<
		Record<string, AnyContract & { readonly route: { readonly path: string } }>
	>,
> extends ServiceDeclaration<ClientOf<Contracts>> {
	/** The contracts of the callee it calls, by the name the client gives each. */
	readonly contracts: Contracts;
	/**
	 * Makes the client for a call of a use case: its calls send the request
	 * id of the call and raise what fails as exceptions of layer `Service`.
	 */
	readonly factory: ServiceFactory<ClientOf<Contracts>>;
}

/** The header `requestId: true` sends. */
const REQUEST_ID_HEADER = "x-request-id";
/** One frame of `Exception.toString()`: `Name [layer @ source]: message`. */
const FRAME = /^(\S+) \[([a-z-]+) @ ([\s\S]*?)\]: ([\s\S]*)$/;
/** What starts each frame of `Exception.toString()` after the first. */
const FRAME_SEPARATOR = "\n  <- ";
const LAYERS: ReadonlySet<string> = new Set(Object.values(ExceptionLayers));
/** The most frames of a callee's trace kept on an exception. */
const MAX_REMOTE_FRAMES = 32;
/** The most characters of the message of one remote frame. */
const MAX_REMOTE_MESSAGE = 1_000;
/** The most characters of a callee's trace read, and kept in all. */
const MAX_REMOTE_TRACE = 16_384;
/** Control characters and line breaks, which a remote frame never keeps. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it replaces.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * A service that calls another afora application through the contracts of
 * its use cases (`contractOf`): its value is the client `clientOf` makes for
 * `contracts`, typed by `ContractInput` and `ContractResponse`, so a use
 * case that lists it in `dependencies` calls
 * `this.dependencies.payments.Charge({ ... })`. An application binds it
 * with its `factory`, and `execute({ payments: fake })` replaces it as any
 * service.
 *
 * - Each call sends the request id of the use case call in a header
 *   (`x-request-id` unless `requestId` says otherwise): the `requestId` of
 *   the scope (`ServiceScope.requestId`: that of the context of the call
 *   when it has one, else one made for the call), so every remote call of
 *   one use case call, through any remote service and its child use cases,
 *   sends the same one. The logger of the call writes a `remote-service`
 *   line (debug) with the service, the call, the request id, the outcome and
 *   the time.
 * - A problem whose `type` names an error the contract declares is raised
 *   as that class (`instanceof` holds) in layer `Service`, its source the
 *   remote call (`payments.Charge`), with the message and the `issues` of
 *   the problem. Any other failure, a transport that fails included, is a
 *   `ContractCallFailed` of layer `Service` with the `status` and the
 *   `problem`, its cause the error of the transport. An input or a response
 *   the contract refuses is a `ContractCallFailed` too (its cause the
 *   `InvalidBlueprintValue`): a fault between two servers, a 500 whose
 *   detail a sink masks, never the issues of the caller's own caller.
 * - When the callee answers with the `trace` of a debug output, its frames
 *   follow the frame of the remote call in `trace` and `toString()`, so the
 *   trace does not end at the HTTP edge. They are kept as a `RemoteTrace`
 *   cause, not as exceptions: the `origin` of the exception, and the status
 *   and the problem a sink gives for it, are the same with or without
 *   `debug` on the callee.
 *
 * @throws {@link InvalidUseCaseDeclaration} when `name` is not an identifier.
 * @throws {@link InvalidClientDeclaration} as `clientOf` does for `contracts`, and when `transport` is neither a transport nor a function or `requestId` is not a boolean or a header name; a `transport` function that gives something other than a transport fails the call with it.
 *
 * @example
 * ```ts
 * import {
 * 	applicationOf,
 * 	blueprintOf,
 * 	contractOf,
 * 	fetchTransport,
 * 	remoteServiceOf,
 * 	useCaseOf,
 * } from "@afora/core";
 *
 * const Charge = contractOf({
 * 	name: "Charge",
 * 	route: { method: "post", path: "/charges", status: 201 },
 * 	blueprint: blueprintOf((ctx) => ({ amount: ctx.integer })),
 * 	response: blueprintOf((ctx) => ({ id: ctx.string })),
 * });
 * const Payments = remoteServiceOf(
 * 	"payments",
 * 	{ Charge },
 * 	{ transport: fetchTransport({ baseUrl: "https://payments.example.com" }) },
 * );
 *
 * class Checkout extends useCaseOf({
 * 	name: "Checkout",
 * 	blueprint: blueprintOf((ctx) => ({ amount: ctx.integer })),
 * 	response: blueprintOf((ctx) => ({ charge: ctx.string })),
 * 	dependencies: { payments: Payments },
 * }) {
 * 	override async execute() {
 * 		const { id } = await this.dependencies.payments.Charge(this.input);
 * 		return { charge: id };
 * 	}
 * }
 *
 * const Shop = applicationOf({
 * 	name: "shop",
 * 	useCases: { Checkout },
 * 	services: { payments: Payments.factory },
 * });
 * ```
 */
export function remoteServiceOf<
	const Contracts extends Readonly<
		Record<string, AnyContract & { readonly route: { readonly path: string } }>
	>,
>(
	name: string,
	contracts: Contracts,
	options: RemoteServiceOptions,
): RemoteService<Contracts> {
	const declaration = serviceOf<ClientOf<Contracts>>(name);
	const { transport, requestId = true } =
		options ?? ({} as RemoteServiceOptions);
	const invalid = (reason: string): never => {
		throw new InvalidClientDeclaration({
			source: "remoteServiceOf",
			details: { reason },
		});
	};
	if (
		typeof transport !== "function" &&
		(typeof transport !== "object" ||
			transport === null ||
			typeof transport.send !== "function")
	) {
		invalid(
			"Expected options.transport to be a transport, such as fetchTransport({ baseUrl }), or a function of the scope that gives one.",
		);
	}
	if (
		typeof requestId !== "boolean" &&
		(typeof requestId !== "string" || !HEADER_NAME.test(requestId))
	) {
		invalid("Expected options.requestId to be a boolean or a header name.");
	}
	const header =
		requestId === true
			? REQUEST_ID_HEADER
			: requestId === false
				? undefined
				: requestId.toLowerCase();
	// Checks the contracts now, as `clientOf` would at each call.
	clientOf(contracts, { transport: { send: async () => new Response() } });
	const keys = Object.keys(contracts);

	const factory: ServiceFactory<ClientOf<Contracts>> = async (scope) => {
		const given =
			typeof transport === "function" ? await transport(scope) : transport;
		if (
			typeof given !== "object" ||
			given === null ||
			typeof (given as Partial<Transport>).send !== "function"
		) {
			throw new InvalidClientDeclaration({
				source: `${name}.transport`,
				details: {
					reason: `Expected the transport function of remoteServiceOf("${name}") to give a transport, such as fetchTransport({ baseUrl }); it gave ${given === null ? "null" : typeof given}.`,
				},
			});
		}
		// One request id for every remote call of the use case call.
		const id =
			typeof scope.requestId === "string" && REQUEST_ID.test(scope.requestId)
				? scope.requestId
				: requestIdOf(scope.context);
		const client: Record<
			string,
			(input?: unknown, options?: object) => Promise<unknown>
		> = {};
		for (const key of keys) {
			const contract = contracts[key] as Contracts[string];
			const source = `${name}.${key}`;
			client[key] = async (input, callOptions) => {
				const answer: Answer = {};
				const sent: Transport = {
					async send(request: TransportRequest) {
						const response = await given.send(
							header === undefined
								? request
								: {
										...request,
										headers: { ...request.headers, [header]: id },
									},
						);
						if (response instanceof Response) {
							answer.status = response.status;
							if (
								(response.headers.get("content-type") ?? "").includes(
									"application/problem+json",
								)
							) {
								answer.problem = true;
								answer.trace = await problemTraceOf(
									response.clone() as Response,
								);
							}
						}
						return response;
					},
				};
				const call = clientOf({ [key]: contract }, { transport: sent })[
					key
				] as (input?: unknown, options?: object) => Promise<unknown>;
				const started = clock();
				try {
					const value = await call(input, callOptions);
					writeLog(scope.logger, "debug", "remote-service", {
						service: name,
						call: key,
						requestId: id,
						outcome: "ok",
						ms: elapsed(started),
					});
					return value;
				} catch (error) {
					const raised = remoteErrorOf(error, contract, source, answer);
					writeLog(scope.logger, "debug", "remote-service", {
						service: name,
						call: key,
						requestId: id,
						outcome: raised.name,
						ms: elapsed(started),
					});
					throw raised;
				}
			};
		}
		return Object.freeze(client) as ClientOf<Contracts>;
	};

	return Object.freeze({
		...declaration,
		contracts,
		factory,
	}) as RemoteService<Contracts>;
}

/** The `trace` text of a problem response, when it has one. */
async function problemTraceOf(response: Response): Promise<string | undefined> {
	try {
		const body = (await response.json()) as Record<string, unknown> | null;
		return typeof body?.trace === "string" ? body.trace : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The frames of the `trace` text of a debug problem
 * (`Exception.toString()`, one frame per line), the first the outermost, as
 * a `RemoteTrace`. The callee wrote it, so it is bounded and cleaned: at
 * most `MAX_REMOTE_FRAMES` frames, `MAX_REMOTE_MESSAGE` characters per
 * message and `MAX_REMOTE_TRACE` in all (a last frame says what was left
 * out), with control characters and line breaks replaced by spaces, so a
 * frame never reads as a line of its own. A part that is not a frame is one
 * frame of layer `Service` named `RemoteTrace`.
 */
function remoteTraceOf(text: string, source: string): RemoteTrace {
	const parts = text.slice(0, MAX_REMOTE_TRACE).split(FRAME_SEPARATOR);
	const frames: Omit<ExceptionFrame, "remote">[] = [];
	let used = 0;
	let left = 0;
	for (const [index, part] of parts.entries()) {
		if (frames.length === MAX_REMOTE_FRAMES || used >= MAX_REMOTE_TRACE) {
			left = parts.length - index;
			break;
		}
		const match = FRAME.exec(part);
		const known = match !== null && LAYERS.has(match[2] ?? "");
		const frame = {
			layer: known ? (match[2] as ExceptionLayers) : ExceptionLayers.Service,
			name: known ? cleaned(match[1] as string, 200) : "RemoteTrace",
			source: known ? cleaned(match[3] as string, 200) : source,
			message: cleaned(known ? (match[4] as string) : part, MAX_REMOTE_MESSAGE),
			details: undefined,
		};
		used += frame.name.length + frame.source.length + frame.message.length;
		frames.push(frame);
	}
	const cut = text.length > MAX_REMOTE_TRACE;
	if (left > 0 || cut) {
		frames.push({
			layer: ExceptionLayers.Service,
			name: "RemoteTrace",
			source,
			message: `The trace the callee sent was cut: ${left > 0 ? `${left}${cut ? " or more" : ""} more frames` : "its end"} left out.`,
			details: undefined,
		});
	}
	return new RemoteTrace(frames);
}

/** `text` with control characters and line breaks as spaces, cut to `max` characters. */
function cleaned(text: string, max: number): string {
	const clean = text.replace(CONTROL, " ");
	return clean.length > max ? `${clean.slice(0, max)}… (cut)` : clean;
}

/** What the callee answered a call with, as the wrapper of its transport saw it. */
interface Answer {
	/** The status, once the transport gave a response. */
	status?: number;
	/** The `trace` of the problem the callee answered with, if any. */
	trace?: string;
	/** Whether the response was a problem. */
	problem?: boolean;
}

/**
 * What a call of `source` raises for `error`, as one frame of layer
 * `Service` named after the remote call:
 *
 * - a declared error of `contract` (from a problem of the callee) is that
 *   class, with its message and details;
 * - a `ContractCallFailed` stays one, its cause the error of the transport;
 * - an input or a response the contract refuses (`InvalidBlueprintValue`)
 *   is a `ContractCallFailed` with it as its cause: the caller sent or got
 *   what the contract does not allow, a fault between two servers, never
 *   the issues of its own caller;
 * - anything else that is not an exception is wrapped in layer `Service`.
 *
 * The trace text of a debug callee becomes a `RemoteTrace` cause of the
 * frame, so `trace` and `toString()` show it while the chain, and the
 * status a sink gives, stay as without it.
 */
function remoteErrorOf(
	error: unknown,
	contract: AnyContract,
	source: string,
	answer: Answer,
): Exception {
	if (!(error instanceof Exception)) {
		return Exception.from(error, { layer: ExceptionLayers.Service, source });
	}
	const exception: Exception = error;
	const failed: boolean = (exception as unknown) instanceof ContractCallFailed;
	const remote =
		answer.trace === undefined
			? undefined
			: remoteTraceOf(answer.trace, source);
	// A declared error comes from a problem the callee answered with; an
	// input or a response the contract refuses never does.
	const declared =
		!failed &&
		answer.problem === true &&
		contract.errors.some((Declared) => exception instanceof Declared);
	if (failed || declared) {
		return Reflect.construct(
			Exception,
			[
				{
					layer: ExceptionLayers.Service,
					name: exception.name,
					source,
					message: exception.message,
					details: exception.details,
					cause: remote ?? exception.cause,
				},
			],
			exception.constructor,
		);
	}
	const answered = answer.status;
	return Reflect.construct(
		Exception,
		[
			{
				layer: ExceptionLayers.Service,
				name: ContractCallFailed.name,
				source,
				message:
					answered === undefined
						? `The input of ${source} does not fit its contract.`
						: `The response of ${source} does not fit its contract.`,
				details: answered === undefined ? {} : { status: answered },
				cause: exception,
			},
		],
		ContractCallFailed,
	);
}
