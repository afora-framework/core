// RFC 6238 over RFC 4226, with HMAC of Web Crypto: it runs where the core runs.

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** The seconds of a step, which the apps that make codes take for granted. */
const PERIOD = 30;
const DIGITS = 6;
/** 160 bits, as RFC 4226 recommends. */
const SECRET_BYTES = 20;

/** Bytes in base32, without padding. @internal */
export function base32Of(bytes: Uint8Array): string {
	let text = "";
	let held = 0;
	let bits = 0;
	for (const byte of bytes) {
		held = (held << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			text += ALPHABET[(held >> bits) & 31];
		}
		held &= (1 << bits) - 1;
	}
	return bits === 0 ? text : text + ALPHABET[(held << (5 - bits)) & 31];
}

function bytesOf(base32: string): Uint8Array<ArrayBuffer> {
	const bytes: number[] = [];
	let held = 0;
	let bits = 0;
	for (const letter of base32) {
		held = (held << 5) | ALPHABET.indexOf(letter);
		bits += 5;
		if (bits >= 8) {
			bits -= 8;
			bytes.push((held >> bits) & 255);
			held &= (1 << bits) - 1;
		}
	}
	return Uint8Array.from(bytes);
}

/** `length` random bytes of Web Crypto in base32: never the source of `configure({ random })`. @internal */
export const randomBase32 = (length = SECRET_BYTES): string =>
	base32Of(crypto.getRandomValues(new Uint8Array(length)));

/** The step of a time in milliseconds. @internal */
export const stepOf = (time: number): number =>
	Math.floor(time / 1000 / PERIOD);

/** The code of `secret`, in base32, at a step. @internal */
export async function totpOf(
	secret: string,
	step: number,
	digits = DIGITS,
	hash: "SHA-1" | "SHA-256" | "SHA-512" = "SHA-1",
): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		bytesOf(secret),
		{ name: "HMAC", hash },
		false,
		["sign"],
	);
	const counter = new DataView(new ArrayBuffer(8));
	counter.setBigUint64(0, BigInt(step));
	const mac = new DataView(
		await crypto.subtle.sign("HMAC", key, counter.buffer),
	);
	const offset = mac.getUint8(mac.byteLength - 1) & 15;
	const value = mac.getUint32(offset) & 0x7fffffff;
	return String(value % 10 ** digits).padStart(digits, "0");
}

/** Whether two texts are equal, in a time that does not say where they differ. */
function sameText(a: string, b: string): boolean {
	let differs = a.length ^ b.length;
	for (let at = 0; at < a.length; at++) {
		differs |= a.charCodeAt(at) ^ b.charCodeAt(at);
	}
	return differs === 0;
}

/**
 * The step `code` is of, at `time` or one step to each side, when it is after
 * `last`, the step of the last code used; `undefined` for any other code.
 * @internal
 */
export async function acceptedStep(
	secret: string,
	code: string,
	time: number,
	last: number,
): Promise<number | undefined> {
	const now = stepOf(time);
	let accepted: number | undefined;
	for (const step of [now - 1, now, now + 1]) {
		const same = sameText(await totpOf(secret, step), code);
		if (same && step > last) accepted ??= step;
	}
	return accepted;
}

/** The address an app that makes codes reads, as a QR code. @internal */
export function totpUriOf(
	issuer: string,
	account: string,
	secret: string,
): string {
	const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
	return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${PERIOD}`;
}
