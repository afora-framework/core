import {
	InvalidStorageDeclaration,
	InvalidStorageRequest,
	StorageTransportFailed,
} from "../exceptions";
import { storageOf } from "../storage";
import type { StorageWithUploads } from "../types";
import {
	type AwsCredentials,
	amzDateOf,
	authorizationOf,
	presignedUrlOf,
	sha256Hex,
	uriEncode,
} from "./sigv4";

/** The `fetch` the backend calls: the global one, or one the application passes. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What {@link s3Storage} takes. */
export interface S3StorageOptions {
	/** The bucket. */
	readonly bucket: string;
	/** The region the requests are signed for (`us-east-1`; `auto` for R2). */
	readonly region: string;
	/**
	 * The origin of the service: `https://s3.<region>.amazonaws.com` by
	 * default (`.amazonaws.com.cn` for a `cn-` region); `https://<account>.r2.cloudflarestorage.com` for R2,
	 * `http://localhost:9000` for a local MinIO. An origin only: no path,
	 * no query, no credentials.
	 */
	readonly endpoint?: string;
	/**
	 * The credentials, or a function that gives them for each request (for
	 * temporary credentials that rotate). Read them from an environment, never
	 * from code: see `S3Credentials` and `s3StorageService`.
	 */
	readonly credentials:
		| AwsCredentials
		| (() => AwsCredentials | Promise<AwsCredentials>);
	/**
	 * `true`: the bucket is the first segment of the path
	 * (`<endpoint>/<bucket>/<key>`), as MinIO needs; `false` (the default):
	 * the bucket is in the host (`<bucket>.<endpoint host>`), unless it has
	 * a dot and the endpoint is https, where the host would not match the
	 * certificate: then it goes in the path.
	 */
	readonly forcePathStyle?: boolean;
	/** The `fetch` to call; the global one by default. */
	readonly fetch?: Fetch;
	/**
	 * Dangerous. Accepts an `http:` endpoint on a host other than loopback
	 * (`localhost`, `127.0.0.0/8`, `::1`), where the body, the session token
	 * and the presigned URLs travel in the clear. Only for a server on a
	 * network you control (a test container); never across the internet.
	 */
	readonly insecure?: boolean;
}

// What S3 takes as a bucket name: 3 to 63 lower-case letters, digits, dots and hyphens.
const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z0-9-]{1,32}$/;
const BACKEND = "s3";
/** The most bytes of one `PutObject`: 5 GiB. */
const MAX_PUT_BYTES = 5 * 1024 ** 3;
/**
 * S3 refuses a request with an `x-amz-*` header its URL did not sign. Some
 * compatible services take it, and `x-amz-copy-source` would turn the upload
 * into a copy of another object. This condition, signed, is one no source
 * meets; without a copy it means nothing.
 */
const NO_COPY = { "x-amz-copy-source-if-match": '"none"' };
const AWS_HOST = /(^|\.)amazonaws\.com(\.cn)?$/;

const declare = (reason: string): never => {
	throw new InvalidStorageDeclaration({
		source: "s3Storage",
		details: { reason },
	});
};

/** The `<Code>` of an S3 error body, when there is one. */
const errorCodeOf = (body: string): string | undefined =>
	/<Code>([A-Za-z0-9.]{1,64})<\/Code>/.exec(body)?.[1];

/** A failure of the backend, with the status and the S3 error code (never the message). */
async function failed(response: Response): Promise<never> {
	const text = await response.text().catch(() => "");
	const code = errorCodeOf(text);
	throw new StorageTransportFailed({
		source: BACKEND,
		details:
			code === undefined
				? { backend: BACKEND, status: response.status }
				: { backend: BACKEND, status: response.status, detail: code },
	});
}

/**
 * A 404: `undefined` for a missing key (`NoSuchKey`, or no body), a failure
 * for anything else (`NoSuchBucket`).
 */
async function missingOrFailed(response: Response): Promise<undefined> {
	const code = errorCodeOf(await response.text().catch(() => ""));
	if (code === undefined || code === "NoSuchKey") return undefined;
	throw new StorageTransportFailed({
		source: BACKEND,
		details: { backend: BACKEND, status: 404, detail: code },
	});
}

/** Whether `hostname` (as `URL` gives it) is the machine itself. */
const isLoopback = (hostname: string): boolean =>
	hostname === "localhost" ||
	hostname === "[::1]" ||
	/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);

