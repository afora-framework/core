import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { isVersionedEntityClass } from "../entity/abstract-entity";
import { isEntityClass } from "../entity/entity";
import { sensitiveKeysOf } from "../record/mask";
import type { AnyUseCaseResponse } from "../use-case/response";

/** Whether `field` holds an entity, at any depth. */
function holdsEntity(
	field: unknown,
	seen: ReadonlySet<unknown> = new Set(),
): boolean {
	if (field === undefined || seen.has(field)) return false;
	const within = new Set([...seen, field]);
	if (isBlueprintList(field)) return holdsEntity(field.item, within);
	if (isBlueprintVariant(field)) {
		return Object.values(field.variants).some((one) =>
			holdsEntity(one, within),
		);
	}
	const record = recordFieldOf(field as BlueprintField)?.record;
	if (record !== undefined && isEntityClass(record)) return true;
	const blueprint = record === undefined ? field : record.blueprint;
	return (
		isBlueprint(blueprint) &&
		Object.values((blueprint as AnyBlueprint).properties).some((one) =>
			holdsEntity(one, within),
		)
	);
}

/**
 * The key of `response` whose version is the `ETag` of the answer: its only
 * key, a versioned entity that holds no other entity (whose changes its
 * version would not tell) and does not declare the version sensitive.
 */
export function etagKeyOf(response: AnyUseCaseResponse): string | undefined {
	if (!isBlueprint(response)) return undefined;
	const entries = Object.entries((response as AnyBlueprint).properties);
	const [key, field] = entries[0] ?? [];
	if (entries.length !== 1 || !isVersionedEntityClass(field)) return undefined;
	const { blueprint } = field as unknown as {
		readonly blueprint: AnyBlueprint;
	};
	return sensitiveKeysOf(blueprint).includes("version") ||
		Object.values(blueprint.properties).some((one) => holdsEntity(one))
		? undefined
		: key;
}

/** The `ETag` of `value`, an answer whose key `key` is a versioned entity. */
export function etagOf(key: string, value: unknown): string | undefined {
	const version = (
		value as Readonly<Record<string, { readonly version?: unknown } | null>>
	)?.[key]?.version;
	return typeof version === "number" ? `"${version}"` : undefined;
}

/**
 * A version as the server writes it in `ETag`, with the languages of an answer
 * read in some after it; a proxy that compresses the answer marks it weak.
 */
const TAG = /^(?:W\/)?"([1-9]\d{0,15})(?:;[a-z0-9+-]*)?"$/;

/**
 * The version `If-Match` asks for: `undefined` for `*`, which any stored
 * entity matches, and `null` for what is not one version: a list, or a tag
 * this server did not give.
 */
export function ifMatchOf(header: string): number | null | undefined {
	const text = header.trim();
	if (text === "*") return undefined;
	const version = Number(TAG.exec(text)?.[1]);
	return Number.isSafeInteger(version) ? version : null;
}
