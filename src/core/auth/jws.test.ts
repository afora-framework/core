import { describe, expect, test } from "bun:test";
import {
	base64url,
	isSignedBy,
	keyFor,
	type PublicJwk,
	type PublicKeyAlgorithm,
	readJws,
} from "./jws";

// The examples of RFC 7520 (JOSE Cookbook), section 4, with the keys of its
// section 3, and that of RFC 7515, A.3, for ES256, which 7520 does not have.
const RSA: PublicJwk = {
	kty: "RSA",
	kid: "bilbo.baggins@hobbiton.example",
	use: "sig",
	n: "n4EPtAOCc9AlkeQHPzHStgAbgs7bTZLwUBZdR8_KuKPEHLd4rHVTeT-O-XV2jRojdNhxJWTDvNd7nqQ0VEiZQHz_AJmSCpMaJMRBSFKrKb2wqVwGU_NsYOYL-QtiWN2lbzcEe6XC0dApr5ydQLrHqkHHig3RBordaZ6Aj-oBHqFEHYpPe7Tpe-OfVfHd1E6cS6M1FZcD1NNLYD5lFHpPI9bTwJlsde3uhGqC0ZCuEHg8lhzwOHrtIQbS0FVbb9k3-tVTU4fg_3L_vniUFAKwuCLqKnS2BYwdq_mzSnbLY7h_qixoR7jig3__kRhuaxwUkRz5iaiQkqgc5gHdrNP5zw",
	e: "AQAB",
};
const EC: PublicJwk = {
	kty: "EC",
	kid: "bilbo.baggins@hobbiton.example",
	use: "sig",
	crv: "P-521",
	x: "AHKZLLOsCOzz5cY97ewNUajB957y-C-U88c3v13nmGZx6sYl_oJXu9A5RkTKqjqvjyekWF-7ytDyRXYgCF5cj0Kt",
	y: "AdymlHvOiLxXkEhayXQnNCvDX4h9htZaCJN34kfmC6pV5OhQHiraVySsUdaQkAgDPrwQrJmbnX9cwlGfP-HqHZR1",
};
const P256: PublicJwk = {
	kty: "EC",
	crv: "P-256",
	x: "f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU",
	y: "x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0",
};
const RS256 =
	"eyJhbGciOiJSUzI1NiIsImtpZCI6ImJpbGJvLmJhZ2dpbnNAaG9iYml0b24uZXhhbXBsZSJ9.SXTigJlzIGEgZGFuZ2Vyb3VzIGJ1c2luZXNzLCBGcm9kbywgZ29pbmcgb3V0IHlvdXIgZG9vci4gWW91IHN0ZXAgb250byB0aGUgcm9hZCwgYW5kIGlmIHlvdSBkb24ndCBrZWVwIHlvdXIgZmVldCwgdGhlcmXigJlzIG5vIGtub3dpbmcgd2hlcmUgeW91IG1pZ2h0IGJlIHN3ZXB0IG9mZiB0by4.MRjdkly7_-oTPTS3AXP41iQIGKa80A0ZmTuV5MEaHoxnW2e5CZ5NlKtainoFmKZopdHM1O2U4mwzJdQx996ivp83xuglII7PNDi84wnB-BDkoBwA78185hX-Es4JIwmDLJK3lfWRa-XtL0RnltuYv746iYTh_qHRD68BNt1uSNCrUCTJDt5aAE6x8wW1Kt9eRo4QPocSadnHXFxnt8Is9UzpERV0ePPQdLuW3IS_de3xyIrDaLGdjluPxUAhb6L2aXic1U12podGU0KLUQSE_oI-ZnmKJ3F4uOZDnd6QZWJushZ41Axf_fcIe8u9ipH84ogoree7vjbU5y18kDquDg";
