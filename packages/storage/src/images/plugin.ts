import { blueprintPluginOf } from "@afora/core";
import { imageOf } from "./field";

/**
 * The blueprint plugin of `ctx.image`: give it to `blueprintBuilderOf` beside
 * `Std`, and declare a field with `ctx.image.with({ variants, formats })`.
 * Experimental.
 */
export const imagePlugin = blueprintPluginOf(
	"image",
	{},
	// A function, as a factory is, which also answers to `with`.
	{ image: Object.assign(imageOf.bind(undefined), { with: imageOf }) },
);
