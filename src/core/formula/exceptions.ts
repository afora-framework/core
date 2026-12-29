import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";
import type { FormulaRequirement } from "./types/formula.interface";

/**
 * `formulaOf` or `formulaCatalogOf` was given what cannot be a formula or a
 * catalog: an invalid name or version, one name for two parts, a job that runs
 * a use case the formula has not; or an entity lists in `formulas` what is not
 * one, or leaves out a part it cannot. `source` is the formula, or the entity.
 */
export const InvalidFormula = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "InvalidFormula",
	message: (
		{
			reason,
		}: {
			readonly reason: string;
			/** The use cases of formulas a resource gives no access, when that is what is wrong. */
			readonly withoutAccess?: readonly string[];
		},
		source,
	) => `Invalid formula "${source}": ${reason}.`,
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
			why = "",
		}: {
			readonly formula: string;
			readonly part: string;
			readonly name: string;
			readonly owner: string;
			/** What the formula says of it, such as what to serve instead. */
			readonly why?: string;
		},
		source,
	) =>
		`The formula "${formula}" gives "${source}" the ${part} "${name}", which ${owner} already has.${why}`,
});

/** What `requirement` asks for, in words, and what there is in its place. */
function wordsOf(requirement: FormulaRequirement): string {
	switch (requirement.kind) {
		case "key": {
			const { name, takes, found } = requirement;
			return found === undefined
				? `a key "${name}" of kind ${takes}, which it does not have`
				: `a key "${name}" of kind ${takes}, and it is of kind ${found}`;
		}
		case "plugin":
			return `the record plugin "${requirement.name}", which it does not apply`;
		case "unique":
			return `the key "${requirement.name}" to be unique, and it is not`;
		case "tenant":
			return "its repository to tell tenants apart: give repositoryOf a scope";
		case "deletion":
			return 'its repository to keep what is deleted: give repositoryOf deletion: "soft"';
	}
}

/**
 * An entity lacks what a formula it lists `requires`: `requirement` is the key,
 * the record plugin or the unique key, or what its repository has to do.
 * `source` is the entity, or the repository.
 */
export const FormulaRequirementMissing = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "FormulaRequirementMissing",
	message: ({
		formula,
		entity,
		requirement,
	}: {
		readonly formula: string;
		readonly entity: string;
		readonly requirement: FormulaRequirement;
	}) =>
		`The formula "${formula}" on "${entity}" requires ${wordsOf(requirement)}.`,
});

/**
 * A formula uses a sensitive key of the entity, and does not say why in its
 * `sensitive`: `key` is the key, `where` what uses it, and `source` the entity.
 */
export const FormulaSensitiveKey = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "FormulaSensitiveKey",
	message: (
		{
			formula,
			key,
			where,
		}: {
			readonly formula: string;
			readonly key: string;
			readonly where: string;
		},
		source,
	) =>
		// a key named by an option is the application's choice: it says no why
		`The formula "${formula}" uses the sensitive key "${key}" of "${source}" in ${where}: ${where.startsWith("its option") ? "" : `it must say why, with sensitive: { ${key}: "..." }, or `}leave it out.`,
});

/**
 * A formula reads the kind of a key that is not known, that of an opaque
 * property of a spec: what it gives could differ from what the application
 * has. `source` is the entity.
 */
export const OpaqueFormulaKey = exceptionOf({
	layer: ExceptionLayers.Entity,
	name: "OpaqueFormulaKey",
	message: (
		{ formula, key }: { readonly formula: string; readonly key: string },
		source,
	) =>
		`The formula "${formula}" reads the kind of "${key}" of "${source}", an opaque property, whose kind is not known.`,
});
