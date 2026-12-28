import { blueprintFromProperties } from "../blueprint/blueprint";
import { hasLocalized } from "../blueprint/has-localized";
import { isBlueprint } from "../blueprint/is-blueprint";
import { invalidValueOf } from "../blueprint/parse";
import type {
	AnyBlueprint,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isContract } from "../contract/contract";
import type { AnyContract } from "../contract/types/contract.interface";
import { Exception } from "../exception/exception";
import type { Issue } from "../parse/types/parse.interface";
import type { AnyUseCaseResponse } from "../use-case/response";
import { parametersOfPath } from "../use-case/route";
import type { RouteDeclaration } from "../use-case/types/route.interface";
import type { AnyExceptionClass } from "../use-case/use-case";
import { readEvents } from "./event-stream";
import { ContractCallFailed, InvalidClientDeclaration } from "./exceptions";
import { answersOf } from "./live";
import { oneLanguageOf } from "./one-language";
import { partsAnswer } from "./parts-answer";
import type {
	ContractProblem,
	LocalizedClientOf,
	Transport,
	TransportRequest,
} from "./types/client.interface";
import type { LiveLink } from "./types/live.interface";

const ACCEPT = "application/json, application/problem+json";
/** Of a call with parts: JSON no higher than the stream, which is asked for. */
const PARTS_ACCEPT = `text/event-stream, ${ACCEPT}`;

/** The options of one call: the `signal` that aborts it, and its key. */
type CallOptions =
	| { readonly signal?: AbortSignal; readonly idempotencyKey?: string }
	| undefined;
const PROBLEM_TYPE = "urn:afora:exception:";
/**
 * Path values the URL parser would not keep as one segment: `""` joins the
 * segments around it, `"."` and `".."` (sent as they are by
 * `encodeURIComponent`) climb the path.
 */
const DOT_SEGMENTS: ReadonlySet<string> = new Set(["", ".", ".."]);

/**
 * A typed client of `contracts`: one function per key, which checks the
 * input with the blueprint of the contract, sends it through `transport` as
 * the `route` says, and resolves with the response checked by the response
 * blueprint (or list). Nothing unchecked is returned.
 *
 * - The `{name}` segments of `route.path` are filled from the input, the keys
 *   the route reads from the query, headers and cookies go there, and the
 *   other keys go to the query of a `get` (or a `delete` without
 *   `body: true`) and to the JSON body of the other methods.
 * - A call of an `idempotent` contract carries the header
 *   `Idempotency-Key`: the `idempotencyKey` of its options, else a new one,
 *   so a transport may send the same request again.
 * - An answer with the status of the route, or one of its `statuses`, is the
 *   response; a `204` route resolves with `undefined`.
 * - A problem whose `type` names an exception of the contract `errors` is
 *   raised as that class, with the `detail` of the problem as its message
 *   and its `issues` in `details.issues`; any other answer, and a transport
 *   that fails, is a `ContractCallFailed` with the `status` and the `problem`.
 * - The function of a contract with `parts` also has `parts(input, { signal })`:
 *   an async iterable of the parts, each checked by the `parts` blueprint,
 *   and `result`, the response. An error the server tells midway is raised as
 *   above; a stream that ends before the result is a `ContractCallFailed`.
 *   Leaving the loop aborts the call, and nothing reconnects. A server that
 *   does not stream gives the result and no part. Experimental.
 *
 * It imports no module only a server runs: a client bundle that calls the
 * API takes the contracts and this function.
 *
 * @throws {@link InvalidClientDeclaration} when a value of `contracts` is not a contract with a `route` and its `path`, or `options` has no transport.
 *
 * @example
 * ```ts
 * import {
 * 	blueprintOf,
 * 	clientOf,
 * 	contractOf,
 * 	fetchTransport,
 * } from "@afora/core/client";
 *
 * const AddTodo = contractOf({
 * 	name: "AddTodo",
 * 	route: { method: "post", path: "/todos", status: 201 },
 * 	blueprint: blueprintOf((ctx) => ({ title: ctx.text })),
 * 	response: blueprintOf((ctx) => ({ id: ctx.string, title: ctx.text })),
 * });
 *
 * const api = clientOf(
 * 	{ AddTodo },
 * 	{ transport: fetchTransport({ baseUrl: "https://api.example.com" }) },
 * );
 * const todo = await api.AddTodo({ title: "Buy milk" }); // { id, title }, checked
 * ```
 */
