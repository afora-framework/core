import { InvalidStorageRequest } from "../exceptions";
import { imageInfoOf } from "./info";
import type { ImageProcessing, ImageProcessor } from "./processor";

const refuse = (reason: string): never => {
	throw new InvalidStorageRequest({
		source: "memoryImageProcessor",
		details: { reason },
	});
};

/** The size of the result for a source of `width` by `height`, as it is shown. */
function sizeOf(
	width: number,
	height: number,
	box: ImageProcessing,
): { width: number; height: number } {
	const across = box.width / width;
	const down = box.height === undefined ? across : box.height / height;
	const cut = box.height !== undefined && box.fit !== "inside";
	// `cover` scales to the side that fills the box, and `contain` pads what
	// `inside` leaves: both end with the box, where the image is large enough.
	if (cut) {
		return {
			width: Math.min(box.width, width),
			height: Math.min(box.height as number, height),
		};
	}
	const scale = Math.min(1, across, down);
	return {
		width: Math.max(1, Math.round(width * scale)),
		height: Math.max(1, Math.round(height * scale)),
	};
}

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (const byte of bytes) {
		crc ^= byte;
		for (let bit = 0; bit < 8; bit++) {
			crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
		}
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function chunkOf(type: string, data: Uint8Array): Uint8Array {
	const chunk = new Uint8Array(data.length + 12);
	const view = new DataView(chunk.buffer);
	view.setUint32(0, data.length);
	for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i);
	chunk.set(data, 8);
	view.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
	return chunk;
}

/** A black PNG of 1 bit a pixel, which stays small at any size. */
async function pngOf(width: number, height: number): Promise<Uint8Array> {
	const header = new Uint8Array(13);
	const view = new DataView(header.buffer);
	view.setUint32(0, width);
	view.setUint32(4, height);
	header[8] = 1; // bits of a pixel; the rest, grey with no interlace, is 0
	// A filter byte, then a row.
	const rows = new Uint8Array(height * (1 + Math.ceil(width / 8)));
	const deflated = new Blob([rows])
		.stream()
		.pipeThrough(new CompressionStream("deflate"));
	const parts = [
		Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
		chunkOf("IHDR", header),
		chunkOf("IDAT", new Uint8Array(await new Response(deflated).arrayBuffer())),
		chunkOf("IEND", new Uint8Array(0)),
	];
	const png = new Uint8Array(parts.reduce((all, part) => all + part.length, 0));
	let at = 0;
	for (const part of parts) {
		png.set(part, at);
		at += part.length;
	}
	return png;
}

/**
 * An image processor in memory, for tests and development: it decodes no
 * pixel. From the header of the source it works out the size of the result,
 * and gives a black PNG of that size, whatever the format asked. Experimental.
 */
export function memoryImageProcessor(): ImageProcessor {
	return Object.freeze({
		async process(bytes: Uint8Array, options: ImageProcessing) {
			const source = imageInfoOf(bytes) ?? refuse("The bytes are no image.");
			if (source.width * source.height > options.maxPixels) {
				refuse(`The image has more than ${options.maxPixels} pixels.`);
			}
			const turned = (source.orientation ?? 1) >= 5;
			const { width, height } = sizeOf(
				turned ? source.height : source.width,
				turned ? source.width : source.height,
				options,
			);
			return Object.freeze({
				bytes: await pngOf(width, height),
				width,
				height,
				type: "image/png",
			});
		},
	});
}
