/** Small image headers built by hand, for the tests of `imageInfoOf`. */

export const bytesOf = (...parts: (string | number[] | Uint8Array)[]) => {
	const arrays = parts.map((part) =>
		typeof part === "string"
			? Uint8Array.from(part, (c) => c.charCodeAt(0))
			: Uint8Array.from(part),
	);
	const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
	let at = 0;
	for (const array of arrays) {
		out.set(array, at);
		at += array.length;
	}
	return out;
};

export const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
export const u32 = (n: number) => [...u16(n >>> 16), ...u16(n & 65535)];
export const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
export const le24 = (n: number) => [...le16(n & 65535), (n >>> 16) & 255];
export const le32 = (n: number) => [...le16(n & 65535), ...le16(n >>> 16)];

/** A TIFF header with one entry, the orientation. */
export const tiff = (orientation: number, little = false) =>
	little
		? bytesOf(
				"II",
				le16(42),
				le32(8),
				le16(1),
				le16(0x0112),
				le16(3),
				le32(1),
				le16(orientation),
				le16(0),
				le32(0),
			)
		: bytesOf(
				"MM",
				u16(42),
				u32(8),
				u16(1),
				u16(0x0112),
				u16(3),
				u32(1),
				u16(orientation),
				u16(0),
				u32(0),
			);

export const pngChunk = (type: string, data: number[] | Uint8Array) =>
	bytesOf(u32(data.length), type, data, u32(0));

export const png = (width: number, height: number, ...chunks: Uint8Array[]) =>
	bytesOf(
		[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
		pngChunk("IHDR", bytesOf(u32(width), u32(height), [8, 2, 0, 0, 0])),
		...chunks,
		pngChunk("IDAT", [0]),
		pngChunk("IEND", []),
	);

export const segment = (marker: number, data: number[] | Uint8Array) =>
	bytesOf([0xff, marker], u16(data.length + 2), data);

export const sof = (width: number, height: number, marker = 0xc0) =>
	segment(marker, bytesOf([8], u16(height), u16(width), [1, 1, 0x11, 0]));

export const jpeg = (width: number, height: number, ...before: Uint8Array[]) =>
	bytesOf(
		[0xff, 0xd8],
		...before,
		sof(width, height),
		segment(0xda, [1, 1, 0, 0, 63, 0]),
		[0, 0xff, 0xd9],
	);

export const exifSegment = (orientation: number, little = false) =>
	segment(0xe1, bytesOf("Exif\0\0", tiff(orientation, little)));

/** A GIF image block of one byte of data, at (0, 0). */
export const gifFrame = (width: number, height: number, left = 0, top = 0) =>
	bytesOf(
		[0x2c],
		le16(left),
		le16(top),
		le16(width),
		le16(height),
		[0, 2, 1, 0x4c, 0],
	);

export const gif = (width: number, height: number, ...blocks: Uint8Array[]) =>
	bytesOf("GIF89a", le16(width), le16(height), [0, 0, 0], ...blocks, [0x3b]);

export const riffChunk = (type: string, data: Uint8Array) =>
	bytesOf(type, le32(data.length), data, data.length % 2 ? [0] : []);

export const webp = (...chunks: Uint8Array[]) => {
	const body = bytesOf("WEBP", ...chunks);
	return bytesOf("RIFF", le32(body.length), body);
};

export const vp8 = (width: number, height: number) =>
	riffChunk(
		"VP8 ",
		bytesOf([0x30, 1, 0, 0x9d, 0x01, 0x2a], le16(width), le16(height), [0, 0]),
	);

export const vp8l = (width: number, height: number) =>
	riffChunk(
		"VP8L",
		bytesOf([0x2f], le32(((height - 1) << 14) | (width - 1)), [0]),
	);

export const vp8x = (width: number, height: number, flags = 0) =>
	riffChunk(
		"VP8X",
		bytesOf([flags, 0, 0, 0], le24(width - 1), le24(height - 1)),
	);

export const box = (type: string, ...content: Uint8Array[]) => {
	const body = bytesOf(...content);
	return bytesOf(u32(body.length + 8), type, body);
};

export const ispe = (width: number, height: number) =>
	box("ispe", bytesOf(u32(0), u32(width), u32(height)));

export const ftyp = (brand: string, ...compatible: string[]) =>
	box("ftyp", bytesOf(brand, u32(0), ...compatible));

export const meta = (...properties: Uint8Array[]) =>
	box(
		"meta",
		bytesOf(u32(0)),
		box("hdlr", bytesOf(u32(0), u32(0), "pict")),
		box("iprp", box("ipco", ...properties)),
	);

export const avif = (...properties: Uint8Array[]) =>
	bytesOf(
		ftyp("avif", "mif1"),
		meta(...properties),
		box("mdat", bytesOf([1, 2, 3, 4])),
	);
