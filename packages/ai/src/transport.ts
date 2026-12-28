/**
 * What the adapters over HTTP share: one request with its timeout, its retries
 * and its bounded answer, the data of server-sent events, and the address of
 * an API. Nothing here holds a body, a header or a key in an error.
 */
import { ModelTransportFailed } from "./exceptions";

/** The `fetch` an adapter calls: that of the platform, or one of your own. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Where the requests of one adapter go, and how it reads what comes back. */
export interface Api {
	/** The `source` of the errors. */
	readonly source: string;
	readonly url: string;
	/** The headers of each request, those of the key included. */
	readonly headers: Readonly<Record<string, string>>;
	readonly fetch: Fetch;
	/** The longest wait for the API: for the answer, then between its chunks. */
	readonly timeoutMs: number;
	/** Whether a request that got this answer may be made again. */
	again(response: Response): boolean;
	/** The code of an error the API answered with, from its parsed body. */
	codeOf(body: unknown): unknown;
}

const RETRIES = 2;
/** The longest wait before a request is made again. */
export const MOST_WAIT_MS = 30_000;
/** The most bytes of an error, and of a message without a stream. */
const MOST_ERROR = 64 * 1024;
const MOST_MESSAGE = 10 * 1024 * 1024;

export const failed = (source: string, code: string, status?: number) =>
	new ModelTransportFailed({
		source,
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
	{ source, timeoutMs }: Api,
	controller: AbortController,
	work: () => Promise<Value>,
): Promise<Value> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let stop: (() => void) | undefined;
	const ended = new Promise<never>((_, reject) => {
		stop = () => reject(failed(source, "network"));
		controller.signal.addEventListener("abort", stop, { once: true });
		timer = setTimeout(() => {
			reject(failed(source, "timeout"));
			controller.abort();
		}, timeoutMs);
	});
	try {
		return await Promise.race([work(), ended]);
	} catch (error) {
		// The message of what `fetch` throws can hold anything of the request.
		throw error instanceof ModelTransportFailed
			? error
			: failed(source, "network");
	} finally {
		clearTimeout(timer);
		controller.signal.removeEventListener("abort", stop as () => void);
	}
}

function exchangeOf(
	api: Api,
	response: Response,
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
			const { done, value } = await within(api, controller, () =>
				reader.read(),
			);
			if (done) return undefined;
			size += value.byteLength;
			if (size > most) {
				close();
				throw failed(api.source, "response_too_large");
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

/** The code of the error the API answered with, and nothing else of it. */
async function errorOf(api: Api, exchange: Exchange): Promise<string> {
	try {
		const code = api.codeOf(JSON.parse(await textOf(exchange)));
		return typeof code === "string" ? code : "http_error";
	} catch {
		return "http_error";
	} finally {
		exchange.close();
	}
}

/** The wait the `retry-after` of `response` asks, `undefined` without one. */
export function retryAfterOf(response: Response): number | undefined {
	const header = response.headers.get("retry-after");
	const seconds = Number(header ?? Number.NaN);
	const given = Number.isFinite(seconds)
		? seconds * 1000
		: Date.parse(header ?? "") - Date.now();
	return Number.isFinite(given) ? given : undefined;
}

/** How long to wait before the request is made again. */
function waitOf(response: Response, attempt: number): number {
	const wait = retryAfterOf(response) ?? 500 * 2 ** attempt;
	return Math.min(Math.max(wait, 0), MOST_WAIT_MS);
}

const sleep = (source: string, ms: number, signal: AbortSignal | undefined) =>
	new Promise<void>((resolve, reject) => {
		if (signal?.aborted) return reject(failed(source, "aborted"));
		const stop = () => {
			clearTimeout(timer);
			reject(failed(source, "aborted"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", stop);
			resolve();
		}, ms);
		signal?.addEventListener("abort", stop, { once: true });
	});

/**
 * The response of one request to `api`, when its status is a success. What
 * `api.again` accepts is asked again, twice at most, after its `retry-after`.
 *
 * @throws {@link ModelTransportFailed} with the status and the code of the
 * error only.
 */
export async function post(
	api: Api,
	body: object,
	signal: AbortSignal | undefined,
	stream: boolean,
): Promise<Exchange> {
	const json = JSON.stringify(body);
	// Called alone: workerd refuses its own `fetch` with another `this`.
	const { fetch: send, url } = api;
	for (let attempt = 0; ; attempt++) {
		const controller = new AbortController();
		const response = await within(api, controller, () =>
			send(url, {
				method: "POST",
				headers: { ...api.headers, "content-type": "application/json" },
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
			exchangeOf(api, response, controller, most);
		if (
			response.type === "opaqueredirect" ||
			response.redirected ||
			(status >= 300 && status < 400)
		) {
			exchange(0).close();
			throw failed(api.source, "redirect", status || undefined);
		}
		if (response.ok) {
			return exchange(stream ? 2 * MOST_MESSAGE : MOST_MESSAGE);
		}
		const again = attempt < RETRIES && api.again(response);
		const code = await errorOf(api, exchange(MOST_ERROR));
		if (!again) throw failed(api.source, code, status);
		await sleep(api.source, waitOf(response, attempt), signal);
	}
}

/**
 * The data of each server-sent event, as its chunks arrive. Comments and the
 * other fields are skipped.
 */
export async function* dataOf(exchange: Exchange): AsyncGenerator<string> {
	// Kept between chunks, so that a character cut in two is one.
	const decoder = new TextDecoder();
	let pending = "";
	let data: string[] = [];
	for (;;) {
		const chunk = await exchange.read();
		if (!chunk) return;
		const lines = (pending + decoder.decode(chunk, { stream: true })).split(
			"\n",
		);
		pending = lines.pop() as string;
		for (const given of lines) {
			const line = given.endsWith("\r") ? given.slice(0, -1) : given;
			if (line.startsWith("data:")) {
				data.push(line.slice(line[5] === " " ? 6 : 5));
			} else if (line === "" && data.length > 0) {
				const event = data.join("\n");
				data = [];
				yield event;
			}
		}
	}
}

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

/**
 * `path` under the address `base`, which must be `https`, or `http` on
 * loopback, with no user, query or fragment; else `refused` is thrown.
 */
export function addressOf(
	base: unknown,
	path: string,
	refused: (reason: string) => Error,
): string {
	const refusal = () =>
		refused(
			"Expected `url` to be an https address, or an http one of this machine, without user, query or fragment.",
		);
	let url: URL;
	try {
		url = new URL(base as string);
	} catch {
		throw refusal();
	}
	const secure =
		url.protocol === "https:" ||
		(url.protocol === "http:" && LOOPBACK.includes(url.hostname));
	if (!secure || url.username || url.password || url.search || url.hash) {
		throw refusal();
	}
	return `${url.origin}${url.pathname.replace(/\/+$/, "")}${path}`;
}
