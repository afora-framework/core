import { formulaOf } from "../../core/formula/formula";
import type { IFormula } from "../../core/formula/types/formula.interface";
import { Publishable } from "../record-plugins";

/** What `publishable` gives besides the record plugin. */
export interface PublishableParts {
	readonly useCases: {
		readonly publish: { readonly plugin: "publish" };
		readonly unpublish: { readonly plugin: "unpublish" };
	};
}

/** The `Publishable` plugin with the use cases that publish an entity and make it a draft again. */
export const publishable: IFormula<
	"publishable",
	readonly [typeof Publishable],
	Record<never, never>,
	PublishableParts
> = formulaOf("publishable", {
	description:
		"A publication date, and the use cases that publish an entity and make it a draft again.",
	plugins: [Publishable],
	useCases: {
		publish: {
			plugin: "publish",
			route: { method: "post", path: "/{id}/publish" },
		},
		unpublish: {
			plugin: "unpublish",
			route: { method: "post", path: "/{id}/unpublish" },
		},
	},
});
