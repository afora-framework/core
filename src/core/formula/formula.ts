import { isRecordPlugin, isVersion } from "../record/plugin";
import type { AnyRecordPlugin } from "../record/types/plugin.interface";
import { Kind } from "../symbols/kind";
import { isPlain } from "../use-case/steps/references";
import { readKeeps } from "./around";
import { InvalidFormula } from "./exceptions";
import { optionsIn } from "./option";
import {
	checkedReasons,
	checkedRequirements,
	FORMULA_KEY_KINDS,
} from "./requirements";
import type {
	AnyFormula,
	FormulaChange,
	FormulaOperation,
	FormulaOptionSpecs,
	FormulaParts,
	FormulaSettings,
	FormulasByName,
	IFormula,
	IFormulaCatalog,
	IFormulaUse,
} from "./types/formula.interface";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The operations of `resourceOf`, whose names no use case of a formula takes. */
export const FORMULA_OPERATIONS: readonly FormulaOperation[] = Object.freeze([
	"create",
	"get",
	"list",
	"update",
	"delete",
]);

/** The standard use cases made by other formulas that a formula may add options to. */
const FORMULA_CHANGES: readonly FormulaChange[] = [
	"restore",
	"publish",
	"unpublish",
	"archive",
	"unarchive",
	"tag",
	"untag",
	"register",
	"apiKeyCreate",
	"apiKeyRevoke",
	"search",
];

/** What an entry of `formulas` says besides the options of its formula. */
const RESERVED_OPTIONS = ["use", "without", "replace", "before", "after"];

/** The keys of an `access`: a use case of one of these names could not be told from it. */
const ACCESS_KEYS = [
	"public",
	"scopes",
	"owner",
	"context",
	"tenant",
	"verified",
	"secondFactor",
	"flag",
];

/** What `resourceOf` decides, which no formula adds to an operation. */
const RESOURCE_OPTIONS = ["route", "name"];

/** What `formulaOf` keeps of a formula, out of its public shape. */
interface FormulaInternals {
	readonly parts: FormulaParts;
	readonly give: FormulaSettings<
		readonly AnyRecordPlugin[],
		FormulaOptionSpecs,
		FormulaParts
	>["give"];
}

const internals = new WeakMap<object, FormulaInternals>();

/** What `formula` was declared with, but for what it shows. @internal */
export const internalsOf = (formula: AnyFormula): FormulaInternals =>
	internals.get(formula) as FormulaInternals;

/** The kinds of parts, by the setting that holds them, in the order of a plan. */
const PART_KEYS = [
	"useCases",
	"operations",
	"indexes",
	"jobs",
	"subscriptions",
	"views",
] as const;

const SETTINGS = [
	"version",
	"description",
	"plugins",
	"options",
	"carriesOwner",
	"keeps",
	"requires",
	"sensitive",
	"drops",
	"upgrade",
	"give",
	"events",
	...PART_KEYS,
];

/** Whether `value` is a formula made by `formulaOf`. */
export function isFormula(value: unknown): value is AnyFormula {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "formula"
	);
}

/** Whether `value` is a formula with its options, as a call of the context gives it. */
export function isFormulaUse(value: unknown): value is IFormulaUse {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "formula-use"
	);
}

/** Whether `value` is a use case plugin, asked without the module that makes them. */
const isUseCaseMaker = (value: unknown): boolean =>
	(typeof value === "string" && NAME.test(value)) ||
	(typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "use-case-plugin");

/**
 * Checks the parts of the formula `source`, those written in its settings or
 * those its `give` returned; gives them frozen. `invalid` refuses them.
 */
