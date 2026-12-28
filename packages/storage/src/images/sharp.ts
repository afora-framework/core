/**
 * `@afora/storage/images/sharp`: the `ImageProcessor` on `sharp`, an optional
 * peer of the package, loaded when the first image is processed. Experimental.
 */
import {
	InvalidStorageDeclaration,
	InvalidStorageRequest,
} from "../exceptions";
import type { ImageFormat } from "./field";
import type { ImageProcessing, ImageProcessor } from "./processor";
import { sizeOf } from "./size";

/** The options of `sharpImageProcessor`. */
export interface SharpImageProcessorOptions {
	/**
	 * The threads libvips uses for one image, 1 by default. It is a setting of
	 * `sharp` for the whole process.
	 */
	readonly concurrency?: number;
}

/** What is used of `sharp`, so that its types are no dependency. */
interface Pipeline {
	metadata(): Promise<{
		readonly width: number;
		readonly height: number;
		readonly orientation?: number;
	}>;
	/** With no angle, what the orientation of the source says. */
	rotate(): Pipeline;
	resize(options: object): Pipeline;
	flatten(options: object): Pipeline;
	toFormat(format: string, options?: object): Pipeline;
	toBuffer(options: { readonly resolveWithObject: true }): Promise<{
		readonly data: Uint8Array;
		readonly info: { readonly width: number; readonly height: number };
	}>;
}
interface Sharp {
	(input: Uint8Array, options: object): Pipeline;
	concurrency(threads: number): number;
}

/** What the clean original is written with: `png` loses nothing as it is. */
const KEPT: Readonly<Record<ImageFormat, object>> = {
	jpeg: { quality: 92, chromaSubsampling: "4:4:4" },
	webp: { quality: 92, smartSubsample: true },
	avif: { quality: 80, chromaSubsampling: "4:4:4" },
	png: {},
};

// Not a literal where it is imported, so that no bundler follows it.
const SHARP: string = "sharp";

/**
 * The image in work, in the whole process: a decoded image takes hundreds of
 * megabytes, so the next one waits for it.
 */
let last: Promise<unknown> = Promise.resolve();

function alone<Result>(work: () => Promise<Result>): Promise<Result> {
	const next = last.then(work);
	last = next.catch(() => {});
	return next;
}

async function load(concurrency: number): Promise<Sharp> {
	let sharp: Sharp;
	try {
		sharp = ((await import(SHARP)) as { readonly default: Sharp }).default;
	} catch (cause) {
		throw new InvalidStorageDeclaration({
			source: "sharpImageProcessor",
			details: { reason: 'It needs the package "sharp": install it.' },
			cause,
		});
	}
	sharp.concurrency(concurrency);
	return sharp;
}

/**
 * An `ImageProcessor` on `sharp`: the orientation of the source is applied to
 * the pixels, none of its metadata is written, the colours are converted to
 * sRGB, only the first frame of an animation is read, and a file that is cut
 * or holds more than `maxPixels` is refused. Experimental.
 */
export function sharpImageProcessor({
	concurrency = 1,
}: SharpImageProcessorOptions = {}): ImageProcessor {
	if (!Number.isInteger(concurrency) || concurrency < 1) {
		throw new InvalidStorageDeclaration({
			source: "sharpImageProcessor",
			details: { reason: "concurrency is a whole number of 1 or more." },
		});
	}
	let loading: Promise<Sharp> | undefined;
	const loaded = () => {
		loading ??= load(concurrency);
		return loading;
	};
	return Object.freeze({
		async ready() {
			await loaded();
		},
		process: (bytes: Uint8Array, options: ImageProcessing) =>
			alone(async () => {
				const sharp = await loaded();
				const { width, height, fit, format, maxPixels, original } = options;
				const refuse = (cause?: unknown): never => {
					throw new InvalidStorageRequest({
						source: "sharpImageProcessor",
						details: {
							reason: `The bytes are no image of at most ${maxPixels} pixels.`,
						},
						cause,
					});
				};
				// `sharp` takes 0 as no limit.
				if (!(maxPixels >= 1)) refuse();
				const input = {
					limitInputPixels: maxPixels,
					failOn: "error",
					animated: false,
				};
				try {
					// `autoOrient` is not in every version of the range of the peer.
					const read = await sharp(bytes, input).metadata();
					const turned = (read.orientation ?? 1) >= 5;
					const shown = turned
						? { width: read.height, height: read.width }
						: read;
					const size = sizeOf(shown.width, shown.height, {
						width,
						...(height !== undefined && { height }),
						fit,
					});
					let image = sharp(bytes, input)
						.rotate()
						.resize({
							...size,
							// The size is already that of `inside`.
							fit: fit === "inside" ? "fill" : fit,
							// The padding of `contain`; flatten does not reach it.
							background:
								format === "jpeg" ? "#ffffff" : { r: 0, g: 0, b: 0, alpha: 0 },
						});
					// JPEG has no transparency, which would be written black.
					if (format === "jpeg") {
						image = image.flatten({ background: "#ffffff" });
					}
					const { data, info } = await image
						.toFormat(format, original ? KEPT[format] : {})
						.toBuffer({ resolveWithObject: true });
					return Object.freeze({
						bytes: new Uint8Array(data),
						width: info.width,
						height: info.height,
						type: `image/${format}`,
					});
				} catch (cause) {
					return refuse(cause);
				}
			}),
	});
}
