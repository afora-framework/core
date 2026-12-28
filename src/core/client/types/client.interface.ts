import type {
	BlueprintValue,
	IBlueprintCollection,
} from "../../blueprint/types/blueprint.interface";
import type {
	AnyContract,
	ContractInput,
	ContractResponse,
} from "../../contract/types/contract.interface";
import type { LiveDeclaration } from "../../use-case/types/live.interface";
import type { OneLanguageResult, TakesLang } from "./one-language.interface";

/**
 * A request `clientOf` hands to its transport: the HTTP `method` in upper
 * case, the `path` of the route with its `{name}` segments filled and the
 * query string, the `headers` and, for a method that sends one, the JSON
 * `body`. `contract` is the name of the contract it calls, and `signal` the
 * one the call was given.
 */
export interface TransportRequest {
	readonly contract: string;
	readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	/** The path, after the base of the transport, with the query: `"/todos/7?full=true"`. */
	readonly path: string;
	readonly headers: Readonly<Record<string, string>>;
	/** The JSON text of the body; absent for a `get`, and for a `delete` without `body: true`. */
	readonly body?: string;
	/** Aborts the request: the `signal` given to the call, if any. */
	readonly signal?: AbortSignal;
}

/**
 * Where `clientOf` sends its requests: `fetchTransport` over the network,
 * `handlerTransport` to a server in the same process, or any object that
 * answers a {@link TransportRequest} with a `Response`. A transport that
 * cannot answer rejects; `clientOf` raises that, and an answer that is not a
 * `Response`, as `ContractCallFailed`.
 */
export interface Transport {
	send(request: TransportRequest): Promise<Response>;
}

/**
 * The problem document a server answered with, as `clientOf` read it: `type`
 * and `title` are checked strings, and each other field is kept only when it
 * has its type (`issues` only when it is a list, whose items are not checked).
 */
export interface ContractProblem {
	readonly type: string;
	readonly title: string;
	readonly status?: number;
	readonly detail?: string;
	readonly layer?: string;
	readonly issues?: readonly unknown[];
	/** The entity as stored now, when the call expected another version of it. Not checked. */
	readonly current?: unknown;
	/** The limit that was reached, as `"too_many_attempts"`. */
	readonly code?: string;
	/** The seconds to wait before another call, when a limit was reached. */
	readonly retryAfter?: number;
	readonly trace?: string;
}

/**
 * Headers, or a function that gives them for each request (a token that changes, say).
 * @internal
 */
export type TransportHeaders =
	| Readonly<Record<string, string>>
	| (() =>
			| Readonly<Record<string, string>>
			| Promise<Readonly<Record<string, string>>>);

/** The options of `fetchTransport`. */
export interface FetchTransportOptions {
	/** Where the routes are served: `"https://api.example.com"`, or `"/api"` in a browser. */
	readonly baseUrl: string;
	/** The `fetch` to call; the global `fetch` at the time of each request by default. */
	readonly fetch?: (input: string, init: RequestInit) => Promise<Response>;
	/**
	 * Sent with every request, an object or a function called for each one.
	 * Names are compared in lower case: a header of the route with the same
	 * name wins, except `cookie`, whose values are joined.
	 */
	readonly headers?:
		| Readonly<Record<string, string>>
		| (() =>
				| Readonly<Record<string, string>>
				| Promise<Readonly<Record<string, string>>>);
}

/** The options of `handlerTransport`. */
export interface HandlerTransportOptions {
	/**
	 * The origin and base path the requests are made for.
	 *
	 * @default "http://localhost"
	 */
	readonly baseUrl?: string;
	/**
	 * Sent with every request, an object or a function called for each one.
	 * Names are compared in lower case: a header of the route with the same
	 * name wins, except `cookie`, whose values are joined.
	 */
	readonly headers?:
		| Readonly<Record<string, string>>
		| (() =>
				| Readonly<Record<string, string>>
				| Promise<Readonly<Record<string, string>>>);
}

/** The keys of the response that the route of `Contract` sends as cookies. */
type CookieKeysOf<Contract extends AnyContract> = Contract["route"] extends {
	readonly setCookie: infer Cookies;
}
	? keyof Cookies
	: never;

/** `Response` without the keys the route sends as cookies, which leave the body. */
type WithoutCookies<Response, Keys> = [Keys] extends [never]
	? Response
	: {
			readonly [Key in keyof Response as Key extends Keys
				? never
				: Key]: Response[Key];
		};

/**
 * What a call of `Contract` resolves with: nothing for a `204` route, its
 * response otherwise, without the keys the route sends as cookies.
 * @internal
 */
export type ClientResult<Contract extends AnyContract> =
	Contract["route"] extends { readonly status: 204 }
		? undefined
		: WithoutCookies<ContractResponse<Contract>, CookieKeysOf<Contract>>;

