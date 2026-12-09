import type {
	AnyContract,
	ContractInput,
	ContractResponse,
} from "../../contract/types/contract.interface";

/**
 * A contract `clientOf` can call: one with a `route` that has a `path`, since
 * the default path of a sink names the command, which a contract does not know.
 */
export type RoutedContract = AnyContract & {
	readonly route: { readonly path: string };
};

/**
 * A request `clientOf` hands to its transport: the HTTP `method` in upper
 * case, the `path` of the route with its `{name}` segments filled and the
 * query string, the `headers` and, for a method that sends one, the JSON
 * `body`. `contract` is the name of the contract it calls.
 */
export interface TransportRequest {
	readonly contract: string;
	readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	/** The path, after the base of the transport, with the query: `"/todos/7?full=true"`. */
	readonly path: string;
	readonly headers: Readonly<Record<string, string>>;
	/** The JSON text of the body; absent for a `get`, and for a `delete` without `body: true`. */
	readonly body?: string;
}

/**
 * Where `clientOf` sends its requests: `fetchTransport` over the network,
 * `handlerTransport` to a server in the same process, or any object that
 * answers a {@link TransportRequest} with a `Response`. A transport that
 * cannot answer rejects; `clientOf` raises that as `ContractCallFailed`.
 */
export interface Transport {
	send(request: TransportRequest): Promise<Response>;
}

/** The options of `clientOf`. */
export interface ClientOptions {
	readonly transport: Transport;
}

/** Headers, or a function that gives them for each request (a token that changes, say). */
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
	/** Sent with every request; a header of the route with the same name wins. */
	readonly headers?: TransportHeaders;
}

/** What `handlerTransport` calls: anything with `fetch(request)`, as a Hono app. */
export interface FetchHandler {
	fetch(request: Request): Response | Promise<Response>;
}

/** The options of `handlerTransport`. */
export interface HandlerTransportOptions {
	/**
	 * The origin and base path the requests are made for.
	 *
	 * @default "http://localhost"
	 */
	readonly baseUrl?: string;
	/** Sent with every request; a header of the route with the same name wins. */
	readonly headers?: TransportHeaders;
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
 */
export type ClientResult<Contract extends AnyContract> =
	Contract["route"] extends { readonly status: 204 }
		? undefined
		: WithoutCookies<ContractResponse<Contract>, CookieKeysOf<Contract>>;

/**
 * The function `clientOf` makes for `Contract`: it takes the input of the
 * contract, optional when no key of it is required, and resolves with its
 * checked response.
 */
export type ClientCall<Contract extends AnyContract> =
	object extends ContractInput<Contract>
		? (input?: ContractInput<Contract>) => Promise<ClientResult<Contract>>
		: (input: ContractInput<Contract>) => Promise<ClientResult<Contract>>;

/** What `clientOf(contracts, options)` gives: one function per key of `Contracts`. */
export type ClientOf<Contracts extends Readonly<Record<string, AnyContract>>> =
	{
		readonly [Key in keyof Contracts]: ClientCall<Contracts[Key]>;
	};
