/** What every stored encrypted value starts with, then the version of its form. */
const MARK = "afora:enc:";
const VERSION = "1";
const ENVELOPE = /^afora:enc:1:([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]+)$/;
/** How many bytes are given to `String.fromCharCode` at once. */
const CHUNK = 8192;

/** `bytes` as unpadded base64url. */
function toBase64Url(bytes: Uint8Array): string {
	let text = "";
	for (let at = 0; at < bytes.length; at += CHUNK) {
		text += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
	}
	return btoa(text)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/** The bytes of `text`, in base64 or base64url, padded or not; `undefined` when it is neither. */
export function fromBase64Url(text: string): Uint8Array | undefined {
	try {
		return Uint8Array.from(
			atob(text.replaceAll("-", "+").replaceAll("_", "/")),
			(char) => char.charCodeAt(0),
		);
	} catch {
		return undefined;
	}
}

/** What a stored encrypted value holds: the id of its key, and the bytes the cipher gave. */
export interface Envelope {
	readonly keyId: string;
	readonly data: Uint8Array;
}

/** The text stored for `data`, encrypted with the key `keyId`. */
export const sealedOf = (keyId: string, data: Uint8Array): string =>
	`${MARK}${VERSION}:${keyId}:${toBase64Url(data)}`;

/** Whether `value` says it is an encrypted value, of any version. */
export const isSealed = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith(MARK);

/** What `value` holds; `undefined` when it is not an encrypted value of a known version. */
export function openedOf(value: string): Envelope | undefined {
	const [, keyId, text] = ENVELOPE.exec(value) ?? [];
	const data = text === undefined ? undefined : fromBase64Url(text);
	return keyId === undefined || data === undefined
		? undefined
		: { keyId, data };
}

/**
 * What a value is bound to: the version of its form, the id of its
 * encryption key, and the entity and the key it is of. As a JSON list, so
 * that no two of them give the same bytes.
 */
export const boundTo = (
	keyId: string,
	entity: string,
	key: string,
): Uint8Array =>
	new TextEncoder().encode(
		JSON.stringify(["afora", VERSION, keyId, entity, key]),
	);
