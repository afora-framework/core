import type { RepositoryIndex } from "../repository/types/query.interface";
import { isPlain } from "../use-case/steps/references";
import { formulaPartsOf } from "./entity";
import { FormulaConflict } from "./exceptions";
import type { FormulaOrigin } from "./types/formula.interface";

/** What tells two indexes apart: the keys they match, in any order, and their order. */
const signatureOf = ({
	where,
	orderBy,
	startsWith,
	search,
}: RepositoryIndex): string =>
	// A repository has one index with `search`, whatever its keys.
	search === undefined
		? JSON.stringify([[...where].sort(), orderBy ?? null, startsWith ?? null])
		: "search";

/**
 * The indexes `declared` for the repository `source` with those the formulas
 * of `entity` give. One of a name, or of the keys and order, of another is
 * refused.
 *
 * @experimental
 */
export function withFormulaIndexes(
	source: string,
	entity: unknown,
	declared: unknown,
): unknown {
	const parts = formulaPartsOf(entity, "index");
	// What is not an object of indexes is refused by the repository.
	if (
		parts.length === 0 ||
		(declared !== undefined && (typeof declared !== "object" || !declared))
	) {
		return declared;
	}
	const indexes: Record<string, unknown> = { ...(declared as object) };
	const names = new Map<string, string>();
	const signatures = new Map<string, string>();
	for (const [name, index] of Object.entries(indexes)) {
		names.set(name, "the repository");
		if (isPlain(index) && Array.isArray(index.where)) {
			signatures.set(
				signatureOf(index as unknown as RepositoryIndex),
				`the index "${name}" of the repository`,
			);
		}
	}
	for (const { name, origin, value } of parts) {
		const signature = Array.isArray(value.where)
			? signatureOf(value)
			: undefined;
		const owner =
			names.get(name) ??
			(signature === undefined ? undefined : signatures.get(signature));
		if (owner !== undefined) {
			throw new FormulaConflict({
				source,
				details: { formula: origin.formula, part: "index", name, owner },
			});
		}
		names.set(name, `the formula "${origin.formula}"`);
		if (signature !== undefined) {
			signatures.set(
				signature,
				`the index "${name}" of the formula "${origin.formula}"`,
			);
		}
		indexes[name] = value;
	}
	return indexes;
}

/** The formula of each index of the repositories of `entity` that one gives, by name. @internal */
export const indexOriginsOf = (
	entity: unknown,
): ReadonlyMap<string, FormulaOrigin> =>
	new Map(
		formulaPartsOf(entity, "index").map(({ name, origin }) => [name, origin]),
	);