export function clientOf<
	const Contracts extends Readonly<
		Record<string, AnyContract & { readonly route: { readonly path: string } }>
	>,
>(
	contracts: Contracts,
	options: {
		readonly transport: Transport;
		/**
		 * How the client hears that an answer changed, for contracts with
		 * `live`: `eventStreamLink` or `webSocketLink` of `@afora/ws/client`.
		 *
		 * @experimental
		 */
		readonly live?: LiveLink;
	},
): LocalizedClientOf<Contracts> {
	const invalid = (reason: string): never => {
		throw new InvalidClientDeclaration({
			source: "clientOf",
			details: { reason },
		});
	};
	if (typeof contracts !== "object" || contracts === null) {
		invalid("Expected an object of contracts made by contractOf.");
	}
	const transport = (options as { readonly transport?: Transport } | undefined)
		?.transport;
	if (
		typeof transport !== "object" ||
		transport === null ||
		typeof transport.send !== "function"
	) {
		invalid(
			"Expected options.transport to be a transport, such as fetchTransport({ baseUrl }).",
		);
	}
	const link = options.live;
	if (link !== undefined && typeof link?.follow !== "function") {
		invalid(
			"Expected options.live to be a link, such as eventStreamLink({ path }) of @afora/ws/client.",
		);
	}
	const client: Record<
		string,
		(input?: unknown, options?: CallOptions) => Promise<unknown>
	> = {};
	for (const [key, contract] of Object.entries(contracts)) {
		if (!isContract(contract)) {
			invalid(`Expected "${key}" to be a contract made by contractOf.`);
		}
		const route = (contract as AnyContract).route;
		if (route?.path === undefined) {
			invalid(
				`The contract ${contract.name} has no route path: a client calls a use case at the path its route declares.`,
			);
		}
		const { call, parts } = callOf(contract, transport as Transport);
		client[key] = Object.assign(
			call,
			(contract as AnyContract).live === undefined
				? {}
				: { live: liveCallOf(contract, call, transport as Transport, link) },
			(contract as PartsContract).parts === undefined ? {} : { parts },
		);
	}
	return Object.freeze(client) as LocalizedClientOf<Contracts>;
}

/** The answers of `contract`, read with `call` each time `link` says so. */
function liveCallOf(
	contract: AnyContract,
	call: ReturnType<typeof callOf>["call"],
	transport: Transport,
	link: LiveLink | undefined,
) {
	return (input: unknown = {}, options: CallOptions = {}) => {
		if (link === undefined) {
			throw new InvalidClientDeclaration({
				source: contract.name,
				details: {
					reason: `${contract.name} is followed over a link: give clientOf the option live, such as eventStreamLink({ path }) of @afora/ws/client.`,
				},
			});
		}
		(contract.blueprint as AnyBlueprint).parse(input);
		return answersOf({
			link,
			transport,
			contract: contract.name,
			input,
			signal: options?.signal,
			read: (signal) => call(input, { signal }),
			refusedBy: (problem) =>
				errorOf(contract, problem as ContractProblem, undefined),
			failedBy: (cause) =>
				new ContractCallFailed({ source: contract.name, details: {}, cause }),
			mayPass: (error) => {
				if (!(error instanceof ContractCallFailed)) return false;
				const { status } = error.details as { readonly status?: number };
				return status === undefined || status >= 500 || status === 429;
			},
		});
	};
}

/** What a call raises for the `problem` a server answered with. */
function errorOf(
	contract: AnyContract,
	problem: ContractProblem | undefined,
	status: number | undefined = problem?.status,
): Exception {
	const declared = declaredErrorOf(contract, problem);
	if (declared !== undefined && problem !== undefined) {
		return raisedOf(declared, contract.name, problem);
	}
	return new ContractCallFailed({
		source: contract.name,
		details: {
			...(status === undefined ? {} : { status }),
			...(problem === undefined ? {} : { problem }),
		},
	});
}

