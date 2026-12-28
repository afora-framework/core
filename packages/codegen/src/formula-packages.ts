/**
 * The formulas of packages, made from what their `package.json` says (#654):
 * the core reads one made here as it reads the one of the package, whose code
 * never runs. What is code (a use case plugin, the members of a record plugin,
 * events and views) is only named.
 */
import {
	type AnyRecordClass,
	type AnyRecordPlugin,
	blueprintOf,
	propertyOf,
	recordOf,
	recordPluginOf,
	StdRecordPlugins,
	StdUseCases,
	type UseCaseStoredKeys,
	useCasePluginOf,
} from "@afora/core";
import {
	type AnyFormula,
	type FormulaCatalogEntry,
	type FormulaFieldData,
	type FormulaRecordPluginData,
	formulaCatalogOf,
	formulaOf,
	StdFormulas,
} from "@afora/core/experimental";
import { Type } from "typebox";
import {
	type Catalog,
	catalog,
	knownFormulas,
	knownRecordPlugins,
	knownUseCases,
} from "./catalog";
import { checkEntryNames, shortened, textOf, visible } from "./formula-data";
import {
	type InstalledFormulas,
	type PackageExport,
	useFormulasOf,
} from "./formula-installed";
import { parseField } from "./model";
import { issue, scopeOf } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { CodegenOptions, SpecIssue } from "./spec/types";
import { DeclarationBuilder } from "./validators/build";

type Json = Record<string, unknown>;

/** Why an entry cannot be read. */
class InvalidEntry extends Error {}

const refuse = (reason: string): never => {
	throw new InvalidEntry(reason);
};

const objectIn = (value: unknown, at: string): Json =>
	value === undefined
		? {}
		: isObject(value)
			? value
			: refuse(`"${at}" must be an object`);

const listIn = (value: unknown, at: string): readonly unknown[] =>
	value === undefined
		? []
		: Array.isArray(value)
			? value
			: refuse(`"${at}" must be a list`);

/** The field `data` tells, as the core has it. */
function fieldOf(data: FormulaFieldData, at: string): unknown {
	if (isObject(data) && Object.hasOwn(data, "schema")) {
		const { name, schema, optional, sensitive, unique, default: given } = data;
		const values = objectIn(schema, `${at}.schema`).enum;
		if (
			given !== undefined &&
			!(Array.isArray(values) && values.includes(given))
		) {
			refuse(`the default of "${at}" is not one of its values`);
		}
		const Property = propertyOf({
			name: String(name ?? "property"),
			schema: Type.Unsafe(objectIn(schema, `${at}.schema`)),
			...(optional === true ? { optional } : {}),
			...(sensitive === true ? { sensitive } : {}),
			...(unique === true ? { unique } : {}),
			...(given === undefined ? {} : { default: given }),
		} as never) as unknown as { readonly type: object };
		// What `enumOf` marks: a standard create gives it to a key left out.
		if (given !== undefined) {
			Object.assign(Property.type, { inputDefault: given });
		}
		return Property;
	}
	const issues: SpecIssue[] = [];
	const field = parseField(data, [at], issues);
	const [problem] = issues;
	return field === undefined || problem !== undefined
		? refuse(`"${at}" is not a field: ${problem?.message ?? "it says nothing"}`)
		: new DeclarationBuilder(scopeOf({}, {}, [])).field(field);
}

/** A function in the place of one of the package, which never runs here. */
const code = (): never => refuse("the code of a package does not run here");

/** Makes the record plugins of `all`, by name, each after those it requires. */
class RecordPlugins {
	private readonly made = new Map<string, AnyRecordPlugin>();
	private readonly making = new Set<string>();

	constructor(
		private readonly all: ReadonlyMap<string, unknown>,
		/** Whether one told comes before the standard one of its name. */
		private readonly replayed: boolean,
	) {}

	named(name: string): AnyRecordPlugin {
		const std = StdRecordPlugins.plugins as unknown as Readonly<
			Record<string, AnyRecordPlugin>
		>;
		if (Object.hasOwn(std, name) && !(this.replayed && this.all.has(name))) {
			return std[name] as AnyRecordPlugin;
		}
		const known = this.made.get(name);
		if (known !== undefined) return known;
		const data = this.all.get(name);
		if (data === undefined) {
			refuse(`the record plugin "${name}" is not a standard one, nor told`);
		}
		if (this.making.has(name)) {
			refuse(`the record plugin "${name}" requires itself`);
		}
		this.making.add(name);
		try {
			const plugin = this.make(data as FormulaRecordPluginData);
			this.made.set(name, plugin);
			return plugin;
		} finally {
			this.making.delete(name);
		}
	}

