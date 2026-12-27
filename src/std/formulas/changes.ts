import { readKeeps } from "../../core/formula/around";
import type {
	FormulaCatalogEntry,
	FormulaFieldData,
	FormulaRecordPluginData,
} from "../../core/formula/types/package.interface";
import type { AnyRecordPlugin } from "../../core/record/types/plugin.interface";
import type { UseCaseStoredKeys } from "../../core/use-case/types/plugin.interface";
import { StdRecordPlugins } from "../record-plugins";
import { recordPluginData } from "./entries";

/** A change between two versions of a formula. @experimental */
export interface FormulaVersionChange {
	/** What changed: a key, a part, an option, what it asks for, a plugin it brings; `"other"` for the rest of its data. */
	readonly kind:
		| "key"
		| "useCase"
		| "operation"
		| "index"
		| "job"
		| "subscription"
		| "view"
		| "event"
		| "member"
		| "option"
		| "requirement"
		| "plugin"
		| "other";
	readonly name: string;
	readonly change: "added" | "removed" | "renamed" | "changed";
	/** Whether an application that has the version before may stop working, or its callers. */
	readonly breaking: boolean;
	/** What changed, in one line. */
	readonly detail: string;
	/** Why rows stored under the version before cannot be read; absent when they can. */
	readonly unreadable?: string;
	/** Whether the data of the version before says nothing of it, so that nobody can tell if it changed. */
	readonly untold?: true;
}

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const plain = (value: unknown): Json => (isObject(value) ? value : {});
const listOf = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

/** `value` as text, keys in any order. */
const text = (value: unknown): string =>
	JSON.stringify(value, (_, item) =>
		isObject(item)
			? Object.fromEntries(
					Object.keys(item)
						.sort()
						.map((key) => [key, item[key]]),
				)
			: item,
	) ?? "nothing";
const same = (a: unknown, b: unknown): boolean => text(a) === text(b);
const omit = (value: Json, ...keys: readonly string[]): Json =>
	Object.fromEntries(
		Object.entries(value).filter(([key]) => !keys.includes(key)),
	);
const keysOf = (a: Json, b: Json): readonly string[] => [
	...new Set([...Object.keys(a), ...Object.keys(b)]),
];

/** A key a formula gives, by its record plugins. */
interface Key {
	readonly field: Json;
	readonly flags: Json;
}

const fieldOf = (field: FormulaFieldData): Json =>
	typeof field === "string" ? { type: field } : field;

const refuse = (reason: string): never => {
	throw new Error(reason);
};

/** The record plugins an entity gets with `entry`, by name, those they require included; `undefined` for one nothing tells. */
function pluginsIn(
	entry: FormulaCatalogEntry,
): ReadonlyMap<string, FormulaRecordPluginData | undefined> {
	const told = new Map(
		[...(entry.requiredPlugins ?? []), ...(entry.recordPlugins ?? [])].flatMap(
			(plugin) => (typeof plugin === "string" ? [] : [[plugin.name, plugin]]),
		),
	);
	const std = StdRecordPlugins.plugins as unknown as Readonly<
		Record<string, AnyRecordPlugin>
	>;
	const found = new Map<string, FormulaRecordPluginData | undefined>();
	const add = (name: string): void => {
		if (found.has(name)) return;
		const data =
			told.get(name) ??
			(Object.hasOwn(std, name)
				? recordPluginData(std[name] as AnyRecordPlugin, refuse)
				: undefined);
		found.set(name, data);
		for (const required of data?.requires ?? []) add(required);
	};
	for (const plugin of entry.recordPlugins ?? []) {
		add(typeof plugin === "string" ? plugin : plugin.name);
	}
	return found;
}

/** The keys an entity gets with `entry`. */
function keysIn(entry: FormulaCatalogEntry): ReadonlyMap<string, Key> {
	const keys = new Map<string, Key>();
	for (const plugin of pluginsIn(entry).values()) {
		if (plugin === undefined) continue;
		const { fields, sensitive, unique, change, derive } = plugin;
		for (const [name, field] of Object.entries(fields)) {
			keys.set(name, {
				field: fieldOf(field),
				flags: {
					sensitive: listOf(sensitive).includes(name),
					unique: listOf(unique).includes(name),
					change: listOf(change).includes(name),
					derive: plain(derive)[name],
				},
			});
		}
	}
	return keys;
}

