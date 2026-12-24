import { describe, expect, test } from "bun:test";
import {
	acceptedStep,
	base32Of,
	randomBase32,
	stepOf,
	totpOf,
	totpUriOf,
} from "./totp";

const seedOf = (length: number) =>
	base32Of(new TextEncoder().encode("1234567890".repeat(7).slice(0, length)));

describe("TOTP (#668)", () => {
	// RFC 6238, appendix B: 8 digits, steps of 30 seconds.
	test.each([
		[59, "94287082", "46119246", "90693936"],
		[1_111_111_109, "07081804", "68084774", "25091201"],
		[1_111_111_111, "14050471", "67062674", "99943326"],
		[1_234_567_890, "89005924", "91819424", "93441116"],
		[2_000_000_000, "69279037", "90698825", "38618901"],
		[20_000_000_000, "65353130", "77737706", "47863826"],
	])("the vectors of RFC 6238 at %d s (#668)", async (time, one, two, five) => {
		const step = stepOf(time * 1000);
		expect(await totpOf(seedOf(20), step, 8, "SHA-1")).toBe(one);
		expect(await totpOf(seedOf(32), step, 8, "SHA-256")).toBe(two);
		expect(await totpOf(seedOf(64), step, 8, "SHA-512")).toBe(five);
	});

	test("takes one step to each side, and none at or before the last used (#668)", async () => {
		const secret = randomBase32();
		const time = 1_800_000_000_000;
		const now = stepOf(time);
		const at = (step: number) => totpOf(secret, step);
		for (const step of [now - 1, now, now + 1]) {
			expect(await acceptedStep(secret, await at(step), time, 0)).toBe(step);
			expect(
				await acceptedStep(secret, await at(step), time, step),
			).toBeUndefined();
		}
		for (const step of [now - 2, now + 2]) {
			expect(
				await acceptedStep(secret, await at(step), time, 0),
			).toBeUndefined();
		}
		for (const code of ["", "12345", "1234567", "abcdef"]) {
			expect(await acceptedStep(secret, code, time, 0)).toBeUndefined();
		}
	});

	test("a secret has 160 bits, and its address escapes the names (#668)", () => {
		const secret = randomBase32();
		expect(secret).toMatch(/^[A-Z2-7]{32}$/);
		const uri = new URL(totpUriOf("A & B", "ana+x@x.dev", secret));
		expect(uri.searchParams.get("issuer")).toBe("A & B");
		expect(uri.searchParams.get("secret")).toBe(secret);
		expect(decodeURIComponent(uri.pathname)).toEndWith("A & B:ana+x@x.dev");
	});
});
