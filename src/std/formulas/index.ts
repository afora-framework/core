import { formulaCatalogOf } from "../../core/formula/formula";
import type {
	FormulaContext,
	IFormulaCatalog,
	NamesNoKeys,
} from "../../core/formula/types/formula.interface";
import { archivable } from "./archivable";
import { authenticatable } from "./authenticatable";
import { ownable } from "./ownable";
import { publishable } from "./publishable";
import { searchable } from "./searchable";
import { softDeletable } from "./soft-deletable";
import { taggable } from "./taggable";

/**
 * The standard formulas, by name: a written interface, so that one costs a
 * type check only when it is used.
 *
 * @experimental
 */
export interface StdFormulasByName {
	readonly publishable: typeof publishable;
	readonly archivable: typeof archivable;
	readonly taggable: typeof taggable;
	readonly ownable: typeof ownable;
	readonly authenticatable: typeof authenticatable;
	readonly softDeletable: typeof softDeletable;
	readonly searchable: typeof searchable;
	/**
	 * The keys `searchable` names are texts to the types, and checked when the
	 * entity is declared. Without this mark an editor checks them too, and
	 * every entity pays for it.
	 */
	readonly [NamesNoKeys]?: never;
}

/** What `formulas` of `entityOf` picks from. @experimental */
export type StdFormulaContext = FormulaContext<StdFormulasByName>;

/**
 * The standard formulas, which `formulas` of `entityOf` picks from, as
 * `(ctx) => [ctx.publishable]`.
 *
 * @experimental
 */
export const StdFormulas: IFormulaCatalog<StdFormulasByName> = formulaCatalogOf(
	publishable,
	archivable,
	taggable,
	ownable,
	authenticatable,
	softDeletable,
	searchable,
);
