import { describe, expect, it, test } from "bun:test";
import { type ImageFit, imageInfoOf } from "@afora/storage/images";
import { sharpImageProcessor } from "@afora/storage/images/sharp";
import { imageProcessorContract } from "@afora/storage/testing";
import sharp from "sharp";
import { sizeOf } from "../src/images/size";
import { bytesOf, riffChunk, vp8x, webp } from "./fixtures/images";
import { illustratedApp } from "./image-formula.fixtures";

imageProcessorContract(
	{ describe, it, expect },
	{ name: "sharp", create: () => sharpImageProcessor() },
);

const processor = sharpImageProcessor();

const flat = (width: number, height: number) =>
	sharp({
		create: { width, height, channels: 3, background: { r: 0, g: 0, b: 0 } },
	});

const asked = {
	width: 4096,
	fit: "inside",
	format: "png",
	maxPixels: 40_000_000,
} as const;

/** The brightness of the pixel at `x`, `y` of the fraction of each side. */
async function at(bytes: Uint8Array, x: number, y: number): Promise<number> {
	const { data, info } = await sharp(bytes)
		.removeAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	const column = Math.floor(x * (info.width - 1));
	const row = Math.floor(y * (info.height - 1));
	return data[(row * info.width + column) * info.channels] as number;
}