/** What only describes a field, or says how old rows get it. */
const NOTES = ["fill", "renamedFrom"];
const DESCRIBES = ["title", "description", "examples", "deprecated", "default"];

/** What a field says of the value a key gets when it is left out. */
const STARTS = ["default", "noDefault"];

/** `"a default of "member""`, or that there is none. */
const startOf = (field: Json): string =>
	field.default === undefined
		? "no default"
		: `a default of ${text(field.default)}`;

/**
 * `next` without the defaults of which `before`, data of a version of afora
 * that did not tell them, says nothing, each given to `untold` with its path.
 */
function settled(
	before: unknown,
	next: unknown,
	untold: (path: string, field: Json) => void,
	path = "",
): unknown {
	if (!isObject(before) || !isObject(next)) return next;
	const says = (field: Json) => STARTS.some((key) => Object.hasOwn(field, key));
	if (isObject(next.schema)) {
		if (!isObject(before.schema) || says(before) || !says(next)) return next;
		untold(path, next);
		return omit(next, ...STARTS);
	}
	return Object.fromEntries(
		Object.entries(next).map(([key, value]) => [
			key,
			settled(
				before[key],
				value,
				untold,
				// `fields` holds the names, and is none.
				key === "fields" ? path : `${path}${path === "" ? "" : "."}${key}`,
			),
		]),
	);
}

/** The shape of the values of a field, without what describes it. */
const shapeOf = (field: Json): Json => {
	const { with: refined, ...rest } = omit(
		field,
		"optional",
		...STARTS,
		...NOTES,
	);
	const kept = omit(plain(refined), ...DESCRIBES, ...NOTES);
	return Object.keys(kept).length === 0 ? rest : { ...rest, with: kept };
};

/** Whether `next` takes every value `before` took, by the values of an enum. */
const widens = (before: Json, next: Json): boolean =>
	Array.isArray(before.enum) &&
	Array.isArray(next.enum) &&
	same(omit(before, "enum"), omit(next, "enum")) &&
	before.enum.every((value) => listOf(next.enum).includes(value));

const isRequired = ({ field }: Key): boolean => field.optional !== true;

/** What `fill` a field has, beside its type or among its options. */
const fillOf = (field: Json): unknown => field.fill ?? plain(field.with).fill;
/** The names a key had before, which old rows still have. */
const namesBefore = (field: Json): readonly string[] =>
	[field.renamedFrom ?? plain(field.with).renamedFrom ?? []].flat().map(String);

type Report = (change: FormulaVersionChange) => void;

