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
	/** Take it out for a formula with an option that names keys: every entity then pays for the check. */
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
);
