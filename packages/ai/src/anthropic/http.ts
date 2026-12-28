/** The transport of the Messages API, over `fetch`. */
import {
	type Api,
	type Exchange,
	type Fetch,
	failed as failedOf,
	post as postOf,
} from "../transport";

export { type Exchange, textOf } from "../transport";

/** The `fetch` the adapter calls: that of the platform, or one of your own. */
export type AnthropicFetch = Fetch;

/** Where the requests go, and with what. */
export interface Target {
	readonly url: string;
	readonly key: string;
	readonly fetch: AnthropicFetch;
	/** The longest wait for the API: for the answer, then between its chunks. */
	readonly timeoutMs: number;
}

const VERSION = "2023-06-01";
const RETRIED = [429, 500, 529];

export const failed = (code: string, status?: number) =>
	failedOf("anthropicModel", code, status);

const apiOf = ({ url, key, fetch, timeoutMs }: Target): Api => ({
	source: "anthropicModel",
	url,
	headers: { "x-api-key": key, "anthropic-version": VERSION },
	fetch,
	timeoutMs,
	again: ({ status, headers }) =>
		RETRIED.includes(status) && headers.get("x-should-retry") !== "false",
	// The type of the error, and nothing else of it.
	codeOf: (body) => (body as { error?: { type?: unknown } })?.error?.type,
});

/**
 * The response of one request to `target`, when its status is a success. A
 * 429, 500 or 529 is asked again, twice at most, after its `retry-after`.
 *
 * @throws {@link ModelTransportFailed} with the status and the type of the
 * error only.
 */
export const post = (
	target: Target,
	body: object,
	signal: AbortSignal | undefined,
	stream: boolean,
): Promise<Exchange> => postOf(apiOf(target), body, signal, stream);
