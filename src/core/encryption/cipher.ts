import { activeRuntime } from "../runtime-scope";
import { fromBase64Url } from "./envelope";
import { EncryptionKeyRequired, InvalidEncryptionKeys } from "./exceptions";
import type { AesGcmCipherOptions, Cipher } from "./types/cipher.interface";

/** The variable the default cipher reads its keys from. */
export const KEYS_VARIABLE = "AFORA_ENCRYPTION_KEYS";

const KEY_ID = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_BYTES = 32;
/** What AES-GCM takes for a nonce, new and random for each value. */
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** What Web Crypto is typed to take: bytes that are not shared between threads. */
type Bytes = Uint8Array<ArrayBuffer>;

/** Whether `id` can be the id of an encryption key. @internal */
export const isKeyId = (id: unknown): id is string =>
	typeof id === "string" && KEY_ID.test(id);

function invalidKeys(source: string, reason: string): never {
	throw new InvalidEncryptionKeys({ source, details: { reason } });
}

/**
 * The 32 bytes of `text`, the key at `position`; the reason it is refused for
 * holds neither it nor its id, which is the key when the two were swapped.
 */
function keyBytesOf(
	source: string,
	position: number,
	text: unknown,
): Uint8Array {
	const bytes = typeof text === "string" ? fromBase64Url(text) : undefined;
	if (bytes?.length !== KEY_BYTES) {
		invalidKeys(
			source,
			`key ${position} must be ${KEY_BYTES} bytes in base64 (openssl rand -base64 32), given as id:key.`,
		);
	}
	return bytes;
}

function cipherOf(
	source: string,
	keys: ReadonlyMap<string, Uint8Array>,
	current: string,
): Cipher {
	const imported = new Map<string, Promise<CryptoKey>>();
	const subtle = (): SubtleCrypto => {
		const found = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto
			?.subtle;
		return (
			found ??
			invalidKeys(
				source,
				"this runtime has no Web Crypto (crypto.subtle): give a cipher of your own.",
			)
		);
	};
	const keyOf = (id: string): Promise<CryptoKey> | undefined => {
		const bytes = keys.get(id);
		if (bytes === undefined) return undefined;
		let key = imported.get(id);
		if (key === undefined) {
			key = subtle().importKey("raw", bytes as Bytes, "AES-GCM", false, [
				"encrypt",
				"decrypt",
			]);
			imported.set(id, key);
		}
		return key;
	};
	return Object.freeze({
		currentKeyId: () => current,
		async encrypt(plain, { keyId, aad }) {
			const key = await keyOf(keyId);
			if (key === undefined) {
				return invalidKeys(source, `there is no key "${keyId}".`);
			}
			// Of Web Crypto, never of `configure({ random })`, which may be seeded.
			const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
			const sealed = new Uint8Array(
				await subtle().encrypt(
					{ name: "AES-GCM", iv: nonce, additionalData: aad as Bytes },
					key,
					plain as Bytes,
				),
			);
			const data = new Uint8Array(NONCE_BYTES + sealed.length);
			data.set(nonce);
			data.set(sealed, NONCE_BYTES);
			return data;
		},
		async decrypt(data, { keyId, aad }) {
			const key = await keyOf(keyId);
			if (key === undefined || data.length < NONCE_BYTES + TAG_BYTES) {
				return undefined;
			}
			try {
				return new Uint8Array(
					await subtle().decrypt(
						{
							name: "AES-GCM",
							iv: data.slice(0, NONCE_BYTES),
							additionalData: aad as Bytes,
						},
						key,
						data.slice(NONCE_BYTES),
					),
				);
			} catch {
				// Web Crypto says no more than that it did not open.
				return undefined;
			}
		},
	} satisfies Cipher);
}

/**
 * A cipher of AES-256-GCM over Web Crypto, with the keys it is given: the one
 * to use when they come from a secret store and not from
 * `AFORA_ENCRYPTION_KEYS`. It writes with `current` and reads with any of
 * `keys`, so a key is replaced by adding the new one, making it `current`,
 * running `app.migrate({ mode: "apply" })`, and only then removing the old one.
 *
 * @throws {@link InvalidEncryptionKeys} when a key is not 32 bytes in base64, or `current` is not one of `keys`.
 * @experimental
 */
export function aesGcmCipher(options: AesGcmCipherOptions): Cipher {
	const source = "aesGcmCipher";
	const { keys, current } = options ?? {};
	if (typeof keys !== "object" || keys === null) {
		invalidKeys(source, "expected { keys: { id: key }, current: id }.");
	}
	const bytes = new Map<string, Uint8Array>();
	for (const [index, [id, text]] of Object.entries(keys).entries()) {
		if (!isKeyId(id)) invalidKeys(source, ID_REASON);
		bytes.set(id, keyBytesOf(source, index + 1, text));
	}
	if (typeof current !== "string" || !bytes.has(current)) {
		invalidKeys(source, "current must be the id of one of keys.");
	}
	return cipherOf(source, bytes, current);
}

// Without the id: a key given where its id goes would be shown.
const ID_REASON =
	"the id of a key must be 1 to 64 letters, digits, _ or -, as in id:key.";

/** The cipher of the keys `text` holds, `"id:key,older:key"`, the first one the current. */
function cipherOfVariable(text: string): Cipher {
	const keys = new Map<string, Uint8Array>();
	let current: string | undefined;
	for (const [index, item] of text.split(",").entries()) {
		const entry = item.trim();
		const at = entry.indexOf(":");
		const id = entry.slice(0, Math.max(at, 0));
		if (!isKeyId(id)) invalidKeys(KEYS_VARIABLE, ID_REASON);
		if (keys.has(id))
			invalidKeys(KEYS_VARIABLE, `the id of key ${index + 1} is twice.`);
		keys.set(id, keyBytesOf(KEYS_VARIABLE, index + 1, entry.slice(at + 1)));
		current ??= id;
	}
	return cipherOf(KEYS_VARIABLE, keys, current as string);
}

let configured: Cipher | undefined;
let ofVariable: { readonly text: string; readonly cipher: Cipher } | undefined;

/** Replaces the cipher of the process; `undefined` restores the default one. @internal */
export function setCipher(cipher: Cipher | undefined): void {
	configured = cipher;
	ofVariable = undefined;
}

/**
 * The cipher in use: that of the `withRuntime` or of the application running
 * the call, else the configured one, else AES-GCM with the keys of
 * `AFORA_ENCRYPTION_KEYS`, read on first use.
 *
 * @throws {@link EncryptionKeyRequired} when there is none. @internal
 */
export function currentCipher(): Cipher {
	const given = activeRuntime()?.cipher ?? configured;
	if (given !== undefined) return given;
	const text = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process?.env?.[KEYS_VARIABLE]?.trim();
	if (!text) throw new EncryptionKeyRequired({ source: KEYS_VARIABLE });
	if (ofVariable?.text !== text) {
		ofVariable = { text, cipher: cipherOfVariable(text) };
	}
	return ofVariable.cipher;
}
