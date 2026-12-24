import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { parseField } from "../parse/parse";
import type { AnyRecordPlugin } from "../record/types/plugin.interface";
import { isPlain } from "../use-case/steps/references";
import {
	FormulaConflict,
	InvalidFormula,
	InvalidFormulaOption,
} from "./exceptions";
import {
	checkedParts,
	internalsOf,
	isFormula,
	isFormulaUse,
	partNamesOf,
	runsOf,
} from "./formula";
import type {
	AnyFormula,
	FormulaDescriptor,
	FormulaEntry,
	FormulaModel,
	FormulaOrigin,
	FormulaPart,
	FormulaParts,
	FormulaPlan,
} from "./types/formula.interface";

/** An entry of `formulas`, read: its formula, its options and what it leaves out. @internal */
export interface AppliedFormula {
	readonly entry: FormulaEntry;
	readonly formula: AnyFormula;
	/** As they were given, for `describe()`. */
	readonly given: Readonly<Record<string, unknown>>;
	/** As its fields give them, for `give`. */
	readonly options: Readonly<Record<string, unknown>>;
	readonly without: readonly string[];
}

/** The options of `formula` on the entity `source`, checked by their fields. */
function optionsOf(
	source: string,
	formula: AnyFormula,
	given: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
	const invalid = (option: string, reason: string): never => {
		throw new InvalidFormulaOption({
			source,
			details: { formula: formula.name, option, reason },
		});
	};
	for (const option of Object.keys(given)) {
		if (!Object.hasOwn(formula.options, option)) {
			const known = Object.keys(formula.options);
			invalid(
				option,
				known.length === 0
					? "it takes no options"
					: `it takes ${known.join(", ")}`,
			);
		}
	}
	const options: Record<string, unknown> = {};
	for (const [option, spec] of Object.entries(formula.options)) {
		if (given[option] === undefined) {
			if (spec.optional !== true) invalid(option, "it is required");
			continue;
		}
		const parsed = parseField(
			spec.field as BlueprintField,
			given[option],
			[],
			formula.name,
			true,
		);
		if (parsed.issues) {
			const [issue] = parsed.issues;
			const at = issue?.path.join(".") ?? "";
			invalid(
				option,
				`its value is not valid (${at === "" ? "" : `${at}: `}${issue?.code})`,
			);
		} else options[option] = parsed.value;
	}
	return Object.freeze(options);
}

/**
 * Reads the `formulas` of the entity `source`: each entry with its options
 * checked. The same formula twice is refused. @internal
 */
export function appliedFormulasOf(
	source: string,
	entries: unknown,
): readonly AppliedFormula[] {
	const invalid = (reason: string): never => {
		throw new InvalidFormula({ source, details: { reason } });
	};
	if (!Array.isArray(entries)) {
		return invalid("formulas must be a list, or a function that gives one");
	}
	const seen = new Set<string>();
	return entries.map((entry: unknown) => {
		const cut =
			isPlain(entry) && !isFormula(entry) && !isFormulaUse(entry)
				? entry
				: undefined;
		const unknown = Object.keys(cut ?? {}).find(
			(key) => key !== "use" && key !== "without",
		);
		if (unknown !== undefined) {
			invalid(`an entry of formulas takes use and without, not "${unknown}"`);
		}
		const use = cut === undefined ? entry : cut.use;
		if (!isFormula(use) && !isFormulaUse(use)) {
			return invalid(
				typeof use === "function"
					? "a formula that takes options must be called with them, as ctx.name({ ... })"
					: "formulas takes formulas made by formulaOf",
			);
		}
		const formula = isFormula(use) ? use : use.formula;
		const given = isFormula(use) ? {} : use.options;
		const without = cut?.without ?? [];
		if (
			!Array.isArray(without) ||
			without.some((name) => typeof name !== "string")
		) {
			invalid(`without of "${formula.name}" must be a list of names of parts`);
		}
		if (!isPlain(given)) {
			invalid(`the options of "${formula.name}" must be an object`);
		}
		if (seen.has(formula.name)) {
			invalid(`the formula "${formula.name}" is listed twice`);
		}
		seen.add(formula.name);
		return Object.freeze({
			entry: entry as FormulaEntry,
			formula,
			given: Object.freeze({ ...given }),
			options: optionsOf(source, formula, given),
			without: Object.freeze([...new Set(without as readonly string[])]),
		});
	});
}

