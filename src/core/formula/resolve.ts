import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { parseField } from "../parse/parse";
import { isMarked } from "../record/marks";
import type { AnyRecordPlugin } from "../record/types/plugin.interface";
import { isPlain } from "../use-case/steps/references";
import {
	type AroundParts,
	aroundOf,
	checkAround,
	describedAround,
	describeHook,
	describeReplacement,
} from "./around";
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
import { withOptionValues } from "./option";
import { ownerlessPartOf, ownerlessReason } from "./owner";
import {
	checkedKeyOptions,
	checkRequirements,
	checkSensitiveKeys,
	checkSensitiveView,
	readableModel,
} from "./requirements";
import type {
	AnyFormula,
	FormulaDescriptor,
	FormulaEntity,
	FormulaEntry,
	FormulaModel,
	FormulaOrigin,
	FormulaPart,
	FormulaParts,
	FormulaPartValues,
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
	/** What it puts in the place of its use cases, or around them. */
	readonly around: AroundParts;
}

/** What an entry says besides the options of its formula. */
const ENTRY_KEYS = ["use", "without", "replace", "before", "after"];

/** The name of a key, or the names of several, that an option holds. */
function namesOf(
	type: "key" | "keys",
	value: unknown,
	invalid: (reason: string) => never,
): string | readonly string[] {
	if (type === "key") {
		return typeof value === "string"
			? value
			: invalid("it takes the name of a key");
	}
	return Array.isArray(value) &&
		value.length > 0 &&
		value.every((name) => typeof name === "string") &&
		new Set(value).size === value.length
		? Object.freeze([...(value as string[])])
		: invalid("it takes a list of names of keys, each once");
}

