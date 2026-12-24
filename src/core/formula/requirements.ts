import { isBlueprint } from "../blueprint/is-blueprint";
import { isPlain } from "../use-case/steps/references";
import {
	FormulaRequirementMissing,
	FormulaSensitiveKey,
	InvalidFormulaOption,
	OpaqueFormulaKey,
} from "./exceptions";
import { formulaModelOf, isOpaqueKey } from "./model";
import type {
	AnyFormula,
	FormulaKeyKind,
	FormulaModel,
	FormulaModelKey,
	FormulaParts,
	FormulaPlan,
	FormulaRequirement,
	FormulaRequirements,
} from "./types/formula.interface";

/** Every kind of key, for what is declared of one. @internal */
export const FORMULA_KEY_KINDS: readonly FormulaKeyKind[] = [
	"text",
	"email",
	"integer",
	"number",
	"money",
	"boolean",
	"date",
	"dateTime",
	"object",
	"list",
	"record",
	"entity",
	"other",
];

/** Whether a key of the kind `kind` is one of `taken`: an integer is a number, and an email a text. */
const fits = (kind: FormulaKeyKind, taken: readonly FormulaKeyKind[]) =>
	taken.includes(kind) ||
	(kind === "integer" && taken.includes("number")) ||
	(kind === "email" && taken.includes("text"));

const isNames = (value: unknown): value is readonly string[] =>
	Array.isArray(value) &&
	value.every((name) => typeof name === "string" && name !== "");

/** Checks `requires` of a formula; `invalid` refuses it. @internal */
export function checkedRequirements(
	requires: unknown,
	invalid: (reason: string) => never,
): FormulaRequirements {
	if (!isPlain(requires)) return invalid("requires must be an object");
	const { keys, plugins, unique, tenant, deletion, ...others } =
		requires as Record<string, unknown>;
	const [stray] = Object.keys(others);
	if (stray !== undefined) {
		invalid(
			`requires has no "${stray}": expected keys, plugins, unique, tenant, deletion`,
		);
	}
	if (
		keys !== undefined &&
		(!isPlain(keys) ||
			Object.values(keys).some(
				(kind) => !(FORMULA_KEY_KINDS as readonly unknown[]).includes(kind),
			))
	) {
		invalid(
			`requires.keys must give each key one of ${FORMULA_KEY_KINDS.join(", ")}`,
		);
	}
	if (plugins !== undefined && !isNames(plugins)) {
		invalid("requires.plugins must be a list of names of record plugins");
	}
	if (unique !== undefined && !isNames(unique)) {
		invalid("requires.unique must be a list of names of keys");
	}
	if (tenant !== undefined && tenant !== true) {
		invalid("requires.tenant must be true, or left out");
	}
	if (deletion !== undefined && deletion !== "soft") {
		invalid('requires.deletion must be "soft", or left out');
	}
	return Object.freeze({ ...requires }) as FormulaRequirements;
}

/** Checks `sensitive` of a formula, why it uses each key; `invalid` refuses it. @internal */
export function checkedReasons(
	sensitive: unknown,
	invalid: (reason: string) => never,
): Readonly<Record<string, string>> {
	if (
		!isPlain(sensitive) ||
		Object.values(sensitive).some(
			(why) => typeof why !== "string" || why.trim() === "",
		)
	) {
		return invalid("sensitive must say, for each key, why it is used");
	}
	return Object.freeze({ ...sensitive }) as Readonly<Record<string, string>>;
}

const missing = (
	source: string,
	formula: string,
	entity: string,
	requirement: FormulaRequirement,
): never => {
	throw new FormulaRequirementMissing({
		source,
		details: { formula, entity, requirement },
	});
};

/** A key of `model`; `undefined` for a name it does not have, of its prototype included. */
const keyOf = (model: FormulaModel, name: string) =>
	Object.hasOwn(model.keys, name) ? model.keys[name] : undefined;

/**
 * Refuses the entity `model` for what `formula` requires and it lacks. What
 * only a repository has is asked by `checkRepositoryRequirements`. `skip`
 * takes a key whose kind is not known. @internal
 */
