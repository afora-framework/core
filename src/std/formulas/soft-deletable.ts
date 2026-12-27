import { formulaOf } from "../../core/formula/formula";
import type { IFormula } from "../../core/formula/types/formula.interface";

/** What `softDeletable` gives. */
export interface SoftDeletableParts {
	readonly useCases: { readonly restore: { readonly plugin: "restore" } };
}

/**
 * A `delete` that keeps the row, which its repository has to do, with the use
 * case that brings the entity back.
 */
export const softDeletable: IFormula<
	"softDeletable",
	readonly [],
	Record<never, never>,
	SoftDeletableParts
> = formulaOf("softDeletable", {
	description:
		"The use case that brings back what a repository with soft deletion deleted.",
	requires: { deletion: "soft" },
	useCases: {
		restore: {
			plugin: "restore",
			route: { method: "post", path: "/{id}/restore" },
		},
	},
});
