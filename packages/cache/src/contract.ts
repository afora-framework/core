import {
	ExceptionLayers,
	exceptionOf,
	type ServiceFactory,
	type ServiceScope,
} from "@afora/core";
import { type ContractRunner, serviceContract } from "@afora/core/testing";
import {
	InvalidCacheKey,
	InvalidCacheRequest,
	InvalidCacheValue,
} from "./exceptions";
import type { CacheService } from "./types";

/** What {@link cacheContract} takes besides the runner. */
export interface CacheContractSettings<
	Service extends CacheService = CacheService,
> {
	/** Names the suite: `service contract (<name>)`. */
	readonly name?: string;
	/** The name of the service catalog entry, when `create` is made by `serviceFactoryOf`. */
	readonly use?: string;
	/** Makes a cache, as an application would bind it. */
	readonly create: ServiceFactory<Service>;
	/**
	 * Lets `seconds` pass for the cache: a controlled clock moves at once. By
	 * default it waits, as a real server needs.
	 */
	readonly advance?: (seconds: number) => unknown;
	/** What `create` gets besides a silent logger, no context and no principal. */
	readonly scope?: Partial<ServiceScope>;
}

const wait = (seconds: number) =>
	new Promise((done) => setTimeout(done, seconds * 1000 + 100));

/** A failure of the kit, with a message that says what to do. */
class CacheContractFailure extends Error {
	override readonly name = "CacheContractFailure";
}

/** Awaits `run` and checks it throws an instance of `type`. */
async function throwsOf(
	where: string,
	type: abstract new (...args: never[]) => unknown,
	run: () => unknown,
): Promise<void> {
	try {
		await run();
	} catch (error) {
		if (error instanceof type) return;
		throw new CacheContractFailure(
			`"${where}": threw ${error instanceof Error ? error.name : "a value"}, not ${type.name}.`,
		);
	}
	throw new CacheContractFailure(`"${where}": did not throw ${type.name}.`);
}

/** A key of its own for each case, so a shared store holds no key of another run. */
const keyOf = () => `kit:${crypto.randomUUID()}`;

/** What the `produce` of a case throws; the kit's services speak of the layer `service`. */
const NoValue = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "NoValue",
	message: () => "no value",
});

/** A promise and the function that settles it. */
function gate() {
	let open!: () => void;
	const opened = new Promise<void>((done) => {
		open = done;
	});
	return { open, opened };
}

const TTL = { ttl: 60 };

const nothing = () => {};
const silent = { debug: nothing, info: nothing, warn: nothing, error: nothing };

/**
 * The contract test kit of a cache, built on `serviceContract` of
 * `@afora/core/testing`: what is set is got back, a miss is told apart from a
 * stored `null`, an entry expires at its `ttl`, what is not JSON is refused,
 * and `remember` produces once for the calls that run together.
 *
 * @experimental
 */
