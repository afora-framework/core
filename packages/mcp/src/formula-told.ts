import {
	type CodegenOptions,
	type FormulaPreview,
	type PreviewPart,
	previewFormulas,
	type ResolvedSpec,
	type Spec,
} from "@afora/codegen";

/** A spec with what it extends. */
interface Side {
	readonly spec: Spec;
	readonly extended: Readonly<Record<string, ResolvedSpec>>;
}

/** A formula a write adds, or changes: what to read first, what it gives, and what stored rows lack. */
export interface FormulaTold
	extends Pick<FormulaPreview, "entity" | "formula" | "version"> {
	readonly attention?: readonly string[];
	readonly gives: readonly string[];
	readonly rows?: readonly string[];
}

const lineOf = ({ kind, name, detail, option }: PreviewPart): string =>
	`${kind} ${name}: ${detail}${option === undefined ? "" : ` (${option})`}`;

/**
 * `formulas` of the answer of a write (#687): the same list as `afora add`,
 * a line for each part; nothing for a write that touches no formula.
 */
export function formulasTold(
	before: Side | undefined,
	after: Side,
	options: CodegenOptions,
): { readonly formulas?: readonly FormulaTold[] } {
	const entities = Object.values(after.spec.entities ?? {});
	if (!entities.some((entity) => entity?.formulas !== undefined)) return {};
	const { formulas } = previewFormulas(
		before?.spec ?? { version: 1 },
		after.spec,
		{ before: before?.extended ?? {}, after: after.extended },
		options,
	);
	if (formulas.length === 0) return {};
	return {
		formulas: formulas.map(
			({ entity, formula, version, attention, gives, rows }) => ({
				entity,
				formula,
				version,
				...(attention.length > 0 ? { attention } : {}),
				gives: gives.map(lineOf),
				...(rows.length > 0 ? { rows } : {}),
			}),
		),
	};
}
