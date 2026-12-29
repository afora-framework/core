import { EntityFormulaPlan } from "../entity/abstract-entity";
import {
	definitionsOf,
	type EntityEvents,
	type EventDefinition,
} from "../entity/event";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import { RecordPluginConflict } from "../record/exceptions";
import { FormulaConflict } from "./exceptions";
import {
	type AppliedFormula,
	appliedFormulasOf,
	formulaOfPlugin,
} from "./resolve";
import type {
	FormulaDescriptor,
	FormulaEntity,
	FormulaOrigin,
	FormulaPart,
	FormulaPlan,
} from "./types/formula.interface";

/** What the formulas of `entity`, a class made by `entityOf`, give it; `undefined` without any. @experimental */
export function formulaPlanOf(entity: unknown): FormulaPlan | undefined {
	return typeof entity === "function"
		? (entity as { readonly [EntityFormulaPlan]?: FormulaPlan })[
				EntityFormulaPlan
			]
		: undefined;
}

/** The parts of `kind` the formulas of `entity` give it. @internal */
export function formulaPartsOf<PartKind extends FormulaPart["kind"]>(
	entity: unknown,
	kind: PartKind,
): readonly Extract<FormulaPart, { readonly kind: PartKind }>[] {
	return (formulaPlanOf(entity)?.parts ?? []).filter(
		(part): part is Extract<FormulaPart, { readonly kind: PartKind }> =>
			part.kind === kind,
	);
}

/**
 * The formulas of `entity`, a class made by `entityOf`, in the order it lists
 * them; none for anything else.
 *
 * @experimental
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf } from "@afora/core";
 * import { formulasOf } from "@afora/core/experimental";
 *
 * class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text })), {
 * 	formulas: (ctx) => [ctx.publishable],
 * }) {}
 *
 * formulasOf(Post); // [{ name: "publishable", version: "1.0.0" }]
 * ```
 */
export function formulasOf(entity: unknown): readonly FormulaDescriptor[] {
	return formulaPlanOf(entity)?.formulas ?? [];
}

/** What the entity keeps of `formulas` to read rows stored under earlier versions of them. @internal */
export function storedByFormulas(
	formulas: readonly AppliedFormula[],
): Pick<EntityStorageSettings, "drops" | "formulaUpgrades"> {
	const upgrades = formulas.flatMap(({ formula }) => formula.upgrade ?? []);
	return {
		...(formulas.some(({ formula }) => formula.drops !== undefined)
			? { drops: true as const }
			: {}),
		...(upgrades.length === 0
			? {}
			: { formulaUpgrades: Object.freeze(upgrades) }),
	};
}

/** The `formulas` option of the entity `source`, read with the formulas of its builder. @internal */
export function appliedFormulasIn(
	source: string,
	entries: unknown,
	context: unknown,
): readonly AppliedFormula[] {
	if (entries === undefined) return [];
	return appliedFormulasOf(
		source,
		typeof entries === "function" ? entries(context) : entries,
	);
}

/**
 * What `declare` gives; a conflict of a record plugin that one of `formulas`
 * applies is thrown with the name of the formula. @internal
 */
export function withFormulaConflicts<Value>(
	formulas: readonly AppliedFormula[],
	declare: () => Value,
): Value {
	try {
		return declare();
	} catch (error) {
		if (!(error instanceof RecordPluginConflict)) throw error;
		const { plugin, key, owner } = error.details;
		const formula = formulaOfPlugin(formulas, plugin);
		if (formula === undefined) throw error;
		throw new FormulaConflict({
			source: error.source,
			details: {
				formula: formula.name,
				part: key === plugin && owner === "another plugin" ? "plugin" : "key",
				name: key,
				owner,
			},
			cause: error,
		});
	}
}

/** The formula of each event one gave. */
const eventOrigins = new WeakMap<EventDefinition, FormulaOrigin>();

/** The formula `event` comes from; `undefined` for one written by hand. @internal */
export const formulaOfEvent = (
	event: EventDefinition,
): FormulaOrigin | undefined => eventOrigins.get(event);

const CYCLES = [
	"onCreate",
	"onUpdate",
	"onDelete",
	"onRestore",
	"emits",
] as const;

type Resolved = Readonly<
	Record<(typeof CYCLES)[number], readonly EventDefinition[]>
>;

/** The names of the events `events`, those of a formula, makes for `entity`. @internal */
export function eventNamesOf(
	events: (entity: FormulaEntity) => EntityEvents,
	entity: FormulaEntity,
): Partial<Record<(typeof CYCLES)[number], readonly string[]>> {
	const made = events(entity);
	return Object.fromEntries(
		CYCLES.flatMap((cycle) => {
			const reference = made[cycle];
			const names =
				reference === undefined
					? []
					: definitionsOf(reference).map(({ name }) => name);
			return names.length === 0 ? [] : [[cycle, names]];
		}),
	);
}

/**
 * The events `own` of the entity `source` with those its formulas give, made
 * for `entity` when an event is first read: an event names the class, which
 * exists only then. An event of a name the entity, or another formula, already
 * has is refused at that moment. @internal
 */
export function eventsWithFormulas(
	source: string,
	own: EntityEvents,
	plan: FormulaPlan,
	entity: FormulaEntity,
): EntityEvents {
	const given = plan.parts.flatMap((part) =>
		part.kind === "events" ? [part] : [],
	);
	if (given.length === 0) return own;
	let resolved: Resolved | undefined;
	const resolve = (): Resolved => {
		const found: Record<(typeof CYCLES)[number], EventDefinition[]> = {
			onCreate: [],
			onUpdate: [],
			onDelete: [],
			onRestore: [],
			emits: [],
		};
		const owners = new Map<string, string>();
		for (const cycle of CYCLES) {
			const reference = own[cycle];
			if (reference === undefined) continue;
			for (const { name } of definitionsOf(reference)) {
				owners.set(name, `the entity "${source}"`);
			}
		}
		for (const { value, origin } of given) {
			const events = value(entity);
			const owner = `the formula "${origin.formula}"`;
			for (const cycle of CYCLES) {
				const reference = events[cycle];
				if (reference === undefined) continue;
				for (const event of definitionsOf(reference)) {
					const other = owners.get(event.name);
					if (other !== undefined && other !== owner) {
						throw new FormulaConflict({
							source,
							details: {
								formula: origin.formula,
								part: "event",
								name: event.name,
								owner: other,
							},
						});
					}
					owners.set(event.name, owner);
					eventOrigins.set(event, origin);
					found[cycle].push(event);
				}
			}
		}
		return found;
	};
	return Object.freeze(
		Object.fromEntries(
			CYCLES.map((cycle) => [
				cycle,
				() => {
					resolved ??= resolve();
					const reference = own[cycle];
					return [
						...(reference === undefined ? [] : definitionsOf(reference)),
						...resolved[cycle],
					];
				},
			]),
		),
	);
}
