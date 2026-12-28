/**
 * The type and size of an image, read from its bytes. Pure: it decodes no
 * pixel and allocates nothing that a declared size sets.
 */

/** What `imageInfoOf` reads of an image. Experimental. */
export interface ImageInfo {
	/** The media type the bytes are of, whatever the client declared. */
	readonly type:
		| "image/png"
		| "image/jpeg"
		| "image/gif"
		| "image/webp"
		| "image/avif";
	/** The width as stored, before `orientation` is applied. */
	readonly width: number;
	/** The height as stored, before `orientation` is applied. */
	readonly height: number;
	/**
	 * The orientation of EXIF, 1 to 8: from 5 on, the sides are swapped. In an
	 * AVIF it is that of its rotation box.
	 */
	readonly orientation?: number;
	/** The frames of an animation, when more than one was found. */
	readonly pages?: number;
}

/** The most bytes of a file that are read. */
const MAX_HEADER = 1024 * 1024;
/** The most chunks of a WebP whose headers are read in search of its EXIF. */
const MAX_CHUNKS = 100_000;

/** The byte at `at`, or 0 past the end: every read of a number goes through it. */
const u8 = (b: Uint8Array, at: number): number => b[at] ?? 0;
const u16 = (b: Uint8Array, at: number) => u8(b, at) * 256 + u8(b, at + 1);
const u32 = (b: Uint8Array, at: number) => u16(b, at) * 65536 + u16(b, at + 2);
const le16 = (b: Uint8Array, at: number) => u8(b, at) + u8(b, at + 1) * 256;
const le24 = (b: Uint8Array, at: number) => le16(b, at) + u8(b, at + 2) * 65536;
const le32 = (b: Uint8Array, at: number) =>
	le16(b, at) + le16(b, at + 2) * 65536;

/** Whether the bytes at `at` are those of the ASCII `text`. */
function is(b: Uint8Array, at: number, text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (b[at + i] !== text.charCodeAt(i)) return false;
	}
	return true;
}

/** What a format reader gives before the sizes are checked. */
type Read = Omit<ImageInfo, "orientation" | "pages"> & {
	orientation?: number | undefined;
	pages?: number;
};

/** The orientation of the TIFF block in `b` from `at` to `end`. */
function orientationOf(
	b: Uint8Array,
	at: number,
	end: number,
): number | undefined {
	const little = is(b, at, "II");
	if (!little && !is(b, at, "MM")) return undefined;
	const short = little ? le16 : u16;
	const long = little ? le32 : u32;
	if (end - at < 8 || short(b, at + 2) !== 42) return undefined;
	const directory = at + long(b, at + 4);
	if (directory < at + 8 || directory + 2 > end) return undefined;
	const entries = short(b, directory);
	for (let i = 0; i < entries; i++) {
		const entry = directory + 2 + i * 12;
		if (entry + 12 > end) return undefined;
		// The tag of the orientation, held as one SHORT.
		if (short(b, entry) !== 0x0112 || short(b, entry + 2) !== 3) continue;
		const value = short(b, entry + 8);
		return value >= 1 && value <= 8 ? value : undefined;
	}
	return undefined;
}

function pngOf(b: Uint8Array): Read | undefined {
	if (u32(b, 8) !== 13 || !is(b, 12, "IHDR") || b.length < 24) return;
	const read: Read = {
		type: "image/png",
		width: u32(b, 16),
		height: u32(b, 20),
	};
	// Past IHDR, and no further than the pixels: 8 bytes each step, at least.
	for (let at = 33; at + 8 <= b.length; ) {
		const length = u32(b, at);
		const data = at + 8;
		if (is(b, at + 4, "IDAT") || is(b, at + 4, "IEND")) break;
		if (data + length > b.length) break;
		if (is(b, at + 4, "acTL") && length >= 8) read.pages = u32(b, data);
		if (is(b, at + 4, "eXIf")) {
			read.orientation = orientationOf(b, data, data + length);
		}
		at = data + length + 4;
	}
	return read;
}

/** The markers that start a frame: C0 to CF but the tables C4, C8 and CC. */
const startsFrame = (marker: number): boolean =>
	marker >= 0xc0 &&
	marker <= 0xcf &&
	marker !== 0xc4 &&
	marker !== 0xc8 &&
	marker !== 0xcc;