/**
 * The record plugins `applied` give the entity `source`, after `own`, those it
 * lists itself. One already applied, by hand or by another formula, is
 * refused. @internal
 */
export function formulaPluginsOf(
	source: string,
	own: readonly unknown[],
	applied: readonly AppliedFormula[],
): readonly unknown[] {
	const all = [...own];
	const owners = new Map<unknown, string>();
	const claim = (plugin: unknown, owner: string): void => {
		const { requires = [] } = Object(plugin) as Partial<AnyRecordPlugin>;
		for (const each of [plugin, ...requires]) {
			if (!owners.has(each)) owners.set(each, owner);
		}
	};
	for (const plugin of own) claim(plugin, `the entity "${source}"`);
	for (const { formula } of applied) {
		for (const plugin of formula.plugins) {
			const owner = owners.get(plugin);
			if (owner !== undefined) {
				throw new FormulaConflict({
					source,
					details: {
						formula: formula.name,
						part: "plugin",
						name: plugin.name,
						owner,
					},
				});
			}
			claim(plugin, `the formula "${formula.name}"`);
			all.push(plugin);
		}
	}
	return all;
}

/** The formula that applies the record plugin `name`, itself or as one a plugin of it requires. @internal */
export function formulaOfPlugin(
	applied: readonly AppliedFormula[],
	name: string,
): AnyFormula | undefined {
	return applied.find(({ formula }) =>
		formula.plugins.some((plugin) =>
			[plugin, ...plugin.requires].some((each) => each.name === name),
		),
	)?.formula;
}

/** The parts written in `formula` with those its `give` makes for `model`. */
function givenPartsOf(
	model: FormulaModel,
	{ formula, options }: AppliedFormula,
): FormulaParts {
	const invalid = (reason: string): never => {
		throw new InvalidFormula({
			source: formula.name,
			details: { reason: `on "${model.name}", ${reason}` },
		});
	};
	const { parts, give } = internalsOf(formula);
	if (give === undefined) return parts;
	const given: unknown = give(model, options as never);
	if (!isPlain(given)) return invalid("give must return an object of parts");
	const more = checkedParts(given as FormulaParts, invalid);
	const own = partNamesOf(parts);
	const twice = partNamesOf(more).find((name) => own.includes(name));
	if (twice !== undefined) {
		invalid(`give returns "${twice}", which is already one of its parts`);
	}
	const merged: Record<string, unknown> = { ...parts };
	for (const [kind, value] of Object.entries(more)) {
		merged[kind] =
			kind === "events" ? value : { ...(merged[kind] as object), ...value };
	}
	return merged as FormulaParts;
}

/** The kind of the parts of each setting, in the order of a plan. */
const KINDS = [
	["useCases", "useCase"],
	["operations", "operation"],
	["indexes", "index"],
	["jobs", "job"],
	["subscriptions", "subscription"],
	["views", "view"],
] as const;

/** What a part is called in a message. */
const WORDS: Readonly<Record<string, string>> = {
	useCase: "use case",
};

/**
 * What the formulas of the entity `model` give it: a function of the model and
 * of the entries, with no class, so that a spec gets the same plan. Throws
 * `InvalidFormula` for a part `without` cannot drop, and `FormulaConflict` for
 * one two formulas give. @internal
 */
