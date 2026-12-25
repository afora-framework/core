import { formulaOf } from "../../core/formula/formula";
import type { IFormula } from "../../core/formula/types/formula.interface";
import { Archivable } from "../record-plugins";
import {
	type Unset,
	type UnsetByPlugins,
	unset,
	unsetByPlugins,
} from "./unset";

/** What `archivable` gives besides the record plugin. */
export interface ArchivableParts {
	/** `archivedAt` is set by a use case of its own, never by the input that makes the entity. */
	readonly operations: {
		readonly create: Unset<"archivedAt">;
	} & UnsetByPlugins<"archivedAt">;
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
	operations: { create: unset("archivedAt") },
	give: (model) => ({ operations: unsetByPlugins(model, "archivedAt") }),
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
