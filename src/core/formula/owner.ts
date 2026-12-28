/**
 * What `ownable` takes of the other formulas of an entity (#655): its owner is
 * only held by what carries it, so whatever it does not know to is refused.
 */
import type { AnyFormula, FormulaPart } from "./types/formula.interface";

/** The name of the formula that holds the rows of an entity to their owner. */
const OWNABLE = "ownable";

/** The parts of a formula that reach rows: what runs, or what shows them. */
const REACHES: Readonly<Partial<Record<FormulaPart["kind"], string>>> = {
	useCase: "use case",
	job: "job",
	subscription: "subscription",
	view: "view",
};

/**
 * The first of `parts` that an entity with `ownable` cannot take; `undefined`
 * without the formula. A part passes when its formula, one of `formulas`, says
 * `carriesOwner`, or when it is a standard use case that `ownable` adds the
 * owner to, under its own name.
 */
export function ownerlessPartOf(
	parts: readonly FormulaPart[],
	formulas: readonly AnyFormula[],
): FormulaPart | undefined {
	const guarded = new Set(
		parts.flatMap(({ kind, name, origin }) =>
			kind === "operation" && origin.formula === OWNABLE ? [name] : [],
		),
	);
	if (!formulas.some(({ name }) => name === OWNABLE)) return undefined;
	return parts.find(
		(part) =>
			Object.hasOwn(REACHES, part.kind) &&
			part.origin.formula !== OWNABLE &&
			!formulas.some(
				(formula) =>
					formula.name === part.origin.formula && formula.carriesOwner,
			) &&
			!(
				part.kind === "useCase" &&
				guarded.has(part.name) &&
				(part.value as { readonly plugin?: unknown }).plugin === part.name
			),
	);
}

/** Why `entity` takes no `part`. */
export function ownerlessReason(entity: string, part: FormulaPart): string {
	const { formula } = part.origin;
	return `the formula "${formula}" gives ${entity} the ${REACHES[part.kind]} "${part.name}", which "${OWNABLE}" cannot hold to the owner: it would reach a row whoever it belongs to. Leave it out with { use, without }, take "${OWNABLE}" out, or have "${formula}" say carriesOwner if it does hold the owner itself`;
}
