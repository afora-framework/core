import { fieldOf } from "../../core/blueprint/callable";
import { clearedFieldOf } from "../../core/blueprint/cleared";
import { isBlueprint } from "../../core/blueprint/is-blueprint";
import { isBlueprintList } from "../../core/blueprint/list";
import type {
	BlueprintField,
	IBlueprintCollection,
} from "../../core/blueprint/types/blueprint.interface";
import { keepsData } from "../../core/formula/around";
import { eventNamesOf } from "../../core/formula/entity";
import { InvalidFormula } from "../../core/formula/exceptions";
import { internalsOf } from "../../core/formula/formula";
import { formulaOption } from "../../core/formula/option";
import type {
	AnyFormula,
	FormulaEntity,
	FormulaKeyKind,
	FormulaModel,
	FormulaParts,
} from "../../core/formula/types/formula.interface";
import type {
	FormulaCatalogEntry,
	FormulaEventsData,
	FormulaFieldData,
	FormulaOptionData,
	FormulaPartsData,
	FormulaRecordPluginData,
	FormulaUseCasePluginData,
} from "../../core/formula/types/package.interface";
import { isProperty } from "../../core/property/is-property";
import { propertyLineageOf } from "../../core/property/lineage";
import { derivedSourcesOf } from "../../core/record/derived-keys";
import type { AnyRecordPlugin } from "../../core/record/types/plugin.interface";
import { isPlain } from "../../core/use-case/steps/references";
import type { AnyUseCasePlugin } from "../../core/use-case/types/plugin.interface";
import { blueprintOf } from "../blueprint";
import { Std } from "../blueprint-plugin";
import { entityOf } from "../entity";
import { StdRecordPlugins } from "../record-plugins";
import { StdUseCases } from "../use-cases/index";
import { StdFormulas } from "./index";

type Json = Readonly<Record<string, unknown>>;
type Refuse = (reason: string) => never;

/** `value` as JSON holds it; `at` names it when it is not JSON. */
function jsonOf(value: unknown, at: string, refuse: Refuse): unknown {
	if (value instanceof RegExp) return value.source;
	if (Array.isArray(value)) {
		return value.map((item, index) => jsonOf(item, `${at}.${index}`, refuse));
	}
	if (isPlain(value)) {
		return Object.fromEntries(
			Object.entries(value).flatMap(([key, item]) =>
				item === undefined ? [] : [[key, jsonOf(item, `${at}.${key}`, refuse)]],
			),
		);
	}
	return value === null ||
		typeof value === "string" ||
		typeof value === "boolean" ||
		(typeof value === "number" && Number.isFinite(value))
		? value
		: refuse(`${at} is not JSON, so a spec cannot be read by it`);
}

const STD_PROPERTIES = Object.entries(
	Std.properties as Readonly<Record<string, unknown>>,
);

/** The name an `afora.json` gives a factory, by what its lineage calls it. */
const FACTORIES: Readonly<Record<string, string>> = {
	fileOf: "file",
	moneyOf: "money",
	sequenceOf: "sequence",
};

/** The property `given` as an `afora.json` writes it; `undefined` for one it has no words for. */
function propertyData(given: BlueprintField): Json | undefined {
	const field = fieldOf(given);
	const std = STD_PROPERTIES.find(([, property]) => property === field)?.[0];
	if (std !== undefined) return { type: std };
	const lineage = propertyLineageOf(field);
	if (lineage === undefined) return undefined;
	if (lineage.kind === "optional") {
		const base = propertyData(lineage.base);
		return base && { ...base, optional: true };
	}
	if (lineage.kind === "refined") {
		const base = propertyData(lineage.base);
		const { fill, renamedFrom, ...options } = lineage.options;
		const refines = Object.keys(options).length > 0;
		if (base === undefined || (refines && base.type === undefined)) {
			return undefined;
		}
		return {
			...base,
			...(refines ? { with: { ...(base.with as object), ...options } } : {}),
			...(fill === undefined ? {} : { fill }),
			...(renamedFrom === undefined ? {} : { renamedFrom }),
		};
	}
	const { optional, ...args } = lineage.args;
	const mark = optional === true ? { optional } : {};
	if (lineage.factory === "enumOf") {
		const { values, ...rest } = args;
		return { enum: values, ...rest, ...mark };
	}
	const factory = Object.hasOwn(FACTORIES, lineage.factory)
		? (FACTORIES[lineage.factory] as string)
		: undefined;
	return factory === undefined ? undefined : { [factory]: args, ...mark };
}