export function cacheContract<Service extends CacheService>(
	runner: ContractRunner,
	factory: ServiceFactory<Service> | CacheContractSettings<Service>,
): void {
	const settings: CacheContractSettings<Service> =
		typeof factory === "function" ? { create: factory } : factory;
	const advance = settings.advance ?? wait;

	type Case = {
		readonly name: string;
		run(cache: Service, expect: ContractRunner["expect"]): unknown;
	};
	const cases: Case[] = [
		{
			name: "a value comes back as it was set, and a miss is not a stored null (#336)",
			async run(cache, expect) {
				const key = keyOf();
				expect(await cache.get(key)).toBe(undefined);
				expect(await cache.has(key)).toBe(false);
				await cache.set(key, null, TTL);
				expect(await cache.get(key)).toBe(null);
				expect(await cache.has(key)).toBe(true);
				const value = {
					text: "olá 👋\n",
					list: [1, 2.5, -3, true, false, null, {}],
					nested: { "a b": [[]] },
				};
				await cache.set(key, value, TTL);
				expect(await cache.get(key)).toEqual(value);
				await cache.delete(key);
			},
		},
		{
			name: "a key `__proto__` in a value comes back as data, and changes no prototype (#336)",
			async run(cache, expect) {
				const key = keyOf();
				await cache.set(
					key,
					JSON.parse('{"__proto__":{"admin":true},"constructor":1}'),
					TTL,
				);
				const found = (await cache.get(key)) as Record<string, unknown>;
				expect(Object.getPrototypeOf(found) === Object.prototype).toBe(true);
				expect(Object.hasOwn(found, "__proto__")).toBe(true);
				expect(found.admin).toBe(undefined);
				expect(({} as Record<string, unknown>).admin).toBe(undefined);
				await cache.delete(key);
			},
		},
		{
			name: "delete removes the entry, and does nothing on a missing one (#336)",
			async run(cache, expect) {
				const key = keyOf();
				await cache.set(key, 1, TTL);
				await cache.delete(key);
				expect(await cache.get(key)).toBe(undefined);
				expect(await cache.has(key)).toBe(false);
				await cache.delete(key);
			},
		},
		{
			name: "keys that differ in case, in their last byte or in the form of a letter keep their own values (#336)",
			async run(cache, expect) {
				const key = keyOf();
				const long = keyOf().padEnd(511, "x");
				for (const [one, other] of [
					[`${key}:a`, `${key}:A`],
					[`${long}1`, `${long}2`],
					// "é" as one code point and as two.
					[`${key}:\u00e9`, `${key}:e\u0301`],
				] as const) {
					await cache.set(one, "one", TTL);
					await cache.set(other, "other", TTL);
					expect(await cache.get(one)).toBe("one");
					expect(await cache.get(other)).toBe("other");
					await cache.delete(one);
					expect(await cache.get(other)).toBe("other");
					await cache.delete(other);
				}
			},
		},
		{
			name: "remember calls that run together on two keys produce one value for each (#336)",
			async run(cache, expect) {
				const keys = [keyOf(), keyOf()];
				expect(
					await Promise.all(
						keys.map((key) => cache.remember(key, TTL, async () => key)),
					),
				).toEqual(keys);
				for (const key of keys) {
					expect(await cache.get(key)).toBe(key);
					await cache.delete(key);
				}
			},
		},
		{
			name: "a stored 0, empty text, false or null is a hit for remember (#336)",
			async run(cache, expect) {
				for (const value of [0, "", false, null]) {
					const key = keyOf();
					let calls = 0;
					const produce = () => {
						calls++;
						return value;
					};
					expect(await cache.remember(key, TTL, produce)).toBe(value);
					expect(await cache.remember(key, TTL, produce)).toBe(value);
					expect(calls).toBe(1);
					await cache.delete(key);
				}
			},
		},
		{
			name: "what is stored is not changed by changing the object, and -0 is refused (#336)",
			async run(cache, expect) {
				const key = keyOf();
				const value = { list: [1] };
				await cache.set(key, value, TTL);
				value.list.push(2);
				expect(await cache.get(key)).toEqual({ list: [1] });
				await throwsOf("set of -0", InvalidCacheValue, () =>
					cache.set(key, -0, TTL),
				);
				await cache.delete(key);
			},
		},
		{
			name: "what would not come back from JSON as it is is refused, and nothing is stored (#336)",
			async run(cache, expect) {
				const key = keyOf();
				const cycle: Record<string, unknown> = {};
				cycle.self = cycle;
				class Box {
					readonly value = 1;
				}
				for (const value of [
					undefined,
					new Date(0),
					new Map([["a", 1]]),
					new Set([1]),
					{ a: undefined },
					[undefined],
					// biome-ignore lint/suspicious/noSparseArray: a hole that a property makes up for
					Object.assign([1, , 3], { note: "x" }),
					// biome-ignore lint/suspicious/noSparseArray: the hole under test
					[1, , 3],
					Number.NaN,
					Number.POSITIVE_INFINITY,
					1n,
					() => 1,
					{ [Symbol("s")]: 1 },
					new Box(),
					new Uint8Array(1),
					cycle,
				]) {
					await throwsOf("set", InvalidCacheValue, () =>
						cache.set(key, value, TTL),
					);
				}
				expect(await cache.has(key)).toBe(false);
			},
		},
		{
			name: "a ttl that is not a whole number of seconds, 1 or more, is refused (#336)",
			async run(cache) {
				const key = keyOf();
				for (const ttl of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
					await throwsOf(`ttl ${ttl}`, InvalidCacheRequest, () =>
						cache.set(key, 1, { ttl }),
					);
					await throwsOf(`remember with ttl ${ttl}`, InvalidCacheRequest, () =>
						cache.remember(key, { ttl }, () => 1),
					);
				}
				await throwsOf("no options", InvalidCacheRequest, () =>
					cache.set(key, 1, undefined as never),
				);
			},
		},
		{
			name: "a key that is empty, too long or with a control character is refused by every method (#336)",
			async run(cache) {
				for (const key of [
					"",
					"a".repeat(513),
					"é".repeat(257),
					"a\nb",
					"a\u0000",
					"a\u007f",
					"a\u0085",
					"a\ud800",
					1 as unknown as string,
				]) {
					for (const [method, run] of [
						["get", () => cache.get(key)],
						["set", () => cache.set(key, 1, TTL)],
						["delete", () => cache.delete(key)],
						["has", () => cache.has(key)],
						["remember", () => cache.remember(key, TTL, () => 1)],
					] as const) {
						await throwsOf(method, InvalidCacheKey, run);
					}
				}
			},
		},
		{
			name: "ten remember calls on one missing key produce once, and each gets a copy (#336)",
			async run(cache, expect) {
				const key = keyOf();
				let calls = 0;
				const values = await Promise.all(
					Array.from({ length: 10 }, () =>
						cache.remember(key, TTL, async () => {
							calls++;
							return { calls };
						}),
					),
				);
				expect(calls).toBe(1);
				expect(values).toEqual(
					Array.from({ length: 10 }, () => ({ calls: 1 })),
				);
				expect(values[0] === values[1]).toBe(false);
				expect(await cache.remember(key, TTL, () => ({ calls: 9 }))).toEqual({
					calls: 1,
				});
				await cache.delete(key);
			},
		},
		{
			name: "a produce that throws stores nothing, rejects all who wait, and the next call tries again (#336)",
			async run(cache, expect) {
				const key = keyOf();
				let calls = 0;
				const failing = () => {
					calls++;
					throw new NoValue({ source: "cacheContract" });
				};
				const results = await Promise.allSettled([
					cache.remember(key, TTL, failing),
					cache.remember(key, TTL, failing),
				]);
				expect(calls).toBe(1);
				expect(results.map((result) => result.status)).toEqual([
					"rejected",
					"rejected",
				]);
				expect(await cache.has(key)).toBe(false);
				expect(await cache.remember(key, TTL, () => "now")).toBe("now");
				await cache.delete(key);
			},
		},
		{
			name: "remember refuses an undefined or non-JSON result, as set does (#336)",
			async run(cache, expect) {
				const key = keyOf();
				for (const value of [undefined, new Date(0)]) {
					await throwsOf("remember", InvalidCacheValue, () =>
						cache.remember(key, TTL, () => value),
					);
				}
				expect(await cache.has(key)).toBe(false);
			},
		},
		{
			name: "a value produced before a delete or a set is not stored after it (#336)",
			async run(cache, expect) {
				for (const write of ["delete", "set"] as const) {
					const key = keyOf();
					const started = gate();
					const release = gate();
					const old = cache.remember(key, TTL, async () => {
						started.open();
						await release.opened;
						return "old";
					});
					await started.opened;
					if (write === "delete") await cache.delete(key);
					else await cache.set(key, "newer", TTL);
					release.open();
					expect(await old).toBe("old");
					expect(await cache.get(key)).toBe(
						write === "delete" ? undefined : "newer",
					);
					await cache.delete(key);
				}
			},
		},
	];

	serviceContract(runner, {
		name: settings.name ?? "cache",
		key: "cache",
		create: settings.create,
		cases,
		failure: (cache) => cache.get(""),
		...(settings.use === undefined ? {} : { use: settings.use }),
		...(settings.scope === undefined ? {} : { scope: settings.scope }),
	});

	const made = () =>
		settings.create({
			name: "cache",
			context: undefined,
			principal: undefined,
			native: undefined,
			logger: silent,
			environment: () => {
				throw new CacheContractFailure(
					"The contract gives no environment: pass scope.environment.",
				);
			},
			...settings.scope,
		});
	// Apart from the cases, which run twice in one test of the shared checks:
	// against a real server the wait would pass the time limit of a runner.
	runner.describe(`cache expiry (${settings.name ?? "cache"})`, () => {
		runner.it(
			"an entry expires at its ttl and not before, and a second set gives it a new one (#336)",
			async () => {
				const cache = await made();
				const [key, replaced] = [keyOf(), keyOf()];
				await cache.set(key, "short", { ttl: 2 });
				await cache.set(replaced, "long", TTL);
				await cache.set(replaced, "short", { ttl: 2 });
				await advance(1);
				runner.expect(await cache.get(key)).toBe("short");
				await advance(1);
				runner.expect(await cache.get(key)).toBe(undefined);
				runner.expect(await cache.has(key)).toBe(false);
				runner.expect(await cache.has(replaced)).toBe(false);
			},
		);
		runner.it("what remember stored expires at its ttl (#336)", async () => {
			const cache = await made();
			const key = keyOf();
			await cache.remember(key, { ttl: 2 }, () => "first");
			await advance(2);
			runner.expect(await cache.has(key)).toBe(false);
			runner
				.expect(await cache.remember(key, TTL, () => "second"))
				.toBe("second");
			await cache.delete(key);
		});
	});
}
