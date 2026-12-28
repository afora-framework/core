import type { ContractRunner } from "@afora/core/testing";
import type { ImageFormat } from "./field";
import { imageInfoOf } from "./info";
import type { ImageProcessing, ImageProcessor } from "./processor";

/** What {@link imageProcessorContract} takes besides the runner. Experimental. */
export interface ImageProcessorContractSettings {
	/** Names the suite: `image processor contract (<name>)`. */
	readonly name?: string;
	readonly create: () => ImageProcessor | Promise<ImageProcessor>;
	/**
	 * The formats it writes in, all four by default. For another one it may
	 * answer in a format of its own, as long as `type` says which.
	 */
	readonly formats?: readonly ImageFormat[];
}

/** A grey JPEG of 40 by 20 pixels with no metadata. */
const JPEG =
	"/9j/wAALCAAUACgBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9sAQwAJCQkJCQkQCQkQFhAQEBYeFhYWFh4mHh4eHh4mLiYmJiYmJi4uLi4uLi4uNzc3Nzc3QEBAQEBISEhISEhISEhI/90ABAAF/9oACAEBAAA/APQKK84+IH/Ll/20/wDZK84or//Q9Aorzj4gf8uX/bT/ANkrziiv/9H0CivOPiB/y5f9tP8A2SvOKK//2Q==";

/** What the metadata of the source says, and no result may. */
const NOTE = "taken-at-home";
/** A latitude of EXIF: 12/1, 34/1 and 5678/100 degrees, minutes and seconds. */
const LATITUDE = [12, 1, 34, 1, 5678, 100];

const textOf = (bytes: Uint8Array): string => {
	let text = "";
	for (const byte of bytes) text += String.fromCharCode(byte);
	return text;
};
const big = (size: 2 | 4, ...values: number[]): string =>
	values
		.map((value) =>
			Array.from({ length: size }, (_, i) =>
				String.fromCharCode((value >>> ((size - 1 - i) * 8)) & 255),
			).join(""),
		)
		.join("");
const segment = (marker: number, data: string): string =>
	`\xff${String.fromCharCode(marker)}${big(2, data.length + 2)}${data}`;

/**
 * `JPEG` with what a phone writes: an EXIF block with the orientation and a
 * GPS position, and a comment.
 */
function photo(orientation: number): Uint8Array {
	const entry = (tag: number, type: number, count: number, value: string) =>
		big(2, tag, type) + big(4, count) + value;
	// The directory at 8, that of the GPS at 38, and the latitude at 68.
	const tiff = [
		`MM\0*${big(4, 8)}`,
		big(2, 2),
		entry(0x0112, 3, 1, big(2, orientation, 0)),
		entry(0x8825, 4, 1, big(4, 38)),
		big(4, 0),
		big(2, 2),
		entry(1, 2, 2, "N\0\0\0"),
		entry(2, 5, 3, big(4, 68)),
		big(4, 0),
		big(4, ...LATITUDE),
	].join("");
	const source = atob(JPEG);
	const text = `${source.slice(0, 2)}${segment(0xe1, `Exif\0\0${tiff}`)}${segment(0xfe, NOTE)}${source.slice(2)}`;
	return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

const ASKED: ImageProcessing = {
	width: 4096,
	height: 4096,
	fit: "inside",
	format: "png",
	maxPixels: 40_000_000,
};

/**
 * The contract test kit of an {@link ImageProcessor}: that the result is what
 * it says it is, that each fit gives its size and none enlarges, that the
 * orientation of the source is applied, that no metadata of it (its location
 * among it) is in the result, and that bytes that are no image, or hold more
 * than `maxPixels`, are refused. Experimental.
 */
export function imageProcessorContract(
	runner: ContractRunner,
	settings: ImageProcessorContractSettings,
): void {
	const { describe, it, expect } = runner;
	const formats = settings.formats ?? ["webp", "avif", "jpeg", "png"];
	const process = async (
		given: Partial<ImageProcessing>,
		source: Uint8Array = photo(1),
	) => (await settings.create()).process(source, { ...ASKED, ...given });
	const sizeOf = async (
		given: Partial<ImageProcessing>,
		source?: Uint8Array,
	) => {
		const { width, height } = await process(given, source);
		return [width, height];
	};
	const refuses = async (call: Promise<unknown>) => {
		let refused = false;
		await call.catch(() => {
			refused = true;
		});
		expect(refused).toBe(true);
	};

	describe(`image processor contract (${settings.name ?? "processor"})`, () => {
		it("gives bytes of the type and size it says, in the format asked (#678)", async () => {
			for (const format of ["webp", "avif", "jpeg", "png"] as const) {
				const made = await process({ width: 20, height: 20, format });
				const found = imageInfoOf(made.bytes);
				expect([found?.type, found?.width, found?.height]).toEqual([
					made.type,
					made.width,
					made.height,
				]);
				if (formats.includes(format)) {
					expect(made.type).toBe(`image/${format}`);
				}
			}
		});

		it("fits the box as asked (#678)", async () => {
			expect(await sizeOf({ width: 20, height: 20 })).toEqual([20, 10]);
			expect(await sizeOf({ width: 10, height: undefined })).toEqual([10, 5]);
			for (const fit of ["cover", "contain"] as const) {
				expect(await sizeOf({ width: 10, height: 10, fit })).toEqual([10, 10]);
			}
		});

		it("never enlarges the image (#678)", async () => {
			for (const fit of ["cover", "contain", "inside"] as const) {
				expect(await sizeOf({ width: 100, height: 100, fit })).toEqual([
					40, 20,
				]);
			}
			expect(await sizeOf({ height: undefined })).toEqual([40, 20]);
		});

		it("applies the orientation of the source to the pixels (#678)", async () => {
			const made = await process({}, photo(6));
			expect([made.width, made.height]).toEqual([20, 40]);
			expect(imageInfoOf(made.bytes)?.orientation ?? 1).toBe(1);
		});

		it("writes none of the metadata of the source, its location among it (#678)", async () => {
			const source = photo(1);
			const secrets = ["Exif", NOTE, big(4, ...LATITUDE)];
			// The source holds each one, or the check below would prove nothing.
			for (const secret of secrets) {
				expect(textOf(source).includes(secret)).toBe(true);
			}
			const kept = source.slice();
			for (const format of formats) {
				const made = textOf((await process({ format }, source)).bytes);
				for (const secret of [...secrets, "eXIf"]) {
					expect(made.includes(secret)).toBe(false);
				}
			}
			expect(source).toEqual(kept);
		});

		it("refuses more pixels than maxPixels, and what is no image (#678)", async () => {
			expect(await sizeOf({ maxPixels: 800 })).toEqual([40, 20]);
			await refuses(process({ maxPixels: 799 }));
			await refuses(process({}, new TextEncoder().encode("<svg/>")));
			await refuses(process({}, new Uint8Array(0)));
		});
	});
}