/**
 * The default a class gives a key that is left out, which its schema does not
 * have. An enum with none says so: data with no word of it is of a version of
 * afora that did not tell it.
 */
const defaultData = (given: unknown, schema: Json): Json =>
	given !== undefined
		? { default: given }
		: Object.hasOwn(schema, "enum")
			? { noDefault: true }
			: {};

/** `field` as an `afora.json` writes it, with `{ schema }` for a property of the package. */
function fieldData(
	field: BlueprintField,
	at: string,
	refuse: Refuse,
): FormulaFieldData {
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) {
		return { ...objectOf(fieldData(cleared, at, refuse)), clearable: true };
	}
	if (isProperty(field)) {
		const { type } = field;
		const schema = () => JSON.parse(JSON.stringify(type.schema.type.Type()));
		const data = propertyData(field) ?? {
			name: type.name,
			schema: schema(),
			...defaultData(type.inputDefault, schema()),
			...(type.sensitive === true ? { sensitive: true } : {}),
			...(type.unique === true ? { unique: true } : {}),
			...(type.optional === true ? { optional: true } : {}),
		};
		const json = jsonOf(data, at, refuse) as Json;
		return Object.keys(json).length === 1 && typeof json.type === "string"
			? json.type
			: json;
	}
	if (isBlueprintList(field)) {
		const { minItems, maxItems } = field;
		const item = objectOf(fieldData(field.item, at, refuse));
		if (Object.hasOwn(item, "list")) refuse(`${at} is a list of lists`);
		const bounds = {
			...(minItems === undefined ? {} : { minItems }),
			...(maxItems === undefined ? {} : { maxItems }),
		};
		return {
			...item,
			list: Object.keys(bounds).length > 0 ? bounds : true,
			...(field.optional ? { optional: true } : {}),
		};
	}
	if (isBlueprint(field)) {
		return {
			fields: fieldsData(field.properties, at, refuse),
			...(field.optional ? { optional: true } : {}),
		};
	}
	return refuse(
		`${at} holds a record, an entity or a variant, which a formula of a package cannot tell as data`,
	);
}

const objectOf = (field: FormulaFieldData): Json =>
	typeof field === "string" ? { type: field } : field;

const fieldsData = (
	properties: IBlueprintCollection,
	at: string,
	refuse: Refuse,
): Readonly<Record<string, FormulaFieldData>> =>
	Object.fromEntries(
		Object.entries(properties).map(([key, field]) => [
			key,
			fieldData(field, `${at}.${key}`, refuse),
		]),
	);

/** `{ [key]: list }`, and nothing for an empty one. */
const listed = <Key extends string>(
	key: Key,
	list: readonly string[],
): { readonly [Name in Key]?: readonly string[] } =>
	(list.length === 0 ? {} : { [key]: [...list] }) as never;

const described = (description: string | undefined) =>
	description === undefined ? {} : { description };