function compareKeys(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
	report: Report,
): void {
	const old = keysIn(before);
	const next = keysIn(after);
	const upgrades = after.upgrade === true;
	const moved = new Map<string, string>();
	for (const [name, { field }] of next) {
		if (old.has(name)) continue;
		for (const from of namesBefore(field)) {
			if (old.has(from) && !next.has(from)) moved.set(from, name);
		}
	}
	for (const [name, key] of old) {
		const to = moved.get(name) ?? name;
		const found = next.get(to);
		const starts: string[] = [];
		const now = found && {
			...found,
			field: settled(key.field, found.field, (path, field) =>
				starts.push(`${path === "" ? "" : `"${path}" `}has ${startOf(field)}`),
			) as Json,
		};
		const names = namesBefore(key.field).filter((from) => !next.has(from));
		if (now === undefined) {
			const stored = [name, ...names].filter(
				(each) => !after.drops?.includes(each),
			);
			report({
				kind: "key",
				name,
				change: "removed",
				breaking: true,
				detail: "is gone",
				...(upgrades || stored.length === 0
					? {}
					: {
							unreadable: stored
								.map(
									(each) =>
										`a row that has "${each}" is refused: name it in "drops"`,
								)
								.join("; "),
						}),
			});
			continue;
		}
		if (to !== name) {
			report({
				kind: "key",
				name: to,
				change: "renamed",
				breaking: true,
				detail: `was "${name}"`,
			});
		}
		const say = (detail: string, breaking: boolean, unreadable?: string) =>
			report({
				kind: "key",
				name: to,
				change: "changed",
				breaking,
				detail,
				...(unreadable === undefined || upgrades ? {} : { unreadable }),
			});
		const [was, is] = [shapeOf(key.field), shapeOf(now.field)];
		if (!same(was, is)) {
			const wider = widens(was, is);
			say(
				`takes ${text(is)}, and took ${text(was)}`,
				!wider,
				wider
					? undefined
					: `a value "${to}" had may be refused: give "upgrade"`,
			);
		}
		const [began, begins] = [startOf(key.field), startOf(now.field)];
		if (began !== begins) {
			say(`has ${begins} when it is left out, and had ${began}`, true);
		}
		for (const start of starts) {
			report({
				kind: "key",
				name: to,
				change: "changed",
				breaking: false,
				detail: `${start}, which the version before did not say`,
				untold: true,
			});
		}
		if (isRequired(now) && !isRequired(key)) {
			say(
				"is required now",
				true,
				fillOf(now.field) === undefined
					? `a row without "${to}" is refused: give it a "fill"`
					: undefined,
			);
		} else if (!isRequired(now) && isRequired(key)) {
			say("is optional now", true);
		}
		const [filled, fill] = [fillOf(key.field), fillOf(now.field)];
		if (!same(filled, fill)) {
			if (fill === undefined) {
				say(
					"has no fill now",
					true,
					isRequired(now) && isRequired(key)
						? `a row without "${to}" is refused: keep its "fill"`
						: undefined,
				);
			} else if (filled === undefined) {
				say(`is filled with ${text(fill)}`, false);
			} else {
				say(`is filled with ${text(fill)}, and was with ${text(filled)}`, true);
			}
		}
		const kept = [to, ...namesBefore(now.field)];
		for (const from of names) {
			if (kept.includes(from)) continue;
			say(
				`is no longer read from "${from}"`,
				true,
				`the value of a row that still has "${from}" is not read: keep it in "renamedFrom"`,
			);
		}
		for (const from of kept.slice(1)) {
			if (from === name || names.includes(from)) continue;
			say(`is read from "${from}" too`, false);
		}
		for (const flag of ["sensitive", "unique", "change", "derive"]) {
			if (same(key.flags[flag], now.flags[flag])) continue;
			const gained = flag === "change" && now.flags.change === true;
			say(
				flag === "derive"
					? "is derived otherwise"
					: `is ${now.flags[flag] === true ? "now" : "no longer"} ${{ sensitive: "sensitive", unique: "unique", change: "changed by callers" }[flag]}`,
				!gained,
			);
		}
	}
	for (const [name, key] of next) {
		if (old.has(name) || [...moved.values()].includes(name)) continue;
		const required = isRequired(key);
		report({
			kind: "key",
			name,
			change: "added",
			breaking: required,
			detail: required ? "a required key" : "an optional key",
			...(required && !upgrades && fillOf(key.field) === undefined
				? {
						unreadable: `a row without "${name}" is refused: give it a "fill"`,
					}
				: {}),
		});
	}
	for (const key of before.drops ?? []) {
		if (after.drops?.includes(key)) continue;
		report({
			kind: "key",
			name: key,
			change: "changed",
			breaking: true,
			detail: "is no longer in drops",
			...(next.has(key) || upgrades
				? {}
				: {
						unreadable: `a row that still has "${key}" is refused: keep it in "drops"`,
					}),
		});
	}
	for (const key of after.drops ?? []) {
		// One that is gone is told already.
		if (before.drops?.includes(key) || old.has(key)) continue;
		report({
			kind: "key",
			name: key,
			change: "changed",
			breaking: false,
			detail: "is in drops now",
		});
	}
	if (before.upgrade !== after.upgrade) {
		report({
			kind: "other",
			name: "upgrade",
			change: upgrades ? "added" : "removed",
			breaking: !upgrades,
			detail: upgrades ? "added" : "is gone",
			...(upgrades
				? {}
				: {
						unreadable:
							'a row it brought to the shape of now is read as it was stored: keep "upgrade"',
					}),
		});
	}
}

/** The members of the plugins of `entry`. */
const membersOf = (entry: FormulaCatalogEntry): readonly string[] =>
	[...pluginsIn(entry).values()].flatMap((plugin) => plugin?.members ?? []);

/** What each object of the data may hold that `formulaChangesOf` compares, or that says nothing. */
const KNOWN = {
	entry: [
		"name",
		"version",
		"description",
		"module",
		"export",
		"options",
		"requires",
		"sensitive",
		"keeps",
		"drops",
		"upgrade",
		"recordPlugins",
		"requiredPlugins",
		"useCasePlugins",
		"gives",
	],
	recordPlugin: [
		"name",
		"version",
		"description",
		"fields",
		"sensitive",
		"unique",
		"change",
		"derive",
		"members",
		"requires",
	],
	useCasePlugin: [
		"name",
		"version",
		"description",
		"actions",
		"plugins",
		"reads",
		"copies",
	],
	requires: ["keys", "plugins", "unique", "tenant", "deletion"],
	gives: [
		"useCases",
		"operations",
		"indexes",
		"jobs",
		"subscriptions",
		"views",
		"events",
	],
} as const;

