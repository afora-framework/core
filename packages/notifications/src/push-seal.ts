/** RFC 8291 over `aes128gcm` of RFC 8188, with Web Crypto only. */

/** The most a push message holds: 4096 less the header, the tag and the end. */
export const MAX_PUSH_PAYLOAD = 3993;

type Bytes = Uint8Array<ArrayBuffer>;

const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;

const encoder = new TextEncoder();
const utf8 = (value: string): Bytes => new Uint8Array(encoder.encode(value));

export function fromBase64url(value: string): Bytes {
	const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
	return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function toBase64url(value: ArrayBuffer | Uint8Array): string {
	let binary = "";
	for (const byte of new Uint8Array(value)) binary += String.fromCharCode(byte);
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

function joined(...parts: Uint8Array[]): Bytes {
	const all = new Uint8Array(
		parts.reduce((size, part) => size + part.length, 0),
	);
	let at = 0;
	for (const part of parts) {
		all.set(part, at);
		at += part.length;
	}
	return all;
}

async function derived(
	material: ArrayBuffer | Bytes,
	salt: Bytes,
	info: Bytes,
	size: number,
): Promise<Bytes> {
	const key = await crypto.subtle.importKey("raw", material, "HKDF", false, [
		"deriveBits",
	]);
	return new Uint8Array(
		await crypto.subtle.deriveBits(
			{ name: "HKDF", hash: "SHA-256", salt, info },
			key,
			size * 8,
		),
	);
}

/** The pair and the salt of one message: new ones, unless a test gives them. */
export interface PushSealing {
	readonly salt: Bytes;
	readonly publicKey: CryptoKey;
	readonly privateKey: CryptoKey;
}

async function freshSealing(): Promise<PushSealing> {
	const pair = (await crypto.subtle.generateKey(CURVE, false, [
		"deriveBits",
	])) as CryptoKeyPair;
	return { salt: crypto.getRandomValues(new Uint8Array(16)), ...pair };
}

/**
 * The body of the request that only the device of `keys` reads. `plaintext`
 * is at most {@link MAX_PUSH_PAYLOAD} bytes. Rejects when the keys are not of
 * a device.
 */
export async function sealPush(
	plaintext: Uint8Array,
	keys: { readonly p256dh: string; readonly auth: string },
	sealing?: PushSealing,
): Promise<Bytes> {
	const { salt, publicKey, privateKey } = sealing ?? (await freshSealing());
	const theirs = fromBase64url(keys.p256dh);
	const secret = await crypto.subtle.deriveBits(
		{
			name: "ECDH",
			public: await crypto.subtle.importKey("raw", theirs, CURVE, false, []),
		},
		privateKey,
		256,
	);
	const ours = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
	const material = await derived(
		secret,
		fromBase64url(keys.auth),
		joined(utf8("WebPush: info\0"), theirs, ours),
		32,
	);
	const key = await crypto.subtle.importKey(
		"raw",
		await derived(material, salt, utf8("Content-Encoding: aes128gcm\0"), 16),
		"AES-GCM",
		false,
		["encrypt"],
	);
	const sealed = await crypto.subtle.encrypt(
		{
			name: "AES-GCM",
			iv: await derived(material, salt, utf8("Content-Encoding: nonce\0"), 12),
		},
		key,
		// One record, the last: its end is a 2.
		joined(plaintext, Uint8Array.of(2)),
	);
	return joined(
		salt,
		// The record size, 4096, and the length of the key that follows.
		Uint8Array.of(0, 0, 16, 0, ours.length),
		ours,
		new Uint8Array(sealed),
	);
}
