import { Id } from "@afora/core";
import { InvalidStorageKey } from "./exceptions";

/** The most bytes (UTF-8) of a key, as S3 allows. */
export const MAX_KEY_BYTES = 1024;
/** The most characters of one segment, as most file systems allow. */
export const MAX_SEGMENT_LENGTH = 255;

const SEGMENT = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
// Names Windows keeps for devices, with or without an extension.
const DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
const encoder = new TextEncoder();

/**
 * Why `key` is not a storage key, or `undefined` when it is one. A key is a
 * relative path of segments joined by `/`: at most 1024 bytes, each segment
 * of 1 to 255 letters, digits, `.`, `_` and `-`, not starting with a dot
 * (so never `.` or `..`), not ending with a dot and not a device name of
 * Windows. So no absolute path, no backslash, no colon, no NUL, no empty
 * segment. The same rule holds in every backend; it is checked before a
 * backend runs.
 */
export function storageKeyIssue(key: unknown): string | undefined {
	if (typeof key !== "string") return "a key is a string.";
	if (key.length === 0) return "a key is not empty.";
	if (encoder.encode(key).length > MAX_KEY_BYTES) {
		return `a key has at most ${MAX_KEY_BYTES} bytes.`;
	}
	// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters refused
	if (/[\u0000-\u001f\u007f]/.test(key)) {
		return "a key holds no NUL or other control character.";
	}
	if (key.includes("\\")) return "a key holds no backslash.";
	if (key.startsWith("/"))
		return "a key is a relative path, not an absolute one.";
	if (key.includes(":")) return "a key holds no colon.";
	for (const segment of key.split("/")) {
		if (segment.length === 0) return "a key has no empty segment.";
		if (segment === "." || segment === "..") {
			return "a key has no `.` or `..` segment.";
		}
		if (segment.startsWith(".")) return "a segment does not start with a dot.";
		if (segment.length > MAX_SEGMENT_LENGTH) {
			return `a segment has at most ${MAX_SEGMENT_LENGTH} characters.`;
		}
		if (!SEGMENT.test(segment)) {
			return "a segment holds only letters, digits, `.`, `_` and `-`.";
		}
		if (segment.endsWith(".")) return "a segment does not end with a dot.";
		if (DEVICE.test(segment))
			return "a segment is not a device name of Windows.";
	}
	return undefined;
}

/** Whether `key` is a storage key (see {@link storageKeyIssue}). */
export function isStorageKey(key: unknown): key is string {
	return storageKeyIssue(key) === undefined;
}

/**
 * `key`, or throws `InvalidStorageKey` with the reason.
 *
 * @throws {@link InvalidStorageKey}
 */
export function checkStorageKey(key: unknown, source = "storage"): string {
	const reason = storageKeyIssue(key);
	if (reason !== undefined) {
		throw new InvalidStorageKey({ source, details: { reason } });
	}
	return key as string;
}

/**
 * The extension of each media type `keyOf` knows. A type outside this list
 * gives a key with no extension: the extension is never taken from the name
 * the client sent.
 */
export const MEDIA_EXTENSIONS: Readonly<Record<string, string>> = Object.freeze(
	{
		"image/png": "png",
		"image/jpeg": "jpg",
		"image/gif": "gif",
		"image/webp": "webp",
		"image/avif": "avif",
		"image/svg+xml": "svg",
		"image/heic": "heic",
		"image/bmp": "bmp",
		"image/tiff": "tiff",
		"image/x-icon": "ico",
		"application/pdf": "pdf",
		"application/json": "json",
		"application/zip": "zip",
		"application/gzip": "gz",
		"application/xml": "xml",
		"application/octet-stream": "bin",
		"text/plain": "txt",
		"text/csv": "csv",
		"text/markdown": "md",
		"text/html": "html",
		"text/css": "css",
		"audio/mpeg": "mp3",
		"audio/ogg": "ogg",
		"audio/wav": "wav",
		"audio/webm": "weba",
		"audio/mp4": "m4a",
		"audio/flac": "flac",
		"video/mp4": "mp4",
		"video/webm": "webm",
		"video/quicktime": "mov",
		"font/woff2": "woff2",
	},
);

/** The media type without parameters, in lower case: `"Image/PNG; q=1"` is `"image/png"`. */
export const essenceOf = (mediaType: string): string =>
	(mediaType.split(";")[0] ?? "").trim().toLowerCase();

/**
 * A new key under `prefix`: `<prefix>/<id>.<extension>`, where the id is
 * made by the id generator of the runtime (a UUID v7 by default, the one of
 * `configure({ idGenerator })` or `withRuntime` otherwise) and the
 * extension comes from `mediaType`, the type the input already checked
 * (`file.type` of a `ctx.fileOf` value), never from the client's file name.
 * A type outside {@link MEDIA_EXTENSIONS} gives no extension. `prefix` may
 * be empty, or a key of its own (`"avatars"`, `"users/u1"`).
 *
 * @throws {@link InvalidStorageKey} for a prefix that is not a key, or an
 * id that does not make one.
 */
export function keyOf(prefix: string, mediaType?: string): string {
	if (prefix !== "") checkStorageKey(prefix, "keyOf");
	const essence = mediaType === undefined ? undefined : essenceOf(mediaType);
	// Own entries only: `constructor` or `__proto__` is a type outside the list, not a member of Object.
	const extension =
		essence !== undefined && Object.hasOwn(MEDIA_EXTENSIONS, essence)
			? MEDIA_EXTENSIONS[essence]
			: undefined;
	const name = `${Id.generate().value}${extension === undefined ? "" : `.${extension}`}`;
	return checkStorageKey(prefix === "" ? name : `${prefix}/${name}`, "keyOf");
}