export function checkedParts(
	parts: FormulaParts,
	invalid: (reason: string) => never,
): FormulaParts {
	const names = new Set<string>();
	const checked: Record<string, unknown> = {};
	for (const kind of PART_KEYS) {
		const given: unknown = parts[kind];
		if (given === undefined) continue;
		if (!isPlain(given)) invalid(`${kind} must be an object by name`);
		for (const [name, value] of Object.entries(given as object)) {
			if (!NAME.test(name) || name === "__proto__") {
				invalid(`the name "${name}" of ${kind} must be an identifier`);
			}
			if (kind === "views") {
				if (typeof value !== "function") {
					invalid(`views.${name} must be a function of the entity`);
				}
			} else if (!isPlain(value)) {
				invalid(`${kind}.${name} must be an object`);
			}
			if (name === "events") {
				invalid(`no part can be named "events", which names its events`);
			}
			if (names.has(name)) {
				invalid(`"${name}" names two of its parts, so without could not tell`);
			}
			names.add(name);
		}
		checked[kind] = Object.freeze({ ...(given as object) });
	}
	for (const [name, useCase] of Object.entries(parts.useCases ?? {})) {
		if ((FORMULA_OPERATIONS as readonly string[]).includes(name)) {
			invalid(
				`the use case "${name}" is an operation of resourceOf: add options to it with operations`,
			);
		}
		if (ACCESS_KEYS.includes(name)) {
			invalid(`a use case cannot be named "${name}", a key of access`);
		}
		if (!isUseCaseMaker(useCase.plugin)) {
			invalid(
				`useCases.${name}.plugin must be made by useCasePluginOf, or the name of one of the command`,
			);
		}
		const { options, route } = useCase;
		if (options !== undefined && !isPlain(options)) {
			invalid(`useCases.${name}.options must be an object`);
		}
		for (const key of ["route", "access"]) {
			if (options !== undefined && Object.hasOwn(options, key)) {
				invalid(`useCases.${name} gives ${key} beside options, not in them`);
			}
		}
		if (
			route !== undefined &&
			(!isPlain(route) ||
				(route.path !== undefined &&
					(typeof route.path !== "string" ||
						(route.path !== "" && !route.path.startsWith("/")))))
		) {
			invalid(
				`the path of useCases.${name}.route must start with "/": it comes after that of the resource`,
			);
		}
	}
	for (const [name, options] of Object.entries(parts.operations ?? {})) {
		const known: readonly string[] = [
			...FORMULA_OPERATIONS,
			...FORMULA_CHANGES,
		];
		if (!known.includes(name)) {
			invalid(
				`operations.${name} is not an operation of resourceOf, nor a standard use case that changes an entity (${known.join(", ")})`,
			);
		}
		const decided = RESOURCE_OPTIONS.find((key) =>
			Object.hasOwn(options as object, key),
		);
		if (decided !== undefined) {
			invalid(
				`operations.${name} cannot give ${decided}, which the resource does`,
			);
		}
	}
	if (parts.events !== undefined) {
		if (typeof parts.events !== "function") {
			invalid("events must be a function of the entity");
		}
		checked.events = parts.events;
	}
	return Object.freeze(checked) as FormulaParts;
}

/**
 * Declares a formula: what a behavior gives an entity, under one name. Its
 * `plugins` are applied to the entities that list it in `formulas`; its use
 * cases are served by `resourceOf`, with their route and access; its indexes
 * go to the repositories of the entity, and its jobs, subscriptions and views
 * to the applications that hold it. `give` makes parts out of the entity and
 * of the options the formula takes.
 *
 * @experimental
 * @throws {@link InvalidFormula} when a part is not what its kind takes, or two parts share a name.
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, recordOf, recordPluginOf } from "@afora/core";
 * import { formulaOf } from "@afora/core/experimental";
 *
 * const Pinnable = recordPluginOf(
 * 	"pinnable",
 * 	class extends recordOf(blueprintOf((ctx) => ({ pinned: ctx.optional.boolean }))) {
 * 		pin(): this {
 * 			return this.set("pinned", true);
 * 		}
 * 	},
 * );
 * const pinnable = formulaOf("pinnable", { plugins: [Pinnable] });
 *
 * class Note extends entityOf(blueprintOf((ctx) => ({ body: ctx.text })), {
 * 	formulas: [pinnable],
 * }) {}
 *
 * new Note({ body: "Hi" }).pin().pinned; // true
 * ```
 */
export function formulaOf<
	const Name extends string,
	const Plugins extends readonly AnyRecordPlugin[] = readonly [],
	const Options extends FormulaOptionSpecs = Record<never, never>,
	const Parts extends FormulaParts = Record<never, never>,
	const Given extends FormulaParts = Record<never, never>,