export function resolveFormulas(
	model: FormulaModel,
	applied: readonly AppliedFormula[],
): FormulaPlan {
	const formulas: FormulaDescriptor[] = [];
	const plan: FormulaPart[] = [];
	const plugins: Record<string, FormulaOrigin> = {};
	const owners = new Map<string, string>();
	const claim = (formula: AnyFormula, part: string, name: string): void => {
		const at = `${part} ${name}`;
		const owner = owners.get(at);
		if (owner !== undefined) {
			throw new FormulaConflict({
				source: model.name,
				details: {
					formula: formula.name,
					part,
					name,
					owner: `the formula "${owner}"`,
				},
			});
		}
		owners.set(at, formula.name);
	};

	for (const entry of applied) {
		const { formula, given, without } = entry;
		const invalid = (reason: string): never => {
			throw new InvalidFormula({
				source: model.name,
				details: { reason },
			});
		};
		const origin: FormulaOrigin = Object.freeze({
			formula: formula.name,
			version: formula.version,
		});
		for (const plugin of formula.plugins) {
			for (const { name } of [plugin, ...plugin.requires]) {
				plugins[name] ??= origin;
			}
		}
		const parts = givenPartsOf(model, entry);
		const names = partNamesOf(parts);
		const unknown = formula.keeps.find((name) => !names.includes(name));
		if (unknown !== undefined) {
			invalid(
				`the formula "${formula.name}" keeps names "${unknown}", which is not one of the parts it gives this entity${names.length === 0 ? "" : ` (${names.join(", ")})`}`,
			);
		}
		for (const name of without) {
			if (formula.plugins.some((plugin) => plugin.name === name)) {
				invalid(
					`"${name}" is a record plugin of the formula "${formula.name}", which without cannot leave out`,
				);
			}
			if (!names.includes(name)) {
				invalid(
					`"${name}" is not a part of the formula "${formula.name}"${names.length === 0 ? "" : ` (${names.join(", ")})`}`,
				);
			}
			if (formula.keeps.includes(name)) {
				invalid(
					`the formula "${formula.name}" needs its part "${name}", which without cannot leave out`,
				);
			}
		}
		for (const { name, run } of runsOf(parts)) {
			if (without.includes(name)) continue;
			if (!Object.hasOwn(parts.useCases ?? {}, String(run))) {
				invalid(
					`"${name}" of the formula "${formula.name}" runs "${String(run)}", which is not one of its use cases`,
				);
			}
			if (without.includes(String(run))) {
				invalid(
					`"${name}" of the formula "${formula.name}" runs "${String(run)}": leave both out`,
				);
			}
		}

		const add = (kind: FormulaPart["kind"], name: string, value: unknown) => {
			plan.push(
				Object.freeze({
					kind,
					name,
					origin,
					kept: formula.keeps.includes(name),
					value,
				}) as FormulaPart,
			);
		};
		const operations: Record<string, Readonly<Record<string, unknown>>> = {};
		for (const [setting, kind] of KINDS) {
			for (const [name, value] of Object.entries(parts[setting] ?? {})) {
				if (without.includes(name)) continue;
				if (kind === "operation") {
					for (const option of Object.keys(value as object)) {
						claim(formula, "option", `${name}.${option}`);
					}
					operations[name] = value as Readonly<Record<string, unknown>>;
				} else claim(formula, WORDS[kind] ?? kind, name);
				add(kind, name, value);
			}
		}
		if (parts.events !== undefined && !without.includes("events")) {
			add("events", "events", parts.events);
		}
		formulas.push(
			Object.freeze({
				name: formula.name,
				version: formula.version,
				...(Object.keys(given).length === 0 ? {} : { options: given }),
				...(without.length === 0 ? {} : { without }),
				...(Object.keys(operations).length === 0
					? {}
					: { operations: Object.freeze(operations) }),
			}),
		);
	}
	return Object.freeze({
		formulas: Object.freeze(formulas),
		parts: Object.freeze(plan),
		plugins: Object.freeze(plugins),
	});
}
