import { formulaOf } from "../../core/formula/formula";
import type { IFormula } from "../../core/formula/types/formula.interface";
import { Archivable } from "../record-plugins";

/** What `archivable` gives besides the record plugin. */
export interface ArchivableParts {
	readonly useCases: {
		readonly archive: { readonly plugin: "archive" };
		readonly unarchive: { readonly plugin: "unarchive" };
	};
}

/** The `Archivable` plugin with the use cases that archive an entity and make it active again. */
export const archivable: IFormula<
	"archivable",
	readonly [typeof Archivable],
	Record<never, never>,
	ArchivableParts
> = formulaOf("archivable", {
	description:
		"An archive date, and the use cases that archive an entity and make it active again.",
	plugins: [Archivable],
	useCases: {
		archive: {
			plugin: "archive",
			route: { method: "post", path: "/{id}/archive" },
		},
		unarchive: {
			plugin: "unarchive",
			route: { method: "post", path: "/{id}/unarchive" },
		},
	},
});
