/**
 * The parts of a JSON Web Signature (RFC 7515) and its check with a public
 * key, on Web Crypto alone, so it runs on Bun, Node, Workers and browsers.
 * Nothing here reads a secret: an HMAC is never a public key's algorithm, so a
 * token cannot be made with what a provider publishes.
 */

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/** `bytes` in base64url, without padding. @internal */
export function base64url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/** The bytes `text` holds in base64url; `undefined` when it is not. @internal */
export function bytesOf(text: string): Uint8Array<ArrayBuffer> | undefined {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) return undefined;
	try {
		const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		return undefined;
	}
}

/** The object `part` holds as JSON in base64url; `undefined` when it does not. @internal */
export function jsonOf(part: string): Record<string, unknown> | undefined {
	const bytes = bytesOf(part);
	if (!bytes) return undefined;
	try {
		const value: unknown = JSON.parse(decoder.decode(bytes));
		return typeof value === "object" && value !== null && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
}

/** The algorithms a public key checks here: none is an HMAC, and none is `none`. */
const ALGORITHMS = {
	RS256: { kty: "RSA", name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
	RS384: { kty: "RSA", name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" },
	RS512: { kty: "RSA", name: "RSASSA-PKCS1-v1_5", hash: "SHA-512" },
	PS256: { kty: "RSA", name: "RSA-PSS", hash: "SHA-256", saltLength: 32 },
	PS384: { kty: "RSA", name: "RSA-PSS", hash: "SHA-384", saltLength: 48 },
	PS512: { kty: "RSA", name: "RSA-PSS", hash: "SHA-512", saltLength: 64 },
	ES256: { kty: "EC", name: "ECDSA", hash: "SHA-256", crv: "P-256" },
	ES384: { kty: "EC", name: "ECDSA", hash: "SHA-384", crv: "P-384" },
	ES512: { kty: "EC", name: "ECDSA", hash: "SHA-512", crv: "P-521" },
} as const;

/** An algorithm of a public key. @internal */
export type PublicKeyAlgorithm = keyof typeof ALGORITHMS;

/** The least bytes of the modulus of an RSA key: 2048 bits (RFC 7518, 3.3). */
const MIN_MODULUS = 256;

/** A JSON Web Key, as a provider publishes it. @internal */
export type PublicJwk = Readonly<Record<string, unknown>>;

const isText = (value: unknown): value is string =>
	typeof value === "string" && value !== "";

/** Only the public numbers of `jwk`, when it is a key that signs with `alg`. */
function publicPartOf(
	jwk: PublicJwk,
	alg: PublicKeyAlgorithm,
): Readonly<Record<string, string>> | undefined {
	const algorithm = ALGORITHMS[alg];
	if (
		jwk.kty !== algorithm.kty ||
		(jwk.use !== undefined && jwk.use !== "sig") ||
		(jwk.alg !== undefined && jwk.alg !== alg) ||
		(jwk.key_ops !== undefined &&
			!(Array.isArray(jwk.key_ops) && jwk.key_ops.includes("verify")))
	) {
		return undefined;
	}
	if (algorithm.kty === "EC") {
		const { crv, x, y } = jwk;
		return crv === algorithm.crv && isText(x) && isText(y)
			? { kty: "EC", crv: algorithm.crv, x, y }
			: undefined;
	}
	const { n, e } = jwk;
	if (!isText(n) || !isText(e)) return undefined;
	const modulus = bytesOf(n);
	const zeros = modulus?.findIndex((byte) => byte !== 0) ?? -1;
	return modulus && zeros >= 0 && modulus.length - zeros >= MIN_MODULUS
		? { kty: "RSA", n, e }
		: undefined;
}

/** A compact JWS, split and read, whose signature was not checked yet. @internal */
export interface UncheckedJws {
	readonly alg: PublicKeyAlgorithm;
	readonly kid: string | undefined;
	readonly typ: unknown;
	readonly signing: string;
	readonly payload: string;
	readonly signature: Uint8Array<ArrayBuffer>;
}

/**
 * Splits a compact JWS whose algorithm is one of `allowed`; `undefined` for
 * any other, and for one that names an extension (`crit`), as none is known.
 * @internal
 */
export function readJws(
	token: unknown,
	allowed: readonly PublicKeyAlgorithm[],
): UncheckedJws | undefined {
	if (typeof token !== "string") return undefined;
	const parts = token.split(".");
	if (parts.length !== 3) return undefined;
	const [head, payload, sign] = parts as [string, string, string];
	const header = jsonOf(head);
	const signature = bytesOf(sign);
	const alg = allowed.find((name) => name === header?.alg);
	if (
		!header ||
		alg === undefined ||
		!signature ||
		// One encoding of a signature: no unused bits, no padding.
		base64url(signature) !== sign ||
		Object.hasOwn(header, "crit") ||
		(header.kid !== undefined && typeof header.kid !== "string")
	) {
		return undefined;
	}
	return {
		alg,
		kid: header.kid as string | undefined,
		typ: header.typ,
		signing: `${head}.${payload}`,
		payload,
		signature,
	};
}

/**
 * The key of `keys` that `jws` names: by `kid`, or the only one that signs
 * with its algorithm when it names none. `undefined` when no key, or more than
 * one, could be meant. @internal
 */
export function keyFor(
	jws: UncheckedJws,
	keys: readonly PublicJwk[],
): PublicJwk | undefined {
	const fit = keys.filter(
		(key) =>
			(jws.kid === undefined || key.kid === jws.kid) &&
			publicPartOf(key, jws.alg) !== undefined,
	);
	return fit.length === 1 ? fit[0] : undefined;
}

/** Whether the signature of `jws` was made with the private part of `jwk`. @internal */
export async function isSignedBy(
	jws: UncheckedJws,
	jwk: PublicJwk,
): Promise<boolean> {
	const key = publicPartOf(jwk, jws.alg);
	if (!key) return false;
	const algorithm = ALGORITHMS[jws.alg];
	const { name, hash } = algorithm;
	try {
		const imported = await crypto.subtle.importKey(
			"jwk",
			key,
			algorithm.kty === "EC"
				? { name, namedCurve: algorithm.crv }
				: { name, hash },
			false,
			["verify"],
		);
		return await crypto.subtle.verify(
			"saltLength" in algorithm
				? { name, saltLength: algorithm.saltLength }
				: { name, hash },
			imported,
			jws.signature,
			encoder.encode(jws.signing),
		);
	} catch {
		// Numbers that are no key: the runtime refuses to import them.
		return false;
	}
}
