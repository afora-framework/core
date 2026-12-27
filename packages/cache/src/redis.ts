import { cacheOf, codeOf } from "./cache";
import { CacheTransportFailed, InvalidCacheDeclaration } from "./exceptions";
import type { CacheOptions, CacheWithLogger } from "./types";

/**
 * What `redisCache` asks of a Redis client the application already has: one
 * function that sends a command and gives its reply. No driver is imported.
 */
export interface RedisCacheClient {
	/**
	 * Sends a command, its name first (`["SET", key, value, "EX", "60"]`), and
	 * gives the reply, or rejects.
	 */
	command(command: string[]): unknown;
}

/** The function `redisCache` calls over HTTP; the global `fetch` by default. */
export type CacheFetch = (url: string, init: RequestInit) => Promise<Response>;

interface RedisOptions extends CacheOptions {
	/**
	 * How long one command may take, in milliseconds; past it, it failed.
	 *
	 * @default 2000
	 */
	readonly timeoutMs?: number;
	/**
	 * The largest answer read, in bytes; a larger one is a failure.
	 *
	 * @default 10_485_760
	 */
	readonly maxReplyBytes?: number;
}

/** A Redis spoken to over HTTP, in the REST shape of Upstash. */
export interface HttpRedisCacheOptions extends RedisOptions {
	/** `https://…`; `http` only on loopback, or with `insecure`. */
	readonly url: string;
	/** Sent as `Authorization: Bearer …`; never part of an error. */
	readonly token: string;
	readonly fetch?: CacheFetch;
	/** Dangerous: an http endpoint off loopback, with the token in the clear. */
	readonly insecure?: boolean;
	readonly client?: never;
}

/** A Redis reached through a client of the application. */
export interface ClientRedisCacheOptions extends RedisOptions {
	readonly client: RedisCacheClient;
	readonly url?: never;
}

/** The options of {@link redisCache}. */
export type RedisCacheOptions = HttpRedisCacheOptions | ClientRedisCacheOptions;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const declare = (reason: string): never => {
	throw new InvalidCacheDeclaration({
		source: "redisCache",
		details: { reason },
	});
};

const failed = (operation: string, code: string, status?: number) =>
	new CacheTransportFailed({
		source: "redis",
		details: {
			backend: "redis",
			operation,
			code,
			...(status === undefined ? {} : { status }),
		},
	});

const encoder = new TextEncoder();

/** The text of the body, or `undefined` past `max` bytes, where reading stops. */
async function textUpTo(
	response: Response,
	max: number,
): Promise<string | undefined> {
	const reader = response.body?.getReader();
	if (reader === undefined) return "";
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return text + decoder.decode();
		size += value.byteLength;
		if (size > max) {
			reader.cancel().catch(() => {});
			return undefined;
		}
		text += decoder.decode(value, { stream: true });
	}
}

/** The JSON object of a reply, or `undefined`. */
function replyOf(
	text: string,
): { result?: unknown; error?: unknown } | undefined {
	try {
		const body: unknown = JSON.parse(text);
		return typeof body === "object" && body !== null && !Array.isArray(body)
			? body
			: undefined;
	} catch {
		return undefined;
	}
}

/** Sends one command; `signal` ends it when its time is over. */
type Send = (
	command: string[],
	operation: string,
	signal: AbortSignal,
) => unknown;

