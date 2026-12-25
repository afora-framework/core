import { formulaOf } from "../../core/formula/formula";
import type { IFormula } from "../../core/formula/types/formula.interface";
import { Publishable } from "../record-plugins";
import {
	type Unset,
	type UnsetByPlugins,
	unset,
	unsetByPlugins,
} from "./unset";

/** What `publishable` gives besides the record plugin. */
export interface PublishableParts {
	/** `publishedAt` is set by a use case of its own, never by the input that makes the entity. */
	readonly operations: {
		readonly create: Unset<"publishedAt">;
	} & UnsetByPlugins<"publishedAt">;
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
	operations: { create: unset("publishedAt") },
	give: (model) => ({ operations: unsetByPlugins(model, "publishedAt") }),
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