const PS384 =
	"eyJhbGciOiJQUzM4NCIsImtpZCI6ImJpbGJvLmJhZ2dpbnNAaG9iYml0b24uZXhhbXBsZSJ9.SXTigJlzIGEgZGFuZ2Vyb3VzIGJ1c2luZXNzLCBGcm9kbywgZ29pbmcgb3V0IHlvdXIgZG9vci4gWW91IHN0ZXAgb250byB0aGUgcm9hZCwgYW5kIGlmIHlvdSBkb24ndCBrZWVwIHlvdXIgZmVldCwgdGhlcmXigJlzIG5vIGtub3dpbmcgd2hlcmUgeW91IG1pZ2h0IGJlIHN3ZXB0IG9mZiB0by4.cu22eBqkYDKgIlTpzDXGvaFfz6WGoz7fUDcfT0kkOy42miAh2qyBzk1xEsnk2IpN6-tPid6VrklHkqsGqDqHCdP6O8TTB5dDDItllVo6_1OLPpcbUrhiUSMxbbXUvdvWXzg-UD8biiReQFlfz28zGWVsdiNAUf8ZnyPEgVFn442ZdNqiVJRmBqrYRXe8P_ijQ7p8Vdz0TTrxUeT3lm8d9shnr2lfJT8ImUjvAA2Xez2Mlp8cBE5awDzT0qI0n6uiP1aCN_2_jLAeQTlqRHtfa64QQSUmFAAjVKPbByi7xho0uTOcbH510a6GYmJUAfmWjwZ6oD4ifKo8DYM-X72Eaw";
const ES512 =
	"eyJhbGciOiJFUzUxMiIsImtpZCI6ImJpbGJvLmJhZ2dpbnNAaG9iYml0b24uZXhhbXBsZSJ9.SXTigJlzIGEgZGFuZ2Vyb3VzIGJ1c2luZXNzLCBGcm9kbywgZ29pbmcgb3V0IHlvdXIgZG9vci4gWW91IHN0ZXAgb250byB0aGUgcm9hZCwgYW5kIGlmIHlvdSBkb24ndCBrZWVwIHlvdXIgZmVldCwgdGhlcmXigJlzIG5vIGtub3dpbmcgd2hlcmUgeW91IG1pZ2h0IGJlIHN3ZXB0IG9mZiB0by4.AE_R_YZCChjn4791jSQCrdPZCNYqHXCTZH0-JZGYNlaAjP2kqaluUIIUnC9qvbu9Plon7KRTzoNEuT4Va2cmL1eJAQy3mtPBu_u_sDDyYjnAMDxXPn7XrT0lw-kvAD890jl8e2puQens_IEKBpHABlsbEPX6sFY8OcGDqoRuBomu9xQ2";
const HS256 =
	"eyJhbGciOiJIUzI1NiIsImtpZCI6IjAxOGMwYWU1LTRkOWItNDcxYi1iZmQ2LWVlZjMxNGJjNzAzNyJ9.SXTigJlzIGEgZGFuZ2Vyb3VzIGJ1c2luZXNzLCBGcm9kbywgZ29pbmcgb3V0IHlvdXIgZG9vci4gWW91IHN0ZXAgb250byB0aGUgcm9hZCwgYW5kIGlmIHlvdSBkb24ndCBrZWVwIHlvdXIgZmVldCwgdGhlcmXigJlzIG5vIGtub3dpbmcgd2hlcmUgeW91IG1pZ2h0IGJlIHN3ZXB0IG9mZiB0by4.s0h6KThzkfBBBkLspW1h84VsJZFTsPPqMDA7g1Md7p0";
const ES256 =
	"eyJhbGciOiJFUzI1NiJ9.eyJpc3MiOiJqb2UiLA0KICJleHAiOjEzMDA4MTkzODAsDQogImh0dHA6Ly9leGFtcGxlLmNvbS9pc19yb290Ijp0cnVlfQ.DtEhU3ljbEg8L38VWAfUAqOyKAM6-Xx-F4GawxaepmXFCgfTjDxw5djxLa8ISlSApmWQxfKTUJqPP3-Kg6NU1Q";
const ALL: readonly PublicKeyAlgorithm[] = ["RS256", "PS384", "ES256", "ES512"];

async function verified(
	token: string,
	keys: readonly PublicJwk[],
	allowed = ALL,
): Promise<boolean> {
	const jws = readJws(token, allowed);
	const key = jws && keyFor(jws, keys);
	return jws !== undefined && key !== undefined && isSignedBy(jws, key);
}

const encoded = (value: object) =>
	base64url(new TextEncoder().encode(JSON.stringify(value)));