/** The origin of `endpoint`, or a declaration error. */
function originOf(endpoint: string, insecure: boolean): URL {
	if (!URL.canParse(endpoint)) declare("The endpoint of s3Storage is a URL.");
	const url = new URL(endpoint);
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		declare("The endpoint of s3Storage is an http or https URL.");
	}
	if (
		url.username !== "" ||
		url.password !== "" ||
		(url.pathname !== "/" && url.pathname !== "") ||
		url.search !== "" ||
		url.hash !== ""
	) {
		declare(
			"The endpoint of s3Storage is an origin: no path, query or credentials.",
		);
	}
	if (url.protocol === "http:" && !insecure && !isLoopback(url.hostname)) {
		declare(
			"The endpoint of s3Storage is https, or http on loopback (localhost, 127.0.0.0/8, ::1); insecure: true accepts http elsewhere, in the clear.",
		);
	}
	return url;
}

/**
 * A storage on S3 or a service that speaks its API (Cloudflare R2, MinIO,
 * and others), over `fetch` with requests signed by AWS Signature Version
 * 4 through Web Crypto: no SDK and no runtime module, so it loads on Bun,
 * Node >= 22 and Workers. `put` is a `PutObject` with the SHA-256 of the
 * body signed, `get` a `GetObject` (a `NoSuchKey` is `undefined`), `exists`
 * a `HeadObject`, `delete` a `DeleteObject`, and `url` a presigned
 * `GetObject` URL valid for `expiresIn` seconds. `uploadUrl` is a presigned
 * `PutObject` whose content type, length and `If-None-Match: *` are signed,
 * so it stores one object, once, and `stat` a `HeadObject`. Any other answer throws
 * `StorageTransportFailed` with the status and the S3 error code, never the
 * message.
 *
 * @throws {@link InvalidStorageDeclaration} for a bucket name S3 refuses, a
 * region that is not one, an endpoint that is not an http(s) origin, or an
 * http endpoint off loopback without `insecure: true`.
 *
 * `uploadUrl` and `stat` of the storage it gives are experimental, outside
 * the stable contract of `@afora/storage/s3`.
 */