/** `plugin` as data. @internal */
export function recordPluginData(
	plugin: AnyRecordPlugin,
	refuse: Refuse,
): FormulaRecordPluginData {
	const { blueprint } = plugin.record as unknown as {
		readonly blueprint: { readonly properties: IBlueprintCollection };
	};
	const own = (keys: readonly string[]) =>
		keys.filter((key) => plugin.keys.includes(key));
	const derive = [...derivedSourcesOf(plugin.record)].filter(([key]) =>
		plugin.keys.includes(key),
	);
	return {
		name: plugin.name,
		version: plugin.version,
		...described(plugin.description),
		fields: fieldsData(
			Object.fromEntries(
				Object.entries(blueprint.properties).filter(([key]) =>
					plugin.keys.includes(key),
				),
			),
			`the record plugin "${plugin.name}"`,
			refuse,
		),
		...listed("sensitive", own(plugin.options.sensitive)),
		...listed("unique", own(plugin.options.unique)),
		...listed("change", own(plugin.options.change)),
		...(derive.length === 0
			? {}
			: {
					derive: Object.fromEntries(
						derive.map(([key, source]) => [
							key,
							typeof source === "string" ? source : (true as const),
						]),
					),
				}),
		...listed("members", plugin.members),
		...listed(
			"requires",
			plugin.requires.map(({ name }) => name),
		),
	};
}

const useCasePluginData = ({
	name,
	version,
	description,
	requires,
}: AnyUseCasePlugin): FormulaUseCasePluginData => ({
	name,
	version,
	...described(description),
	...listed("actions", requires.actions),
	...listed("plugins", requires.plugins),
	...(requires.reads === undefined ? {} : { reads: requires.reads }),
	...(requires.copies === undefined ? {} : { copies: requires.copies }),
});

/** Whether `value` is the standard one of its name in `known`; one that only has its name is refused. */
function isStandard(
	value: { readonly name: string },
	known: object,
	what: string,
	refuse: Refuse,
): boolean {
	if (!Object.hasOwn(known, value.name)) return false;
	return (
		(known as Readonly<Record<string, unknown>>)[value.name] === value ||
		refuse(
			`its ${what} "${value.name}" has the name of a standard one, which a spec would read instead`,
		)
	);
}

/** Refuses two different values of one name in `all`. */
function checkNames(
	all: readonly { readonly name: string }[],
	what: string,
	refuse: Refuse,
): void {
	const known = new Map<string, unknown>();
	for (const value of all) {
		if (known.has(value.name) && known.get(value.name) !== value) {
			refuse(`the catalog has two ${what}s named "${value.name}"`);
		}
		known.set(value.name, value);
	}
}

/** An entity with every record plugin, for the parts a standard formula gives by them. */
const EVERY: FormulaModel = Object.freeze({
	name: "Entity",
	keys: {},
	plugins: [],
	has: () => true,
});

/** The parts of a standard formula, those of its `give` for any entity included. */
function everyPartOf(formula: AnyFormula): FormulaParts {
	const { parts, give } = internalsOf(formula);
	if (give === undefined) return parts;
	const options = Object.fromEntries(
		Object.keys(formula.options).map((name) => [name, formulaOption(name)]),
	);
	const given = give(EVERY, options as never) as Json;
	return Object.fromEntries(
		[...new Set([...Object.keys(parts), ...Object.keys(given)])].map((kind) => [
			kind,
			{ ...((parts as Json)[kind] as object), ...(given[kind] as object) },
		]),
	) as FormulaParts;
}

/** A property of each kind of key a formula may require. */
const OF_KIND: Readonly<Partial<Record<FormulaKeyKind, BlueprintField>>> = {
	text: Std.properties.text,
	email: Std.properties.email,
	integer: Std.properties.integer,
	number: Std.properties.number,
	boolean: Std.properties.boolean,
	date: Std.properties.date,
	dateTime: Std.properties.dateTime,
};

/**
 * The names of the events `events` gives, read from those it makes for an
 * entity with no more than the formula applies and requires.
 */
