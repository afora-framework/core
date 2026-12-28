import type { ImageFit, ImageFormat } from "./field";

/** What `process` makes of an image. Experimental. */
export interface ImageProcessing {
	/** The box of the result, in pixels. */
	readonly width: number;
	readonly height?: number;
	readonly fit: ImageFit;
	readonly format: ImageFormat;
	/**
	 * The result is what is kept in the place of the upload, which is then
	 * removed: write it with little or no loss.
	 */
	readonly original?: boolean;
	/** The most pixels of what is read: more is refused, not decoded. */
	readonly maxPixels: number;
}

/** What `process` gives: the bytes and what they are. Experimental. */
export interface ProcessedImage {
	readonly bytes: Uint8Array;
	readonly width: number;
	readonly height: number;
	/** The media type of `bytes`. */
	readonly type: string;
}

/**
 * The port that decodes an image and writes another from it. It applies the
 * orientation of the source to the pixels, writes none of its metadata, never
 * enlarges it, and throws for bytes that are not an image or hold more than
 * `maxPixels`. `imageProcessorContract` of `@afora/storage/testing` checks
 * it. Experimental.
 */
export interface ImageProcessor {
	/**
	 * Rejects when the processor cannot run, as when what it needs is not
	 * installed. `setImage` asks before it stores anything.
	 */
	ready?(): Promise<void>;
	process(bytes: Uint8Array, options: ImageProcessing): Promise<ProcessedImage>;
}
