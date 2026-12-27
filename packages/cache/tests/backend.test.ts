/** A second implementation, written by the test, and what `cacheOf` does when a backend fails. */
import { afterAll, beforeAll, describe, expect, it, test } from "bun:test";
import { type CacheBackend, CacheTransportFailed, cacheOf } from "@afora/cache";
import { cacheContract } from "@afora/cache/testing";
import { configure, type ILogger, resetRuntime } from "@afora/core";
import { manualClock } from "@afora/core/testing";

const clock = manualClock();
beforeAll(() => configure({ clock }));
afterAll(() => resetRuntime());

/** A store of rows that are only appended: the last of a key counts. */
function ledger(): CacheBackend {
	const rows: { key: string; text?: string; until: number }[] = [];
	const at = (key: string) => {
		const row = rows.findLast((candidate) => candidate.key === key);
		return row !== undefined && row.until > clock.now() ? row.text : undefined;
	};
	return {
		name: "ledger",
		get: async (key) => at(key),
		async set(key, text, ttl) {
			rows.push({ key, text, until: clock.now() + ttl * 1000 });
		},
		async delete(key) {
			rows.push({ key, until: 0 });
		},
		has: async (key) => at(key) !== undefined,
	};
}

cacheContract(
	{ describe, it, expect },
	{
		name: "a backend of the test",
		create: () => cacheOf(ledger()),
		advance: (seconds) => clock.advance({ seconds }),
	},
);

const SECRET = "secret-key-and-value";

/** A backend whose methods named in `broken` reject with the key and the value in their message. */
function broken(...methods: string[]) {
	const inner = ledger();
	const fail = () =>
		Promise.reject(
			Object.assign(new Error(`ECONNRESET while sending ${SECRET}`), {
				code: "ECONNRESET",
			}),
		);
	return Object.fromEntries(
		(["get", "set", "delete", "has"] as const).map((method) => [
			method,
			methods.includes(method) ? fail : inner[method],
		]),
	) as unknown as Omit<CacheBackend, "name">;
}

function recording() {
	const lines: [string, unknown][] = [];
	const write = (event: string, fields?: unknown) =>
		void lines.push([event, fields]);
	const logger: ILogger = {
		debug: write,
		info: write,
		warn: write,
		error: write,
	};
	return { lines, logger };
}

const errorOf = (run: Promise<unknown>) =>
	run.then(
		() => {
			throw new Error("did not throw");
		},
		(error: unknown) => error as InstanceType<typeof CacheTransportFailed>,
	);

describe("a backend that fails", () => {
	test("with failOpen, a read that fails calls produce and logs (#336)", async () => {
		const { lines, logger } = recording();
		const cache = cacheOf({ name: "down", ...broken("get") }).withLogger(
			logger,
		);
		expect(await cache.remember(SECRET, { ttl: 60 }, () => SECRET)).toBe(
			SECRET,
		);
		expect(lines).toEqual([
			[
				"cache.failed_open",
				{ backend: "down", operation: "get", code: "ECONNRESET" },
			],
		]);
	});

	test("with failOpen, a write that fails after produce still gives the value (#336)", async () => {
		const { lines, logger } = recording();
		const cache = cacheOf({ name: "down", ...broken("set") }, { logger });
		expect(await cache.remember("k", { ttl: 60 }, () => 1)).toBe(1);
		expect(lines).toHaveLength(1);
		expect(JSON.stringify(lines)).not.toContain(SECRET);
	});

	test("with failOpen off, remember throws CacheTransportFailed and does not produce on a failed read (#336)", async () => {
		let calls = 0;
		const read = cacheOf(
			{ name: "down", ...broken("get") },
			{ failOpen: false },
		);
		await expect(
			read.remember("k", { ttl: 60 }, () => ++calls),
		).rejects.toBeInstanceOf(CacheTransportFailed);
		expect(calls).toBe(0);
		const write = cacheOf(
			{ name: "down", ...broken("set") },
			{ failOpen: false },
		);
		await expect(
			write.remember("k", { ttl: 60 }, () => 1),
		).rejects.toBeInstanceOf(CacheTransportFailed);
	});

	test("an error says the operation and a code, never the key, the value or the message of the backend (#336)", async () => {
		const cache = cacheOf(
			{ name: "down", ...broken("get", "set", "delete", "has") },
			{ prefix: "app" },
		);
		for (const [operation, run] of [
			["get", () => cache.get(SECRET)],
			["set", () => cache.set(SECRET, SECRET, { ttl: 1 })],
			["delete", () => cache.delete(SECRET)],
			["has", () => cache.has(SECRET)],
		] as const) {
			const error = await errorOf(run());
			expect(error).toBeInstanceOf(CacheTransportFailed);
			expect(error.details).toEqual({
				backend: "down",
				operation,
				code: "ECONNRESET",
			});
			expect(error.message + JSON.stringify(error)).not.toContain(SECRET);
			expect(error.cause).toBeUndefined();
		}
	});

	test("the prefix is before every key the backend gets, whatever the key (#336)", async () => {
		const seen: string[] = [];
		const inner = ledger();
		const cache = cacheOf(
			{
				...inner,
				set: (key, text, ttl) => {
					seen.push(key);
					return inner.set(key, text, ttl);
				},
			},
			{ prefix: "app" },
		);
		for (const key of ["a", ":a", "../a", "other:a"]) {
			await cache.set(key, 1, { ttl: 1 });
		}
		expect(seen).toEqual(["app:a", "app::a", "app:../a", "app:other:a"]);
	});

	test("a delete asked while the value of remember is being written is applied after it (#336)", async () => {
		const inner = ledger();
		let release!: () => void;
		const writing = new Promise<void>((done) => {
			release = done;
		});
		let began!: () => void;
		const begun = new Promise<void>((done) => {
			began = done;
		});
		const cache = cacheOf({
			...inner,
			async set(key, text, ttl) {
				began();
				await writing;
				await inner.set(key, text, ttl);
			},
		});
		const remembered = cache.remember("k", { ttl: 60 }, () => "old");
		await begun;
		const deleted = cache.delete("k");
		release();
		await Promise.all([remembered, deleted]);
		expect(await cache.has("k")).toBe(false);
	});
});
