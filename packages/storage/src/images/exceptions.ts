import { ExceptionLayers, exceptionOf } from "@afora/core";

/**
 * An upload that is not an image `setImage` takes: not a PNG, JPEG, WebP or
 * AVIF, or one of more bytes or pixels than the field allows. Nothing of it
 * was stored. An output answers it with a 400, with an issue at
 * the file. Experimental.
 */
export const InvalidImage = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "InvalidImage",
	message: ({
		reason,
	}: {
		readonly reason: string;
		readonly issues?: readonly object[];
	}) => reason,
});
