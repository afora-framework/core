import { storageOf } from "./storage";
import type { StorageWithUploads } from "./types";

/** The storage of `memoryStorage`: the contract, and the keys it holds. */
export interface MemoryStorage extends StorageWithUploads {
	/** The keys stored, sorted. */
	keys(): string[];
}

/**
 * A storage in memory, for tests and development: nothing leaves the
 * process, and each call makes an empty one. `get` gives a copy, so a
 * caller cannot change what is stored. `url` gives `undefined`.
 */
export function memoryStorage(): MemoryStorage {
	const objects = new Map<string, { bytes: Uint8Array; type: string }>();
	const storage = storageOf({
		name: "memory",
		async put(key, body, contentType) {
			const bytes = new Uint8Array(await body.arrayBuffer());
			objects.set(key, { bytes, type: contentType });
		},
		async get(key) {
			const found = objects.get(key);
			return found === undefined
				? undefined
				: new Blob([found.bytes.slice()], { type: found.type });
		},
		async delete(key) {
			objects.delete(key);
		},
		async exists(key) {
			return objects.has(key);
		},
	});
	return Object.freeze({ ...storage, keys: () => [...objects.keys()].sort() });
}