>(
	name: Name,
	settings: FormulaSettings<Plugins, Options, Given> & Parts,
): IFormula<Name, Plugins, Options, Parts & Given> {
	const source = typeof name === "string" ? name : "formulaOf";
	const invalid = (reason: string): never => {
		throw new InvalidFormula({ source, details: { reason } });
	};
	if (typeof name !== "string" || !NAME.test(name)) {
		invalid("its name must be an identifier");
	}
	if (!isPlain(settings)) invalid("it needs its parts");
	const unknown = Object.keys(settings).find((key) => !SETTINGS.includes(key));
	if (unknown !== undefined) {
		invalid(`it has no "${unknown}": expected ${SETTINGS.join(", ")}`);
	}
	const { version = "1.0.0", description, give } = settings;
	if (!isVersion(version)) {
		invalid(`"${String(version)}" is not a semantic version`);
	}
	if (description !== undefined && typeof description !== "string") {
		invalid("its description must be a string");
	}
	if (give !== undefined && typeof give !== "function") {
		invalid("give must be a function");
	}
	const { carriesOwner } = settings;
	if (carriesOwner !== undefined && carriesOwner !== true) {
		invalid("carriesOwner takes true");
	}
	const plugins: readonly AnyRecordPlugin[] = settings.plugins ?? [];
	if (!Array.isArray(plugins) || !plugins.every(isRecordPlugin)) {
		invalid("plugins must be a list of plugins made by recordPluginOf");
	}
	const options: FormulaOptionSpecs = settings.options ?? {};
	if (!isPlain(options)) invalid("options must be an object by name");
	for (const [option, spec] of Object.entries(options)) {
		if (!NAME.test(option) || RESERVED_OPTIONS.includes(option)) {
			invalid(
				`the option "${option}" must be an identifier other than ${RESERVED_OPTIONS.join(", ")}`,
			);
		}
		const known =
			isPlain(spec) &&
			(spec.type === "value"
				? spec.field !== undefined
				: (spec.type === "key" || spec.type === "keys") &&
					Array.isArray(spec.kinds) &&
					spec.kinds.length > 0 &&
					spec.kinds.every((kind) => FORMULA_KEY_KINDS.includes(kind)));
		if (!known) {
			invalid(
				`the option "${option}" must be { type: "value", field }, or { type: "key" or "keys", kinds } with some of ${FORMULA_KEY_KINDS.join(", ")}`,
			);
		}
	}
	const parts = checkedParts(settings, invalid);
	const unread = optionsIn(parts).find((name) => !Object.hasOwn(options, name));
	if (unread !== undefined) {
		invalid(`a part takes the option "${unread}", which it does not have`);
	}
	const { kept: keeps, reasons } = readKeeps(settings.keeps ?? [], invalid);
	const protects = Array.isArray(settings.keeps ?? []) ? undefined : reasons;
	// What `give` makes is only known with an entity.
	if (give === undefined) {
		const missing = Object.keys(reasons).find(
			(part) => !partNamesOf(parts).includes(part),
		);
		if (missing !== undefined) {
			invalid(`keeps names "${missing}", which is not one of its parts`);
		}
		const stray = runsOf(parts).find(
			({ run }) => !Object.hasOwn(parts.useCases ?? {}, String(run)),
		);
		if (stray !== undefined) {
			invalid(
				`"${stray.name}" runs "${String(stray.run)}", which is not one of its use cases`,
			);
		}
	}

	const { requires, sensitive, drops = [], upgrade } = settings;
	if (
		!Array.isArray(drops) ||
		drops.some((key) => typeof key !== "string" || key === "")
	) {
		invalid("drops must be a list of keys that an earlier version gave");
	}
	const given = drops.find((key) =>
		plugins.some((plugin) => plugin.keys.includes(key)),
	);
	if (given !== undefined) {
		invalid(`drops names "${given}", which it still gives`);
	}
	if (upgrade !== undefined && typeof upgrade !== "function") {
		invalid("upgrade must be a function of a stored row");
	}
	const formula: AnyFormula = Object.freeze({
		[Kind]: "formula" as const,
		name,
		version,
		...(description === undefined ? {} : { description }),
		plugins: Object.freeze([...plugins]),
		options: Object.freeze({ ...options }),
		...(carriesOwner === undefined ? {} : { carriesOwner }),
		keeps,
		...(protects === undefined ? {} : { protects }),
		...(requires === undefined
			? {}
			: { requires: checkedRequirements(requires, invalid) }),
		...(sensitive === undefined
			? {}
			: { sensitive: checkedReasons(sensitive, invalid) }),
		...(drops.length === 0
			? {}
			: { drops: Object.freeze([...new Set(drops)]) }),
		...(upgrade === undefined ? {} : { upgrade }),
	});
	internals.set(formula, {
		parts,
		give: give as FormulaInternals["give"],
	});
	return formula as unknown as IFormula<Name, Plugins, Options, Parts & Given>;
}

