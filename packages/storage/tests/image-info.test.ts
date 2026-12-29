import { describe, expect, test } from "bun:test";
import { imageInfoOf } from "@afora/storage/images";
import {
	avif,
	box,
	bytesOf,
	exifSegment,
	ftyp,
	gif,
	gifFrame,
	ispe,
	jpeg,
	le16,
	le32,
	meta,
	png,
	pngChunk,
	riffChunk,
	segment,
	sof,
	tiff,
	u32,
	vp8,
	vp8l,
	vp8x,
	webp,
} from "./fixtures/images";

const size = (width: number, height: number) => ({ width, height });

/** One small file of each type, and what is read from it. */
const SAMPLES = [
	["png", png(30, 20), { type: "image/png", ...size(30, 20) }],
	[
		"jpeg",
		jpeg(30, 20, exifSegment(6)),
		{ type: "image/jpeg", ...size(30, 20), orientation: 6 },
	],
	[
		"gif",
		gif(30, 20, gifFrame(30, 20)),
		{ type: "image/gif", ...size(30, 20) },
	],
	["webp VP8", webp(vp8(30, 20)), { type: "image/webp", ...size(30, 20) }],
	["webp VP8L", webp(vp8l(30, 20)), { type: "image/webp", ...size(30, 20) }],
	[
		"webp VP8X",
		webp(vp8x(30, 20), vp8(30, 20)),
		{ type: "image/webp", ...size(30, 20) },
	],
	["avif", avif(ispe(30, 20)), { type: "image/avif", ...size(30, 20) }],
] as const;

describe("imageInfoOf reads the type and the size from the bytes", () => {
	for (const [name, bytes, expected] of SAMPLES) {
		test(`a ${name} (#678)`, () => {
			expect(imageInfoOf(bytes)).toEqual(expected);
		});
	}

	test("reads a view with an offset into a larger buffer (#678)", () => {
		const whole = bytesOf([9, 9, 9], png(3, 4), [9]);
		expect(imageInfoOf(whole.subarray(3, -1))).toMatchObject(size(3, 4));
	});

	test("what is not one of those images is undefined, SVG included (#678)", () => {
		for (const bytes of [
			new Uint8Array(0),
			bytesOf("<?xml?><svg width='1' height='1'/>"),
			bytesOf("<svg xmlns='http://www.w3.org/2000/svg'/>"),
			bytesOf("%PDF-1.7"),
			bytesOf("RIFF", le32(4), "WAVE"),
			bytesOf(ftyp("isom", "mp42"), meta(ispe(3, 3))),
			// The signature alone.
			png(3, 4).subarray(0, 8),
			new Uint8Array(4096),
		]) {
			expect(imageInfoOf(bytes)).toBeUndefined();
		}
		for (const value of [undefined, null, "png", 3, {}, [0xff, 0xd8]]) {
			expect(imageInfoOf(value as unknown as Uint8Array)).toBeUndefined();
		}
	});

	test("the orientation of EXIF, in either byte order, in JPEG, PNG and WebP (#678)", () => {
		for (let value = 1; value <= 8; value++) {
			for (const little of [false, true]) {
				expect(imageInfoOf(jpeg(3, 4, exifSegment(value, little)))).toEqual({
					type: "image/jpeg",
					...size(3, 4),
					orientation: value,
				});
			}
		}
		expect(imageInfoOf(png(3, 4, pngChunk("eXIf", tiff(8))))?.orientation).toBe(
			8,
		);
		expect(
			imageInfoOf(
				webp(vp8x(3, 4, 8), vp8(3, 4), riffChunk("EXIF", tiff(3, true))),
			)?.orientation,
		).toBe(3);
		for (const value of [0, 9, 65535]) {
			expect(imageInfoOf(jpeg(3, 4, exifSegment(value)))).toEqual({
				type: "image/jpeg",
				...size(3, 4),
			});
		}
	});

	test("the pages of an animation (#678)", () => {
		expect(imageInfoOf(gif(3, 4, gifFrame(3, 4)))?.pages).toBeUndefined();
		const three = gif(3, 4, gifFrame(3, 4), gifFrame(1, 1), gifFrame(2, 2));
		expect(imageInfoOf(three)?.pages).toBe(3);
		const apng = png(3, 4, pngChunk("acTL", bytesOf(u32(7), u32(0))));
		expect(imageInfoOf(apng)?.pages).toBe(7);
		const frame = riffChunk("ANMF", new Uint8Array(16));
		expect(imageInfoOf(webp(vp8x(3, 4, 2), frame, frame))?.pages).toBe(2);
	});

	test("every start of frame of JPEG, and not the tables that share their range (#678)", () => {
		for (const marker of [
			0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
			0xcf,
		]) {
			const bytes = bytesOf([0xff, 0xd8], sof(3, 4, marker));
			expect(imageInfoOf(bytes)).toMatchObject(size(3, 4));
		}
		for (const marker of [0xc4, 0xc8, 0xcc]) {
			const bytes = bytesOf([0xff, 0xd8], sof(9, 9, marker), sof(3, 4));
			expect(imageInfoOf(bytes)).toMatchObject(size(3, 4));
		}
		// Fill bytes before a marker, and markers with no length.
		const filled = bytesOf([0xff, 0xd8, 0xff, 0xff, 0xff, 0x01], sof(3, 4));
		expect(imageInfoOf(filled)).toMatchObject(size(3, 4));
		// The start of scan before a frame: the size is not looked for in the data.
		const scan = bytesOf([0xff, 0xd8], segment(0xda, [0]), sof(3, 4));
		expect(imageInfoOf(scan)).toBeUndefined();
	});
});

