import { formulaOf } from "../../core/formula/formula";
import type { IFormula } from "../../core/formula/types/formula.interface";
import { Taggable } from "../record-plugins";
import { type Unset, unset } from "./unset";

/** What `taggable` gives besides the record plugin. */
export interface TaggableParts {
	/** Who makes an account does not tag it: only `tag` does. */
	readonly operations: {
		/** For an entity that has `authenticatable`. */
		readonly register: Unset<"tags">;
	};
	readonly useCases: {
		readonly tag: { readonly plugin: "tag" };
		readonly untag: { readonly plugin: "untag" };
	};
}

/** The `Taggable` plugin with the use cases that add tags to an entity and take them out. */
export const taggable: IFormula<
	"taggable",
	readonly [typeof Taggable],
	Record<never, never>,
	TaggableParts
> = formulaOf("taggable", {
	description:
		"A list of tags, and the use cases that add tags to an entity and take them out.",
	plugins: [Taggable],
	give: (model) => ({
		operations: (model.has("authenticatable")
			? { register: unset("tags") }
			: {}) as { readonly register: Unset<"tags"> },
	}),
	useCases: {
		tag: {
			plugin: "tag",
			route: { method: "post", path: "/{id}/tag" },
		},
		untag: {
			plugin: "untag",
			route: { method: "post", path: "/{id}/untag" },
		},
	},
});
