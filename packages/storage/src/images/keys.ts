/**
 * The keys of an image. An upload is under `uploads/<entity>/<id>/<random>`,
 * and all that may be addressed, the original rewritten and its variants,
 * under `images/<entity>/<id>/<random>/`: the two share `<entity>/<id>/<random>`,
 * from which every key of an image follows.
 */

/** 128 random bits, so no key of an image is guessed from another. */
export function randomPart(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export const uploadKeyOf = (directory: string): string =>
	`uploads/${directory}`;

export const imageKeyOf = (directory: string, file: string): string =>
	`images/${directory}/${file}`;

/**
 * The `<entity>/<id>/<random>` of a key of an image of that row, or
 * `undefined` for any other key: nothing is read or removed by a key that was
 * not made for the row.
 */
export function directoryOf(
	key: unknown,
	entity: string,
	id: unknown,
): string | undefined {
	if (typeof key !== "string") return;
	const [prefix, name, row, random] = key.split("/");
	if (prefix !== "uploads" && prefix !== "images") return;
	if (name !== entity || row !== String(id) || !random) return;
	return `${name}/${row}/${random}`;
}
