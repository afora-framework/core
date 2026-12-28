import type { ImageVariant } from "./field";

/** The size of the result for a source of `width` by `height`, as it is shown. */
export function sizeOf(
	width: number,
	height: number,
	box: ImageVariant,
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
