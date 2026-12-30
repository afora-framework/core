import { describe, expect, test } from "bun:test";
import { resetRuntime, withRuntime } from "@afora/core";
import {
	InvalidStorageKey,
	isStorageKey,
	keyOf,
	MEDIA_EXTENSIONS,
	storageKeyIssue,
} from "@afora/storage";
import { UNSAFE_KEYS } from "@afora/storage/testing";

describe("storage keys", () => {
	test("a key with `..`, an absolute path, a backslash or NUL is not a key (#331)", () => {
		for (const key of [
			"../a",
			"a/../b",
			"..",
			"/etc/passwd",
			"a\\b",
			"..\\..\\a",
			"a\u0000b",
		]) {
			expect(storageKeyIssue(key), JSON.stringify(key)).toBeString();
			expect(isStorageKey(key)).toBe(false);
		}
	});

	test("every key of the kit's list is refused, and each says why (#331)", () => {
		for (const [key, what] of UNSAFE_KEYS) {
			expect(storageKeyIssue(key), what).toBeString();
		}
		expect(UNSAFE_KEYS.length).toBeGreaterThanOrEqual(10);
	});

	test("a key is bounded: 1024 bytes in all, 255 characters a segment (#331)", () => {
		expect(isStorageKey("a".repeat(255))).toBe(true);
		expect(isStorageKey("a".repeat(256))).toBe(false);
		const long = Array.from({ length: 5 }, () => "a".repeat(200)).join("/");
		expect(long.length).toBe(1004);
		expect(isStorageKey(long)).toBe(true);
		expect(isStorageKey(`${long}/${"b".repeat(20)}`)).toBe(false);
	});

	test("a key is a relative path of safe segments (#331)", () => {
		for (const key of [
			"a",
			"avatars/u1.png",
			"users/u_1/2026-12-14/report.final.pdf",
			"01890000-0000-7000-8000-000000000001.jpg",
		]) {
			expect(storageKeyIssue(key), key).toBeUndefined();
		}
		for (const key of [
			"a/",
			"a//b",
			"./a",
			".env",
			"a/.git/config",
			"a.",
			"C:/x",
			"a:b",
			"é.txt",
			"a b",
			"a\nb",
			"CON",
			"lpt1.txt",
			"a%2F..",
			"a?b",
			"a#b",
		]) {
			expect(storageKeyIssue(key), key).toBeString();
		}
		expect(storageKeyIssue(42)).toBeString();
	});
});

const ID = "01890000-0000-7000-8000-000000000002";

describe("keyOf", () => {
	test("the id comes from the runtime's generator and the extension from the checked media type (#331)", () => {
		const key = withRuntime(
			{ idGenerator: () => "01890000-0000-7000-8000-000000000001" },
			() => keyOf("avatars", "image/png"),
		);
		expect(key).toBe("avatars/01890000-0000-7000-8000-000000000001.png");
	});

	test("a UUID v7 by default, a new one each call (#331)", () => {
		resetRuntime();
		const first = keyOf("files", "image/jpeg");
		const second = keyOf("files", "image/jpeg");
		expect(first).toMatch(
			/^files\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/,
		);
		expect(first).not.toBe(second);
	});

	test("the type's parameters and case are ignored; an unknown type gives no extension (#331)", () => {
		withRuntime({ idGenerator: () => ID }, () => {
			expect(keyOf("a", "Image/PNG; charset=x")).toBe(`a/${ID}.png`);
			expect(keyOf("a", "application/x-made-up")).toBe(`a/${ID}`);
			expect(keyOf("a")).toBe(`a/${ID}`);
			expect(keyOf("", "text/plain")).toBe(`${ID}.txt`);
		});
	});

	test("a type named like a member of Object gives no extension, not an error (#331)", () => {
		withRuntime({ idGenerator: () => ID }, () => {
			for (const type of [
				"constructor",
				"__proto__",
				"hasOwnProperty",
				"valueOf",
			]) {
				expect(keyOf("a", type)).toBe(`a/${ID}`);
			}
		});
	});

	test("the client's file name never reaches the key (#331)", () => {
		const file = new File(["x"], "../../etc/passwd.png", { type: "image/png" });
		const key = keyOf("uploads", file.type);
		expect(key).not.toContain("passwd");
		expect(key).not.toContain("..");
		expect(key.endsWith(".png")).toBe(true);
	});

	test("a prefix that is not a key throws InvalidStorageKey (#331)", () => {
		expect(() => keyOf("../up")).toThrow(InvalidStorageKey);
		expect(() => keyOf("/abs")).toThrow(InvalidStorageKey);
	});

	test("an mp4 or flac audio gets its extension", () => {
		expect(keyOf("a", "audio/mp4")).toEndWith(".m4a");
		expect(keyOf("a", "audio/flac")).toEndWith(".flac");
	});

	test("every extension of the table is a safe segment (#331)", () => {
		for (const extension of Object.values(MEDIA_EXTENSIONS)) {
			expect(isStorageKey(`id.${extension}`)).toBe(true);
		}
	});
});