describe("sharpImageProcessor", () => {
	test("turns the pixels as each of the 8 orientations says (#678)", async () => {
		// A white square in the top left corner of the stored pixels.
		const mark = await flat(16, 16).negate().png().toBuffer();
		const stored = await flat(64, 32)
			.composite([{ input: mark, left: 0, top: 0 }])
			.png()
			.toBuffer();
		// Where the corner is shown, by orientation.
		const shown = [
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1],
			[0, 0],
			[1, 0],
			[1, 1],
			[0, 1],
		] as const;
		for (const [index, [x, y]] of shown.entries()) {
			const source = await sharp(stored)
				.withMetadata({ orientation: index + 1 })
				.jpeg({ quality: 100 })
				.toBuffer();
			expect(imageInfoOf(source)?.orientation).toBe(index + 1);
			const made = await processor.process(source, asked);
			expect([made.width, made.height]).toEqual(
				index < 4 ? [64, 32] : [32, 64],
			);
			expect(await at(made.bytes, x, y)).toBeGreaterThan(200);
			expect(await at(made.bytes, 1 - x, 1 - y)).toBeLessThan(50);
		}
	});

	test("keeps the size of a rotated upload whose header is read late or apart (#678)", async () => {
		// Noise, so that a lossless WebP holds its EXIF past the first MiB.
		const pixels = new Uint8Array(1200 * 900 * 3);
		for (let at = 0; at < pixels.length; at += 65_536) {
			crypto.getRandomValues(pixels.subarray(at, at + 65_536));
		}
		const raw = { raw: { width: 1200, height: 900, channels: 3 } } as const;
		const sources = {
			webp: await sharp(pixels, raw)
				.withMetadata({ orientation: 6 })
				.webp({ lossless: true })
				.toBuffer(),
			avif: await flat(400, 300)
				.withMetadata({ orientation: 6 })
				.avif()
				.toBuffer(),
		};
		expect(sources.webp.length).toBeGreaterThan(1024 * 1024);
		for (const [type, source] of Object.entries(sources)) {
			const blog = illustratedApp(processor, undefined, undefined, {
				maxBytes: 10_000_000,
				maxPixels: 2_000_000,
			});
			const id = await blog.create();
			await blog.setImage(
				id,
				new Blob([new Uint8Array(source)], { type: `image/${type}` }),
			);
			// What the decoder shows: an older libvips writes an AVIF that is not
			// turned at all.
			const { info: shown } = await sharp(source)
				.rotate()
				.png()
				.toBuffer({ resolveWithObject: true });
			const size = { width: shown.width, height: shown.height };
			if (type === "webp") {
				expect(size).toEqual({ width: 900, height: 1200 });
			}
			// an older libvips writes no rotation box in an AVIF to read
			if (imageInfoOf(source)?.orientation !== undefined) {
				expect(await blog.coverOf(id)).toMatchObject({
					state: "pending",
					...size,
				});
			}
			await blog.settle();
			expect(await blog.coverOf(id)).toMatchObject({
				state: "ready",
				...size,
			});
		}
	}, 60_000);

	test("works on one image at a time in the process, whoever asks (#678)", async () => {
		const source = await flat(2000, 2000).png().toBuffer();
		let most = 0;
		const watch = setInterval(() => {
			most = Math.max(most, sharp.counters().process);
		}, 1);
		try {
			const two = [sharpImageProcessor(), sharpImageProcessor()];
			await Promise.all(
				[0, 1, 2, 3, 4].map((n) =>
					(two[n % 2] as typeof processor).process(source, asked),
				),
			);
		} finally {
			clearInterval(watch);
		}
		expect(most).toBe(1);
	});

	test("goes on after an image that is refused (#678)", async () => {
		const source = await flat(4, 4).png().toBuffer();
		const [bad, good] = await Promise.allSettled([
			processor.process(new Uint8Array([1, 2, 3]), asked),
			processor.process(source, asked),
		]);
		expect(bad.status).toBe("rejected");
		expect(good.status).toBe("fulfilled");
	});

	test("keeps the quality of an original, more than that of a variant (#678)", async () => {
		const pixels = new Uint8Array(128 * 128 * 3);
		for (let n = 0; n < pixels.length; n++) pixels[n] = (n * 37) % 251;
		const source = await sharp(pixels, {
			raw: { width: 128, height: 128, channels: 3 },
		})
			.png()
			.toBuffer();
		const lost = async (bytes: Uint8Array) => {
			const read = await sharp(bytes).removeAlpha().raw().toBuffer();
			let sum = 0;
			for (let n = 0; n < pixels.length; n++) {
				sum += Math.abs((read[n] as number) - (pixels[n] as number));
			}
			return sum / pixels.length;
		};
		for (const format of ["jpeg", "webp", "avif"] as const) {
			const variant = await processor.process(source, { ...asked, format });
			const original = await processor.process(source, {
				...asked,
				format,
				original: true,
			});
			expect(await lost(original.bytes)).toBeLessThan(
				await lost(variant.bytes),
			);
		}
		const png = await processor.process(source, { ...asked, original: true });
		expect(await lost(png.bytes)).toBe(0);
	});

	test("writes no EXIF, XMP, IPTC or colour profile of the source (#678)", async () => {
		let tagged = flat(30, 20).withExif({
			IFD0: { Copyright: "taken-at-home" },
			IFD3: { GPSLatitudeRef: "N", GPSLatitude: "12/1 34/1 5678/100" },
		});
		// not in every version
		const xmp = "withXmp" in tagged;
		if (xmp) {
			tagged = tagged.withXmp(
				'<?xml version="1.0"?><x:xmpmeta xmlns:x="adobe:ns:meta/">taken-at-home</x:xmpmeta>',
			);
		}
		const source = await tagged.withIccProfile("p3").jpeg().toBuffer();
		const read = await sharp(source).metadata();
		expect([!!read.exif, !!read.xmp, !!read.icc]).toEqual([true, xmp, true]);
		for (const format of ["webp", "avif", "jpeg", "png"] as const) {
			const made = await processor.process(source, { ...asked, format });
			const found = await sharp(made.bytes).metadata();
			expect([found.exif, found.xmp, found.iptc, found.icc]).toEqual([
				undefined,
				undefined,
				undefined,
				undefined,
			]);
			expect(Buffer.from(made.bytes).includes("taken-at-home")).toBe(false);
		}
	});

	test("gives the size that is told before the job runs (#678)", async () => {
		const sources = [
			[33, 21],
			[21, 33],
			[100, 1],
			[1, 100],
			[7, 7],
		] as const;
		const boxes = [
			[10, undefined],
			[10, 10],
			[64, 5],
			[5, 64],
			[13, 8],
			[200, 200],
		] as const;
		for (const [width, height] of sources) {
			const source = await flat(width, height).png().toBuffer();
			for (const [w, h] of boxes) {
				for (const fit of ["inside", "cover", "contain"] as ImageFit[]) {
					const box = { width: w, height: h, fit };
					const made = await processor.process(source, { ...asked, ...box });
					expect({ width: made.width, height: made.height }).toEqual(
						sizeOf(width, height, box),
					);
				}
			}
		}
	});

	test("pads with nothing where the format has it, and with white in JPEG (#678)", async () => {
		const source = await flat(40, 20).png().toBuffer();
		const box = { ...asked, width: 20, height: 20, fit: "contain" } as const;
		const png = await processor.process(source, box);
		const alpha = await sharp(png.bytes).ensureAlpha().raw().toBuffer();
		expect(alpha[3]).toBe(0);
		const jpeg = await processor.process(source, { ...box, format: "jpeg" });
		expect(await at(jpeg.bytes, 0, 0)).toBeGreaterThan(200);
	});

	test("refuses a file whose header lies (#678)", async () => {
		const refuses = async (bytes: Uint8Array, maxPixels = 40_000_000) => {
			await expect(
				processor.process(bytes, { ...asked, maxPixels }),
			).rejects.toThrow();
		};
		const real = await flat(300, 200).png().toBuffer();
		// The header says more than the data holds.
		const taller = Buffer.from(real);
		taller.writeUInt32BE(20_000, 20);
		taller.writeUInt32BE(Number(Bun.hash.crc32(taller.subarray(12, 29))), 29);
		await refuses(taller);
		// The header says far more than the limit, over almost no data.
		const huge = Buffer.from(real);
		huge.writeUInt32BE(65_535, 16);
		huge.writeUInt32BE(65_535, 20);
		huge.writeUInt32BE(Number(Bun.hash.crc32(huge.subarray(12, 29))), 29);
		await refuses(huge);
		// Cut in the middle of the pixels, in each format read.
		for (const format of ["png", "jpeg", "webp", "avif"] as const) {
			const noise = await sharp({
				create: {
					width: 200,
					height: 200,
					channels: 3,
					background: "black",
					noise: { type: "gaussian", mean: 128, sigma: 40 },
				},
			})
				.toFormat(format)
				.toBuffer();
			await refuses(noise.subarray(0, noise.length >> 1));
		}
		await refuses(real, 59_999);
	});

	test("writes one picture of an animation (#678)", async () => {
		// By hand: what builds one with `sharp` is not in every version.
		const still = await flat(10, 20).webp().toBuffer();
		const frame = riffChunk(
			"ANMF",
			// at 0,0, 9+1 by 19+1, for 10 ms
			bytesOf(
				[0, 0, 0, 0, 0, 0, 9, 0, 0, 19, 0, 0, 10, 0, 0, 0],
				new Uint8Array(still.subarray(12)),
			),
		);
		const two = webp(
			vp8x(10, 20, 2),
			riffChunk("ANIM", new Uint8Array(6)),
			frame,
			frame,
		);
		expect((await sharp(two).metadata()).pages).toBe(2);
		const made = await processor.process(two, asked);
		expect([made.width, made.height]).toEqual([10, 20]);
	});

	test("makes the variants of an uploaded photo through the formula (#678)", async () => {
		const blog = illustratedApp(processor);
		const id = await blog.create();
		const bytes = await flat(40, 20)
			.withExif({ IFD3: { GPSLatitudeRef: "N" } })
			.jpeg()
			.toBuffer();
		await blog.setImage(id, new File([bytes], "p.jpg", { type: "image/jpeg" }));
		await blog.settle();
		const cover = await blog.coverOf(id);
		expect(cover?.state).toBe("ready");
		for (const key of blog.storage.keys()) {
			const stored = await blog.storage.get(key);
			const found = await sharp(await stored?.arrayBuffer()).metadata();
			expect(found.exif).toBeUndefined();
		}
	});
});
