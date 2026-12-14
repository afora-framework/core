/**
 * A fake S3 for the tests: a `fetch` that answers the REST API of S3 the
 * way the API reference documents it (PutObject, GetObject, HeadObject,
 * DeleteObject, a presigned GetObject), in memory. It checks every request
 * the way S3 does: the Authorization header (or the presigned query) is
 * recomputed with SigV4 and compared, the `x-amz-content-sha256` is the
 * hash of the body, and the `x-amz-date` is within 15 minutes; anything
 * else is the error S3 gives (`SignatureDoesNotMatch`, `XAmzContentSHA256Mismatch`,
 * `RequestTimeTooSkewed`, `AccessDenied` for an expired URL, `NoSuchBucket`).
 */
import {
	type AwsCredentials,
	sha256Hex,
	signatureOf,
	UNSIGNED_PAYLOAD,
} from "../../src/std/sigv4";

export const TEST_CREDENTIALS: AwsCredentials = {
	accessKeyId: "AKIAIOSFODNN7EXAMPLE",
	secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
};

const xmlError = (status: number, code: string, message: string): Response =>
	new Response(
		`<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${message}</Message><RequestId>4442587FB7D0A2F9</RequestId><HostId>fake</HostId></Error>`,
		{ status, headers: { "content-type": "application/xml" } },
	);

const dateOf = (amzDate: string): Date =>
	new Date(
		`${amzDate.slice(0, 4)}-${amzDate.slice(4, 6)}-${amzDate.slice(6, 8)}T${amzDate.slice(9, 11)}:${amzDate.slice(11, 13)}:${amzDate.slice(13, 15)}Z`,
	);

export interface FakeS3 {
	readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
	/** The requests received, method and URL. */
	readonly requests: { method: string; url: string }[];
	readonly objects: Map<string, { bytes: Uint8Array; type: string }>;
}

/**
 * A fake S3 holding `bucket`, path-style (`<endpoint>/<bucket>/<key>`) or
 * virtual-hosted (`<bucket>.<host>/<key>`), for `region`.
 */