export function s3Storage(options: S3StorageOptions): StorageWithUploads {
	const { bucket, region } = options ?? ({} as S3StorageOptions);
	if (
		typeof bucket !== "string" ||
		!BUCKET.test(bucket) ||
		bucket.includes("..")
	) {
		declare("The bucket of s3Storage is a bucket name S3 takes.");
	}
	if (typeof region !== "string" || !REGION.test(region)) {
		declare("The region of s3Storage is a region name (us-east-1, auto).");
	}
	if (
		typeof options.credentials !== "function" &&
		(typeof options.credentials?.accessKeyId !== "string" ||
			typeof options.credentials?.secretAccessKey !== "string")
	) {
		declare(
			"The credentials of s3Storage have accessKeyId and secretAccessKey.",
		);
	}
	if (options.insecure !== undefined && typeof options.insecure !== "boolean") {
		declare("The insecure of s3Storage is true or false.");
	}
	const origin = originOf(
		options.endpoint ??
			`https://s3.${region}.amazonaws.com${region.startsWith("cn-") ? ".cn" : ""}`,
		options.insecure === true,
	);
	// A bucket with a dot does not match the certificate of `*.<endpoint host>`
	// over https, so it goes in the path, as the AWS SDKs do.
	const pathStyle =
		options.forcePathStyle === true ||
		(bucket.includes(".") && origin.protocol === "https:");
	const call: Fetch =
		options.fetch ?? ((input, init) => globalThis.fetch(input, init));
	const credentialsOf = async (): Promise<AwsCredentials> => {
		const given =
			typeof options.credentials === "function"
				? await options.credentials()
				: options.credentials;
		if (
			typeof given?.accessKeyId !== "string" ||
			given.accessKeyId === "" ||
			typeof given.secretAccessKey !== "string" ||
			given.secretAccessKey === ""
		) {
			throw new StorageTransportFailed({
				source: BACKEND,
				details: { backend: BACKEND, detail: "MissingCredentials" },
			});
		}
		return given;
	};

	/** The URL of `key`, its path encoded once per segment. */
	const urlOf = (key: string): URL => {
		const path = uriEncode(key, true);
		return pathStyle
			? new URL(`${origin.origin}/${bucket}/${path}`)
			: new URL(`${origin.protocol}//${bucket}.${origin.host}/${path}`);
	};

	/** Sends a signed request. */
	const send = async (
		method: string,
		key: string,
		body?: Uint8Array,
		contentType?: string,
	): Promise<Response> => {
		const url = urlOf(key);
		const credentials = await credentialsOf();
		const date = new Date();
		const payloadHash = await sha256Hex(body ?? new Uint8Array());
		const headers: Record<string, string> = {
			"x-amz-content-sha256": payloadHash,
			"x-amz-date": amzDateOf(date).amzDate,
		};
		if (contentType !== undefined) headers["content-type"] = contentType;
		// An empty variable is no token, as for the AWS SDKs.
		if (credentials.sessionToken) {
			headers["x-amz-security-token"] = credentials.sessionToken;
		}
		const authorization = await authorizationOf({
			method,
			url,
			headers,
			payloadHash,
			region,
			service: "s3",
			credentials,
			date,
		});
		try {
			return await call(url.href, {
				method,
				headers: { ...headers, authorization },
				...(body === undefined
					? {}
					: { body: body as Uint8Array<ArrayBuffer> }),
				redirect: "manual",
			});
		} catch (error) {
			throw new StorageTransportFailed({
				source: BACKEND,
				details: {
					backend: BACKEND,
					detail: error instanceof Error ? error.name : "FetchFailed",
				},
			});
		}
	};

	return storageOf({
		name: BACKEND,
		async put(key, body, contentType) {
			const bytes = new Uint8Array(await body.arrayBuffer());
			const response = await send("PUT", key, bytes, contentType);
			if (!response.ok) await failed(response);
			await response.body?.cancel();
		},
		async get(key) {
			const response = await send("GET", key);
			if (response.status === 404) return missingOrFailed(response);
			if (response.status !== 200) await failed(response);
			const type =
				response.headers.get("content-type") ?? "application/octet-stream";
			return new Blob([await response.arrayBuffer()], { type });
		},
		async delete(key) {
			const response = await send("DELETE", key);
			if (response.status === 404) return missingOrFailed(response);
			if (!response.ok) await failed(response);
			await response.body?.cancel();
		},
		async exists(key) {
			const response = await send("HEAD", key);
			await response.body?.cancel();
			if (response.status === 404) return false;
			if (response.status === 200) return true;
			throw new StorageTransportFailed({
				source: BACKEND,
				details: { backend: BACKEND, status: response.status },
			});
		},
		async url(key, expiresIn) {
			return presignedUrlOf({
				method: "GET",
				url: urlOf(key),
				region,
				service: "s3",
				credentials: await credentialsOf(),
				date: new Date(),
				expiresIn,
			});
		},
		async uploadUrl(key, { contentType, bytes, expiresIn }) {
			if (bytes > MAX_PUT_BYTES) {
				throw new InvalidStorageRequest({
					source: BACKEND,
					details: {
						reason: `The bytes of uploadUrl is at most ${MAX_PUT_BYTES} for S3.`,
					},
				});
			}
			const headers = {
				"content-type": contentType,
				"if-none-match": "*",
				...(AWS_HOST.test(origin.hostname) ? {} : NO_COPY),
			};
			const url = await presignedUrlOf({
				method: "PUT",
				url: urlOf(key),
				region,
				service: "s3",
				credentials: await credentialsOf(),
				date: new Date(),
				expiresIn,
				headers: { ...headers, "content-length": String(bytes) },
			});
			return Object.freeze({
				url,
				method: "PUT" as const,
				headers: Object.freeze(headers),
			});
		},
		async stat(key) {
			const response = await send("HEAD", key);
			await response.body?.cancel();
			if (response.status === 404) return undefined;
			const length = response.headers.get("content-length");
			if (response.status !== 200 || length === null) {
				throw new StorageTransportFailed({
					source: BACKEND,
					details: { backend: BACKEND, status: response.status },
				});
			}
			const contentEncoding = response.headers.get("content-encoding");
			return {
				bytes: Number(length),
				contentType:
					response.headers.get("content-type") ?? "application/octet-stream",
				...(contentEncoding === null ? {} : { contentEncoding }),
			};
		},
	});
}