describe("imageInfoOf never says an image is smaller than it declares", () => {
	test("the largest ispe of an AVIF wins (#678)", () => {
		const found = imageInfoOf(
			avif(ispe(16, 16), ispe(4000, 3000), ispe(160, 120)),
		);
		expect(found).toMatchObject(size(4000, 3000));
		expect(imageInfoOf(avif(ispe(1, 5000), ispe(100, 100)))).toMatchObject(
			size(100, 100),
		);
	});

	test("a frame of a GIF past its screen makes it larger (#678)", () => {
		expect(imageInfoOf(gif(1, 1, gifFrame(65535, 65535)))).toMatchObject(
			size(65535, 65535),
		);
		expect(
			imageInfoOf(gif(10, 10, gifFrame(5, 5), gifFrame(8, 9, 20, 30))),
		).toMatchObject(size(28, 39));
	});

	test("a WebP whose canvas and picture disagree gives the larger (#678)", () => {
		expect(imageInfoOf(webp(vp8x(1, 1), vp8(9000, 8000)))).toMatchObject(
			size(9000, 8000),
		);
		expect(imageInfoOf(webp(vp8x(1, 1), vp8l(9000, 8000)))).toMatchObject(
			size(9000, 8000),
		);
	});

	test("a rotated AVIF says which way it is shown (#678)", () => {
		const irot = (angle: number) => box("irot", new Uint8Array([angle]));
		// `irot` turns anti-clockwise: 1 is what EXIF calls 8, 3 is 6.
		for (const [angle, orientation] of [
			[1, 8],
			[2, 3],
			[3, 6],
		] as const) {
			expect(imageInfoOf(avif(ispe(40, 30), irot(angle)))?.orientation).toBe(
				orientation,
			);
		}
		expect(
			imageInfoOf(avif(ispe(40, 30), irot(0)))?.orientation,
		).toBeUndefined();
	});

	test("the EXIF of a WebP is found after more than 1 MiB of pixels (#678)", () => {
		const late = webp(
			vp8x(30, 20, 8),
			vp8(30, 20),
			riffChunk("JUNK", new Uint8Array(2 * 1024 * 1024)),
			riffChunk("EXIF", tiff(6, true)),
		);
		expect(imageInfoOf(late)).toMatchObject({
			...size(30, 20),
			orientation: 6,
		});
	});

	test("an AVIF whose metadata is not whole within 1 MiB is not read (#678)", () => {
		const far = bytesOf(
			ftyp("avif"),
			box("free", new Uint8Array(1024 * 1024)),
			meta(ispe(3, 4)),
		);
		expect(imageInfoOf(far)).toBeUndefined();
		// A small ispe inside the first MiB and a large one past it.
		const split = bytesOf(
			ftyp("avif"),
			meta(
				ispe(3, 4),
				box("free", new Uint8Array(1024 * 1024)),
				ispe(9000, 9000),
			),
		);
		expect(imageInfoOf(split)).toBeUndefined();
		const near = bytesOf(
			ftyp("avif"),
			box("free", new Uint8Array(1000)),
			meta(ispe(3, 4)),
			box("mdat", new Uint8Array(2 * 1024 * 1024)),
		);
		expect(imageInfoOf(near)).toMatchObject(size(3, 4));
	});

	test("a size past 1 MiB of header is not looked for (#678)", () => {
		const padding = segment(0xe2, new Uint8Array(65533));
		const many = Array<Uint8Array>(17).fill(padding);
		expect(imageInfoOf(jpeg(3, 4, ...many))).toBeUndefined();
		expect(imageInfoOf(jpeg(3, 4, ...many.slice(2)))).toMatchObject(size(3, 4));
	});
});