function eventsData(
	{ plugins, requires = {} }: AnyFormula,
	events: NonNullable<FormulaParts["events"]>,
	refuse: Refuse,
): FormulaEventsData {
	const given = plugins.flatMap((plugin) => [plugin, ...plugin.requires]);
	const all = new Map(given.map((plugin) => [plugin.name, plugin]));
	const std = StdRecordPlugins.plugins as unknown as Readonly<
		Record<string, AnyRecordPlugin>
	>;
	for (const name of requires.plugins ?? []) {
		const plugin = Object.hasOwn(std, name) ? std[name] : undefined;
		if (plugin !== undefined) all.set(name, plugin);
	}
	const taken = new Set([...all.values()].flatMap(({ keys }) => keys));
	try {
		const fields = Object.fromEntries(
			Object.entries(requires.keys ?? {}).flatMap(([key, kind]) =>
				taken.has(key) ? [] : [[key, OF_KIND[kind] ?? Std.properties.text]],
			),
		);
		const probe = entityOf(
			blueprintOf(() => fields),
			{ name: "Entity", plugins: [...all.values()] } as never,
		) as unknown as FormulaEntity;
		return eventNamesOf(events, probe);
	} catch (error) {
		return refuse(
			`its events cannot be made for an entity with only what it applies and requires (${error instanceof Error ? error.message.replace(/\.$/, "") : String(error)}): name in "requires" what they take`,
		);
	}
}

function entryOf(
	formula: AnyFormula,
	names: { readonly module?: string; readonly export: string },
	applied: ReadonlySet<AnyRecordPlugin>,
	standard = false,
): FormulaCatalogEntry {
	const refuse: Refuse = (reason) => {
		throw new InvalidFormula({ source: formula.name, details: { reason } });
	};
	if (!standard) {
		isStandard(formula, StdFormulas.formulas, "own name,", refuse);
	}
	const { give, ...made } = internalsOf(formula);
	const parts = standard ? everyPartOf(formula) : made.parts;
	if (give !== undefined && !standard) {
		refuse(
			"its give is code, which a package cannot tell as data: write its parts, with formulaOption where an option goes",
		);
	}
	const { useCases = {}, events, views, ...others } = parts;
	const requiredPlugins = new Map<string, FormulaRecordPluginData>();
	/** Those of the package under `plugin`, which bring their keys with it. */
	const required = (plugin: AnyRecordPlugin): void => {
		for (const each of plugin.requires) {
			if (Object.hasOwn(StdRecordPlugins.plugins, each.name)) continue;
			if (!formula.plugins.includes(each)) {
				requiredPlugins.set(each.name, recordPluginData(each, refuse));
			}
			required(each);
		}
	};
	const recordPlugins = formula.plugins.map((plugin) => {
		if (isStandard(plugin, StdRecordPlugins.plugins, "record plugin", refuse)) {
			return standard ? recordPluginData(plugin, refuse) : plugin.name;
		}
		for (const required of plugin.requires) {
			if (
				!isStandard(
					required,
					StdRecordPlugins.plugins,
					"record plugin",
					refuse,
				) &&
				!applied.has(required)
			) {
				refuse(
					`its record plugin "${plugin.name}" requires "${required.name}", which no formula of the catalog lists in plugins`,
				);
			}
		}
		required(plugin);
		return recordPluginData(plugin, refuse);
	});
	const useCasePlugins = new Map<string, FormulaUseCasePluginData>();
	for (const { plugin } of Object.values(useCases)) {
		if (typeof plugin === "string") {
			if (!Object.hasOwn(StdUseCases.plugins, plugin)) {
				refuse(
					`a use case names the plugin "${plugin}", which is not a standard one: give the plugin itself`,
				);
			}
		} else if (
			!isStandard(plugin, StdUseCases.plugins, "use case plugin", refuse)
		) {
			useCasePlugins.set(plugin.name, useCasePluginData(plugin));
		}
	}
	const gives = jsonOf(
		{
			...(Object.keys(useCases).length === 0
				? {}
				: {
						useCases: Object.fromEntries(
							Object.entries(useCases).map(([name, { plugin, ...rest }]) => [
								name,
								{
									plugin: typeof plugin === "string" ? plugin : plugin.name,
									...rest,
								},
							]),
						),
					}),
			...others,
			...(views === undefined ? {} : { views: Object.keys(views) }),
			...(events === undefined
				? {}
				: { events: eventsData(formula, events, refuse) }),
		},
		"a part:",
		refuse,
	) as FormulaPartsData;
	const options = Object.entries(formula.options).map(
		([option, spec]): [string, FormulaOptionData] => [
			option,
			{
				...(spec.type === "value"
					? {
							type: spec.type,
							field: fieldData(spec.field, `the option "${option}"`, refuse),
						}
					: { type: spec.type, kinds: [...spec.kinds] }),
				...(spec.optional === true ? { optional: true } : {}),
			},
		],
	);
	return {
		name: formula.name,
		...(names.module === undefined ? {} : { module: names.module }),
		export: names.export,
		version: formula.version,
		...described(formula.description),
		...(options.length === 0 ? {} : { options: Object.fromEntries(options) }),
		...(formula.requires === undefined
			? {}
			: { requires: structuredClone(formula.requires) }),
		...(formula.sensitive === undefined
			? {}
			: { sensitive: { ...formula.sensitive } }),
		...(formula.keeps.length === 0 && formula.protects === undefined
			? {}
			: { keeps: keepsData(formula) }),
		...(formula.carriesOwner === undefined
			? {}
			: { carriesOwner: true as const }),
		...listed("drops", formula.drops ?? []),
		...(formula.upgrade === undefined ? {} : { upgrade: true as const }),
		...(recordPlugins.length === 0 ? {} : { recordPlugins }),
		...(requiredPlugins.size === 0
			? {}
			: { requiredPlugins: [...requiredPlugins.values()] }),
		...(useCasePlugins.size === 0
			? {}
			: { useCasePlugins: [...useCasePlugins.values()] }),
		...(Object.keys(gives).length === 0 ? {} : { gives }),
	};
}

