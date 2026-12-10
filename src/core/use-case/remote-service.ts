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
import { Exception } from "../exception/exception";
import { clock, elapsed, writeLog } from "../logger/logger";
import { HEADER_NAME } from "./route";
import {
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
/** A request id worth sending: visible ASCII, at most 200 characters (as the HTTP sinks read it). */
const REQUEST_ID = /^[\x21-\x7e]{1,200}$/;
/** One frame of `Exception.toString()`: `Name [layer @ source]: message`. */
const FRAME = /^(\S+) \[([a-z-]+) @ ([\s\S]*?)\]: ([\s\S]*)$/;
/** What starts each frame of `Exception.toString()` after the first. */
const FRAME_SEPARATOR = "\n  <- ";
const LAYERS: ReadonlySet<string> = new Set(Object.values(ExceptionLayers));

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
 *   its context when it has one, else one made for the call and shared by
 *   its remote calls. The logger of the call writes a `remote-service` line
 *   (debug) with the service, the call, the request id, the outcome and the
 *   time.
 * - A problem whose `type` names an error the contract declares is raised
 *   as that class (`instanceof` holds) in layer `Service`, its source the
 *   remote call (`payments.Charge`). Any other failure, a transport that
 *   fails included, is a `ContractCallFailed` of layer `Service` with the
 *   `status` and the `problem`, its cause the error of the transport; an
 *   input or a response the contract refuses is its `InvalidBlueprintValue`,
 *   passed through layer `Service`.
 * - When the callee answers with the `trace` of a debug output, its frames
 *   follow the frame of the remote call in the trace of the exception, so
 *   it does not end at the HTTP edge.
 *
 * @throws {@link InvalidUseCaseDeclaration} when `name` is not an identifier.
 * @throws {@link InvalidClientDeclaration} as `clientOf` does for `contracts`, and when `transport` is neither a transport nor a function or `requestId` is not a boolean or a header name.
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
		const id = requestIdOf(scope.context);
		const client: Record<
			string,
			(input?: unknown, options?: object) => Promise<unknown>
		> = {};
		for (const key of keys) {
			const contract = contracts[key] as Contracts[string];
			const source = `${name}.${key}`;
			client[key] = async (input, callOptions) => {
				// Whether the callee answered with a problem, and its trace.
				let problem: { readonly trace?: string } | undefined;
				const sent: Transport = {
					async send(request: TransportRequest) {
						const response = await (given as Transport).send(
							header === undefined
								? request
								: {
										...request,
										headers: { ...request.headers, [header]: id },
									},
						);
						if (
							response instanceof Response &&
							(response.headers.get("content-type") ?? "").includes(
								"application/problem+json",
							)
						) {
							problem = await problemTraceOf(response.clone() as Response);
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
					const raised = remoteErrorOf(error, contract, source, problem);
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

/** The `requestId` of the context of the call when it is one worth sending, else a new one. */
function requestIdOf(context: unknown): string {
	const given =
		typeof context === "object" && context !== null
			? (context as { readonly requestId?: unknown }).requestId
			: undefined;
	return typeof given === "string" && REQUEST_ID.test(given)
		? given
		: crypto.randomUUID();
}

/** The `trace` text of a problem response, when it has one. */
async function problemTraceOf(
	response: Response,
): Promise<{ readonly trace?: string }> {
	try {
		const body = (await response.json()) as Record<string, unknown> | null;
		return typeof body?.trace === "string" ? { trace: body.trace } : {};
	} catch {
		return {};
	}
}

/**
 * The exceptions of the `trace` text of a debug problem
 * (`Exception.toString()`, one frame per line), the first the outermost; a
 * text that is not made of such frames is one frame of layer `Service`.
 */
function traceChainOf(text: string, source: string): Exception {
	const frames = text.split(FRAME_SEPARATOR).map((part) => FRAME.exec(part));
	if (frames.some((frame) => frame === null || !LAYERS.has(frame[2] ?? ""))) {
		return new Exception({
			layer: ExceptionLayers.Service,
			name: "RemoteTrace",
			source,
			message: text,
			details: {},
		});
	}
	let cause: Exception | undefined;
	for (const frame of (frames as RegExpExecArray[]).reverse()) {
		const [, name, layer, at, message] = frame;
		cause = new Exception({
			layer: layer as ExceptionLayers,
			name: name as string,
			source: at as string,
			message: message as string,
			details: {},
			cause,
		});
	}
	return cause as Exception;
}

/**
 * What a call of `source` raises for `error`: a declared error of
 * `contract` or a `ContractCallFailed` as one frame of layer `Service`
 * (of the same class), followed by the trace the callee sent, if any;
 * anything else passed through layer `Service`.
 */
function remoteErrorOf(
	error: unknown,
	contract: AnyContract,
	source: string,
	problem: { readonly trace?: string } | undefined,
): Exception {
	if (!(error instanceof Exception)) {
		return Exception.from(error, { layer: ExceptionLayers.Service, source });
	}
	const exception: Exception = error;
	const failed: boolean = (exception as unknown) instanceof ContractCallFailed;
	// A declared error comes from a problem the callee answered with; an
	// input or a response the contract refuses never does.
	const declared =
		!failed &&
		problem !== undefined &&
		contract.errors.some((Declared) => exception instanceof Declared);
	if (!failed && !declared) {
		return exception.propagate({ layer: ExceptionLayers.Service, source });
	}
	const trace = problem?.trace;
	return Reflect.construct(
		Exception,
		[
			{
				layer: ExceptionLayers.Service,
				name: exception.name,
				source,
				message: exception.message,
				details: exception.details,
				cause:
					trace === undefined ? exception.cause : traceChainOf(trace, source),
			},
		],
		exception.constructor,
	);
}
