import { DateTime } from "@afora/core";
import { cacheOf } from "./cache";
import { InvalidCacheDeclaration } from "./exceptions";
import type { CacheOptions, CacheWithLogger } from "./types";

/** The options of {@link memoryCache}. */
export interface MemoryCacheOptions extends CacheOptions {
	/**
	 * The most entries kept; past it, the one written longest ago leaves.
	 *
	 * @default 10_000
	 */
	readonly maxEntries?: number;
}

/** The time of the runtime's clock, so that `manualClock` moves the expiry. */
const now = () => Date.parse(DateTime.now().value);

/**
 * A cache in the memory of the process: nothing is shared between processes,
 * and each call makes an empty one. Expiry follows the clock of the runtime.
 *
 * @throws {@link InvalidCacheDeclaration} for an option that cannot be used.
 * @experimental
 */
export function memoryCache(options: MemoryCacheOptions = {}): CacheWithLogger {
	const { maxEntries = 10_000 } = options;
	if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
		throw new InvalidCacheDeclaration({
			source: "memoryCache",
			details: { reason: "maxEntries is a whole number, 1 or more." },
		});
	}
	const entries = new Map<string, { text: string; until: number }>();
	const textAt = (key: string): string | undefined => {
		const entry = entries.get(key);
		if (entry === undefined) return undefined;
		if (entry.until > now()) return entry.text;
		entries.delete(key);
		return undefined;
	};
	return cacheOf(
		{
			name: "memory",
			get: async (key) => textAt(key),
			async set(key, text, ttl) {
				// Written again, it is the newest.
				entries.delete(key);
				if (entries.size >= maxEntries) {
					entries.delete(entries.keys().next().value as string);
				}
				entries.set(key, { text, until: now() + ttl * 1000 });
			},
			async delete(key) {
				entries.delete(key);
			},
			has: async (key) => textAt(key) !== undefined,
		},
		options,
	);
}
