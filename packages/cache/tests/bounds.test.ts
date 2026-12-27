/** Nothing one call leaves unfinished holds the next, and a write wins over what was being produced. */
import { describe, expect, test } from "bun:test";
import {
	type CacheBackend,
	CacheTransportFailed,
	cacheOf,
	InvalidCacheDeclaration,
	memoryCache,
} from "@afora/cache";
import { redisCache } from "@afora/cache/std";

const TTL = { ttl: 60 };
const never = () => new Promise<never>(() => {});

/** A backend over a Map, whose commands can be slowed down or stopped. */
function slow(delays: Partial<Record<"set" | "delete", number>> = {}) {
	const map = new Map<string, string>();
	const backend: CacheBackend = {
		name: "slow",
		get: async (key) => map.get(key),
		async set(key, text) {
			if (delays.set !== undefined) await Bun.sleep(delays.set);
			map.set(key, text);
		},
		async delete(key) {
			if (delays.delete !== undefined) await Bun.sleep(delays.delete);
			map.delete(key);
		},
		has: async (key) => map.has(key),
	};
	return { backend, map };
}

describe("what never settles", () => {
	test("a produce that never settles holds the callers of its key no longer than waitMs (#336)", async () => {
		const cache = memoryCache({ waitMs: 30 });
		void cache.remember("k", TTL, never);
		expect(
			await Promise.all([
				cache.remember("k", TTL, () => "own"),
				cache.remember("k", TTL, () => "own"),
			]),
		).toEqual(["own", "own"]);
		expect(await cache.get<string>("k")).toBe("own");
	});

	test("a backend whose set never settles does not hold the writes and the calls after it (#336)", async () => {
		const { backend, map } = slow();
		let stuck = true;
		const cache = cacheOf(
			{
				...backend,
				set: (key, text, ttl) => {
					if (!stuck) return backend.set(key, text, ttl);
					stuck = false;
					return never();
				},
			},
			{ waitMs: 30 },
		);
		void cache.set("k", 1, TTL);
		await cache.set("k", 2, TTL);
		expect(map.get("k")).toBe("2");
		await cache.delete("k");
		expect(await cache.remember("k", TTL, () => 3)).toBe(3);
	});

	test("a set or a get of remember that never settles is given up after waitMs (#336)", async () => {
		const { backend } = slow();
		for (const method of ["get", "set"] as const) {
			const cache = cacheOf({ ...backend, [method]: never }, { waitMs: 30 });
			expect(await cache.remember(method, TTL, () => "made")).toBe("made");
			const strict = cacheOf(
				{ ...backend, [method]: never },
				{ waitMs: 30, failOpen: false },
			);
			await expect(
				strict.remember(`${method}2`, TTL, () => "made"),
			).rejects.toBeInstanceOf(CacheTransportFailed);
		}
	});

	test("a waitMs that is not a whole number of milliseconds is refused (#336)", () => {
		for (const waitMs of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
			expect(() => memoryCache({ waitMs })).toThrow(InvalidCacheDeclaration);
		}
	});
});

describe("a write wins over what was being produced", () => {
	test("a set asked before remember, and slower than its read, is what stays (#336)", async () => {
		for (const waitMs of [5_000, 10]) {
			const cache = cacheOf(slow({ set: 40 }).backend, { waitMs });
			const written = cache.set("k", "set", TTL);
			const remembered = cache.remember("k", TTL, async () => {
				await Bun.sleep(80);
				return "produced";
			});
			await Promise.all([written, remembered]);
			expect(await cache.get<string>("k")).toBe("set");
		}
	});

	test("a delete asked before remember, and settled while it produces, is not undone (#336)", async () => {
		const { backend } = slow({ delete: 40 });
		const cache = cacheOf(backend, { waitMs: 10 });
		const deleted = cache.delete("k");
		const remembered = cache.remember("k", TTL, async () => {
			await Bun.sleep(80);
			return "produced";
		});
		await Promise.all([deleted, remembered]);
		expect(await cache.has("k")).toBe(false);
	});
});

describe("a Redis that hangs", () => {
	test("costs a call of remember one timeout, with no write after a read that timed out (#336)", async () => {
		const sent: string[] = [];
		const cache = redisCache({
			client: {
				command: ([name]) => {
					sent.push(name as string);
					return never();
				},
			},
			timeoutMs: 30,
		});
		expect(await cache.remember("k", TTL, () => 1)).toBe(1);
		expect(sent).toEqual(["GET"]);
	});
});