	private make(data: FormulaRecordPluginData): AnyRecordPlugin {
		const fields = Object.fromEntries(
			Object.entries(objectIn(data.fields, `${data.name}.fields`)).map(
				([key, field]) => [
					key,
					fieldOf(field as FormulaFieldData, `${data.name}.${key}`),
				],
			),
		);
		const listed = (key: "sensitive" | "unique" | "change") =>
			data[key] === undefined ? {} : { [key]: listIn(data[key], key) };
		const derive = Object.entries(objectIn(data.derive, "derive"));
		const Base = (recordOf as (...args: unknown[]) => AnyRecordClass)(
			blueprintOf(() => fields as never),
			{
				...listed("sensitive"),
				...listed("unique"),
				...listed("change"),
				...(derive.length === 0
					? {}
					: {
							derive: Object.fromEntries(
								derive.map(([key, source]) => [
									key,
									typeof source === "string" ? source : code,
								]),
							),
						}),
				plugins: listIn(data.requires, "requires").map((name) =>
					this.named(String(name)),
				),
			},
		);
		const Record = class extends (Base as unknown as new () => object) {};
		for (const member of listIn(data.members, "members")) {
			Object.defineProperty(Record.prototype, String(member), {
				configurable: true,
				writable: true,
				value: code,
			});
		}
		return recordPluginOf(data.name, Record as unknown as AnyRecordClass, {
			version: data.version,
			...(data.description === undefined
				? {}
				: { description: shortened(String(data.description)) }),
		}) as AnyRecordPlugin;
	}
}

type EventNames = Readonly<Record<string, readonly string[]>>;

/** The names of the events of a formula of a package, by the function in the place of its own. */
const eventNames = new WeakMap<object, EventNames>();

/** The names of the events `events` gives, those of a formula of a package; `undefined` for a standard one. */
export const eventNamesOf = (events: object): EventNames | undefined =>
	eventNames.get(events);

function eventsNamed(names: unknown): () => never {
	const events = () => code();
	eventNames.set(events, names as EventNames);
	return events;
}

/** The formula `entry` tells, with the plugins `recordPlugins` and `useCasePlugins` have. */
function formulaOfEntry(
	entry: FormulaCatalogEntry,
	recordPlugins: RecordPlugins,
	useCasePlugins: ReadonlyMap<string, unknown>,
): AnyFormula {
	const { views, events, useCases, ...gives } = objectIn(entry.gives, "gives");
	const options = Object.entries(objectIn(entry.options, "options")).map(
		([name, option]) => {
			const spec = objectIn(option, `options.${name}`);
			return [
				name,
				spec.type === "value"
					? {
							...spec,
							field: fieldOf(
								spec.field as FormulaFieldData,
								`options.${name}.field`,
							),
						}
					: spec,
			];
		},
	);
	return formulaOf(entry.name, {
		version: entry.version,
		...(entry.description === undefined
			? {}
			: { description: shortened(String(entry.description)) }),
		plugins: listIn(entry.recordPlugins, "recordPlugins").map((plugin) =>
			recordPlugins.named(
				typeof plugin === "string"
					? plugin
					: String(objectIn(plugin, "recordPlugins").name),
			),
		),
		options: Object.fromEntries(options),
		...(entry.carriesOwner === undefined ? {} : { carriesOwner: true }),
		...(entry.requires === undefined ? {} : { requires: entry.requires }),
		...(entry.sensitive === undefined
			? {}
			: {
					sensitive: Object.fromEntries(
						Object.entries(entry.sensitive).map(([key, why]) => [
							key,
							shortened(String(why)),
						]),
					),
				}),
		...(entry.drops === undefined
			? {}
			: { drops: [...(listIn(entry.drops, "drops") as readonly string[])] }),
		...(entry.upgrade === true ? { upgrade: code } : {}),
		keeps: isObject(entry.keeps)
			? Object.fromEntries(
					Object.entries(entry.keeps).map(([part, said]) => [
						part,
						isObject(said)
							? { reason: shortened(String(said.reason)), omittable: true }
							: shortened(String(said)),
					]),
				)
			: [...(listIn(entry.keeps, "keeps") as readonly string[])],
		...gives,
		useCases: Object.fromEntries(
			Object.entries(objectIn(useCases, "gives.useCases")).map(
				([name, useCase]) => {
					const { plugin, ...rest } = objectIn(
						useCase,
						`gives.useCases.${name}`,
					);
					const made = useCasePlugins.get(String(plugin));
					if (
						made === undefined &&
						!Object.hasOwn(StdUseCases.plugins, String(plugin))
					) {
						refuse(
							`the use case "${name}" is made by "${String(plugin)}", which is not a standard one, nor told in "useCasePlugins"`,
						);
					}
					return [name, { ...rest, plugin: made ?? plugin }];
				},
			),
		),
		...(views === undefined
			? {}
			: {
					views: Object.fromEntries(
						listIn(views, "gives.views").map((name) => [name, code]),
					),
				}),
		...(events === undefined ? {} : { events: eventsNamed(events) }),
	} as never) as unknown as AnyFormula;
}

