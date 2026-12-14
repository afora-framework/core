import { describe, expect, it, test } from "bun:test";
import {
	InvalidStorageDeclaration,
	InvalidStorageKey,
	type StorageService,
	StorageTransportFailed,
	storageOf,
} from "@afora/storage";
import { storageContract } from "@afora/storage/testing";

/**
 * A backend written for the test, unlike the others: objects are held as
 * base64 text in a plain object keyed by the reversed key, and its URLs
 * are public ones of a made-up CDN. It passes the same kit.
 */
function textVault(): StorageService {
	const vault: Record<string, { data: string; type: string }> =
		Object.create(null);
	const slot = (key: string) => [...key].reverse().join("");
	const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
	const decode = (text: string) =>
		Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
	return storageOf({
		name: "textVault",
		async put(key, body, contentType) {
			vault[slot(key)] = {
				data: encode(new Uint8Array(await body.arrayBuffer())),
				type: contentType,
			};
		},
		async get(key) {
			const found = vault[slot(key)];
			return found && new Blob([decode(found.data)], { type: found.type });
		},
		async delete(key) {
			delete vault[slot(key)];
		},
		async exists(key) {
			return slot(key) in vault;
		},
		async url(key, expiresIn) {
			return `https://cdn.example.net/${key}?ttl=${expiresIn}`;
		},
	});
}

storageContract(
	{ describe, it, expect },
	{ name: "a fictitious backend", create: textVault },
);

describe("storageOf", () => {
	test("the key is checked before the backend runs (#331)", async () => {
		let calls = 0;
		const storage = storageOf({
			name: "spy",
			put: async () => void calls++,
			get: async () => {
				calls++;
				return undefined;
			},
			delete: async () => void calls++,
			exists: async () => {
				calls++;
				return false;
			},
		});
		await expect(storage.put("../x", new Blob(["x"]))).rejects.toBeInstanceOf(
			InvalidStorageKey,
		);
		await expect(storage.get("/x")).rejects.toBeInstanceOf(InvalidStorageKey);
		await expect(storage.delete("a\\b")).rejects.toBeInstanceOf(
			InvalidStorageKey,
		);
		await expect(storage.exists("a\u0000")).rejects.toBeInstanceOf(
			InvalidStorageKey,
		);
		expect(calls).toBe(0);
	});

	test("an error of the backend becomes StorageTransportFailed with its code, never its message (#331)", async () => {
		const storage = storageOf({
			name: "broken",
			put: async () => {
				throw Object.assign(new Error("secret path /home/me"), {
					code: "EACCES",
				});
			},
			get: async () => {
				throw new TypeError("token=abc");
			},
			delete: async () => {},
			exists: async () => false,
		});
		const put = await storage.put("a", new Blob([])).catch((error) => error);
		expect(put).toBeInstanceOf(StorageTransportFailed);
		expect(put.details).toEqual({ backend: "broken", detail: "EACCES" });
		const get = await storage.get("a").catch((error) => error);
		expect(get.details).toEqual({ backend: "broken", detail: "TypeError" });
		expect(JSON.stringify(get.details)).not.toContain("abc");
	});

	test("a backend without a method, or a name that is not an identifier, is refused (#331)", () => {
		expect(() =>
			storageOf({ name: "x" } as unknown as Parameters<typeof storageOf>[0]),
		).toThrow(InvalidStorageDeclaration);
		expect(() =>
			storageOf({
				name: "not a name",
				put: async () => {},
				get: async () => undefined,
				delete: async () => {},
				exists: async () => false,
			}),
		).toThrow(InvalidStorageDeclaration);
	});
});
