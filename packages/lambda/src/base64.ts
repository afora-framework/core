/**
 * Base64 without `Buffer`: `atob` and `btoa` are in every runtime the
 * package runs on (Node 22+, Bun, Workers, browsers).
 */

/** Standard base64, padded or not; no whitespace, no URL alphabet. */
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** The bytes of `text`, or `undefined` when it is not valid base64. */
export function decodeBase64(text: string): Uint8Array | undefined {
	if (!BASE64.test(text)) return undefined;
	const padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
	if (padding > 0 && text.length % 4 !== 0) return undefined;
	// One data character more than a multiple of four encodes no byte.
	if ((text.length - padding) % 4 === 1) return undefined;
	let binary: string;
	try {
		binary = atob(text);
	} catch {
		return undefined;
	}
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	return bytes;
}

/** The base64 of `bytes`, padded. */
export function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunk = 0x8000;
	for (let index = 0; index < bytes.length; index += chunk) {
		binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
	}
	return btoa(binary);
}
