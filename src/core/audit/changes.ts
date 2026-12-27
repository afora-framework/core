import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant, variantOfValue } from "../blueprint/variant";
import { identityKeysOf } from "../entity/abstract-entity";
import { isEncryptedKey, olderKeyOf } from "../entity/encrypted";
import type { JsonValue } from "../json";
import { MAX_VALUE_DEPTH } from "../parse/depth";
import { isMarked } from "../record/marks";
import { sensitiveKeysOf } from "../record/mask";
import type {
	AnyRepositoryEntity,
	RepositoryData,
} from "../repository/types/repository.interface";
import { isTooDeep, withoutValues } from "./size";
import type { AuditChange } from "./types/audit.interface";

type Json = JsonValue | undefined;
type Plain = Readonly<Record<string, unknown>>;

/** A value deeper than this has no room in an entry, which holds it a few levels down. */
const MAX_DEPTH = MAX_VALUE_DEPTH - 10;

const isObject = (value: unknown): value is Plain =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Thrown for a value JSON does not hold: told as changed, without it. */
class NotJson extends Error {}

/** `value` as JSON, a missing one as `undefined`; throws `NotJson` when it has no JSON of its own. */
function jsonOf(value: unknown, depth = 0): Json {
	if (value === undefined || value === null) return undefined;
	if (typeof value === "string" || typeof value === "boolean") return value;
	if (typeof value === "number") {
		if (Number.isFinite(value)) return value;
		throw new NotJson();
	}
	if (typeof value === "bigint") return value.toString();
	if (depth >= MAX_DEPTH || typeof value !== "object") throw new NotJson();
	if (Array.isArray(value)) {
		return value.map((item) => jsonOf(item, depth + 1) ?? null);
	}
	if (value instanceof Date) return value.toISOString();
	const prototype = Object.getPrototypeOf(value);
	if (prototype !== Object.prototype && prototype !== null) throw new NotJson();
	const entries: [string, JsonValue][] = [];
	for (const [key, item] of Object.entries(value)) {
		const json = jsonOf(item, depth + 1);
		if (json !== undefined) entries.push([key, json]);
	}
	return Object.fromEntries(entries);
}

/** Whether two values are the same, whatever the order of their keys; a missing one and `null` are. */
function same(a: unknown, b: unknown): boolean {
	const [one, other] = [a ?? undefined, b ?? undefined];
	if (one === other) return true;
	if (Array.isArray(one)) {
		return (
			Array.isArray(other) &&
			one.length === other.length &&
			one.every((item, index) => same(item, other[index]))
		);
	}
	if (one instanceof Uint8Array) {
		return (
			other instanceof Uint8Array &&
			one.length === other.length &&
			one.every((byte, index) => byte === other[index])
		);
	}
	if (one instanceof Date) {
		return other instanceof Date && one.getTime() === other.getTime();
	}
	if (!isObject(one) || !isObject(other)) return Object.is(one, other);
	return [...new Set([...Object.keys(one), ...Object.keys(other)])].every(
		(key) => same(one[key], other[key]),
	);
}

/** What a value has that an entry never tells, by path: compared, and never kept. */
class Hidden extends Map<string, unknown[]> {
	/** `isStored`: the value comes from an entry, which had left out what was undeclared then. */
	constructor(readonly isStored = false) {
		super();
	}
}

function hide(hidden: Hidden, path: string, value: unknown): undefined {
	const values = hidden.get(path) ?? [];
	values.push(value);
	hidden.set(path, values);
	return undefined;
}

/**
 * `value` of `field` as an entry tells it: without what is sensitive in it, at
 * any depth of blueprints, lists, variants and records, which goes to `hidden`.
 */
function told(
	field: BlueprintField | undefined,
	value: unknown,
	path: string,
	hidden: Hidden,
): Json {
	if (value === undefined || value === null) return undefined;
	// The whole list when its items are sensitive: its length is not told.
	if (isMarked(field, "sensitive", { lists: true })) {
		return hide(hidden, path, value);
	}
	if (isBlueprintList(field) && Array.isArray(value)) {
		return value.map((item) => told(field.item, item, path, hidden) ?? null);
	}
	const record = recordFieldOf(field)?.record;
	if (record !== undefined || isBlueprint(field) || isBlueprintVariant(field)) {
		// An entity is stored as its id.
		if (!isObject(value)) return plain(value, path, hidden);
		const blueprint = isBlueprintVariant(field)
			? variantOfValue(field, value)
			: (record?.blueprint ?? (isBlueprint(field) ? field : undefined));
		if (blueprint === undefined) return unknown(value, path, hidden);
		const options = (
			record as
				| { readonly options?: { readonly sensitive?: readonly string[] } }
				| undefined
		)?.options;
		return toldCollection(
			blueprint.properties,
			[...(options?.sensitive ?? []), ...sensitiveKeysOf(blueprint)],
			value,
			path,
			hidden,
			isBlueprintVariant(field) ? field.key : undefined,
		);
	}
	return plain(value, path, hidden);
}

function plain(value: unknown, path: string, hidden: Hidden): Json {
	try {
		return jsonOf(value);
	} catch (error) {
		if (!(error instanceof NotJson)) throw error;
		return hide(hidden, path, value);
	}
}

/** What nothing declares: hidden, but where an entry told it already. */
const unknown = (value: unknown, path: string, hidden: Hidden): Json =>
	hidden.isStored ? plain(value, path, hidden) : hide(hidden, path, value);