/**
 * Reports what differs in `after` beyond the keys `known`: data a later
 * version of afora adds is never a change that nobody sees.
 */
function compareRest(
	at: string,
	known: readonly string[],
	before: unknown,
	after: unknown,
	report: Report,
): void {
	const old = omit(plain(before), ...known);
	const next = omit(plain(after), ...known);
	for (const key of keysOf(old, next)) {
		if (same(old[key], next[key])) continue;
		report({
			kind: "other",
			name: `${at}${key}`,
			change:
				old[key] === undefined
					? "added"
					: next[key] === undefined
						? "removed"
						: "changed",
			breaking: true,
			detail: `${text(old[key])} -> ${text(next[key])}`,
		});
	}
}

/** The plugins `before` and `after` bring: which, their versions, and what no other comparison reads. */
function comparePlugins(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
	report: Report,
): void {
	const old = pluginsIn(before);
	const next = pluginsIn(after);
	const versioned = (
		name: string,
		was: { readonly version: string },
		is: { readonly version: string },
	) => {
		if (was.version === is.version) return;
		report({
			kind: "plugin",
			name,
			change: "changed",
			breaking: false,
			detail: `${was.version} -> ${is.version}`,
		});
	};
	for (const name of new Set([...old.keys(), ...next.keys()])) {
		const [was, is] = [old.get(name), next.get(name)];
		if (old.has(name) !== next.has(name)) {
			const added = next.has(name);
			report({
				kind: "plugin",
				name,
				change: added ? "added" : "removed",
				// An entity that applies one itself is refused with it.
				breaking: true,
				detail: added ? "added" : "is gone",
				...(added && is === undefined
					? { unreadable: `what the record plugin "${name}" gives is not told` }
					: {}),
			});
		} else if (was !== undefined && is !== undefined) {
			versioned(name, was, is);
			compareRest(`${name}.`, KNOWN.recordPlugin, was, is, report);
		} else if (was !== is) {
			report({
				kind: "plugin",
				name,
				change: "changed",
				breaking: true,
				detail: "what it gives is told in one of the two only",
			});
		}
	}
	const makers = (entry: FormulaCatalogEntry) =>
		new Map(
			(entry.useCasePlugins ?? []).map((plugin) => [plugin.name, plugin]),
		);
	const [made, makes] = [makers(before), makers(after)];
	for (const [name, was] of made) {
		const is = makes.get(name);
		// Another plugin for a use case is told where the use case is.
		if (is === undefined) continue;
		versioned(name, was, is);
		compareRest(`${name}.`, KNOWN.useCasePlugin, was, is, report);
	}
}

/** The keys `stored` names, as a reader is told them. */
const clearKeysOf = (stored: UseCaseStoredKeys = {}): string[] =>
	Object.entries(stored).flatMap(([at, keys]) =>
		keys.map(
			(key) =>
				`the key ${typeof key === "string" ? key : `of the option ${key.option}`} of ${at}`,
		),
	);

const PARTS = [
	["useCases", "useCase"],
	["operations", "operation"],
	["indexes", "index"],
	["jobs", "job"],
	["subscriptions", "subscription"],
] as const;

/** A use case or another part without what only describes it. */
const bare = (part: unknown): Json => {
	const { options, ...rest } = omit(plain(part), "description");
	const kept = omit(plain(options), "description", "tags");
	return Object.keys(kept).length === 0 ? rest : { ...rest, options: kept };
};

