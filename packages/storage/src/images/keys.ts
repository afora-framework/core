import { isStorageKey } from "../key";

/**
 * The keys of an image. An upload is under `uploads/<entity>/<id>/<random>`,
 * and all that may be addressed, the original rewritten and its variants,
 * under `images/<entity>/<id>/<random>/`: the two share `<entity>/<id>/<random>`,
 * from which every key of an image follows. `<id>` is the id itself where it
 * may be a segment of a key, else `_` and the SHA-256 of it: an id may be any
 * text.
 */

const hexOf = (bytes: Uint8Array): string =>
	[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** 128 random bits, so no key of an image is guessed from another. */
export function randomPart(): string {
	return hexOf(crypto.getRandomValues(new Uint8Array(16)));
}

/** Ids written as they are: they hold no `_`, which starts the others. */
const PLAIN = /^[A-Za-z0-9-]{1,200}$/;

/** `<entity>/<id>`, the id as the segment that stands for it. */
export async function rowPathOf(entity: string, id: unknown): Promise<string> {
	const text = String(id);
	if (PLAIN.test(text) && isStorageKey(text)) return `${entity}/${text}`;
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return `${entity}/_${hexOf(new Uint8Array(digest))}`;
}
export const uploadKeyOf = (directory: string): string =>
	`uploads/${directory}`;

export const imageKeyOf = (directory: string, file: string): string =>
	`images/${directory}/${file}`;

/** The parts of `key`, when it is a storage key of `prefix` and `count` parts. */
const partsOf = (key: unknown, prefix: string, count: number) => {
	if (!isStorageKey(key)) return;
	const parts = key.split("/");
	return parts.length === count && parts[0] === prefix ? parts : undefined;
};

/** `images/<entity>/<id>/<random>/` of a key shaped as one `imageKeyOf` gives. */
export const addressedDirectoryOf = (key: unknown): string | undefined => {
	const parts = partsOf(key, "images", 5);
	return parts && `${parts.slice(0, -1).join("/")}/`;
};

/** Whether `key` is shaped as one `uploadKeyOf` gives. */
export const isUploadKey = (key: unknown): boolean =>
	partsOf(key, "uploads", 4) !== undefined;

/**
 * The `<entity>/<id>/<random>` of a key of an image of that row, or
 * `undefined` for any other key: nothing is read or removed by a key that was
 * not made for the row.
 */
export async function directoryOf(
	key: unknown,
	entity: string,
	id: unknown,
): Promise<string | undefined> {
	if (typeof key !== "string") return;
	const [prefix, name, row, random] = key.split("/");
	if (prefix !== "uploads" && prefix !== "images") return;
	if (!random || `${name}/${row}` !== (await rowPathOf(entity, id))) return;
	return `${name}/${row}/${random}`;
}