export function checkRequirements(
	model: FormulaModel,
	{ name: formula, requires = {} }: AnyFormula,
	skip: (key: string) => void,
): void {
	const lacks = (requirement: FormulaRequirement): never =>
		missing(model.name, formula, model.name, requirement);
	for (const plugin of requires.plugins ?? []) {
		if (!model.has(plugin)) lacks({ kind: "plugin", name: plugin });
	}
	for (const [name, takes] of Object.entries(requires.keys ?? {})) {
		const key = keyOf(model, name);
		if (key === undefined) {
			lacks({ kind: "key", name, takes });
		} else if (isOpaqueKey(key)) {
			skip(name);
		} else if (!fits(key.kind, [takes])) {
			lacks({ kind: "key", name, takes, found: key.kind });
		}
	}
	for (const name of requires.unique ?? []) {
		if (keyOf(model, name)?.unique !== true) lacks({ kind: "unique", name });
	}
}

/**
 * Refuses the repository `source` of an entity whose formulas, those of
 * `plan`, require of it what it has not: rows told apart by tenant, or a
 * `delete` that keeps them.
 *
 * @experimental
 */
export function checkRepositoryRequirements(
	source: string,
	entity: string,
	plan: FormulaPlan | undefined,
	{
		tenant,
		deletion,
	}: { readonly tenant: boolean; readonly deletion: "hard" | "soft" },
): void {
	for (const required of plan?.repository ?? []) {
		if (required.tenant === true && !tenant) {
			missing(source, required.formula, entity, { kind: "tenant" });
		}
		if (required.deletion === "soft" && deletion !== "soft") {
			missing(source, required.formula, entity, { kind: "deletion" });
		}
	}
}

/**
 * The names of keys the options `given` to `formula` hold, by option, once
 * each is a key of the entity itself and of a kind the option takes. @internal
 */
export function checkedKeyOptions(
	model: FormulaModel,
	formula: AnyFormula,
	given: Readonly<Record<string, unknown>>,
	skip: (key: string) => void,
): readonly { readonly option: string; readonly key: string }[] {
	return Object.entries(formula.options).flatMap(([option, spec]) => {
		if (spec.type === "value" || given[option] === undefined) return [];
		const invalid = (reason: string): never => {
			throw new InvalidFormulaOption({
				source: model.name,
				details: { formula: formula.name, option, reason },
			});
		};
		const names = (
			spec.type === "keys" ? given[option] : [given[option]]
		) as readonly string[];
		return names.map((name) => {
			const key = keyOf(model, name);
			if (key === undefined) {
				const own = Object.entries(model.keys).flatMap(([other, { plugin }]) =>
					plugin === undefined ? [other] : [],
				);
				return invalid(
					`"${name}" is not a key of the entity (${own.join(", ")})`,
				);
			}
			if (key.plugin !== undefined) {
				invalid(
					`it takes keys of the entity itself, and "${name}" is one the record plugin "${key.plugin}" adds`,
				);
			}
			if (isOpaqueKey(key)) skip(name);
			else if (!fits(key.kind, spec.kinds)) {
				invalid(
					`"${name}" is of kind ${key.kind}, and it takes ${spec.kinds.join(" or ")}`,
				);
			}
			return { option, key: name };
		});
	});
}

/** `model` as `formula` reads it: the kind of a key that is not known cannot be. @internal */
export function readableModel(
	model: FormulaModel,
	formula: string,
): FormulaModel {
	if (!Object.values(model.keys).some(isOpaqueKey)) return model;
	const keys = Object.fromEntries(
		Object.entries(model.keys).map(([name, key]) => [
			name,
			isOpaqueKey(key)
				? (Object.freeze(
						Object.defineProperty({ ...key }, "kind", {
							enumerable: true,
							get(): never {
								throw new OpaqueFormulaKey({
									source: model.name,
									details: { formula, key: name },
								});
							},
						}),
					) as FormulaModelKey)
				: key,
		]),
	);
	return formulaModelOf(model.name, keys, model.plugins);
}

