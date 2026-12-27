import type { ContractProblem, Transport } from "./client.interface";

/** What `clientOf` asks of a {@link LiveLink}: to follow one live query. */
export interface LiveLinkRequest {
	/** The name of the contract: the use case the server follows. */
	readonly contract: string;
	/** The input of the query, already checked. */
	readonly input: unknown;
	/** The transport of the client, for a link that sends requests of its own. */
	readonly transport: Transport;
	/** Ends the following. */
	readonly signal: AbortSignal;
	/** To call once the server follows the query: the answer is read then. */
	ready(): void;
	/** To call each time the server says that the answer changed. */
	changed(): void;
}

/**
 * How a client hears that the answer of a live query changed:
 * `eventStreamLink` or `webSocketLink` of `@afora/ws/client`, the option `live`
 * of `clientOf`.
 */
export interface LiveLink {
	/** The wait before a first reconnection, doubled for each that fails. 1000 by default. */
	readonly retryMs?: number;
	/**
	 * Follows the query over one connection, and settles when it is over:
	 * with the problem the server refused it with, or with nothing when the
	 * connection was lost, which is made again. Rejects when none was made.
	 */
	// biome-ignore lint/suspicious/noConfusingVoidType: a link that has nothing to say returns nothing
	follow(request: LiveLinkRequest): Promise<ContractProblem | void>;
}
