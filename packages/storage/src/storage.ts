import { Exception } from "@afora/core";
import {
	InvalidStorageDeclaration,
	InvalidStorageRequest,
	StorageObjectNotFound,
	StorageTransportFailed,
} from "./exceptions";
import { checkStorageKey } from "./key";
import type {
	ObjectStat,
	PutOptions,
	SignedUpload,
	StorageBackend,
	StorageService,
	StorageWithUploads,
	StoredObject,
	UploadUrlOptions,
	UrlOptions,
} from "./types";

const BACKEND_NAME = /^[a-zA-Z][a-zA-Z0-9-]*$/;
// type "/" subtype, then parameters of tokens or quoted strings of printable ASCII; nothing else.
const TOKEN = "[A-Za-z0-9!#$%&'*+.^_`|~-]+";
const MEDIA_TYPE = new RegExp(
	`^${TOKEN}/${TOKEN}(?:[ \\t]*;[ \\t]*${TOKEN}=(?:${TOKEN}|"[^"\\\\\\u0000-\\u001f\\u007f-\\uffff]*"))*$`,
);
/** The default `expiresIn`, in seconds. */
export const DEFAULT_EXPIRES_IN = 900;
/** The longest `expiresIn` (7 days), what S3 allows for a signed URL. */
export const MAX_EXPIRES_IN = 604_800;

/**
 * The longest `expiresIn` of `uploadUrl`, in seconds. Experimental.
 */
export const MAX_UPLOAD_EXPIRES_IN = 3600;

/** Whether `value` is a media type a header can carry (no CR, LF or NUL). */
export const isMediaType = (value: unknown): value is string =>
	typeof value === "string" && value.length <= 255 && MEDIA_TYPE.test(value);

const refuse = (source: string, reason: string): never => {
	throw new InvalidStorageRequest({ source, details: { reason } });
};

/** The error of a backend, as an exception of the layer `service`. */
function transportError(backend: string, error: unknown): Exception {
	if (error instanceof Exception) return error;
	const code = (error as { code?: unknown } | null)?.code;
	return new StorageTransportFailed({
		source: backend,
		details: {
			backend,
			detail:
				typeof code === "string"
					? code
					: error instanceof Error
						? error.name
						: "unknown",
		},
	});
}

/**
 * Makes a storage from a backend: what the contract requires of every
 * backend is checked here, before the backend's own code runs. A key that
 * is not a relative path of safe segments throws `InvalidStorageKey`; a
 * body that is not a `Blob`, a content type that is not a media type and an
 * `expiresIn` out of 1..604800 throw `InvalidStorageRequest`. What the
 * backend throws that is not an afora `Exception` becomes
 * `StorageTransportFailed`, whose `detail` is the error's `code` or name,
 * never its message. A backend without `url` or `uploadUrl` gives
 * `undefined` for it, and one without `stat` is read with `get`.
 *
 * @throws {@link InvalidStorageDeclaration} for a name that is not an
 * identifier or a method missing.
 */
