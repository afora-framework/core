/**
 * AWS Signature Version 4 over Web Crypto (`crypto.subtle`), so it loads on
 * Bun, Node, browsers and Workers. Only what S3 needs: the path is encoded
 * once per segment, as S3 expects (no normalization, no double encoding).
 */

/** The credentials a request is signed with. */
export interface AwsCredentials {
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	/** The token of temporary credentials (STS), sent as `x-amz-security-token`. */
	readonly sessionToken?: string;
}

/** The hash of a body that is not signed, as S3 takes it in a presigned URL. */
export const UNSIGNED_PAYLOAD = "UNSIGNED-PAYLOAD";

const encoder = new TextEncoder();

const hex = (bytes: ArrayBuffer | Uint8Array): string =>
	[...new Uint8Array(bytes)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");

/** The SHA-256 of `data`, in lower-case hex. */
export async function sha256Hex(data: Uint8Array | string): Promise<string> {
	const bytes = typeof data === "string" ? encoder.encode(data) : data;
	return hex(
		await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
	);
}

async function hmac(key: Uint8Array, data: string): Promise<Uint8Array> {
	const imported = await crypto.subtle.importKey(
		"raw",
		key as Uint8Array<ArrayBuffer>,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return new Uint8Array(
		await crypto.subtle.sign("HMAC", imported, encoder.encode(data)),
	);
}

/**
 * `value` encoded as SigV4 asks: every byte but the unreserved characters
 * (`A-Z a-z 0-9 - . _ ~`) as `%XX` in upper case; `/` kept when `slash`.
 */
export function uriEncode(value: string, slash = false): string {
	let out = "";
	for (const byte of encoder.encode(value)) {
		const char = String.fromCharCode(byte);
		if (/[A-Za-z0-9\-._~]/.test(char) || (slash && char === "/")) out += char;
		else out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
	}
	return out;
}

/** `20130524T000000Z` and `20130524` of `date`. */
export function amzDateOf(date: Date): { amzDate: string; dateStamp: string } {
	const amzDate = date
		.toISOString()
		.replace(/[-:]/g, "")
		.replace(/\.\d{3}/, "");
	return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

/** The canonical query string: each name and value encoded, sorted by name, then value. */
function canonicalQueryOf(url: URL): string {
	const pairs: [string, string][] = [];
	for (const [name, value] of url.searchParams) {
		pairs.push([uriEncode(name), uriEncode(value)]);
	}
	pairs.sort(([a, av], [b, bv]) =>
		a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0,
	);
	return pairs.map(([name, value]) => `${name}=${value}`).join("&");
}

/** What a request is signed from. */
export interface SignatureInput {
	readonly method: string;
	/** The URL, its path already encoded (`uriEncode(key, true)`). */
	readonly url: URL;
	/** The headers to sign besides `host` (which comes from the URL); names in any case. */
	readonly headers: Readonly<Record<string, string>>;
	/** The SHA-256 of the body in hex, or {@link UNSIGNED_PAYLOAD}. */
	readonly payloadHash: string;
	readonly region: string;
	readonly service: string;
	readonly credentials: AwsCredentials;
	/** When the request is signed; its `x-amz-date` (or `X-Amz-Date`) must be the same instant. */
	readonly date: Date;
}

/** The parts of a signature, for a header or a presigned URL. */
export interface Signature {
	readonly canonicalRequest: string;
	readonly stringToSign: string;
	readonly signedHeaders: string;
	readonly credentialScope: string;
	readonly signature: string;
}

/** Signs a request: the canonical request, the string to sign and the signature of SigV4. */
export async function signatureOf(input: SignatureInput): Promise<Signature> {
	const { amzDate, dateStamp } = amzDateOf(input.date);
	const headers = new Map<string, string>();
	headers.set("host", input.url.host);
	for (const [name, value] of Object.entries(input.headers)) {
		headers.set(name.toLowerCase(), value.trim().replace(/\s+/g, " "));
	}
	const names = [...headers.keys()].sort();
	const signedHeaders = names.join(";");
	const canonicalRequest = [
		input.method.toUpperCase(),
		input.url.pathname === "" ? "/" : input.url.pathname,
		canonicalQueryOf(input.url),
		names.map((name) => `${name}:${headers.get(name)}\n`).join(""),
		signedHeaders,
		input.payloadHash,
	].join("\n");
	const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		amzDate,
		credentialScope,
		await sha256Hex(canonicalRequest),
	].join("\n");
	let key = await hmac(
		encoder.encode(`AWS4${input.credentials.secretAccessKey}`),
		dateStamp,
	);
	key = await hmac(key, input.region);
	key = await hmac(key, input.service);
	key = await hmac(key, "aws4_request");
	const signature = hex(await hmac(key, stringToSign));
	return {
		canonicalRequest,
		stringToSign,
		signedHeaders,
		credentialScope,
		signature,
	};
}

/** The `Authorization` header of a signed request. */
export async function authorizationOf(input: SignatureInput): Promise<string> {
	const { credentialScope, signedHeaders, signature } =
		await signatureOf(input);
	return `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/**
 * A presigned URL: the query of SigV4 (`X-Amz-Algorithm`, `X-Amz-Credential`,
 * `X-Amz-Date`, `X-Amz-Expires`, `X-Amz-SignedHeaders`, and
 * `X-Amz-Security-Token` for temporary credentials) and its signature, the
 * body unsigned. `host` is signed, and each of `headers`: the request must
 * then carry them with the same values, or the storage refuses it.
 */
export async function presignedUrlOf(settings: {
	readonly method: string;
	readonly url: URL;
	readonly region: string;
	readonly service: string;
	readonly credentials: AwsCredentials;
	readonly date: Date;
	readonly expiresIn: number;
	/** The headers to sign besides `host`; names in any case. None by default. */
	readonly headers?: Readonly<Record<string, string>>;
}): Promise<string> {
	const { amzDate, dateStamp } = amzDateOf(settings.date);
	const url = new URL(settings.url);
	const scope = `${dateStamp}/${settings.region}/${settings.service}/aws4_request`;
	url.searchParams.set("X-Amz-Algorithm", "AWS4-HMAC-SHA256");
	url.searchParams.set(
		"X-Amz-Credential",
		`${settings.credentials.accessKeyId}/${scope}`,
	);
	url.searchParams.set("X-Amz-Date", amzDate);
	url.searchParams.set("X-Amz-Expires", String(settings.expiresIn));
	if (settings.credentials.sessionToken !== undefined) {
		url.searchParams.set(
			"X-Amz-Security-Token",
			settings.credentials.sessionToken,
		);
	}
	const headers = settings.headers ?? {};
	url.searchParams.set(
		"X-Amz-SignedHeaders",
		["host", ...Object.keys(headers).map((name) => name.toLowerCase())]
			.sort()
			.join(";"),
	);
	const { signature } = await signatureOf({
		method: settings.method,
		url,
		headers,
		payloadHash: UNSIGNED_PAYLOAD,
		region: settings.region,
		service: settings.service,
		credentials: settings.credentials,
		date: settings.date,
	});
	// The query in canonical order, so the URL is the one signed.
	const query = canonicalQueryOf(url);
	return `${url.origin}${url.pathname}?${query}&X-Amz-Signature=${signature}`;
}
