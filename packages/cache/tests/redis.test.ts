/** `redisCache` without a Redis: what it sends, and what a failure says. */
import { describe, expect, test } from "bun:test";
import { CacheTransportFailed, InvalidCacheDeclaration } from "@afora/cache";
import { redisCache } from "@afora/cache/std";
import { upstashFake } from "./upstash-fake";

const TOKEN = "token-that-stays-secret";
const SECRET = "secret-key-and-value";

const errorOf = (run: Promise<unknown>) =>
	run.then(
		() => {
			throw new Error("did not throw");
		},
		(error: unknown) => error as InstanceType<typeof CacheTransportFailed>,
	);

const shown = (error: Error) => error.message + JSON.stringify(error);

describe("redisCache", () => {
	test("set sends the value and its expiry in one command (#336)", async () => {
		const sent: string[][] = [];
		const cache = redisCache({
			client: { command: (command) => (sent.push(command), "OK") },
			prefix: "app",
		});
		await cache.set("k", { a: 1 }, { ttl: 30 });
		expect(sent).toEqual([["SET", "app:k", '{"a":1}', "EX", "30"]]);
	});

	test("a refused key or value is refused before anything is sent (#336)", async () => {
		const sent: string[][] = [];
		const cache = redisCache({
			client: { command: (command) => sent.push(command) },
		});
		for (const run of [
			() => cache.set("a\r\nb", 1, { ttl: 1 }),
			() => cache.set("k", new Date(), { ttl: 1 }),
			() => cache.set("k", 1, { ttl: 0 }),
		]) {
			await expect(run()).rejects.toThrow();
		}
		expect(sent).toEqual([]);
	});

	test("over HTTP, an error reply gives its first word and the status, not the command or the token (#336)", async () => {
		const fake = upstashFake(TOKEN, () => {
			throw new Error(`WRONGTYPE bad command ${SECRET}`);
		});
		const cache = redisCache({ url: fake.url, token: TOKEN });
		const error = await errorOf(cache.get(SECRET));
		expect(error).toBeInstanceOf(CacheTransportFailed);
		expect(error.details).toEqual({
			backend: "redis",
			operation: "get",
			code: "WRONGTYPE",
			status: 400,
		});
		expect(shown(error)).not.toContain(SECRET);
		const refused = await errorOf(
			redisCache({ url: fake.url, token: "other" }).has("k"),
		);
		expect(refused.details.status).toBe(401);
		expect(shown(refused)).not.toContain("other");
		await fake.stop();
	});

	test("over HTTP, a request has a time limit (#336)", async () => {
		let aborted = false;
		const cache = redisCache({
			url: "https://redis.example",
			token: TOKEN,
			timeoutMs: 20,
			fetch: (_url, init) =>
				new Promise<Response>(() => {
					init.signal?.addEventListener("abort", () => {
						aborted = true;
					});
				}),
		});
		const error = await errorOf(cache.get("k"));
		expect(error.details.code).toBe("TIMEOUT");
		expect(aborted).toBe(true);
		expect(shown(error)).not.toContain(TOKEN);
	});

	test("over HTTP, a fetch that throws with the token in its message does not pass it on, and a redirect is not followed (#336)", async () => {
		const thrown = await errorOf(
			redisCache({
				url: "https://redis.example",
				token: TOKEN,
				fetch: () => Promise.reject(new TypeError(`bad header ${TOKEN}`)),
			}).get("k"),
		);
		expect(thrown.details.code).toBe("TypeError");
		expect(shown(thrown)).not.toContain(TOKEN);
		let redirect: RequestInit["redirect"];
		const moved = await errorOf(
			redisCache({
				url: "https://redis.example",
				token: TOKEN,
				fetch: async (_url, init) => {
					redirect = init.redirect;
					return new Response(null, {
						status: 307,
						headers: { location: "https://elsewhere.example" },
					});
				},
			}).get("k"),
		);
		expect(redirect).toBe("manual");
		expect(moved.details.status).toBe(307);
	});

	test("a client that does not answer has the same time limit, and remember goes on (#336)", async () => {
		const cache = redisCache({
			client: { command: () => new Promise(() => {}) },
			timeoutMs: 20,
		});
		expect(await cache.remember("k", { ttl: 1 }, () => "made")).toBe("made");
	});

	test("what is not a value of a cache in the store is a failure, and remember replaces it (#336)", async () => {
		const store = new Map([["k", "not json"]]);
		const cache = redisCache({
			client: {
				command: ([name, key, value]) => {
					if (name === "SET") {
						store.set(key as string, value as string);
						return "OK";
					}
					return store.get(key as string) ?? null;
				},
			},
		});
		expect((await errorOf(cache.get("k"))).details.code).toBe("NOT_JSON");
		expect(await cache.remember("k", { ttl: 1 }, () => 2)).toBe(2);
		expect(store.get("k")).toBe("2");
	});

	test("an option that cannot be used is refused, without the token in the error (#336)", () => {
		for (const options of [
			{ url: "http://redis.example", token: TOKEN },
			{ url: "https://user:pass@redis.example", token: TOKEN },
			{ url: "redis://localhost:6379", token: TOKEN },
			{ url: "https://redis.example", token: `${TOKEN}\n` },
			{ url: "https://redis.example", token: "" },
			{ url: "https://redis.example", token: TOKEN, timeoutMs: 0 },
			{ client: {} as never },
		]) {
			let error: Error | undefined;
			try {
				redisCache(options);
			} catch (thrown) {
				error = thrown as Error;
			}
			expect(error).toBeInstanceOf(InvalidCacheDeclaration);
			expect(shown(error as Error)).not.toContain(TOKEN);
		}
	});

	test("over HTTP, a 200 that is not a Redis reply is a failure, for every command (#336)", async () => {
		for (const body of [
			"{}",
			"[]",
			'{"message":"not here"}',
			"null",
			"3",
			"x",
		]) {
			const cache = redisCache({
				url: "https://redis.example",
				token: TOKEN,
				fetch: async () => new Response(body),
			});
			for (const run of [
				() => cache.get("k"),
				() => cache.set("k", 1, { ttl: 1 }),
				() => cache.delete("k"),
				() => cache.has("k"),
			]) {
				expect((await errorOf(run())).details.code).toBe("BAD_REPLY");
			}
		}
	});

	test("SET needs OK, and DEL and EXISTS a number, from a client too (#336)", async () => {
		for (const reply of [undefined, null, true, "1", new Error(SECRET), {}]) {
			const cache = redisCache({ client: { command: () => reply } });
			for (const run of [
				() => cache.set("k", 1, { ttl: 1 }),
				() => cache.delete("k"),
				() => cache.has("k"),
			]) {
				const error = await errorOf(run());
				expect(error.details.code).toBe("BAD_REPLY");
				expect(shown(error)).not.toContain(SECRET);
			}
		}
		const bytes = new TextEncoder().encode("OK");
		await redisCache({ client: { command: () => bytes } }).set("k", 1, {
			ttl: 1,
		});
	});

	test("an answer larger than maxReplyBytes is not read to its end (#336)", async () => {
		let pulled = 0;
		let cancelled = false;
		const endless = () =>
			new Response(
				new ReadableStream({
					pull(controller) {
						pulled++;
						controller.enqueue(new Uint8Array(100));
					},
					cancel() {
						cancelled = true;
					},
				}),
			);
		const http = redisCache({
			url: "https://redis.example",
			token: TOKEN,
			maxReplyBytes: 1_000,
			fetch: async () => endless(),
		});
		expect((await errorOf(http.get("k"))).details.code).toBe("TOO_LARGE");
		expect(cancelled).toBe(true);
		expect(pulled).toBeLessThan(30);
		const client = redisCache({
			client: { command: () => `"${"a".repeat(2_000)}"` },
			maxReplyBytes: 1_000,
		});
		expect((await errorOf(client.get("k"))).details.code).toBe("TOO_LARGE");
	});

	test("a code is copied only from a closed list (#336)", async () => {
		const replied = await errorOf(
			redisCache({
				url: "https://redis.example",
				token: TOKEN,
				fetch: async () =>
					Response.json({ error: "SECRETKEY rejected" }, { status: 400 }),
			}).get("secretkey"),
		);
		expect(replied.details.code).toBe("HTTP");
		const thrown = await errorOf(
			redisCache({
				client: {
					command: () =>
						Promise.reject(
							Object.assign(new Error("x"), {
								code: "SECRETKEY",
								name: "SECRETKEY",
							}),
						),
				},
			}).get("secretkey"),
		);
		expect(thrown.details.code).toBe("unknown");
		expect(shown(replied) + shown(thrown)).not.toContain("SECRETKEY");
	});
});