function sendOverHttp(
	options: HttpRedisCacheOptions,
	maxReplyBytes: number,
): Send {
	const { url, token, insecure } = options;
	const parsed = URL.canParse(url) ? new URL(url) : undefined;
	if (
		parsed === undefined ||
		(parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
		parsed.username !== "" ||
		parsed.password !== ""
	) {
		return declare(
			"url is an http(s) URL without credentials in it; the token is an option of its own.",
		);
	}
	if (
		parsed.protocol === "http:" &&
		insecure !== true &&
		!LOOPBACK.has(parsed.hostname)
	) {
		return declare(
			"url is https; http is for loopback, or with insecure: true.",
		);
	}
	if (typeof token !== "string" || !/^[\x21-\x7e]+$/.test(token)) {
		return declare("token is a non-empty string of visible ASCII.");
	}
	const send = options.fetch ?? ((to, init) => fetch(to, init));
	return async (command, operation, signal) => {
		const response = await send(parsed.href, {
			method: "POST",
			headers: {
				authorization: `Bearer ${token}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(command),
			// A redirect would send the token elsewhere. Workers have no "error".
			redirect: "manual",
			signal,
		});
		const text = await textUpTo(response, maxReplyBytes);
		if (text === undefined) {
			throw failed(operation, "TOO_LARGE", response.status);
		}
		const body = replyOf(text);
		if (!response.ok || body?.error !== undefined) {
			// The first word of a Redis error (`WRONGTYPE`), if it is one; the rest may echo the command.
			const word =
				typeof body?.error === "string"
					? codeOf({ code: body.error.split(" ", 1)[0] })
					: "unknown";
			throw failed(
				operation,
				word === "unknown" ? "HTTP" : word,
				response.status,
			);
		}
		if (body === undefined || !Object.hasOwn(body, "result")) {
			throw failed(operation, "BAD_REPLY", response.status);
		}
		return body.result;
	};
}

/**
 * A cache on Redis, over `fetch` for an HTTP Redis (Upstash and those of its
 * REST shape), which loads on Workers, or over a client of the application.
 * A value and its expiry are set by one command, and Redis expires the key.
 * A command that takes longer than `timeoutMs` failed.
 *
 * @throws {@link InvalidCacheDeclaration} for an option that cannot be used.
 * @experimental
 */
export function redisCache(options: RedisCacheOptions): CacheWithLogger {
	const {
		client,
		timeoutMs = 2_000,
		maxReplyBytes = 10_485_760,
	} = options ?? {};
	if (
		!Number.isSafeInteger(timeoutMs) ||
		timeoutMs < 1 ||
		timeoutMs > 2_147_483_647
	) {
		declare("timeoutMs is a whole number of milliseconds, 1 or more.");
	}
	if (!Number.isSafeInteger(maxReplyBytes) || maxReplyBytes < 1) {
		declare("maxReplyBytes is a whole number of bytes, 1 or more.");
	}
	let send: Send;
	if (client === undefined) {
		send = sendOverHttp(options as HttpRedisCacheOptions, maxReplyBytes);
	} else {
		if (typeof client?.command !== "function") {
			declare("client has the function command.");
		}
		if ((options as { url?: unknown }).url !== undefined) {
			declare("Give url or client, not both.");
		}
		send = (command) => client.command(command);
	}

	const ask = async (
		operation: string,
		command: string[],
	): Promise<unknown> => {
		const abort = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		const late = new Promise<never>((_, reject) => {
			timer = setTimeout(() => {
				abort.abort();
				reject(failed(operation, "TIMEOUT"));
			}, timeoutMs);
		});
		try {
			return await Promise.race([
				Promise.resolve(send(command, operation, abort.signal)),
				late,
			]);
		} catch (error) {
			if (error instanceof CacheTransportFailed) throw error;
			throw failed(operation, codeOf(error));
		} finally {
			clearTimeout(timer);
		}
	};

	/** `DEL` and `EXISTS` answer with a number; anything else is not Redis. */
	const count = async (operation: string, command: string[]) => {
		const reply = await ask(operation, command);
		if (!Number.isInteger(reply)) throw failed(operation, "BAD_REPLY");
		return reply as number;
	};

	return cacheOf(
		{
			name: "redis",
			async get(key) {
				const reply = await ask("get", ["GET", key]);
				if (reply === null || reply === undefined) return undefined;
				const bytes = reply instanceof Uint8Array;
				if (!bytes && typeof reply !== "string") {
					throw failed("get", "BAD_REPLY");
				}
				const size = bytes
					? reply.byteLength
					: encoder.encode(reply as string).byteLength;
				if (size > maxReplyBytes) throw failed("get", "TOO_LARGE");
				return bytes ? new TextDecoder().decode(reply) : (reply as string);
			},
			async set(key, text, ttl) {
				const reply = await ask("set", ["SET", key, text, "EX", String(ttl)]);
				const said =
					reply instanceof Uint8Array ? new TextDecoder().decode(reply) : reply;
				if (said !== "OK") throw failed("set", "BAD_REPLY");
			},
			async delete(key) {
				await count("delete", ["DEL", key]);
			},
			async has(key) {
				return (await count("has", ["EXISTS", key])) === 1;
			},
		},
		options,
	);
}