function compareParts(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
	report: Report,
): void {
	for (const [setting, kind] of PARTS) {
		const old = plain(before.gives?.[setting]);
		const next = plain(after.gives?.[setting]);
		for (const name of keysOf(old, next)) {
			const [was, is] = [old[name], next[name]];
			if (was === undefined) {
				// An operation served before now asks for more, or gives less; and
				// nobody has said who may call a use case that brings no access.
				const silent = kind === "useCase" && plain(is).access === undefined;
				report({
					kind,
					name,
					change: "added",
					breaking: kind === "operation" || silent,
					detail: silent
						? "added with no access, which each application must then give"
						: `added: ${text(bare(is))}`,
				});
			} else if (is === undefined) {
				report({
					kind,
					name,
					change: "removed",
					breaking: true,
					detail: "is gone",
				});
			} else if (!same(bare(was), bare(is))) {
				const [a, b] = [bare(was), bare(is)];
				for (const key of keysOf(a, b)) {
					if (same(a[key], b[key])) continue;
					report({
						kind,
						name,
						change: "changed",
						breaking: true,
						detail: `${key}: ${text(a[key])} -> ${text(b[key])}`,
					});
				}
			}
		}
	}
	const named = (
		kind: FormulaVersionChange["kind"],
		old: readonly string[],
		next: readonly string[],
	) => {
		for (const name of new Set([...old, ...next])) {
			if (old.includes(name) === next.includes(name)) continue;
			const gone = !next.includes(name);
			report({
				kind,
				name,
				change: gone ? "removed" : "added",
				breaking: gone,
				detail: gone ? "is gone" : "added",
			});
		}
	};
	named("view", before.gives?.views ?? [], after.gives?.views ?? []);
	const raised = ({ gives }: FormulaCatalogEntry) => {
		const found: Record<string, string> = {};
		for (const [cycle, names] of Object.entries(gives?.events ?? {})) {
			for (const name of names) {
				found[name] = found[name] ? `${found[name]}, ${cycle}` : cycle;
			}
		}
		return found;
	};
	const [old, next] = [raised(before), raised(after)];
	named("event", Object.keys(old), Object.keys(next));
	for (const [name, cycles] of Object.entries(old)) {
		if (next[name] === undefined || next[name] === cycles) continue;
		report({
			kind: "event",
			name,
			change: "changed",
			breaking: true,
			detail: `${cycles} -> ${next[name]}`,
		});
	}
	named("member", membersOf(before), membersOf(after));
}

function compareAsked(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
	report: Report,
): void {
	const old = plain(before.options);
	const next = plain(after.options);
	for (const name of keysOf(old, next)) {
		const was = old[name];
		const is = settled(was, next[name], (path, field) =>
			report({
				kind: "option",
				name,
				change: "changed",
				breaking: false,
				// The first of the path is the "field" of the option.
				detail: `${path.includes(".") ? `"${path.slice(path.indexOf(".") + 1)}" ` : ""}has ${startOf(field)}, which the version before did not say`,
				untold: true,
			}),
		);
		if (same(was, is)) continue;
		const optional = plain(is).optional === true;
		report({
			kind: "option",
			name,
			change:
				was === undefined ? "added" : is === undefined ? "removed" : "changed",
			breaking: !(
				optional &&
				(was === undefined ||
					same(omit(plain(was), "optional"), omit(plain(is), "optional")))
			),
			detail:
				is === undefined
					? "is gone"
					: `${optional ? "optional" : "required"}: ${text(omit(plain(is), "optional"))}`,
		});
	}
	/** What an entity, or its repository, must have, one line each. */
	const asked = (entry: FormulaCatalogEntry): readonly string[] => {
		const { keys, plugins, unique, tenant, deletion } = entry.requires ?? {};
		const { kept, reasons } = readKeeps(entry.keeps ?? [], () => {
			throw new TypeError(`"keeps" of "${entry.name}" cannot be read`);
		});
		return [
			...Object.entries(keys ?? {}).map(([key, kind]) => `${key}: ${kind}`),
			...(plugins ?? []).map((plugin) => `the record plugin ${plugin}`),
			...(unique ?? []).map((key) => `${key}: unique`),
			...(tenant === true ? ["a scope"] : []),
			...(deletion === undefined ? [] : [`${deletion} deletion`]),
			...kept.map((part) => `the part ${part} kept`),
			...Object.keys(reasons).map((part) => `the part ${part} not replaced`),
			...(entry.useCasePlugins ?? []).flatMap(
				({ actions, plugins, reads, copies }) => [
					...(actions ?? []).map((action) => `the action ${action}`),
					...(plugins ?? []).map((plugin) => `the record plugin ${plugin}`),
					...clearKeysOf(reads).map((key) => `${key} not encrypted`),
					...clearKeysOf(copies).map((key) => `${key} not sensitive`),
				],
			),
		];
	};
	compareRest(
		"requires.",
		KNOWN.requires,
		before.requires,
		after.requires,
		report,
	);
	const [used, uses] = [plain(before.sensitive), plain(after.sensitive)];
	for (const key of keysOf(used, uses)) {
		// Why it uses it only describes it.
		if (Object.hasOwn(used, key) === Object.hasOwn(uses, key)) continue;
		const added = Object.hasOwn(uses, key);
		report({
			kind: "other",
			name: `sensitive.${key}`,
			change: added ? "added" : "removed",
			breaking: added,
			detail: added ? "is used now" : "is no longer used",
		});
	}
	const had = new Set(asked(before));
	const has = new Set(asked(after));
	for (const name of new Set([...had, ...has])) {
		if (had.has(name) === has.has(name)) continue;
		const added = has.has(name);
		report({
			kind: "requirement",
			name,
			change: added ? "added" : "removed",
			breaking: added,
			detail: added ? "is required now" : "is no longer required",
		});
	}
}

