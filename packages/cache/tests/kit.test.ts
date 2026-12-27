/** `cacheContract` fails a cache that is wrong: it is what a cache of one's own is checked with. */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type CacheService, memoryCache } from "@afora/cache";
import { cacheContract } from "@afora/cache/testing";
import { configure, resetRuntime } from "@afora/core";
import { manualClock } from "@afora/core/testing";

const clock = manualClock();
beforeAll(() => configure({ clock }));
afterAll(() => resetRuntime());

/** Runs the kit on `create` with a runner of its own, and gives the tests that failed. */
async function failuresOf(create: () => CacheService): Promise<string[]> {
	const tests: [string, () => unknown][] = [];
	cacheContract(
		{
			describe: (_name: string, run: () => void) => run(),
			it: (name: string, run: () => unknown) => void tests.push([name, run]),
			expect,
		},
		{ create, advance: (seconds) => clock.advance({ seconds }) },
	);
	const failed: string[] = [];
	for (const [name, run] of tests) {
		try {
			await run();
		} catch {
			failed.push(name);
		}
	}
	return failed;
}

/** `memoryCache` with other keys. A key the contract refuses is still refused. */
function keyed(map: (key: string) => string): CacheService {
	const inner = memoryCache();
	const to = async (key: string) => {
		await inner.has(key);
		return map(key);
	};
	return {
		backend: "wrong",
		get: async (key) => inner.get(await to(key)),
		set: async (key, value, options) =>
			inner.set(await to(key), value, options),
		delete: async (key) => inner.delete(await to(key)),
		has: async (key) => inner.has(await to(key)),
		remember: async (key, options, produce) =>
			inner.remember(await to(key), options, produce),
	};
}

const WRONG: Record<string, () => CacheService> = {
	"a remember that ignores its ttl": () => {
		const inner = memoryCache();
		return {
			...inner,
			remember: (key, options, produce) =>
				inner.remember(
					key,
					options?.ttl >= 1 && Number.isInteger(options.ttl)
						? { ttl: 31_536_000 }
						: options,
					produce,
				),
		};
	},
	"a remember that takes a stored 0, empty text, false or null for a miss":
		() => {
			const inner = memoryCache();
			return {
				...inner,
				async remember(key, options, produce) {
					if ((await inner.has(key)) && !(await inner.get(key))) {
						await inner.delete(key);
					}
					return inner.remember(key, options, produce);
				},
			};
		},
	"keys lower-cased and cut to 48 characters": () =>
		keyed((key) => key.toLowerCase().slice(0, 48)),
	"one slot for every key": () => keyed(() => "slot"),
};

describe("cacheContract", () => {
	test("passes memoryCache, run by a runner of the test (#336)", async () => {
		expect(await failuresOf(() => memoryCache())).toEqual([]);
	});
	for (const [what, create] of Object.entries(WRONG)) {
		test(`fails ${what} (#336)`, async () => {
			expect(await failuresOf(create)).not.toEqual([]);
		});
	}
});
