import type {
	FormulaCatalogEntry,
	FormulaFieldData,
	FormulaRecordPluginData,
} from "../../core/formula/types/package.interface";

/** A change between two versions of a formula. @experimental */
export interface FormulaVersionChange {
	/** What changed: a key, a part, an option or what it asks for. */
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
		| "requirement";
	readonly name: string;
	readonly change: "added" | "removed" | "renamed" | "changed";
	/** Whether an application that has the version before may stop working, or its callers. */
	readonly breaking: boolean;
	/** What changed, in one line. */
	readonly detail: string;
	/** Why rows stored under the version before cannot be read; absent when they can. */
	readonly unreadable?: string;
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

/** The keys of the plugins of `entry` that are told in it. */
function keysIn(entry: FormulaCatalogEntry): ReadonlyMap<string, Key> {
	const keys = new Map<string, Key>();
	for (const plugin of entry.recordPlugins ?? []) {
		if (typeof plugin === "string") continue;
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

/** The shape of the values of a field, without what describes it. */
const shapeOf = (field: Json): Json => {
	const { with: refined, ...rest } = omit(field, "optional", ...NOTES);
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
const renamedFrom = (field: Json): unknown =>
	field.renamedFrom ?? plain(field.with).renamedFrom;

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
		const from = renamedFrom(field);
		if (typeof from === "string" && old.has(from) && !next.has(from)) {
			if (!old.has(name)) moved.set(from, name);
		}
	}
	for (const [name, key] of old) {
		const to = moved.get(name) ?? name;
		const now = next.get(to);
		if (now === undefined) {
			report({
				kind: "key",
				name,
				change: "removed",
				breaking: true,
				detail: "is gone",
				...(upgrades || after.drops?.includes(name)
					? {}
					: {
							unreadable: `a row that has "${name}" is refused: name it in "drops"`,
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
		if (next.has(key) || upgrades || after.drops?.includes(key)) continue;
		report({
			kind: "key",
			name: key,
			change: "changed",
			breaking: true,
			detail: "is no longer in drops",
			unreadable: `a row that still has "${key}" is refused: keep it in "drops"`,
		});
	}
}

/** The members of the plugins of `entry`, and the names of those only named. */
const membersOf = (entry: FormulaCatalogEntry): readonly string[] =>
	(entry.recordPlugins ?? []).flatMap((plugin) =>
		typeof plugin === "string"
			? [plugin]
			: [plugin.name, ...((plugin as FormulaRecordPluginData).members ?? [])],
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
		const [was, is] = [old[name], next[name]];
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
		return [
			...Object.entries(keys ?? {}).map(([key, kind]) => `${key}: ${kind}`),
			...(plugins ?? []).map((plugin) => `the record plugin ${plugin}`),
			...(unique ?? []).map((key) => `${key}: unique`),
			...(tenant === true ? ["a scope"] : []),
			...(deletion === undefined ? [] : [`${deletion} deletion`]),
			...(entry.keeps ?? []).map((part) => `the part ${part} kept`),
			...(entry.useCasePlugins ?? []).flatMap(({ actions, plugins }) => [
				...(actions ?? []).map((action) => `the action ${action}`),
				...(plugins ?? []).map((plugin) => `the record plugin ${plugin}`),
			]),
		];
	};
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
 * first. It is strict: what cannot be told to be harmless is breaking. What
 * only describes a formula is not a change.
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
	const changes = formulaChangesOf(before, after);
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