/**
 * What changed between two versions of a formula, both as `formulaEntriesOf`
 * gives them, and whether each change may break an application that has the
 * first. It is strict: what cannot be told to be harmless is breaking, and so
 * is data it does not know. What only describes a formula is not a change.
 *
 * @experimental
 *
 * @example
 * ```ts
 * import { formulaChangesOf } from "@afora/core/experimental";
 *
 * const before = { name: "dated", export: "Formulas", version: "1.0.0" };
 * const after = {
 * 	...before,
 * 	version: "1.1.0",
 * 	gives: { indexes: { byDate: { where: ["createdAt"] } } },
 * };
 *
 * formulaChangesOf(before, after)[0]?.breaking; // false
 * ```
 */
export function formulaChangesOf(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
): readonly FormulaVersionChange[] {
	const changes: FormulaVersionChange[] = [];
	const report: Report = (change) => changes.push(change);
	compareKeys(before, after, report);
	compareParts(before, after, report);
	compareAsked(before, after, report);
	comparePlugins(before, after, report);
	for (const from of ["module", "export"] as const) {
		if (before[from] === after[from]) continue;
		report({
			kind: "other",
			name: from,
			change: "changed",
			breaking: false,
			detail: `${text(before[from])} -> ${text(after[from])}`,
		});
	}
	compareRest("gives.", KNOWN.gives, before.gives, after.gives, report);
	compareRest("", KNOWN.entry, before, after, report);
	return changes;
}

/** The numbers of a semantic version, without what follows them. */
const numbersOf = (version: string): readonly number[] =>
	(version.split(/[-+]/)[0] ?? "").split(".").map(Number);

/** `"key pinnedAt: is gone"`. */
const lineOf = ({ kind, name, detail }: FormulaVersionChange): string =>
	`${kind} ${name}: ${detail}`;

/**
 * Why the version of `after` does not tell what changed since `before`;
 * `undefined` when it does. A breaking change takes a major version (a minor
 * one below 1.0.0), any other change a higher version, and no version may
 * leave the rows stored under the one before unreadable. @internal
 */
export function formulaVersionProblemOf(
	before: FormulaCatalogEntry,
	after: FormulaCatalogEntry,
): string | undefined {
	// What the data before did not say is no change of the formula.
	const changes = formulaChangesOf(before, after).filter(
		({ untold }) => untold !== true,
	);
	const lost = changes.flatMap(({ unreadable }) => unreadable ?? []);
	if (lost.length > 0) {
		return `rows stored under ${before.version} cannot be read under ${after.version}: ${lost.join("; ")}`;
	}
	const [old, next] = [numbersOf(before.version), numbersOf(after.version)];
	const at = old.findIndex((number, index) => number !== next[index]);
	const higher = at !== -1 && (next[at] as number) > (old[at] as number);
	if (at !== -1 && !higher) {
		return `its version went down, from ${before.version} to ${after.version}`;
	}
	if (changes.length === 0) return undefined;
	if (before.version === after.version) {
		return `it changed and its version is still ${after.version}: ${changes.map(lineOf).join("; ")}`;
	}
	const breaking = changes.filter((change) => change.breaking);
	// A prerelease promises nothing to the one before it.
	if (breaking.length === 0 || at === -1) return undefined;
	return at === 0 || (old[0] === 0 && at === 1)
		? undefined
		: `${after.version} breaks what ${before.version} gave, which takes ${old[0] === 0 ? "a minor" : "a major"} version: ${breaking.map(lineOf).join("; ")}`;
}