/**
 * The options of a call of a client made by `clientOf` (and of a remote
 * service): the second argument of each of its functions.
 */
export interface ClientCallOptions {
	/** Aborts the call: its promise rejects once the signal is aborted. */
	readonly signal?: AbortSignal;
	/**
	 * The key of the call, for an `idempotent` contract: send the same one to
	 * repeat a call whose answer was lost. A new one for each call by default.
	 *
	 * @experimental
	 */
	readonly idempotencyKey?: string;
}

/**
 * The function `clientOf` makes for `Contract`: it takes the input of the
 * contract, optional when no key of it is required, and its options (the
 * `signal` that aborts it), and resolves with its checked response.
 * @internal
 */
export type ClientCall<Contract extends AnyContract> =
	object extends ContractInput<Contract>
		? (
				input?: ContractInput<Contract>,
				options?: ClientCallOptions,
			) => Promise<ClientResult<Contract>>
		: (
				input: ContractInput<Contract>,
				options?: ClientCallOptions,
			) => Promise<ClientResult<Contract>>;

/** The options of a call that asks for one language, of `LocalizedCallOf`. */
interface LocalizedCallOptions extends ClientCallOptions {
	/**
	 * The language to answer the localized fields in, as `?lang=` asks for it.
	 *
	 * @experimental
	 */
	readonly lang: string;
}

/**
 * What the function of a contract with a localized field in its response also
 * takes: `lang`, to get each such field as the value of one language.
 * @internal
 */
export type LocalizedCallOf<Contract extends AnyContract> =
	TakesLang<Contract> extends true
		? (
				input: ContractInput<Contract>,
				options: LocalizedCallOptions,
			) => Promise<OneLanguageResult<Contract>>
		: unknown;

/**
 * What the function of a contract with `live` also has: the answers of the
 * query, the first at once and another each time it changes, until `signal`
 * is aborted or the reader stops. It needs the option `live` of `clientOf`.
 * @internal
 */
export type LiveCallOf<Contract extends AnyContract> = [Contract] extends [
	// Not over each member: of `never`, the call stays as it is.
	{ readonly live: LiveDeclaration },
]
	? {
			readonly live: (
				...call: Parameters<ClientCall<Contract>> extends [
					(infer Input)?,
					unknown?,
				]
					? object extends ContractInput<Contract>
						? [input?: Input, options?: LiveCallOptions]
						: [input: Input, options?: LiveCallOptions]
					: never
			) => AsyncIterableIterator<ClientResult<Contract>>;
		}
	: unknown;

/**
 * What `parts` of a call gives: the parts as they arrive, to iterate once,
 * and the response, once there is one.
 *
 * @experimental
 */
export type PartsAnswer<Part, Result> = AsyncIterable<Part> & {
	readonly result: Promise<Result>;
};

/**
 * What the function of a contract with `parts` also has.
 * @internal
 */
export type PartsCallOf<Contract extends AnyContract> = [Contract] extends [
	{
		readonly parts: {
			readonly properties: infer Properties extends IBlueprintCollection;
		};
	},
]
	? {
			readonly parts: (
				...call: Parameters<ClientCall<Contract>> extends [
					(infer Input)?,
					unknown?,
				]
					? object extends ContractInput<Contract>
						? [input?: Input, options?: LiveCallOptions]
						: [input: Input, options?: LiveCallOptions]
					: never
			) => PartsAnswer<BlueprintValue<Properties>, ClientResult<Contract>>;
		}
	: unknown;

/** @internal */
export type LiveCallOptions = Pick<ClientCallOptions, "signal">;

/**
 * What `clientOf(contracts, options)` gives: one function per key of
 * `Contracts`, each a contract with a `route` and its `path`.
 */
export type ClientOf<
	Contracts extends Readonly<
		Record<string, AnyContract & { readonly route: { readonly path: string } }>
	>,
> = {
	readonly [Key in keyof Contracts]: ClientCall<Contracts[Key]> &
		LiveCallOf<Contracts[Key]> &
		PartsCallOf<Contracts[Key]>;
};

/**
 * What `clientOf` returns: {@link ClientOf} and, when a contract answers
 * localized fields, a call of it that takes `lang` and answers in one
 * language. Apart from `ClientOf`, so that code generic over a contract is
 * not made invariant in it.
 *
 * @experimental
 */
export type LocalizedClientOf<
	Contracts extends Readonly<
		Record<string, AnyContract & { readonly route: { readonly path: string } }>
	>,
> = true extends {
	[Key in keyof Contracts]: TakesLang<Contracts[Key]>;
}[keyof Contracts]
	? {
			readonly [Key in keyof Contracts]: LocalizedCallOf<Contracts[Key]>;
		} & ClientOf<Contracts>
	: ClientOf<Contracts>;
