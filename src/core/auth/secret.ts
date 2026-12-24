/** How `newSecret` writes 32 bytes in base64url. */
export const SECRET_LENGTH = 43;

const SECRET = /^[A-Za-z0-9_-]{43}$/;

/** Whether `value` has the form of what `newSecret` makes. @internal */
export const isSecret = (value: unknown): value is string =>
	typeof value === "string" && SECRET.test(value);

/** 32 random bytes of Web Crypto: never the source of `configure({ random })`, which may be seeded. @internal */
export function newSecret(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/**
 * What is stored of a secret of 256 random bits: its SHA-256, in hex. `use`
 * says what it is for, so that the digest of one is never that of another.
 * A slow hash is for what a person chose, which can be guessed. @internal
 */
export const digestOfSecret = (use: string, secret: string): Promise<string> =>
	sha256Of(`${use}:${secret}`);

/** The SHA-256 of `text`, in hex. @internal */
export async function sha256Of(text: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}
