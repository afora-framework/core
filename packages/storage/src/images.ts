/**
 * `@afora/storage/images`: images of a file storage. `imageOf` declares a
 * field that holds the keys and sizes of an image and of its variants,
 * `ImageProcessor` is the port that makes them, and `imageInfoOf` reads the
 * type and the size of an image from its bytes. Experimental.
 */

export { InvalidImage } from "./images/exceptions";
export {
	type ImageFieldClass,
	type ImageFit,
	type ImageFormat,
	type ImageOptions,
	type ImageValue,
	type ImageVariant,
	imageOf,
	type StoredVariant,
} from "./images/field";
export { ImageFormulas, illustrated } from "./images/formula";
export { type ImageInfo, imageInfoOf } from "./images/info";
export { imagePlugin } from "./images/plugin";
export type {
	ImageProcessing,
	ImageProcessor,
	ProcessedImage,
} from "./images/processor";
export {
	type ImageAddress,
	type ImageUrls,
	type ImageUrlsOptions,
	imageUrls,
} from "./images/urls";