export function storageOf(backend: StorageBackend): StorageWithUploads {
	const name = backend?.name;
	if (typeof name !== "string" || !BACKEND_NAME.test(name)) {
		throw new InvalidStorageDeclaration({
			source: "storageOf",
			details: { reason: "The name of a storage backend is an identifier." },
		});
	}
	for (const method of ["put", "get", "delete", "exists"] as const) {
		if (typeof backend[method] !== "function") {
			throw new InvalidStorageDeclaration({
				source: "storageOf",
				details: { reason: `The storage backend "${name}" needs ${method}.` },
			});
		}
	}
	for (const method of ["url", "uploadUrl", "stat"] as const) {
		if (
			backend[method] !== undefined &&
			typeof backend[method] !== "function"
		) {
			throw new InvalidStorageDeclaration({
				source: "storageOf",
				details: {
					reason: `The ${method} of the storage backend "${name}" is a function.`,
				},
			});
		}
	}
	const run = async <Value>(call: () => Promise<Value>): Promise<Value> => {
		try {
			return await call();
		} catch (error) {
			throw transportError(name, error);
		}
	};

	const get = async (key: string): Promise<Blob | undefined> => {
		const found = await run(() => backend.get(key));
		if (found !== undefined && !(found instanceof Blob)) {
			throw new StorageTransportFailed({
				source: name,
				details: {
					backend: name,
					detail: "get gave something that is not a Blob.",
				},
			});
		}
		return found;
	};
	const expiryOf = (given: number | undefined, max: number): number => {
		const expiresIn = given ?? DEFAULT_EXPIRES_IN;
		if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > max) {
			refuse(name, `expiresIn is a whole number of seconds from 1 to ${max}.`);
		}
		return expiresIn;
	};

	return Object.freeze({
		backend: name,
		async put(
			key: string,
			body: Blob,
			options: PutOptions = {},
		): Promise<StoredObject> {
			checkStorageKey(key, name);
			if (!(body instanceof Blob)) refuse(name, "The body of put is a Blob.");
			const contentType =
				options?.contentType ??
				(body.type === "" ? "application/octet-stream" : body.type);
			if (!isMediaType(contentType)) {
				refuse(name, "The content type of put is a media type.");
			}
			await run(() => backend.put(key, body, contentType));
			return Object.freeze({ key, bytes: body.size, contentType });
		},
		async get(key: string): Promise<Blob | undefined> {
			checkStorageKey(key, name);
			return get(key);
		},
		async delete(key: string): Promise<void> {
			checkStorageKey(key, name);
			await run(() => backend.delete(key));
		},
		async exists(key: string): Promise<boolean> {
			checkStorageKey(key, name);
			return (await run(() => backend.exists(key))) === true;
		},
		async url(
			key: string,
			options: UrlOptions = {},
		): Promise<string | undefined> {
			checkStorageKey(key, name);
			const expiresIn = expiryOf(options?.expiresIn, MAX_EXPIRES_IN);
			const url = backend.url;
			if (url === undefined) return undefined;
			return run(() => url.call(backend, key, expiresIn));
		},
		async uploadUrl(
			key: string,
			options: UploadUrlOptions,
		): Promise<SignedUpload | undefined> {
			checkStorageKey(key, name);
			const { contentType, bytes } = options ?? {};
			if (!isMediaType(contentType)) {
				refuse(name, "The contentType of uploadUrl is a media type.");
			}
			if (!Number.isSafeInteger(bytes) || bytes < 0) {
				refuse(name, "The bytes of uploadUrl is a whole number from 0.");
			}
			const expiresIn = expiryOf(options.expiresIn, MAX_UPLOAD_EXPIRES_IN);
			const sign = backend.uploadUrl;
			if (sign === undefined) return undefined;
			return run(() =>
				sign.call(backend, key, { contentType, bytes, expiresIn }),
			);
		},
		async stat(key: string): Promise<ObjectStat | undefined> {
			checkStorageKey(key, name);
			const stat = backend.stat;
			if (stat !== undefined) {
				const found = await run(() => stat.call(backend, key));
				return found && Object.freeze({ ...found, key });
			}
			const found = await get(key);
			return (
				found &&
				Object.freeze({
					key,
					bytes: found.size,
					contentType: found.type || "application/octet-stream",
				})
			);
		},
	});
}

/**
 * The object under `key`, or throws `StorageObjectNotFound`: for a use case
 * where a missing file is an error, not an answer.
 *
 * @throws {@link StorageObjectNotFound}
 */
export async function getOrThrow(
	storage: StorageService,
	key: string,
): Promise<Blob> {
	const found = await storage.get(key);
	if (found === undefined) {
		throw new StorageObjectNotFound({
			source: storage.backend,
			details: { key },
		});
	}
	return found;
}
