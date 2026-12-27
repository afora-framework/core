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

/** Sends one command; `signal` ends it when its time is over. */
type Send = (
	command: string[],
	operation: string,
	signal: AbortSignal,
) => unknown;

function sendOverHttp(options: HttpRedisCacheOptions): Send {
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
		const body = (await response.json().catch(() => undefined)) as
			| { result?: unknown; error?: unknown }
			| undefined;
		if (!response.ok || body?.error !== undefined || body === undefined) {
			// The first word of a Redis error (`WRONGTYPE`); the rest may echo the command.
			const word =
				typeof body?.error === "string"
					? /^[A-Z]{2,32}\b/.exec(body.error)?.[0]
					: undefined;
			throw failed(operation, word ?? "HTTP", response.status);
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
	const { client, timeoutMs = 2_000 } = options ?? {};
	if (
		!Number.isSafeInteger(timeoutMs) ||
		timeoutMs < 1 ||
		timeoutMs > 2_147_483_647
	) {
		declare("timeoutMs is a whole number of milliseconds, 1 or more.");
	}
	let send: Send;
	if (client === undefined) {
		send = sendOverHttp(options as HttpRedisCacheOptions);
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

	return cacheOf(
		{
			name: "redis",
			async get(key) {
				const reply = await ask("get", ["GET", key]);
				if (reply === null || reply === undefined) return undefined;
				if (typeof reply === "string") return reply;
				if (reply instanceof Uint8Array) return new TextDecoder().decode(reply);
				throw failed("get", "BAD_REPLY");
			},
			async set(key, text, ttl) {
				await ask("set", ["SET", key, text, "EX", String(ttl)]);
			},
			async delete(key) {
				await ask("delete", ["DEL", key]);
			},
			async has(key) {
				return Number(await ask("has", ["EXISTS", key])) === 1;
			},
		},
		options,
	);
}