/**
 * The formulas of `catalog` as data: the `formulas` of the `"afora"` field of
 * the `package.json` of the package that exports it as `export`, by which an
 * `afora.json` names them. `module` says where it is imported from, when that
 * is not the package itself.
 *
 * @experimental
 * @throws {@link InvalidFormula} for a formula that data cannot tell: one with `give`, a function among its parts, a record plugin that holds a record, or the name of a standard one.
 *
 * @example
 * ```ts
 * import { formulaCatalogOf, formulaEntriesOf, formulaOf } from "@afora/core/experimental";
 *
 * const Formulas = formulaCatalogOf(
 * 	formulaOf("dated", { indexes: { byDate: { where: ["createdAt"] } } }),
 * );
 *
 * formulaEntriesOf(Formulas, { export: "Formulas" });
 * // [{ name: "dated", export: "Formulas", version: "1.0.0", gives: { indexes: { byDate: { where: ["createdAt"] } } } }]
 * ```
 */
export function formulaEntriesOf(
	catalog: { readonly list: readonly AnyFormula[] },
	names: { readonly module?: string; readonly export: string },
): readonly FormulaCatalogEntry[] {
	const refuse: Refuse = (reason) => {
		throw new InvalidFormula({ source: names.export, details: { reason } });
	};
	const plugins = catalog.list.flatMap((formula) => formula.plugins);
	checkNames(plugins, "record plugin", refuse);
	checkNames(
		catalog.list.flatMap((formula) =>
			Object.values(internalsOf(formula).parts.useCases ?? {}).flatMap(
				({ plugin }) => (typeof plugin === "string" ? [] : [plugin]),
			),
		),
		"use case plugin",
		refuse,
	);
	const applied = new Set(plugins);
	return catalog.list.map((formula) => entryOf(formula, names, applied));
}

/**
 * The standard formulas as data, as `formulaEntriesOf` gives those of a
 * package: what `afora.lock.json` records of one that is applied. A part a
 * formula gives only to an entity with some record plugin is there too.
 *
 * @experimental
 */
export function stdFormulaEntriesOf(): readonly FormulaCatalogEntry[] {
	const names = {
		module: "@afora/core/experimental",
		export: "StdFormulas",
	};
	return StdFormulas.list.map((formula) =>
		entryOf(formula, names, new Set(), true),
	);
}
