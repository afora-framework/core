import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/**
 * `formulaOf` or `formulaCatalogOf` was given what cannot be a formula or a
 * catalog: an invalid name or version, one name for two parts, a job that runs
 * a use case the formula has not; or an entity lists in `formulas` what is not
 * one, or leaves out a part it cannot. `source` is the formula, or the entity.
 */
export const InvalidFormula = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidFormula",
	message: ({ reason }: { readonly reason: string }, source) =>
		`Invalid formula "${source}": ${reason}.`,
});

/** An entity gives a formula an option it does not take, leaves out one it needs, or gives a value the option refuses; `source` is the entity. */
export const InvalidFormulaOption = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidFormulaOption",
	message: (
		{
			formula,
			option,
			reason,
		}: {
			readonly formula: string;
			readonly option: string;
			readonly reason: string;
		},
		source,
	) =>
		`Invalid option "${option}" of the formula "${formula}" on "${source}": ${reason}.`,
});

/**
 * A formula gives a part that something else already has: `part` is its kind
 * (a key, a use case, a route...), `name` the part, `owner` who has it, and
 * `source` the entity, the repository, the command or the application where
 * they meet. A formula never replaces what was written by hand.
 */
export const FormulaConflict = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "FormulaConflict",
	message: (
		{
			formula,
			part,
			name,
			owner,
		}: {
			readonly formula: string;
			readonly part: string;
			readonly name: string;
			readonly owner: string;
		},
		source,
	) =>
		`The formula "${formula}" gives "${source}" the ${part} "${name}", which ${owner} already has.`,
});