/** What any input may give: nothing, or sizes that are whole and above zero. */
function check(bytes: Uint8Array): void {
	const found = imageInfoOf(bytes);
	if (found === undefined) return;
	expect(Number.isSafeInteger(found.width) && found.width > 0).toBe(true);
	expect(Number.isSafeInteger(found.height) && found.height > 0).toBe(true);
}

function timed(run: () => void): number {
	const start = performance.now();
	run();
	return performance.now() - start;
}

describe("imageInfoOf on malformed files", () => {
	for (const [name, bytes, expected] of SAMPLES) {
		test(`a ${name} truncated at every byte is nothing or its own size (#678)`, () => {
			for (let end = 0; end <= bytes.length; end++) {
				// A copy, so a read past the end is not answered by the rest.
				const found = imageInfoOf(bytes.slice(0, end));
				if (found !== undefined) {
					expect(found).toMatchObject(size(expected.width, expected.height));
				}
			}
			expect(imageInfoOf(bytes.subarray(0, 4))).toBeUndefined();
		});
	}

	test("sizes of zero are nothing, and huge ones are told as they are (#678)", () => {
		for (const [width, height] of [
			[0, 5],
			[5, 0],
			[0, 0],
		] as const) {
			expect(imageInfoOf(png(width, height))).toBeUndefined();
			expect(imageInfoOf(jpeg(width, height))).toBeUndefined();
			expect(imageInfoOf(gif(width, height))).toBeUndefined();
			expect(imageInfoOf(webp(vp8(width, height)))).toBeUndefined();
			expect(imageInfoOf(avif(ispe(width, height)))).toBeUndefined();
		}
		const huge = 0xffffffff;
		expect(imageInfoOf(png(huge, huge))).toMatchObject(size(huge, huge));
		expect(imageInfoOf(avif(ispe(huge, huge)))).toMatchObject(size(huge, huge));
		expect(imageInfoOf(jpeg(65535, 65535))).toMatchObject(size(65535, 65535));
	});

	test("segments and chunks of length 0 or less than their header end the read or move on (#678)", () => {
		for (const length of [0, 1]) {
			const bytes = bytesOf([0xff, 0xd8, 0xff, 0xe0, 0, length], sof(3, 4));
			expect(imageInfoOf(bytes)).toBeUndefined();
		}
		expect(
			imageInfoOf(bytesOf([0xff, 0xd8], segment(0xe0, []), sof(3, 4))),
		).toMatchObject(size(3, 4));
		const empty = png(
			3,
			4,
			...Array<Uint8Array>(1000).fill(pngChunk("tEXt", [])),
		);
		expect(imageInfoOf(empty)).toMatchObject(size(3, 4));
		expect(
			imageInfoOf(webp(riffChunk("JUNK", new Uint8Array(0)), vp8(3, 4))),
		).toMatchObject(size(3, 4));
		// A GIF extension and a frame with no data.
		const bare = gif(3, 4, bytesOf([0x21, 0xfe, 0]), gifFrame(3, 4));
		expect(imageInfoOf(bare)).toMatchObject(size(3, 4));
	});

	test("nested boxes with lying sizes are not followed past their parent (#678)", () => {
		const lie = (declared: number, type: string, body: Uint8Array) =>
			bytesOf(u32(declared), type, body);
		const inside = ispe(9, 9);
		for (const declared of [0, 1, 2, 7, 9, 0x7fffffff, 0xffffffff]) {
			for (const bytes of [
				bytesOf(ftyp("avif"), lie(declared, "meta", bytesOf(u32(0), inside))),
				bytesOf(
					ftyp("avif"),
					box(
						"meta",
						bytesOf(u32(0)),
						lie(declared, "iprp", box("ipco", inside)),
					),
				),
				avif(lie(declared, "ispe", bytesOf(u32(0), u32(9), u32(9)))),
				bytesOf(lie(declared, "ftyp", bytesOf("avif", u32(0))), meta(inside)),
			]) {
				check(bytes);
			}
		}
		// A child that says it is longer than its parent gives nothing.
		const escaping = bytesOf(
			ftyp("avif"),
			box("meta", bytesOf(u32(0)), box("iprp", lie(500, "ipco", inside))),
			new Uint8Array(1000),
		);
		expect(imageInfoOf(escaping)).toBeUndefined();
		// A box of 64 bits, small and past what fits a number.
		const wide = (high: number, low: number) =>
			bytesOf(u32(1), "free", u32(high), u32(low));
		expect(
			imageInfoOf(bytesOf(ftyp("avif"), wide(0, 16), meta(inside))),
		).toMatchObject(size(9, 9));
		expect(
			imageInfoOf(bytesOf(ftyp("avif"), wide(0xffffffff, 0), meta(inside))),
		).toBeUndefined();
	});

	test("10000 mutations with a fixed seed throw nothing, in bounded time and memory (#678)", () => {
		// xorshift32: the same mutations in every run.
		let state = 0x2545f491;
		const random = (below: number): number => {
			state ^= state << 13;
			state ^= state >>> 17;
			state ^= state << 5;
			state >>>= 0;
			return state % below;
		};
		const extremes = [0, 1, 2, 7, 8, 0x7f, 0x80, 0xfe, 0xff];
		const rss = process.memoryUsage().rss;
		const elapsed = timed(() => {
			for (let round = 0; round < 10_000; round++) {
				const [, sample] = SAMPLES[
					random(SAMPLES.length)
				] as (typeof SAMPLES)[number];
				let bytes = sample.slice();
				for (let edits = 1 + random(8); edits > 0; edits--) {
					const at = random(bytes.length);
					const kind = random(4);
					if (kind === 0) bytes[at] = random(256);
					else if (kind === 1) {
						// A run of one extreme byte: a length that lies.
						bytes.fill(
							extremes[random(extremes.length)] as number,
							at,
							at + 1 + random(4),
						);
					} else if (kind === 2) {
						bytes = bytesOf(
							bytes.subarray(0, at),
							bytes.subarray(random(bytes.length)),
						);
					} else bytes = bytes.slice(0, at + 1);
				}
				check(bytes);
			}
		});
		expect(elapsed).toBeLessThan(5000);
		expect(process.memoryUsage().rss - rss).toBeLessThan(128 * 1024 * 1024);
	});

	test("large hostile files of the smallest pieces are read in bounded time (#678)", () => {
		const fill = (head: Uint8Array, piece: Uint8Array) => {
			const out = new Uint8Array(8 * 1024 * 1024);
			out.set(head);
			for (
				let at = head.length;
				at + piece.length <= out.length;
				at += piece.length
			) {
				out.set(piece, at);
			}
			return out;
		};
		const files = [
			fill(bytesOf([0xff, 0xd8]), bytesOf([0xff])),
			fill(bytesOf([0xff, 0xd8]), segment(0xe0, [])),
			fill(png(3, 4).subarray(0, 33), pngChunk("tEXt", [])),
			fill(gif(3, 4).subarray(0, 13), bytesOf([0x21, 0xfe, 0])),
			fill(gif(3, 4).subarray(0, 13), gifFrame(1, 1)),
			fill(
				bytesOf("GIF89a", le16(3), le16(4), [0, 0, 0, 0x21, 0xfe]),
				bytesOf([1, 0]),
			),
			fill(
				bytesOf("RIFF", le32(0xffffffff), "WEBP"),
				riffChunk("JUNK", new Uint8Array(0)),
			),
			fill(ftyp("avif"), box("free")),
		];
		const elapsed = timed(() => {
			for (const file of files) check(file);
		});
		expect(elapsed).toBeLessThan(2000);
	});
});