/** A contract, with the `parts` only some declare. */
type PartsContract = AnyContract & { readonly parts?: AnyBlueprint };

/** The functions that call `contract` through `transport`: for its response, and for its parts too. */
function callOf(contract: AnyContract, transport: Transport) {
	const route = contract.route as RouteDeclaration & { readonly path: string };
	const blueprint = contract.blueprint as AnyBlueprint;
	const method = route.method.toUpperCase() as TransportRequest["method"];
	const sendsBody =
		route.method === "post" ||
		route.method === "put" ||
		route.method === "patch" ||
		(route.method === "delete" && route.body === true);
	const parameters = parametersOfPath(route.path);
	const query = route.query ?? [];
	const headers = Object.entries(route.headers ?? {});
	const cookies = Object.entries(route.cookie ?? {});
	const placed = new Set<string>([
		...parameters,
		...query,
		...headers.map(([key]) => key),
		...cookies.map(([key]) => key),
	]);
	const status = route.status ?? 200;
	const statuses = route.statuses ?? [];
	const cookieKeys = Object.keys(route.setCookie ?? {});
	const expected = responseOf(contract.response, cookieKeys);
	// What `lang` asks for, unless the input has a key of that name.
	const inOne =
		hasLocalized(expected) && !Object.hasOwn(blueprint.properties, "lang")
			? (oneLanguageOf(expected) as AnyUseCaseResponse)
			: undefined;

	/** Sends the request of a call, which `accept`s what is named. */
	const send = async (
		input: unknown,
		options: CallOptions & { readonly lang?: string },
		accept: string,
	): Promise<Response> => {
		const signal = options?.signal;
		const given = options?.idempotencyKey;
		if (given !== undefined && !contract.idempotent) {
			throw new InvalidClientDeclaration({
				source: contract.name,
				details: {
					reason: `${contract.name} is not idempotent: the server would run a repeated call again, whatever its idempotencyKey.`,
				},
			});
		}
		const lang = options?.lang;
		if (lang !== undefined && inOne === undefined) {
			throw new InvalidClientDeclaration({
				source: contract.name,
				details: {
					reason: `${contract.name} takes no lang: its response has no localized field to read in one language, or its input has a key "lang" of its own.`,
				},
			});
		}
		blueprint.parse(input);
		const values = input as Readonly<Record<string, unknown>>;

		let path = route.path;
		for (const name of parameters) {
			const text = textOf(values[name]);
			if (text === undefined) throw missingKey(contract.name, name);
			if (DOT_SEGMENTS.has(text)) throw dotSegment(contract.name, name);
			path = path.replace(`{${name}}`, encodeURIComponent(text));
		}
		const search: string[] = [];
		const sent: Record<string, string> = sendsBody
			? { accept, "content-type": "application/json" }
			: { accept };
		if (contract.idempotent) sent["idempotency-key"] = given ?? newKey();
		const body: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(values)) {
			if (placed.has(key)) continue;
			if (sendsBody) body[key] = value;
			else addQuery(search, key, value);
		}
		for (const key of query) addQuery(search, key, values[key]);
		addQuery(search, "lang", lang);
		for (const [key, name] of headers) {
			const text = textOf(values[key]);
			if (text !== undefined) sent[name] = text;
		}
		const crumbs: string[] = [];
		for (const [key, name] of cookies) {
			const text = textOf(values[key]);
			if (text !== undefined)
				crumbs.push(`${name}=${encodeURIComponent(text)}`);
		}
		if (crumbs.length > 0) sent.cookie = crumbs.join("; ");

		const request: TransportRequest = {
			contract: contract.name,
			method,
			path: search.length > 0 ? `${path}?${search.join("&")}` : path,
			headers: sent,
			...(sendsBody ? { body: JSON.stringify(body) } : {}),
			...(signal === undefined ? {} : { signal }),
		};
		let response: Response;
		try {
			signal?.throwIfAborted();
			response = await transport.send(request);
			if (!(response instanceof Response)) {
				throw new TypeError(
					"The transport answered with something other than a Response.",
				);
			}
		} catch (cause) {
			throw new ContractCallFailed({
				source: contract.name,
				details: {},
				cause,
			});
		}
		return response;
	};

	/** The checked response of a JSON answer, or what it raises. */
	const answerOf = async (
		response: Response,
		read: typeof expected = expected,
	): Promise<unknown> => {
		const answered = response.status;
		const type = response.headers.get("content-type") ?? "";
		if (
			!type.includes("application/problem+json") &&
			(answered === status || statuses.includes(answered))
		) {
			if (answered === 204) return undefined;
			let value: unknown;
			try {
				value = JSON.parse(await response.text());
			} catch (cause) {
				throw new ContractCallFailed({
					source: contract.name,
					details: { status: answered },
					cause,
				});
			}
			if (cookieKeys.length > 0 && isPlainObject(value)) {
				for (const key of cookieKeys) delete value[key];
			}
			return read.parse(value);
		}
		const problem = await problemOf(response);
		throw errorOf(contract, problem, answered);
	};

	/** The data of an event, read as JSON. */
	const jsonOf = (data: string, status: number): unknown => {
		try {
			return JSON.parse(data);
		} catch (cause) {
			throw new ContractCallFailed({
				source: contract.name,
				details: { status },
				cause,
			});
		}
	};

	/** Yields the parts of the stream of `response`, and returns its result. */
	async function* partsOf(response: Response, signal: AbortSignal) {
		const { status: answered, body } = response;
		const cut = (cause: unknown) =>
			new ContractCallFailed({
				source: contract.name,
				details: { status: answered },
				cause,
			});
		if (typeof body?.getReader !== "function") {
			throw new InvalidClientDeclaration({
				source: contract.name,
				details: {
					reason: `The transport gave no stream to read the parts of ${contract.name} from: use one whose Response has a readable body, such as fetchTransport with a fetch that streams.`,
				},
			});
		}
		const reader = body.getReader();
		const leave = () => void reader.cancel().catch(() => {});
		signal.addEventListener("abort", leave);
		const events = readEvents(reader);
		try {
			for (;;) {
				let step: Awaited<ReturnType<typeof events.next>>;
				try {
					signal.throwIfAborted();
					step = await events.next();
					signal.throwIfAborted();
				} catch (cause) {
					throw cut(cause);
				}
				if (step.done) {
					throw cut(new TypeError("The stream ended before the result."));
				}
				const { event, data } = step.value;
				if (event === "part") {
					yield ((contract as PartsContract).parts as AnyBlueprint).parse(
						jsonOf(data, answered),
					);
				} else if (event === "result") {
					// A stream tells no status: a 204 the route declares besides
					// its own is told by the event that has no response.
					return status === 204 || (data === "null" && statuses.includes(204))
						? undefined
						: expected.parse(jsonOf(data, answered));
				} else if (event === "problem") {
					const problem = problemFrom(jsonOf(data, answered));
					throw errorOf(contract, problem, problem?.status);
				}
			}
		} finally {
			signal.removeEventListener("abort", leave);
			leave();
		}
	}

	const call = async (
		input: unknown = {},
		options: CallOptions & { readonly lang?: string } = {},
	) =>
		answerOf(
			await send(input, options, ACCEPT),
			options?.lang === undefined ? expected : inOne,
		);

	const parts = (input: unknown = {}, options: CallOptions = {}) =>
		partsAnswer(
			async function* (signal) {
				const response = await send(input, { signal }, PARTS_ACCEPT);
				const type = response.headers.get("content-type") ?? "";
				if (!response.ok || !type.includes("text/event-stream")) {
					return await answerOf(response);
				}
				return yield* partsOf(response, signal);
			},
			options?.signal,
			(cause) =>
				new ContractCallFailed({ source: contract.name, details: {}, cause }),
		);

	return { call, parts };
}

