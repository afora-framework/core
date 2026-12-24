import { formulaOf } from "../../core/formula/formula";
import type {
	FormulaModel,
	IFormula,
} from "../../core/formula/types/formula.interface";
import { Ownable } from "../record-plugins";
import { CALLER } from "./caller";

/** Only for the owner, who is the caller. */
type Owned = {
	readonly owner: { readonly context: "userId" };
	readonly access: { readonly context: { readonly userId: "subject" } };
};

/** What `ownable` gives besides the record plugin. */
export interface OwnableParts {
	readonly operations: {
		readonly create: Owned;
		readonly update: Owned;
		readonly delete: Owned;
		readonly restore: Owned;
		// For an entity that has the record plugin of each.
		readonly publish: Owned;
		readonly unpublish: Owned;
		readonly archive: Owned;
		readonly unarchive: Owned;
		readonly tag: Owned;
		readonly untag: Owned;
		readonly register: Owned;
		readonly apiKeyCreate: Owned;
		readonly apiKeyRevoke: Owned;
	};
}

const owned: Owned = { owner: { context: "userId" }, access: CALLER };

/**
 * The standard use cases that change an entity with a record plugin, by its
 * name: every one that takes `owner`, but for those over the account of the
 * caller. A test of codegen fails when one is missing.
 */
const CHANGES = {
	publishable: ["publish", "unpublish"],
	archivable: ["archive", "unarchive"],
	taggable: ["tag", "untag"],
	authenticatable: ["register"],
	apiKey: ["apiKeyCreate", "apiKeyRevoke"],
} as const;

/** The owner in each use case that changes the entity by a record plugin it has. */
const changesOf = (model: FormulaModel) =>
	Object.fromEntries(
		Object.entries(CHANGES).flatMap(([plugin, useCases]) =>
			model.has(plugin) ? useCases.map((name) => [name, owned]) : [],
		),
	) as Record<(typeof CHANGES)[keyof typeof CHANGES][number], Owned>;

/**
 * The `Ownable` plugin, with the owner filled from the caller by `create`, and
 * every standard use case that changes an entity only for its owner.
 */
export const ownable: IFormula<
	"ownable",
	readonly [typeof Ownable],
	Record<never, never>,
	OwnableParts
> = formulaOf("ownable", {
	description:
		"The owner, filled from the caller by create, and changes only by the owner; the caller is userId of the context.",
	plugins: [Ownable],
	operations: {
		create: owned,
		update: owned,
		delete: owned,
		restore: owned,
	},
	give: (model) => ({ operations: changesOf(model) }),
});
