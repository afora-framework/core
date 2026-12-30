import { isOptionalField } from "../blueprint/is-optional";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { EntitySettings, isFixedKey } from "../entity/abstract-entity";
import { EntityClassBrand } from "../entity/event";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import { parseField } from "../parse/parse";
import type { Issue } from "../parse/types/parse.interface";
import {
	RecordPluginHooks,
	recordFieldDataOf,
} from "../record/abstract-record";
import { recordNameOf } from "../record/name";
import { Kind } from "../symbols/kind";
import { InvalidRepositoryPatch } from "./exceptions";
import { isMissingValue, prepareQuery } from "./query";
import { REFERENCES } from "./references";
import type { ProviderQuery } from "./types/query.interface";
import type {
	AnyRepositoryEntity,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import { holdsHalfPair } from "./values";

/** The members of an entity class that run on a change, or decide what one is. */
const OWN_CHANGES = ["onSet", "onSetAll", "set", "change"];

/** Every constructor a class writes: in its body, or in that of a class inside it. */
const CONSTRUCTOR = /(?<![.\w$])["']?constructor["']?\s*\(/g;
/** A constructor that only hands its arguments to `super`, as a transpiler writes one. */
const HANDS_ON =
	/^["']?constructor["']?\s*\(\s*(?:\.\.\.\s*([\w$]+)\s*)?\)\s*\{\s*super\s*\(\s*\.\.\.\s*(?:\1|arguments)\s*\)\s*;?\s*\}/;

/** A comment, a string, a regular expression, or one character that opens or closes a block or a template. */
const TOKEN =
	/(\/\*[\s\S]*?\*\/|\/\/.*)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|(?<=(?:[(,=:[!&|?{};+*%~^<>-]|\breturn|=>)\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/|[`{}]/g;
/** The text of a template up to its end, or up to the `${` of a value. */
const TEMPLATE = /(?:\\[\s\S]|\$(?!\{)|[^`\\$])*(`|\$\{)/y;

/**
 * `source` with its comments as a space and its strings empty, so that the
 * words they hold are not read as code. The name of a member may be a string:
 * `"constructor"` stays.
 */
function codeOf(source: string): string {
	let code = "";
	let from = 0;
	/** How many blocks are open in each `${}` around. */
	const values: number[] = [];
	TOKEN.lastIndex = 0;
	for (let token = TOKEN.exec(source); token; token = TOKEN.exec(source)) {
		const [text, comment] = token;
		let end = TOKEN.lastIndex;
		let kept = comment === undefined ? '""' : " ";
		const depth = values.at(-1);
		if (/^["']constructor["']$/.test(text)) kept = text;
		else if (text === "{" || (text === "}" && depth !== 0)) {
			kept = text;
			if (depth !== undefined) {
				values[values.length - 1] = depth + (text === "{" ? 1 : -1);
			}
		} else if (text === "`" || text === "}") {
			if (text === "}") values.pop();
			TEMPLATE.lastIndex = end;
			const rest = TEMPLATE.exec(source);
			end = rest === null ? source.length : TEMPLATE.lastIndex;
			if (rest?.[1] === "${") values.push(0);
			// What is around a value is not code: nothing in it joins the value.
			kept = ";";
		}
		code += source.slice(from, token.index) + kept;
		from = end;
		TOKEN.lastIndex = end;
	}
	return code + source.slice(from);
}

/**
 * Whether the constructor of `Class` does more than hand its arguments to
 * `super`. One of `...args`, or of defaults, has the length of none, so its
 * source is read: what is not known to be harmless counts as a rule.
 */
function hasOwnConstructor(Class: { readonly length: number }): boolean {
	if (Class.length > 0) return true;
	const source = Function.prototype.toString.call(Class);
	if (source.startsWith("function")) return true;
	const code = codeOf(source);
	return [...code.matchAll(CONSTRUCTOR)].some(
		({ index }) => !HANDS_ON.test(code.slice(index)),
	);
}

/** Whether a class of `Entity`, below the one `entityOf` made, declares its own constructor or a member that runs on a change. */
function ownRuleOf(Entity: object): string | undefined {
	for (
		let current: unknown = Entity;
		typeof current === "function" &&
		!Object.hasOwn(current, EntityClassBrand) &&
		!Object.hasOwn(current, Kind);
		current = Object.getPrototypeOf(current)
	) {
		const own = OWN_CHANGES.find((member) =>
			Object.hasOwn((current as { prototype: object }).prototype, member),
		);
		if (own !== undefined) return `declares ${own}`;
		if (hasOwnConstructor(current)) return "declares a constructor";
	}
	return undefined;
}

/**
 * Why a repository of `entity` cannot have `patch`, which writes keys without
 * reading the row: what a change of the entity runs or checks would be left
 * out. `undefined` when it can.
 */
export function patchRefusalOf(
	entity: AnyRepositoryEntity,
): string | undefined {
	const name = recordNameOf(entity);
	const why = (reason: string) =>
		`"patch" writes without reading the entity, and ${name} ${reason}: use findById, change and update.`;
	const { change } = entity.options as { readonly change: readonly string[] };
	if (!change.some((key) => !isFixedKey(entity, key))) {
		return `"patch" needs a change key, and ${name} has none.`;
	}
	const own = ownRuleOf(entity);
	if (own !== undefined) return why(`${own}, which it would not run`);
	const { [RecordPluginHooks]: hooks, [EntitySettings]: settings } = entity as {
		readonly [RecordPluginHooks]?: readonly object[];
		readonly [EntitySettings]?: EntityStorageSettings;
	};
	if (hooks !== undefined && hooks.length > 0) {
		return why("has a record plugin that runs on a change");
	}
	if (
		Object.keys(settings?.upgrade ?? {}).length > 0 ||
		(settings?.formulaUpgrades ?? []).length > 0
	) {
		return why(
			"has upgrade steps, its own or of a formula, which a row of an older version needs first",
		);
	}
	return undefined;
}

/** Whether `patch` may write `key` of `entity`: a change key, and not the one that holds the tenant. */
export function isPatchKey(
	entity: AnyRepositoryEntity,
	key: string,
	tenantKey: string | undefined,
): boolean {
	const { change } = entity.options as { readonly change: readonly string[] };
	return (
		key !== tenantKey &&
		change.includes(key) &&
		Object.hasOwn(entity.blueprint.properties, key) &&
		!isFixedKey(entity, key)
	);
}

/**
 * Key of the options of `patch` with the keys out of the `change` list a
 * standard use case writes itself: a proven email. Not exported by the
 * package, so nothing else can give it.
 */
export const OwnPatchKeys: unique symbol = Symbol("afora.patch.own-keys");

/** What `patch` writes: the values as stored, and the keys it clears. */
interface PatchSet {
	readonly set: RepositoryData;
	readonly clear: readonly string[];
}

/**
 * `given`, checked: each key in the `change` list of the entity, each value
 * by its property. A key that is `undefined` is left out, and `null` clears
 * an optional one. Throws `InvalidRepositoryPatch` with every issue.
 */
export function patchSetOf(
	context: RepositoryContext,
	given: unknown,
	options?: unknown,
): PatchSet {
	const own =
		(options as { readonly [OwnPatchKeys]?: readonly string[] } | undefined)?.[
			OwnPatchKeys
		] ?? [];
	const { name: source, entity, scope } = context;
	const fail = (reason: string, issues: readonly Issue[]): never => {
		throw new InvalidRepositoryPatch({ source, details: { reason, issues } });
	};
	const entries =
		typeof given === "object" && given !== null && !Array.isArray(given)
			? Object.entries(given).filter(([, value]) => value !== undefined)
			: [];
	if (entries.length === 0) {
		const message = "Expected an object of the values to store, by key.";
		fail(message, [{ code: "invalid_type", path: [], message, source }]);
	}
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const issues: Issue[] = [];
	const set: Record<string, unknown> = {};
	const clear: string[] = [];
	for (const [key, value] of entries) {
		const field = properties[key];
		const refused =
			key === scope?.key
				? `holds the tenant of ${recordNameOf(entity)} and never changes`
				: !isPatchKey(entity, key, scope?.key) && !own.includes(key)
					? `is not in the change list of ${recordNameOf(entity)}`
					: undefined;
		if (refused !== undefined || field === undefined) {
			issues.push({
				code: "undeclared_key",
				path: [key],
				message: `"${key}" ${refused}.`,
				source,
			});
			continue;
		}
		if (value === null && isOptionalField(field)) {
			clear.push(key);
			continue;
		}
		const result = parseField(field, value, [key], source, true);
		if (result.issues) issues.push(...result.issues);
		else if (holdsHalfPair(result.value)) {
			issues.push({
				code: "invalid_value",
				path: [key],
				message: "Expected a text without half a surrogate pair.",
				source,
			});
		}
		// A property may give no value for one it takes, such as a blank text.
		else if (result.value === undefined) clear.push(key);
		else set[key] = recordFieldDataOf(field, result.value, REFERENCES);
	}
	if (issues.length > 0) {
		const keys = [...new Set(issues.map((issue) => `"${issue.path[0]}"`))];
		fail(`"${source}" cannot patch ${keys.join(", ")}.`, issues);
	}
	return { set, clear };
}

/** What the stored row must hold for a patch to be written. */
interface PatchCondition {
	readonly where?: NonNullable<ProviderQuery["where"]>;
	/** The keys it must have no value for. */
	readonly absent: readonly string[];
}

/**
 * The `where` of the options of `patch`, which takes equality and `{ in }`,
 * and where `undefined` or `null` asks for a key with no value. Throws
 * `InvalidRepositoryQuery` for one that is not valid.
 */
export function patchConditionOf(
	context: RepositoryContext,
	options: unknown,
): PatchCondition {
	const properties = context.entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const { where } = prepareQuery(
		context,
		options,
		(key, value) => recordFieldDataOf(properties[key], value, REFERENCES),
		["where"],
		{ equalityOnly: true },
	);
	const absent: string[] = [];
	const present: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(where ?? {})) {
		if (isMissingValue(value)) absent.push(key);
		else present[key] = value;
	}
	return {
		...(Object.keys(present).length === 0 ? {} : { where: present }),
		absent,
	};
}