export function fakeS3(
	settings: {
		readonly bucket?: string;
		readonly region?: string;
		readonly credentials?: AwsCredentials;
	} = {},
): FakeS3 {
	const bucket = settings.bucket ?? "uploads";
	const region = settings.region ?? "us-east-1";
	const credentials = settings.credentials ?? TEST_CREDENTIALS;
	const objects = new Map<string, { bytes: Uint8Array; type: string }>();
	const requests: { method: string; url: string }[] = [];

	const locate = (url: URL): { bucket: string; key: string } => {
		if (url.hostname.startsWith(`${bucket}.`)) {
			return { bucket, key: decodeURIComponent(url.pathname.slice(1)) };
		}
		const [first = "", ...rest] = url.pathname.slice(1).split("/");
		return { bucket: first, key: decodeURIComponent(rest.join("/")) };
	};

	const verifyHeader = async (
		method: string,
		url: URL,
		headers: Headers,
		body: Uint8Array,
	): Promise<Response | undefined> => {
		const authorization = headers.get("authorization") ?? "";
		const match =
			/^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(
				authorization,
			);
		if (match === null) {
			return xmlError(
				400,
				"AuthorizationHeaderMalformed",
				"The authorization header is malformed.",
			);
		}
		const [, accessKeyId, , scopeRegion, signed = "", signature] = match;
		if (accessKeyId !== credentials.accessKeyId) {
			return xmlError(
				403,
				"InvalidAccessKeyId",
				"The AWS Access Key Id you provided does not exist in our records.",
			);
		}
		if (scopeRegion !== region) {
			return xmlError(
				400,
				"AuthorizationHeaderMalformed",
				"The region is wrong.",
			);
		}
		const payloadHash = headers.get("x-amz-content-sha256") ?? "";
		if (payloadHash !== (await sha256Hex(body))) {
			return xmlError(
				400,
				"XAmzContentSHA256Mismatch",
				"The provided 'x-amz-content-sha256' header does not match what was computed.",
			);
		}
		const amzDate = headers.get("x-amz-date") ?? "";
		const date = dateOf(amzDate);
		if (Math.abs(date.getTime() - Date.now()) > 15 * 60_000) {
			return xmlError(
				403,
				"RequestTimeTooSkewed",
				"The difference between the request time and the current time is too large.",
			);
		}
		const names = signed.split(";").filter((name) => name !== "host");
		const signedHeaders: Record<string, string> = {};
		for (const name of names) signedHeaders[name] = headers.get(name) ?? "";
		const expected = await signatureOf({
			method,
			url,
			headers: signedHeaders,
			payloadHash,
			region,
			service: "s3",
			credentials,
			date,
		});
		if (expected.signature !== signature) {
			return xmlError(
				403,
				"SignatureDoesNotMatch",
				"The request signature we calculated does not match the signature you provided.",
			);
		}
		return undefined;
	};

	const verifyQuery = async (url: URL): Promise<Response | undefined> => {
		const query = url.searchParams;
		const amzDate = query.get("X-Amz-Date") ?? "";
		const expires = Number(query.get("X-Amz-Expires"));
		const date = dateOf(amzDate);
		if (Date.now() > date.getTime() + expires * 1000) {
			return xmlError(403, "AccessDenied", "Request has expired");
		}
		const signature = query.get("X-Amz-Signature");
		const unsigned = new URL(url);
		unsigned.searchParams.delete("X-Amz-Signature");
		const expected = await signatureOf({
			method: "GET",
			url: unsigned,
			headers: {},
			payloadHash: UNSIGNED_PAYLOAD,
			region,
			service: "s3",
			credentials,
			date,
		});
		if (expected.signature !== signature) {
			return xmlError(
				403,
				"SignatureDoesNotMatch",
				"The request signature we calculated does not match the signature you provided.",
			);
		}
		return undefined;
	};

	const fetch = async (
		input: string,
		init: RequestInit = {},
	): Promise<Response> => {
		const url = new URL(input);
		const method = (init.method ?? "GET").toUpperCase();
		requests.push({ method, url: url.href });
		const headers = new Headers(init.headers);
		const body =
			init.body === undefined || init.body === null
				? new Uint8Array()
				: new Uint8Array(await new Response(init.body as never).arrayBuffer());
		const denied = url.searchParams.has("X-Amz-Signature")
			? await verifyQuery(url)
			: await verifyHeader(method, url, headers, body);
		if (denied !== undefined) return denied;
		const target = locate(url);
		if (target.bucket !== bucket) {
			return xmlError(
				404,
				"NoSuchBucket",
				"The specified bucket does not exist",
			);
		}
		const etag = async (bytes: Uint8Array) =>
			`"${(await sha256Hex(bytes)).slice(0, 32)}"`;
		switch (method) {
			case "PUT": {
				const type = headers.get("content-type") ?? "binary/octet-stream";
				objects.set(target.key, { bytes: body, type });
				return new Response(null, {
					status: 200,
					headers: { etag: await etag(body) },
				});
			}
			case "GET":
			case "HEAD": {
				const found = objects.get(target.key);
				if (found === undefined) {
					return method === "HEAD"
						? new Response(null, { status: 404 })
						: xmlError(404, "NoSuchKey", "The specified key does not exist.");
				}
				return new Response(
					method === "HEAD" ? null : (found.bytes as Uint8Array<ArrayBuffer>),
					{
						status: 200,
						headers: {
							"content-type": found.type,
							"content-length": String(found.bytes.length),
							etag: await etag(found.bytes),
						},
					},
				);
			}
			case "DELETE":
				objects.delete(target.key);
				return new Response(null, { status: 204 });
			default:
				return xmlError(
					405,
					"MethodNotAllowed",
					"The specified method is not allowed against this resource.",
				);
		}
	};

	return { fetch, requests, objects };
}