/** The name of `{ env: "NAME" }`; `undefined` for any other value. */
const environmentNameOf = (value: unknown): string | undefined =>
	isPlain(value) &&
	Object.keys(value).join() === "env" &&
	typeof value.env === "string" &&
	value.env !== ""
		? value.env
		: undefined;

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
		if (spec.type !== "value") {
			options[option] = namesOf(spec.type, given[option], (reason) =>
				invalid(option, reason),
			);
			continue;
		}
		const read = (value: unknown): unknown => {
			const parsed = parseField(
				spec.field as BlueprintField,
				value,
				[],
				formula.name,
				true,
			);
			if (parsed.issues) {
				const [issue] = parsed.issues;
				const at = issue?.path.join(".") ?? "";
				return invalid(
					option,
					`its value is not valid (${at === "" ? "" : `${at}: `}${issue?.code})`,
				);
			}
			return parsed.value;
		};
		if (!isMarked(spec.field, "sensitive")) {
			options[option] = read(given[option]);
			continue;
		}
		// A sensitive one is held by a function, which `describe()` and JSON
		// show nothing of; the use case that reads it calls it. One of the
		// environment is read and checked then.
		const name = environmentNameOf(given[option]);
		if (name === undefined) {
			const value = read(given[option]);
			options[option] = Object.freeze(() => value);
		} else {
			options[option] = Object.freeze(() => {
				const value = (
					globalThis as {
						process?: { env?: Record<string, string | undefined> };
					}
				).process?.env?.[name];
				return value === undefined || value === ""
					? invalid(option, `the environment variable ${name} is not set`)
					: read(value);
			});
		}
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
			(key) => !ENTRY_KEYS.includes(key),
		);
		if (unknown !== undefined) {
			invalid(
				`an entry of formulas takes ${ENTRY_KEYS.join(", ")}, not "${unknown}"`,
			);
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
		const options = optionsOf(source, formula, given);
		// A held one is what `describe()` sees of it too: but for the name of a
		// variable, which is no secret.
		const held = Object.entries(options).filter(
			([name]) =>
				typeof options[name] === "function" &&
				environmentNameOf(given[name]) === undefined,
		);
		return Object.freeze({
			entry: entry as FormulaEntry,
			formula,
			given: Object.freeze({ ...given, ...Object.fromEntries(held) }),
			options,
			without: Object.freeze([...new Set(without as readonly string[])]),
			around: aroundOf(formula.name, cut ?? {}, invalid),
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
	const { parts: written, give } = internalsOf(formula);
	const placed = withOptionValues(written, options);
	const parts = placed === written ? written : checkedParts(placed, invalid);
	if (give === undefined) return parts;
	const given: unknown = give(
		readableModel(model, formula.name),
		options as never,
	);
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

/** `parts` but for those `without` leaves out. */
const withoutParts = (
	parts: FormulaParts,
	without: readonly string[],
): FormulaParts =>
	without.length === 0
		? parts
		: (Object.fromEntries(
				Object.entries(parts).map(([setting, held]) => [
					setting,
					typeof held === "function"
						? held
						: Object.fromEntries(
								Object.entries(held as object).filter(
									([name]) => !without.includes(name),
								),
							),
				]),
			) as FormulaParts);

/** Whether `part` holds `value` itself, at any depth of its plain values. */
function holds(part: unknown, value: unknown): boolean {
	if (part === value) return true;
	if (Array.isArray(part)) return part.some((item) => holds(item, value));
	return (
		isPlain(part) && Object.values(part).some((item) => holds(item, value))
	);
}

/**
 * The first option of `formula` whose value `part` holds: the same object, or
 * the names of the keys an option takes. A number or a text of another option
 * says nothing, since the formula may have one like it.
 */
function optionOf(
	formula: AnyFormula,
	options: Readonly<Record<string, unknown>>,
	part: unknown,
): string | undefined {
	return Object.entries(options).find(([option, value]) =>
		formula.options[option]?.type === "value"
			? typeof value === "object" && value !== null && holds(part, value)
			: [value].flat().every((name) => holds(part, name)),
	)?.[0];
}

const declared = new WeakMap<FormulaDescriptor, AnyFormula>();

/**
 * The formula `descriptor`, one of `formulasOf`, describes: what tells one
 * from another of the same name. @experimental
 */
export const formulaOfDescriptor = (
	descriptor: FormulaDescriptor,
): AnyFormula | undefined => declared.get(descriptor);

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
 * one two formulas give. `identity` are the keys of the entity that `model`
 * leaves out. @internal
 */
export function resolveFormulas(
	model: FormulaModel,
	applied: readonly AppliedFormula[],
	identity: readonly string[] = [],
): FormulaPlan {
	const formulas: FormulaDescriptor[] = [];
	const plan: FormulaPart[] = [];
	const plugins: Record<string, FormulaOrigin> = {};
	const repository: NonNullable<FormulaPlan["repository"]>[number][] = [];
	const unchecked: NonNullable<FormulaPlan["unchecked"]>[number][] = [];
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
		const { formula, given, without, around } = entry;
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
		const skip = (key: string): void => {
			if (
				!unchecked.some(
					(each) => each.formula === formula.name && each.key === key,
				)
			) {
				unchecked.push(Object.freeze({ formula: formula.name, key }));
			}
		};
		checkRequirements(model, formula, identity, skip);
		const keyOptions = checkedKeyOptions(model, formula, entry.options, skip);
		const { tenant, deletion } = formula.requires ?? {};
		if (tenant !== undefined || deletion !== undefined) {
			repository.push(
				Object.freeze({
					formula: formula.name,
					...(tenant === undefined ? {} : { tenant }),
					...(deletion === undefined ? {} : { deletion }),
				}),
			);
		}
		const parts = givenPartsOf(model, entry);
		const names = partNamesOf(parts);
		const protects =
			formula.protects ??
			Object.fromEntries(
				formula.keeps.map((name) => [name, "the formula needs it"]),
			);
		const unknown = Object.keys(protects).find((name) => !names.includes(name));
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
		checkAround(
			formula.name,
			around,
			Object.keys(parts.useCases ?? {}),
			without,
			protects,
			invalid,
		);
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

		const { reasons, undeclared } = checkSensitiveKeys(
			model,
			formula,
			keyOptions,
			// One left out gives nothing.
			withoutParts(parts, without),
			skip,
		);
		const add = (kind: FormulaPart["kind"], name: string, value: unknown) => {
			const option = optionOf(formula, entry.options, value);
			const put =
				kind !== "useCase"
					? {}
					: Object.fromEntries(
							(["replace", "before", "after"] as const).flatMap((key) =>
								Object.hasOwn(around[key], name)
									? [[key, around[key][name]]]
									: [],
							),
						);
			plan.push(
				Object.freeze({
					kind,
					name,
					origin:
						option === undefined
							? origin
							: Object.freeze({ ...origin, option }),
					kept: formula.keeps.includes(name),
					value,
					...(Object.keys(put).length === 0
						? {}
						: { around: Object.freeze(put) }),
				}) as FormulaPart,
			);
		};
		const operations: Record<string, Readonly<Record<string, unknown>>> = {};
		for (const [setting, kind] of KINDS) {
			for (const [name, value] of Object.entries(parts[setting] ?? {})) {
				if (without.includes(name)) continue;
				if (kind === "operation") {
					for (const option of Object.keys(value as object)) {
						// Who may call it, the resource settles; and keys two
						// formulas leave out of the input are all left out.
						if (option === "access" || option === "omit") continue;
						claim(formula, "option", `${name}.${option}`);
					}
					operations[name] = value as Readonly<Record<string, unknown>>;
				} else claim(formula, WORDS[kind] ?? kind, name);
				add(
					kind,
					name,
					kind === "view" &&
						undeclared.sensitive.size + undeclared.opaque.size > 0
						? (entity: FormulaEntity, skip?: (key: string) => void) => {
								const view = (value as FormulaPartValues["view"])(entity);
								checkSensitiveView(
									model.name,
									formula.name,
									name,
									view,
									undeclared,
									skip,
								);
								return view;
							}
						: value,
				);
			}
		}
		if (parts.events !== undefined && !without.includes("events")) {
			add("events", "events", parts.events);
		}
		const descriptor: FormulaDescriptor = Object.freeze({
			name: formula.name,
			version: formula.version,
			...(Object.keys(given).length === 0 ? {} : { options: given }),
			...(without.length === 0 ? {} : { without }),
			...describedAround("replace", around.replace, describeReplacement),
			...describedAround("before", around.before, describeHook),
			...describedAround("after", around.after, describeHook),
			...(Object.keys(operations).length === 0
				? {}
				: { operations: Object.freeze(operations) }),
			...(Object.keys(reasons).length === 0 ? {} : { sensitive: reasons }),
		});
		declared.set(descriptor, formula);
		formulas.push(descriptor);
	}
	const ownerless = ownerlessPartOf(
		plan,
		applied.map(({ formula }) => formula),
	);
	if (ownerless !== undefined) {
		throw new InvalidFormula({
			source: model.name,
			details: { reason: ownerlessReason(model.name, ownerless) },
		});
	}
	return Object.freeze({
		formulas: Object.freeze(formulas),
		parts: Object.freeze(plan),
		plugins: Object.freeze(plugins),
		...(repository.length === 0
			? {}
			: { repository: Object.freeze(repository) }),
		...(unchecked.length === 0 ? {} : { unchecked: Object.freeze(unchecked) }),
	});
}
