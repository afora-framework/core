/**
 * AWS Signature Version 4 of the one request SQS takes here: a JSON `POST` to
 * the root of the service, over Web Crypto. `@afora/storage` signs those of
 * S3, which have paths, queries and presigned URLs; a test holds the two to
 * the same signature.
 */

/** The credentials a request is signed with. */
export interface AwsCredentials {
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	/** The token of temporary credentials (STS), sent as `x-amz-security-token`. */
	readonly sessionToken?: string;
}

const encoder = new TextEncoder();

const hex = (bytes: ArrayBuffer | Uint8Array): string =>
	[...new Uint8Array(bytes)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");

const sha256Hex = async (text: string): Promise<string> =>
	hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

async function hmac(
	key: Uint8Array<ArrayBuffer>,
	data: string,
): Promise<Uint8Array<ArrayBuffer>> {
	const imported = await crypto.subtle.importKey(
		"raw",
		key,
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return new Uint8Array(
		await crypto.subtle.sign("HMAC", imported, encoder.encode(data)),
	);
}

/** What {@link signedHeadersOf} signs. */
export interface JsonRequest {
	/** `host` of the service, with its port when it has one. */
	readonly host: string;
	/** `x-amz-target`: the service and its action. */
	readonly target: string;
	readonly body: string;
	readonly region: string;
	readonly service: string;
	readonly credentials: AwsCredentials;
	readonly date: Date;
}

/** The headers of a signed JSON `POST` to `/`, `authorization` included; `host` is left to `fetch`. */
export async function signedHeadersOf(
	request: JsonRequest,
): Promise<Record<string, string>> {
	const { region, service, credentials } = request;
	const amzDate = request.date.toISOString().replace(/[-:]|\.\d{3}/g, "");
	const day = amzDate.slice(0, 8);
	const headers: Record<string, string> = {
		"content-type": "application/x-amz-json-1.0",
		"x-amz-date": amzDate,
		...(credentials.sessionToken === undefined
			? {}
			: { "x-amz-security-token": credentials.sessionToken }),
		"x-amz-target": request.target,
	};
	// In the order of their names, as they are signed.
	const signed = [
		["content-type", headers["content-type"]],
		["host", request.host],
		...Object.entries(headers).slice(1),
	];
	const names = signed.map(([name]) => name).join(";");
	const canonical = [
		"POST",
		"/",
		"",
		...signed.map(([name, value]) => `${name}:${value}`),
		"",
		names,
		await sha256Hex(request.body),
	].join("\n");
	const scope = `${day}/${region}/${service}/aws4_request`;
	const toSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${await sha256Hex(canonical)}`;
	let key = encoder.encode(
		`AWS4${credentials.secretAccessKey}`,
	) as Uint8Array<ArrayBuffer>;
	for (const part of [day, region, service, "aws4_request"]) {
		key = await hmac(key, part);
	}
	const signature = hex(await hmac(key, toSign));
	return {
		...headers,
		authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names}, Signature=${signature}`,
	};
}