function toldCollection(
	properties: IBlueprintCollection,
	sensitive: readonly string[],
	value: Plain,
	path: string,
	hidden: Hidden,
	tag: string | undefined,
): JsonValue {
	const entries: [string, JsonValue][] = [];
	for (const [key, item] of Object.entries(value)) {
		if (item === undefined || item === null) continue;
		const here = `${path}.${key}`;
		const isDeclared = Object.hasOwn(properties, key);
		// What nothing declares may be what an older shape kept secret.
		const json = sensitive.includes(key)
			? hide(hidden, here, item)
			: isDeclared
				? told(properties[key], item, here, hidden)
				: key === tag
					? plain(item, here, hidden)
					: unknown(item, here, hidden);
		if (json !== undefined) entries.push([key, json]);
	}
	return Object.fromEntries(entries);
}

/** The keys of `entity` an entry tells of: all but those the repository keeps itself. */
function toldKeysOf(entity: AnyRepositoryEntity): readonly string[] {
	const identity = identityKeysOf(entity);
	return Object.keys(entity.blueprint.properties).filter(
		(key) => !identity.includes(key),
	);
}

const isHiddenKey = (entity: AnyRepositoryEntity, key: string): boolean =>
	(entity.options.sensitive as readonly string[]).includes(key) ||
	isEncryptedKey(entity, key) ||
	isMarked(
		(entity.blueprint.properties as IBlueprintCollection)[key],
		"sensitive",
		{ lists: true },
	);

/**
 * The keys whose value is not the same in `before` and `after`, two rows of
 * `entity` in its current shape, `undefined` for one that does not exist;
 * only those of `among`, when given.
 */
export function changesOf(
	entity: AnyRepositoryEntity,
	before: RepositoryData | undefined,
	after: RepositoryData | undefined,
	among?: readonly string[],
): AuditChange[] {
	const properties = entity.blueprint.properties as IBlueprintCollection;
	const changes: AuditChange[] = [];
	for (const key of toldKeysOf(entity)) {
		if (among !== undefined && !among.includes(key)) continue;
		const [old, now] = [before?.[key], after?.[key]];
		if (same(old, now)) continue;
		if (isHiddenKey(entity, key)) {
			changes.push({ key, hidden: [key] });
			continue;
		}
		const secrets: readonly [Hidden, Hidden] = [new Hidden(), new Hidden()];
		const was = told(properties[key], old, key, secrets[0]);
		const is = told(properties[key], now, key, secrets[1]);
		const hidden = [
			...new Set([...secrets[0].keys(), ...secrets[1].keys()]),
		].filter((path) => !same(secrets[0].get(path), secrets[1].get(path)));
		const shown = !same(was, is);
		if (!shown && hidden.length === 0) continue;
		const change = {
			key,
			...(shown && was !== undefined ? { before: was } : {}),
			...(shown && is !== undefined ? { after: is } : {}),
			...(hidden.length === 0 ? {} : { hidden }),
		};
		changes.push(
			isTooDeep(was) || isTooDeep(is) ? withoutValues(change) : change,
		);
	}
	return changes;
}

/**
 * `change`, as an entry holds it, without what `entity` declares sensitive or
 * encrypted today, which it may not have when the entry was stored: a key that
 * was renamed is as the one it became. A key the entity no longer has is given
 * as it was told.
 */
export function retold(
	entity: AnyRepositoryEntity,
	change: AuditChange,
): AuditChange {
	const { key, before, after, hidden = [], tooLarge } = change;
	const properties = entity.blueprint.properties as IBlueprintCollection;
	const current = Object.hasOwn(properties, key)
		? key
		: Object.keys(properties).find(
				(name) => olderKeyOf(properties[name] as BlueprintField) === key,
			);
	if (current === undefined) return change;
	if (isHiddenKey(entity, current)) return { key, hidden: [key] };
	if (tooLarge) return change;
	const secret = new Hidden(true);
	const was = told(properties[current], before, key, secret);
	const is = told(properties[current], after, key, secret);
	if (secret.size === 0) return change;
	const { before: _before, after: _after, ...rest } = change;
	const shown = !same(was, is);
	return {
		...rest,
		...(shown && was !== undefined ? { before: was } : {}),
		...(shown && is !== undefined ? { after: is } : {}),
		hidden: [...new Set([...hidden, ...secret.keys()])],
	};
}

/**
 * What an increment did: what it added to each key and, from the rows known,
 * what the key held or holds. Nothing is worked out: a sum the database made
 * is told by the database or not at all.
 */
export function incrementsOf(
	entity: AnyRepositoryEntity,
	deltas: Readonly<Record<string, number>>,
	{
		before,
		after,
	}: { readonly before?: RepositoryData; readonly after?: RepositoryData },
): AuditChange[] {
	return toldKeysOf(entity).flatMap((key): AuditChange[] => {
		const by = Object.hasOwn(deltas, key) ? deltas[key] : undefined;
		if (by === undefined || by === 0) return [];
		if (isHiddenKey(entity, key)) return [{ key, hidden: [key] }];
		const [was, is] = [jsonOf(before?.[key]), jsonOf(after?.[key])];
		return [
			{
				key,
				...(was === undefined ? {} : { before: was }),
				...(is === undefined ? {} : { after: is }),
				by,
			},
		];
	});
}