function jpegOf(b: Uint8Array): Read | undefined {
	let orientation: number | undefined;
	let at = 2;
	while (at < b.length) {
		if (b[at] !== 0xff) return;
		while (b[at] === 0xff) at++;
		const marker = u8(b, at);
		at++;
		// Markers that stand alone.
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
		// The pixels, or the end: there was no frame.
		if (marker === 0xda || marker === 0xd9 || marker === 0x00) return;
		const length = u16(b, at);
		if (length < 2) return;
		if (startsFrame(marker)) {
			if (length < 7 || at + 7 > b.length) return;
			return {
				type: "image/jpeg",
				width: u16(b, at + 5),
				height: u16(b, at + 3),
				orientation,
			};
		}
		if (marker === 0xe1 && is(b, at + 2, "Exif\0\0")) {
			orientation ??= orientationOf(b, at + 8, Math.min(at + length, b.length));
		}
		at += length;
	}
	return;
}

/** The first byte after the sub-blocks of a GIF that start at `at`. */
function afterSubBlocks(b: Uint8Array, at: number): number {
	let next = at;
	while (next < b.length && b[next] !== 0) next += u8(b, next) + 1;
	return next + 1;
}

/** The bytes of the colour table that `flags` announces. */
const tableOf = (flags: number): number =>
	flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;

function gifOf(b: Uint8Array): Read | undefined {
	if (b.length < 10) return;
	let width = le16(b, 6);
	let height = le16(b, 8);
	let frames = 0;
	let at = 13 + tableOf(u8(b, 10));
	while (at < b.length) {
		if (b[at] === 0x21) at = afterSubBlocks(b, at + 2);
		else if (b[at] === 0x2c && at + 10 <= b.length) {
			// A decoder grows the screen to hold a frame that passes it.
			width = Math.max(width, le16(b, at + 1) + le16(b, at + 5));
			height = Math.max(height, le16(b, at + 3) + le16(b, at + 7));
			frames++;
			at = afterSubBlocks(b, at + 11 + tableOf(u8(b, at + 9)));
		} else break;
	}
	return {
		type: "image/gif",
		width,
		height,
		...(frames > 1 ? { pages: frames } : {}),
	};
}

/**
 * The orientation of the EXIF chunk of a WebP, which comes after the pixels:
 * only the 8 bytes of each chunk before it are read, however far it is.
 */
function webpExifOf(file: Uint8Array): number | undefined {
	let at = 12;
	for (let i = 0; i < MAX_CHUNKS && at + 8 <= file.length; i++) {
		const length = le32(file, at + 4);
		const data = at + 8;
		if (is(file, at, "EXIF")) {
			const tiff = is(file, data, "Exif\0\0") ? data + 6 : data;
			const end = Math.min(data + length, file.length, tiff + MAX_HEADER);
			return orientationOf(file, tiff, end);
		}
		at = data + length + (length % 2);
	}
	return;
}

