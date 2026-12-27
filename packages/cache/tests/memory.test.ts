import { afterAll, beforeAll, describe, expect, it, test } from "bun:test";
import { Cache, InvalidCacheDeclaration, memoryCache } from "@afora/cache";
import { memoryCacheService } from "@afora/cache/std";
import { cacheContract } from "@afora/cache/testing";
import {
	applicationOf,
	blueprintOf,
	configure,
	resetRuntime,
	useCaseOf,
} from "@afora/core";
import { manualClock } from "@afora/core/testing";

const clock = manualClock();
const advance = (seconds: number) => clock.advance({ seconds });
beforeAll(() => configure({ clock }));
afterAll(() => resetRuntime());

cacheContract(
	{ describe, it, expect },
	{ name: "memoryCache", create: () => memoryCache(), advance },
);
cacheContract(
	{ describe, it, expect },
	{
		name: "memoryCacheService",
		use: "memoryCache",
		create: memoryCacheService({ prefix: "app" }),
		advance,
	},
);

describe("memoryCache", () => {
	test("past maxEntries the entry written longest ago leaves (#336)", async () => {
		const cache = memoryCache({ maxEntries: 2 });
		await cache.set("a", 1, { ttl: 60 });
		await cache.set("b", 2, { ttl: 60 });
		await cache.set("a", 3, { ttl: 60 });
		await cache.set("c", 4, { ttl: 60 });
		expect(await cache.has("b")).toBe(false);
		expect(await cache.get<number>("a")).toBe(3);
		expect(await cache.get<number>("c")).toBe(4);
	});

	test("an option that cannot be used is refused (#336)", () => {
		for (const options of [
			{ maxEntries: 0 },
			{ prefix: "a:b" },
			{ prefix: "" },
			{ failOpen: 1 as unknown as boolean },
		]) {
			expect(() => memoryCache(options)).toThrow(InvalidCacheDeclaration);
		}
	});

	test("the catalog builder keeps one cache for the calls of an application (#336)", async () => {
		class Read extends useCaseOf({
			name: "Read",
			blueprint: blueprintOf((ctx) => ({ key: ctx.string })),
			response: blueprintOf((ctx) => ({ calls: ctx.integer })),
			dependencies: { cache: Cache },
		}) {
			static calls = 0;
			override async execute({ cache = this.dependencies.cache } = {}) {
				return {
					calls: await cache.remember(this.input.key, { ttl: 60 }, () => {
						return ++Read.calls;
					}),
				};
			}
		}
		const App = applicationOf({
			name: "cached",
			useCases: { Read },
			services: { cache: memoryCacheService() },
		});
		const run = () => new App.useCases.Read({ key: "k" }).execute();
		const [first, second] = await Promise.all([run(), run()]);
		const third = await run();
		expect([first, second, third].map((result) => result.calls)).toEqual([
			1, 1, 1,
		]);
	});
});
