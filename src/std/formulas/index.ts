import { formulaCatalogOf } from "../../core/formula/formula";
import type {
	FormulaContext,
	IFormulaCatalog,
} from "../../core/formula/types/formula.interface";
import { publishable } from "./publishable";

/**
 * The standard formulas, by name: a written interface, so that one costs a
 * type check only when it is used.
 *
 * @experimental
 */
export interface StdFormulasByName {
	readonly publishable: typeof publishable;
}

/** What `formulas` of `entityOf` picks from. @experimental */
export type StdFormulaContext = FormulaContext<StdFormulasByName>;

/**
 * The standard formulas, which `formulas` of `entityOf` picks from, as
 * `(ctx) => [ctx.publishable]`.
 *
 * @experimental
 */
export const StdFormulas: IFormulaCatalog<StdFormulasByName> =
	formulaCatalogOf(publishable);