function webpOf(b: Uint8Array, file: Uint8Array): Read | undefined {
	let width = 0;
	let height = 0;
	let frames = 0;
	const grow = (w: number, h: number): void => {
		width = Math.max(width, w);
		height = Math.max(height, h);
	};
	for (let at = 12; at + 8 <= b.length; ) {
		const length = le32(b, at + 4);
		const data = at + 8;
		// The canvas and the picture may disagree: the larger of the two counts.
		if (is(b, at, "VP8X") && data + 10 <= b.length) {
			grow(le24(b, data + 4) + 1, le24(b, data + 7) + 1);
		} else if (
			is(b, at, "VP8 ") &&
			data + 10 <= b.length &&
			(u8(b, data) & 1) === 0 &&
			is(b, data + 3, "\x9d\x01\x2a")
		) {
			grow(le16(b, data + 6) & 0x3fff, le16(b, data + 8) & 0x3fff);
		} else if (is(b, at, "VP8L") && data + 5 <= b.length && b[data] === 0x2f) {
			const bits = le32(b, data + 1);
			grow((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
		} else if (is(b, at, "ANMF")) frames++;
		at = data + length + (length % 2);
	}
	return {
		type: "image/webp",
		width,
		height,
		orientation: webpExifOf(file),
		...(frames > 1 ? { pages: frames } : {}),
	};
}

interface Box {
	readonly type: number;
	readonly body: number;
	readonly end: number;
}

/**
 * The box at `at` of a parent that ends at `end`, or `undefined` when its size
 * is smaller than its header or passes the parent: a size is never followed
 * anywhere else.
 */
function boxAt(b: Uint8Array, at: number, end: number): Box | undefined {
	if (at + 8 > Math.min(end, b.length)) return;
	let size = u32(b, at);
	let header = 8;
	if (size === 1) {
		if (at + 16 > Math.min(end, b.length)) return;
		size = u32(b, at + 8) * 2 ** 32 + u32(b, at + 12);
		header = 16;
	} else if (size === 0) size = end - at;
	if (size < header || size > end - at) return;
	return { type: at + 4, body: at + header, end: at + size };
}

/**
 * The boxes from `at` to `end`, or `undefined` when one of them is not whole:
 * half of a list could hide the largest size.
 */
function boxesOf(b: Uint8Array, at: number, end: number): Box[] | undefined {
	if (end > b.length) return;
	const boxes: Box[] = [];
	for (let next = at; next < end; ) {
		const box = boxAt(b, next, end);
		if (box === undefined) return;
		boxes.push(box);
		next = box.end;
	}
	return boxes;
}

/** `irot` turns anti-clockwise, in quarters: as the orientations of EXIF. */
const TURNS = [undefined, 8, 3, 6] as const;

/**
 * The sizes of `ispe` under `meta/iprp/ipco`, the largest one, and the turn of
 * `irot`. A mirror (`imir`) moves no side, so it is not read.
 */
function largestOf(b: Uint8Array, meta: Box): Omit<Read, "type"> | undefined {
	let orientation: number | undefined;
	let width = 0;
	let height = 0;
	// `meta` holds a version and flags before its boxes.
	const inMeta = boxesOf(b, meta.body + 4, meta.end);
	if (inMeta === undefined) return;
	for (const iprp of inMeta) {
		if (!is(b, iprp.type, "iprp")) continue;
		const inIprp = boxesOf(b, iprp.body, iprp.end);
		if (inIprp === undefined) return;
		for (const ipco of inIprp) {
			if (!is(b, ipco.type, "ipco")) continue;
			const properties = boxesOf(b, ipco.body, ipco.end);
			if (properties === undefined) return;
			for (const ispe of properties) {
				if (is(b, ispe.type, "irot") && ispe.body < ispe.end) {
					orientation ??= TURNS[u8(b, ispe.body) & 3];
				}
				if (!is(b, ispe.type, "ispe") || ispe.body + 12 > ispe.end) continue;
				const w = u32(b, ispe.body + 4);
				const h = u32(b, ispe.body + 8);
				if (w * h > width * height) {
					width = w;
					height = h;
				}
			}
		}
	}
	return { width, height, orientation };
}

/** `length` is that of the whole file, which `b` may be the start of. */
function avifOf(b: Uint8Array, length: number): Read | undefined {
	const ftyp = boxAt(b, 0, length);
	if (ftyp === undefined || ftyp.end > b.length) return;
	let avif = false;
	// The major brand, a version, then the compatible brands.
	for (let at = ftyp.body; at + 4 <= ftyp.end; at += 4) {
		if (at === ftyp.body + 4) continue;
		if (is(b, at, "avif") || is(b, at, "avis")) avif = true;
	}
	if (!avif) return;
	for (let at = ftyp.end; at < length; ) {
		const box = boxAt(b, at, length);
		if (box === undefined) return;
		if (is(b, box.type, "meta")) {
			const found = largestOf(b, box);
			return found && { type: "image/avif", ...found };
		}
		at = box.end;
	}
	return;
}

function readerOf(b: Uint8Array, file: Uint8Array): Read | undefined {
	const { length } = file;
	if (is(b, 0, "\x89PNG\r\n\x1a\n")) return pngOf(b);
	if (is(b, 0, "\xff\xd8\xff")) return jpegOf(b);
	if (is(b, 0, "GIF87a") || is(b, 0, "GIF89a")) return gifOf(b);
	if (is(b, 0, "RIFF") && is(b, 8, "WEBP")) return webpOf(b, file);
	if (is(b, 4, "ftyp")) return avifOf(b, length);
	return;
}

/**
 * The type and size of the PNG, JPEG, GIF, WebP or AVIF that `bytes` are the
 * start of, or `undefined` for anything else (SVG included) and for a header
 * that does not say a size. It never throws and reads no more than the first
 * 1 MiB: an image whose size comes after that is not read. The exception is
 * the EXIF of a WebP, looked for by the headers of its chunks.
 *
 * The size is what the file declares, not what decoding it gives: give the
 * decoder a limit of pixels too. Experimental.
 */
export function imageInfoOf(bytes: Uint8Array): ImageInfo | undefined {
	if (!(bytes instanceof Uint8Array)) return;
	const read = readerOf(bytes.subarray(0, MAX_HEADER), bytes);
	if (read === undefined || !(read.width > 0 && read.height > 0)) return;
	const { type, width, height, orientation, pages } = read;
	return {
		type,
		width,
		height,
		...(orientation === undefined ? {} : { orientation }),
		...(pages !== undefined && pages > 1 ? { pages } : {}),
	};
}
