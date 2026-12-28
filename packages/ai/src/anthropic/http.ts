/** The transport of the Messages API, over `fetch`. */
import { ModelTransportFailed } from "../exceptions";

/** The `fetch` the adapter calls: that of the platform, or one of your own. */
export type AnthropicFetch = (
	url: string,
	init: RequestInit,
) => Promise<Response>;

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
const RETRIES = 2;
const MOST_WAIT_MS = 30_000;
/** The most bytes of an error, and of a message without a stream. */
const MOST_ERROR = 64 * 1024;
const MOST_MESSAGE = 10 * 1024 * 1024;

export const failed = (code: string, status?: number) =>
	new ModelTransportFailed({
		source: "anthropicModel",
		details: status === undefined ? { code } : { status, code },
	});

/** A response of the API, read chunk by chunk within the timeout. */
export interface Exchange {
	/** The next chunk, `undefined` at the end. */
	read(): Promise<Uint8Array | undefined>;
	/** Frees the connection; also after the end. */
	close(): void;
}

/** `work`, or the failure `timeout` after `ms`, which also aborts `controller`. */
async function within<Value>(
	ms: number,
	controller: AbortController,
	work: () => Promise<Value>,
): Promise<Value> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stop: (() => void) | undefined;
	const ended = new Promise<never>((_, reject) => {
		stop = () => reject(failed("network"));
		controller.signal.addEventListener("abort", stop, { once: true });
		timer = setTimeout(() => {
			reject(failed("timeout"));
			controller.abort();
		}, ms);
	});
	try {
		return await Promise.race([work(), ended]);
	} catch (error) {
		// The message of what `fetch` throws can hold anything of the request.
		throw error instanceof ModelTransportFailed ? error : failed("network");
	} finally {
		clearTimeout(timer);
		controller.signal.removeEventListener("abort", stop as () => void);
	}
}

function exchangeOf(
	response: Response,
	timeoutMs: number,
	controller: AbortController,
	most: number,
): Exchange {
	const reader = response.body?.getReader();
	let size = 0;
	const close = () => {
		reader?.cancel().then(undefined, () => {});
	};
	return {
		async read() {
			if (!reader) return undefined;
			const { done, value } = await within(timeoutMs, controller, () =>
				reader.read(),
			);
			if (done) return undefined;
			size += value.byteLength;
			if (size > most) {
				close();
				throw failed("response_too_large");
			}
			return value;
		},
		close,
	};
}

/** All of `exchange` as text. */
export async function textOf(exchange: Exchange): Promise<string> {
	const decoder = new TextDecoder();
	let text = "";
	for (;;) {
		const chunk = await exchange.read();
		if (!chunk) return text + decoder.decode();
		text += decoder.decode(chunk, { stream: true });
	}
}

/** The type of the error the API answered with, and nothing else of it. */
async function typeOf(exchange: Exchange): Promise<string> {
	try {
		const type = JSON.parse(await textOf(exchange))?.error?.type;
		return typeof type === "string" ? type : "http_error";
	} catch {
		return "http_error";
	} finally {
		exchange.close();
	}
}

/** How long to wait before the request is made again. */
function waitOf(response: Response, attempt: number): number {
	const header = response.headers.get("retry-after");
	const seconds = Number(header ?? Number.NaN);
	const given = Number.isFinite(seconds)
		? seconds * 1000
		: Date.parse(header ?? "") - Date.now();
	const wait = Number.isFinite(given) ? given : 500 * 2 ** attempt;
	return Math.min(Math.max(wait, 0), MOST_WAIT_MS);
}

const sleep = (ms: number, signal: AbortSignal | undefined) =>
	new Promise<void>((resolve, reject) => {
		if (signal?.aborted) return reject(failed("aborted"));
		const stop = () => {
			clearTimeout(timer);
			reject(failed("aborted"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", stop);
			resolve();
		}, ms);
		signal?.addEventListener("abort", stop, { once: true });
	});

/**
 * The response of one request to `target`, when its status is a success. A
 * 429, 500 or 529 is asked again, twice at most, after its `retry-after`.
 *
 * @throws {@link ModelTransportFailed} with the status and the type of the
 * error only.
 */
export async function post(
	target: Target,
	body: object,
	signal: AbortSignal | undefined,
	stream: boolean,
): Promise<Exchange> {
	const json = JSON.stringify(body);
	// Called alone: workerd refuses its own `fetch` with another `this`.
	const { fetch: send, url } = target;
	for (let attempt = 0; ; attempt++) {
		const controller = new AbortController();
		const response = await within(target.timeoutMs, controller, () =>
			send(url, {
				method: "POST",
				headers: {
					"x-api-key": target.key,
					"anthropic-version": VERSION,
					"content-type": "application/json",
				},
				body: json,
				// A redirect would send the key elsewhere. Workers have no "error".
				redirect: "manual",
				signal: signal
					? AbortSignal.any([signal, controller.signal])
					: controller.signal,
			}),
		);
		const { status } = response;
		const exchange = (most: number) =>
			exchangeOf(response, target.timeoutMs, controller, most);
		if (
			response.type === "opaqueredirect" ||
			response.redirected ||
			(status >= 300 && status < 400)
		) {
			exchange(0).close();
			throw failed("redirect", status || undefined);
		}
		if (response.ok) {
			return exchange(stream ? 2 * MOST_MESSAGE : MOST_MESSAGE);
		}
		const again =
			attempt < RETRIES &&
			RETRIED.includes(status) &&
			response.headers.get("x-should-retry") !== "false";
		const type = await typeOf(exchange(MOST_ERROR));
		if (!again) throw failed(type, status);
		await sleep(waitOf(response, attempt), signal);
	}
}