/** The jobs and subscriptions of `parts`, each with the use case it runs. @internal */
export const runsOf = (
	parts: FormulaParts,
): readonly { readonly name: string; readonly run: unknown }[] =>
	[
		...Object.entries(parts.jobs ?? {}),
		...Object.entries(parts.subscriptions ?? {}),
	].map(([name, { run }]) => ({ name, run }));

/** The names of the parts of `parts`, which `without` and `keeps` take. @internal */
export function partNamesOf(parts: FormulaParts): readonly string[] {
	return [
		...PART_KEYS.flatMap((kind) => Object.keys(parts[kind] ?? {})),
		...(parts.events === undefined ? [] : ["events"]),
	];
}

/** `plugins` by name; the first of a name is the one kept. */
const byNameOf = <Plugin extends { readonly name: string }>(
	plugins: readonly Plugin[],
): Readonly<Record<string, Plugin>> =>
	Object.freeze(
		Object.fromEntries(
			[...plugins].reverse().map((plugin) => [plugin.name, plugin]),
		),
	);

/**
 * A catalog of `formulas`, by name: what an entity builder gives `formulas` to
 * pick from, as `(ctx) => [ctx.publishable]`. A formula that takes options is
 * a function of them there.
 *
 * @experimental
 * @throws {@link InvalidFormula} for what is not a formula, and for two of one name.
 */
export function formulaCatalogOf<const Formulas extends readonly AnyFormula[]>(
	...formulas: Formulas
): IFormulaCatalog<FormulasByName<Formulas>> {
	const invalid = (source: string, reason: string): never => {
		throw new InvalidFormula({ source, details: { reason } });
	};
	const byName: Record<string, AnyFormula> = {};
	const context: Record<string, unknown> = {};
	for (const formula of formulas) {
		if (!isFormula(formula)) {
			invalid("catalog", "a catalog takes formulas made by formulaOf");
		}
		if (Object.hasOwn(byName, formula.name)) {
			invalid(formula.name, "the catalog has another formula with its name");
		}
		byName[formula.name] = formula;
		context[formula.name] =
			Object.keys(formula.options).length === 0
				? formula
				: (options: Readonly<Record<string, unknown>>) =>
						formulaUseOf(formula, options);
	}
	return Object.freeze({
		[Kind]: "formula-catalog" as const,
		formulas: Object.freeze(byName),
		list: Object.freeze([...formulas]),
		context: Object.freeze(context),
		recordPlugins: byNameOf(formulas.flatMap(({ plugins }) => plugins)),
		useCasePlugins: byNameOf(
			formulas.flatMap((formula) =>
				Object.values(internalsOf(formula).parts.useCases ?? {}).flatMap(
					({ plugin }) => (typeof plugin === "string" ? [] : [plugin]),
				),
			),
		),
	}) as unknown as IFormulaCatalog<FormulasByName<Formulas>>;
}

/** `formula` with `options`, checked when an entity is declared with it. @internal */
export function formulaUseOf(
	formula: AnyFormula,
	options: Readonly<Record<string, unknown>>,
): IFormulaUse {
	return Object.freeze({
		[Kind]: "formula-use" as const,
		formula,
		options,
	});
}