/** The entries of an earlier version, by `replayed`. */
const replays = new WeakSet<object>();

/**
 * `entries` as `afora.lock.json` has them (#689): those of the standard
 * formulas are read from their data too, instead of from the installed ones.
 */
export function replayed(
	entries: readonly FormulaCatalogEntry[],
): readonly FormulaCatalogEntry[] {
	replays.add(entries);
	return entries;
}

/** The entries of one package: its formulas are read together, as they share plugins. */
interface PackageEntries extends PackageExport {
	readonly entries: FormulaCatalogEntry[];
}

/**
 * The formulas of `entries` with the standard ones. What an entry gets wrong
 * is an issue, and leaves it out: a name of a standard one, of a formula or
 * plugin of another package, or what is not the data of a formula.
 */
function build(
	entries: readonly FormulaCatalogEntry[],
	std: InstalledFormulas,
): InstalledFormulas {
	const replay = replays.has(entries);
	const issues: SpecIssue[] = [];
	const bad = (message: string) =>
		issues.push(issue([], "invalid_formula_catalog", message));
	const packages = new Map<string, PackageEntries>();
	for (const [index, entry] of entries.entries()) {
		const at = `formulas[${index}]`;
		if (!isObject(entry) || typeof entry.name !== "string") {
			bad(`${at}: an entry is { name, module, export, version, ... }.`);
			continue;
		}
		const { module, export: exported } = entry as unknown as PackageExport;
		if (typeof module !== "string" || module === "") {
			bad(
				`${at}: "module" must be a package or a path relative to the output directory.`,
			);
			continue;
		}
		if (typeof exported !== "string" || !isIdentifier(exported)) {
			bad(
				`${at}: "export" must be the name of the catalog, made by formulaCatalogOf.`,
			);
			continue;
		}
		const key = `${module}#${exported}`;
		const known = packages.get(key) ?? {
			module,
			export: exported,
			entries: [],
		};
		known.entries.push(entry as unknown as FormulaCatalogEntry);
		packages.set(key, known);
	}

	const formulas: AnyFormula[] = [];
	const exports = new Map<string, PackageExport>();
	const entriesByName = new Map<string, FormulaCatalogEntry>();
	const recordPlugins = new Map<
		string,
		PackageExport & { plugin: AnyRecordPlugin }
	>();
	const useCasePlugins: Map<
		string,
		NonNullable<ReturnType<InstalledFormulas["useCasePlugins"]["get"]>>
	> = new Map();
	for (const {
		module,
		export: exported,
		entries: listed,
	} of packages.values()) {
		const from: PackageExport = { module, export: exported };
		const told = new Map<string, unknown>();
		const makers = new Map<string, unknown>();
		/** The first description of each plugin, which every entry must repeat. */
		const said = new Map<string, string>();
		const agree = (what: string, plugin: unknown): string | undefined => {
			if (!isObject(plugin)) return undefined;
			const at = `${what} "${String(plugin.name)}"`;
			const text = textOf(plugin);
			const known = said.get(at) ?? text;
			said.set(at, known);
			return known === text ? undefined : at;
		};
		const disagreeing = new Map<unknown, string>();
		for (const entry of listed) {
			for (const plugin of [
				entry.recordPlugins ?? [],
				entry.requiredPlugins ?? [],
			].flat()) {
				if (!isObject(plugin)) continue;
				const at = agree("record plugin", plugin);
				if (at !== undefined) disagreeing.set(entry, at);
				else told.set(String(plugin.name), plugin);
			}
			for (const plugin of Array.isArray(entry.useCasePlugins)
				? entry.useCasePlugins
				: []) {
				const at = agree("use case plugin", plugin);
				if (at !== undefined) disagreeing.set(entry, at);
			}
		}
		const made = new RecordPlugins(told, replay);
		for (const entry of listed) {
			try {
				checkEntryNames(entry, refuse);
				const differs = disagreeing.get(entry);
				if (differs !== undefined) {
					refuse(`its ${differs} is not the one another formula of it tells`);
				}
				if (!replay && Object.hasOwn(StdFormulas.formulas, entry.name)) {
					refuse("it has the name of a standard formula");
				}
				const other = exports.get(entry.name);
				if (other !== undefined) {
					refuse(`${other.module} gives a formula of that name too`);
				}
				for (const plugin of listIn(entry.useCasePlugins, "useCasePlugins")) {
					const {
						name,
						version,
						description,
						actions,
						plugins,
						reads,
						copies,
					} = objectIn(plugin, "useCasePlugins");
					const owner = useCasePlugins.get(String(name));
					if (
						Object.hasOwn(StdUseCases.plugins, String(name)) ||
						(owner !== undefined && !makers.has(String(name)))
					) {
						refuse(
							`its use case plugin "${String(name)}" has the name of ${owner === undefined ? "a standard one" : `one of ${owner.module}`}`,
						);
					}
					if (makers.has(String(name))) continue;
					const maker = useCasePluginOf(String(name), {
						version: version as string,
						...(description === undefined
							? {}
							: { description: shortened(String(description)) }),
						requires: {
							actions: listIn(actions, "actions") as readonly string[],
							plugins: listIn(plugins, "plugins") as readonly string[],
							// `useCasePluginOf` refuses what is not lists of keys.
							...(reads === undefined
								? {}
								: { reads: reads as UseCaseStoredKeys }),
							...(copies === undefined
								? {}
								: { copies: copies as UseCaseStoredKeys }),
						},
						compile: code,
					});
					makers.set(maker.name, maker);
					useCasePlugins.set(maker.name, {
						...from,
						version: maker.version,
						...(maker.description === undefined
							? {}
							: { description: maker.description }),
						...maker.requires,
					});
				}
				const formula = formulaOfEntry(entry, made, makers);
				const applied = formula.plugins.flatMap((plugin) => [
					plugin,
					...plugin.requires,
				]);
				const own = applied.filter(
					({ name }) =>
						!Object.hasOwn(StdRecordPlugins.plugins, name) ||
						(replay && told.has(name)),
				);
				for (const { name } of own) {
					const owner = recordPlugins.get(name);
					if (owner !== undefined && !told.has(name)) continue;
					if (
						owner !== undefined &&
						(owner.module !== module || owner.export !== exported)
					) {
						refuse(
							`its record plugin "${name}" has the name of one of ${owner.module}`,
						);
					}
				}
				for (const plugin of own) {
					recordPlugins.set(plugin.name, { ...from, plugin });
				}
				formulas.push(formula);
				exports.set(formula.name, from);
				entriesByName.set(formula.name, entry);
			} catch (error) {
				if (!(error instanceof Error)) throw error;
				bad(
					visible(
						`the formula "${entry.name}" of ${module} cannot be read: ${error.message.replace(/\.$/, "")}.`,
					),
				);
			}
		}
	}
	const catalog = formulaCatalogOf(
		...Object.values(std.formulas).filter(({ name }) => !exports.has(name)),
		...formulas,
	);
	return {
		formulas: catalog.formulas,
		context: catalog.context,
		exports,
		entries: entriesByName,
		recordPlugins,
		useCasePlugins,
		issues,
	};
}

/** Reads `spec` with the formulas of `entries`; without them, with those it was completed with, or the standard ones. */
export const installFormulas = (
	spec: object | undefined,
	entries: readonly FormulaCatalogEntry[] | undefined,
): void => useFormulasOf(spec, entries, build);

/**
 * `catalog()` with the formulas of `options` and the plugins they bring;
 * without options, with those the spec read last can list. @experimental
 */
export function catalogOf(options?: CodegenOptions): Catalog {
	if (options !== undefined) installFormulas(undefined, options.formulas ?? []);
	return {
		...catalog(),
		recordPlugins: knownRecordPlugins(),
		formulas: knownFormulas(),
		useCases: knownUseCases(),
	};
}