/** A text that names a key, alone or in a path: `"password"`, `"$item.password"`. */
const PATH = /^\$?[\w$]+(\.[\w$]+)*$/;

/** The first of `names` that `value` uses: as a key, or in a text that is a path. */
function usedIn(
	value: unknown,
	names: readonly string[],
	seen = new Set<unknown>(),
): string | undefined {
	if (typeof value === "string") {
		if (!PATH.test(value)) return undefined;
		const segments = value.split(".");
		return names.find((name) => segments.includes(name));
	}
	const held = isBlueprint(value)
		? value.properties
		: Array.isArray(value) || isPlain(value)
			? value
			: undefined;
	if (held === undefined || seen.has(value)) return undefined;
	seen.add(value);
	for (const [key, item] of Object.entries(held)) {
		if (!Array.isArray(held) && names.includes(key)) return key;
		const found = usedIn(item, names, seen);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** `settings` without what names no key of the entity: who may call it, and the words that describe it. */
const readPartOf = ({
	access: _access,
	description: _description,
	tags: _tags,
	...read
}: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
	read;

/** The sensitive keys of `model` that `formula` does not say why it uses. */
const undeclaredIn = (
	model: FormulaModel,
	{ sensitive = {} }: AnyFormula,
): readonly string[] =>
	Object.entries(model.keys).flatMap(([name, key]) =>
		key.sensitive && !Object.hasOwn(sensitive, name) ? [name] : [],
	);

const refuseKey = (
	source: string,
	formula: string,
	key: string,
	where: string,
): never => {
	throw new FormulaSensitiveKey({ source, details: { formula, key, where } });
};

/**
 * Refuses a sensitive key of the entity `model` that `formula` uses and does
 * not say why: in an option, in a record plugin it applies, or in one of
 * `parts`. Code of a use case cannot be read, so it is not checked. Gives the
 * reasons for the sensitive keys the entity has, and those left. @internal
 */
export function checkSensitiveKeys(
	model: FormulaModel,
	formula: AnyFormula,
	options: readonly { readonly option: string; readonly key: string }[],
	parts: FormulaParts,
): {
	readonly reasons: Readonly<Record<string, string>>;
	readonly undeclared: readonly string[];
} {
	const undeclared = undeclaredIn(model, formula);
	const refuse = (key: string, where: string): never =>
		refuseKey(model.name, formula.name, key, where);
	if (undeclared.length > 0) {
		const applied = formula.plugins.flatMap((plugin) =>
			[plugin, ...plugin.requires].map(({ name }) => name),
		);
		for (const name of undeclared) {
			const { plugin } = model.keys[name] as FormulaModelKey;
			if (plugin !== undefined && applied.includes(plugin)) {
				refuse(name, `its record plugin "${plugin}"`);
			}
		}
		for (const { option, key } of options) {
			if (undeclared.includes(key)) refuse(key, `its option "${option}"`);
		}
		for (const [kind, word] of [
			["useCases", "use case"],
			["operations", "options of the operation"],
			["indexes", "index"],
			["jobs", "job"],
			["subscriptions", "subscription"],
		] as const) {
			for (const [name, value] of Object.entries(parts[kind] ?? {})) {
				const { options, ...rest } = value as Record<string, unknown>;
				const key =
					usedIn(readPartOf(rest), undeclared) ??
					usedIn(isPlain(options) ? readPartOf(options) : options, undeclared);
				if (key !== undefined) refuse(key, `its ${word} "${name}"`);
			}
		}
	}
	return {
		reasons: Object.freeze(
			Object.fromEntries(
				Object.entries(formula.sensitive ?? {}).filter(
					([name]) => keyOf(model, name)?.sensitive === true,
				),
			),
		),
		undeclared,
	};
}

/** Refuses the view `name` that `formula` makes for `source` when it has one of `undeclared`. @internal */
export function checkSensitiveView(
	source: string,
	formula: string,
	name: string,
	view: unknown,
	undeclared: readonly string[],
): void {
	const key = usedIn(view, undeclared);
	if (key !== undefined) refuseKey(source, formula, key, `its view "${name}"`);
}