/** 128 random bits as text. `crypto.randomUUID` is not there on a page served over plain HTTP. */
function newKey(): string {
	return [...crypto.getRandomValues(new Uint8Array(16))]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/**
 * The response `clientOf` parses with: the response of the contract, without
 * the keys the route sends as cookies (`setCookie`), since the server takes
 * them out of the body.
 */
function responseOf(
	response: AnyUseCaseResponse,
	cookieKeys: readonly string[],
): AnyUseCaseResponse {
	if (cookieKeys.length === 0 || !isBlueprint(response)) return response;
	const kept = Object.fromEntries(
		Object.entries(response.properties).filter(
			([key]) => !cookieKeys.includes(key),
		),
	);
	return blueprintFromProperties(
		response.plugins,
		kept as IBlueprintCollection,
	);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `value` as the text of a path segment, a query value, a header or a cookie; `undefined` for none. */
function textOf(value: unknown): string | undefined {
	if (value === undefined || value === null) return undefined;
	if (value instanceof Date) return value.toISOString();
	if (typeof value === "object") return JSON.stringify(value);
	return String(value);
}

function addQuery(search: string[], key: string, value: unknown): void {
	const text = textOf(value);
	if (text !== undefined) {
		search.push(`${encodeURIComponent(key)}=${encodeURIComponent(text)}`);
	}
}

/** `InvalidBlueprintValue` for a key the path needs and the input leaves out. */
function missingKey(contract: string, key: string): Exception {
	const issue: Issue = {
		code: "required",
		path: [key],
		message: `The path of ${contract} needs "${key}".`,
		source: contract,
	};
	return invalidValueOf([issue], "blueprint");
}

/** `InvalidBlueprintValue` for a path value that would not stay one segment. */
function dotSegment(contract: string, key: string): Exception {
	const issue: Issue = {
		code: "invalid_value",
		path: [key],
		message: `The path of ${contract} cannot take "${key}" empty, "." or "..".`,
		source: contract,
	};
	return invalidValueOf([issue], "blueprint");
}

/**
 * The problem document of `response`, when its body is one: `type` and
 * `title` are strings, and each other field is kept only when it has its type.
 */
async function problemOf(
	response: Response,
): Promise<ContractProblem | undefined> {
	try {
		return problemFrom(JSON.parse(await response.text()));
	} catch {
		return undefined;
	}
}

/** `body` as a problem document, when it is one. */
function problemFrom(body: unknown): ContractProblem | undefined {
	if (typeof body !== "object" || body === null) return undefined;
	const {
		type,
		title,
		status,
		detail,
		layer,
		issues,
		current,
		code,
		retryAfter,
		trace,
	} = body as Record<string, unknown>;
	if (typeof type !== "string" || typeof title !== "string") return undefined;
	return {
		type,
		title,
		...(typeof status === "number" ? { status } : {}),
		...(typeof detail === "string" ? { detail } : {}),
		...(typeof layer === "string" ? { layer } : {}),
		...(Array.isArray(issues) ? { issues } : {}),
		...(current === undefined ? {} : { current }),
		...(typeof code === "string" ? { code } : {}),
		...(typeof retryAfter === "number" ? { retryAfter } : {}),
		...(typeof trace === "string" ? { trace } : {}),
	};
}

/** The class of `contract.errors` that `problem` names, if any. */
function declaredErrorOf(
	contract: AnyContract,
	problem: ContractProblem | undefined,
): AnyExceptionClass | undefined {
	if (problem === undefined || !problem.type.startsWith(PROBLEM_TYPE)) {
		return undefined;
	}
	const name = problem.type.slice(PROBLEM_TYPE.length);
	return contract.errors.find((error) => error.name === name);
}

/**
 * An instance of `Declared` for `problem`: its message is the `detail` the
 * server sent and its `details` are always an object, which holds the
 * `issues` of the problem when they are a list, and the `code` and
 * `retryAfter` of a limit that was reached; nothing else is sent.
 * Only the constructor of `Exception` runs, as `propagate` does, since the
 * details the message of the class reads are not sent.
 */
function raisedOf(
	Declared: AnyExceptionClass,
	source: string,
	problem: ContractProblem,
): Exception {
	return Reflect.construct(
		Exception,
		[
			{
				layer: Declared.layer,
				name: Declared.name,
				source,
				message:
					typeof problem.detail === "string" ? problem.detail : problem.title,
				details: {
					...(Array.isArray(problem.issues) ? { issues: problem.issues } : {}),
					...(problem.code === undefined ? {} : { code: problem.code }),
					...(problem.retryAfter === undefined
						? {}
						: { retryAfter: problem.retryAfter }),
				},
			},
		],
		Declared,
	);
}