describe("a JSON Web Signature, checked with a public key (#340)", () => {
	test.each([
		["RS256 (4.1)", RS256, RSA],
		["PS384 (4.2)", PS384, RSA],
		["ES512 (4.3)", ES512, EC],
		["ES256 (RFC 7515, A.3)", ES256, P256],
	])("passes the vector %s (#340)", async (_, token, key) => {
		expect(await verified(token, [key])).toBe(true);
		const [head, body, sign] = token.split(".") as [string, string, string];
		const changed = `${body.startsWith("A") ? "B" : "A"}${body.slice(1)}`;
		expect(await verified(`${head}.${changed}.${sign}`, [key])).toBe(false);
		const flipped = `${sign.startsWith("A") ? "B" : "A"}${sign.slice(1)}`;
		expect(await verified(`${head}.${body}.${flipped}`, [key])).toBe(false);
	});

	test("refuses the HMAC vector (4.4), whatever key is offered (#340)", async () => {
		const secret = {
			kty: "oct",
			k: "hJtXIZ2uSN5kbQfbtTNWbpdmhkV8FJG-Onbc6mxCcYg",
		};
		expect(await verified(HS256, [secret])).toBe(false);
		expect(readJws(HS256, ALL)).toBeUndefined();
	});

	test("refuses alg none, and an algorithm that is not allowed (#340)", async () => {
		const [, body, sign] = RS256.split(".") as [string, string, string];
		for (const alg of ["none", "None", "HS256", "toString", undefined]) {
			expect(
				readJws(`${encoded({ alg })}.${body}.${sign}`, ALL),
			).toBeUndefined();
			expect(readJws(`${encoded({ alg })}.${body}.`, ALL)).toBeUndefined();
		}
		expect(await verified(RS256, [RSA], ["ES256"])).toBe(false);
	});

	test("takes the key the token names, and none in its place (#340)", async () => {
		expect(await verified(RS256, [{ ...RSA, kid: "other" }])).toBe(false);
		// Without a kid, only when a single key could be meant.
		expect(await verified(ES256, [RSA, P256])).toBe(true);
		expect(await verified(ES256, [P256, { ...P256, kid: "b" }])).toBe(false);
	});

	test("refuses a key of another use, algorithm, type or curve, and a short one (#340)", async () => {
		expect(await verified(RS256, [{ ...RSA, use: "enc" }])).toBe(false);
		expect(await verified(RS256, [{ ...RSA, alg: "PS256" }])).toBe(false);
		expect(await verified(RS256, [{ ...RSA, key_ops: ["sign"] }])).toBe(false);
		expect(await verified(RS256, [{ ...EC }])).toBe(false);
		expect(await verified(ES256, [{ ...P256, crv: "P-521" }])).toBe(false);
		expect(await verified(ES256, [{ ...P256, x: "AAAA" }])).toBe(false);
		const { publicKey, privateKey } = (await crypto.subtle.generateKey(
			{
				name: "RSASSA-PKCS1-v1_5",
				modulusLength: 1024,
				publicExponent: new Uint8Array([1, 0, 1]),
				hash: "SHA-256",
			},
			true,
			["sign", "verify"],
		)) as CryptoKeyPair;
		const signing = `${encoded({ alg: "RS256" })}.${encoded({})}`;
		const sign = new Uint8Array(
			await crypto.subtle.sign(
				"RSASSA-PKCS1-v1_5",
				privateKey,
				new TextEncoder().encode(signing),
			),
		);
		const { kty, n, e } = await crypto.subtle.exportKey("jwk", publicKey);
		expect(
			await verified(`${signing}.${base64url(sign)}`, [{ kty, n, e }]),
		).toBe(false);
	});

	test("refuses an extension it does not know, and what is no compact JWS (#340)", () => {
		const [, body, sign] = RS256.split(".") as [string, string, string];
		const crit = encoded({ alg: "RS256", crit: ["exp"], exp: 1 });
		expect(readJws(`${crit}.${body}.${sign}`, ALL)).toBeUndefined();
		for (const token of ["", "a.b", `${RS256}.x`, `${RS256}=`, 7, undefined]) {
			expect(readJws(token, ALL)).toBeUndefined();
		}
	});

	test("imports nothing of node: (#340)", async () => {
		const source = await Bun.file(`${import.meta.dir}/jws.ts`).text();
		expect(source).not.toMatch(/from "|require\(|node:|\bBuffer/);
	});
});
