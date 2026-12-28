import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { flagBucket, sha256Word } from "./sha256";

const first = (text: string) =>
	createHash("sha256").update(text).digest().readUInt32BE(0);

describe("sha256Word", () => {
	test("gives the first 32 bits of SHA-256, at every length (#373)", () => {
		for (let length = 0; length < 200; length++) {
			const text = "a".repeat(length);
			expect(sha256Word(text)).toBe(first(text));
		}
		for (const text of ["abc", "ção ✓ 😀", "x".repeat(5000)]) {
			expect(sha256Word(text)).toBe(first(text));
		}
	});
});

describe("flagBucket", () => {
	// Pinned: every instance and version must give these.
	test("is the same in every instance and version (#373)", () => {
		expect([
			flagBucket("newCheckout", "", "ana"),
			flagBucket("newCheckout", "", "bo"),
			flagBucket("newCheckout", "2", "ana"),
			flagBucket("theme", "", "ana"),
			flagBucket("newCheckout", "", "joão"),
		]).toEqual([3233, 8874, 217, 175, 6676]);
		for (const subject of ["ana", "bo", "joão"]) {
			expect(flagBucket("newCheckout", "s", subject)).toBe(
				first(`afora-flag:1:newCheckout:s:${subject}`) % 10_000,
			);
		}
	});
});
