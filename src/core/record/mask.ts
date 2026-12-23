import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { isRecordClass, recordFieldOf } from "../blueprint/record-field";
import { blueprintSourcesOf } from "../blueprint/sources";
import type {
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import {
	isBlueprintVariant,
	variantNameOf,
	variantOfValue,
} from "../blueprint/variant";
import { MAX_VALUE_DEPTH } from "../parse/depth";
import { isMarked } from "./marks";

/** What a masked value becomes, whatever its length, so none is told apart. */
export const MASK = "********";

/** The keys each record declares `sensitive`, by the blueprint of the record. */
const sensitiveByBlueprint = new WeakMap<object, readonly string[]>();

/**
 * Notes that a record of `blueprint` declares the `sensitive` keys, so that
 * a value of that blueprint outside the record (a use case response) is
 * masked the same way. A blueprint shared by records gets the keys of each.
 */
export function markSensitiveKeys(
	blueprint: object,
	sensitive: readonly string[],
): void {
	if (sensitive.length === 0) return;
	const known = sensitiveByBlueprint.get(blueprint) ?? [];
	if (sensitive.every((key) => known.includes(key))) return;
	sensitiveByBlueprint.set(blueprint, [...new Set([...known, ...sensitive])]);
	version += 1;
}

let version = 0;

/**
 * A number that changes when a blueprint gets sensitive keys, so that what
 * was decided from `sensitiveKeysOf` is decided again.
 * @internal
 */
export const sensitiveVersion = (): number => version;

/**
 * The keys the records of `blueprint` declare `sensitive`, which a value of
 * it is masked by outside them (none when no record is of it): also those of
 * the blueprints it was derived from (`optionalOf`, `join`, `sliceOf`)
 * that it still has.
 * @internal
 */
export function sensitiveKeysOf(blueprint: object): readonly string[] {
	return notedKeysOf(sensitiveByBlueprint, blueprint);
}

/** The keys `notes` has of `blueprint` and, of those it still has, of its sources. */
function notedKeysOf(
	notes: WeakMap<object, readonly string[]>,
	blueprint: object,
): readonly string[] {
	const own = notes.get(blueprint) ?? [];
	const sources = blueprintSourcesOf(blueprint);
	if (sources.length === 0) return own;
	const properties =
		(blueprint as { readonly properties?: object }).properties ?? {};
	const inherited = sources
		.flatMap((source) => notedKeysOf(notes, source))
		.filter((key) => Object.hasOwn(properties, key));
	return inherited.length === 0 ? own : [...new Set([...own, ...inherited])];
}

/** The secret keys of the input of each standard use case, by its blueprint. */
const secretByInput = new WeakMap<object, readonly string[]>();

/** The inputs of standard use cases whose keys are not those of the entity. */
const ownInputs = new WeakSet<object>();

/**
 * Notes that `keys` of `blueprint`, the input of a use case, are secret, and
 * gives `blueprint`: none is stored by a job, a limit or an idempotent call.
 * It is told apart from what a record declares `sensitive`: an input is not
 * masked, nor described otherwise, for it.
 * @internal
 */
export function withSecretKeys<Blueprint extends object>(
	blueprint: Blueprint,
	keys: readonly string[],
): Blueprint {
	if (keys.length > 0) {
		const known = secretByInput.get(blueprint) ?? [];
		secretByInput.set(blueprint, [...new Set([...known, ...keys])]);
	}
	return blueprint;
}

/**
 * Notes that the keys of `blueprint`, the input of a use case, are its own: one
 * named as a key of the entity is another thing (the `limit` of a page, the
 * email of a guest), so it is not secret for what the entity declares. Only
 * those in `secrets` are. Gives `blueprint`.
 * @internal
 */
export function ownInputOf<Blueprint extends object>(
	blueprint: Blueprint,
	secrets: readonly string[] = [],
): Blueprint {
	ownInputs.add(blueprint);
	return withSecretKeys(blueprint, secrets);
}

/** Whether the keys of `blueprint` were noted by `ownInputOf`. @internal */
export const isOwnInput = (blueprint: object): boolean =>
	ownInputs.has(blueprint);

/** The keys `withSecretKeys` noted of `blueprint`, or of what it was derived from. @internal */
export function secretKeysOf(blueprint: object): readonly string[] {
	return notedKeysOf(secretByInput, blueprint);
}

/**
 * `value` with every leaf, at any depth, replaced by `MASK`: strings, numbers,
 * booleans and bigints; `null` and `undefined` as is. A record is masked by
 * its `toJSON`. An object or a list deeper than `MAX_VALUE_DEPTH` (which a
 * record keeps only inside an object of a class) is one `MASK`, so the walk
 * stays within the stack.
 */
export function maskAll(value: unknown, depth = 0): unknown {
	if (value === undefined || value === null) return value;
	if (typeof value !== "object") return MASK;
	if (depth >= MAX_VALUE_DEPTH) return MASK;
	const next = depth + 1;
	if (Array.isArray(value)) {
		return Object.freeze(value.map((item) => maskAll(item, next)));
	}
	// Record keys are prototype getters; metadata is stored under a symbol.
	if (isRecordClass(value.constructor)) {
		return maskAll((value as { toJSON(): unknown }).toJSON(), depth);
	}
	return Object.freeze(
		Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, maskAll(item, next)]),
		),
	);
}

/**
 * `value` of `field` with what is sensitive masked: everything when
 * `sensitive`, a property declared `sensitive` always, at any depth of
 * blueprints, lists and variants. A record gives its `toJSON`, masked by its own options.
 */
function maskField(
	field: BlueprintField | undefined,
	value: unknown,
	sensitive: boolean,
	byBlueprint = false,
): unknown {
	if (value === undefined) return value;
	if (isBlueprintVariant(field)) {
		// A record of one of its classes gives its `toJSON` with the key first.
		const name = variantNameOf(field, value);
		if (name !== undefined) {
			const json = Object.freeze({
				[field.key]: name,
				...(value as { toJSON(): object }).toJSON(),
			});
			return sensitive ? maskAll(json) : json;
		}
	}
	const record = recordFieldOf(field);
	if (record) {
		// Not a record but its JSON: a stored answer that a transform copied.
		if (typeof (value as { toJSON?: unknown } | null)?.toJSON !== "function") {
			if (typeof value !== "object" || value === null) return value;
			const { blueprint } = record.record;
			return sensitive
				? maskAll(value)
				: maskCollection(
						blueprint.properties,
						value as Readonly<Record<string, unknown>>,
						sensitiveKeysOf(blueprint),
						true,
					);
		}
		const json = (value as { toJSON(): unknown }).toJSON();
		return sensitive ? maskAll(json) : json;
	}
	if (sensitive || isMarked(field, "sensitive")) return maskAll(value);
	if (isBlueprintList(field) && Array.isArray(value)) {
		return Object.freeze(
			value.map((item) => maskField(field.item, item, false, byBlueprint)),
		);
	}
	if (isBlueprint(field) && typeof value === "object" && value !== null) {
		// A record has no keys of its own: it is read by its `toJSON`.
		const plain = isRecordClass(value.constructor)
			? (value as { toJSON(): unknown }).toJSON()
			: value;
		return maskCollection(
			field.properties,
			plain as Readonly<Record<string, unknown>>,
			byBlueprint ? sensitiveKeysOf(field) : undefined,
			byBlueprint,
		);
	}
	if (isBlueprintVariant(field)) {
		// The key of the variant is kept as it is; the rest is masked by its blueprint.
		const variant = variantOfValue(field, value);
		return variant
			? maskCollection(
					variant.properties,
					value as Readonly<Record<string, unknown>>,
					byBlueprint ? sensitiveKeysOf(variant) : undefined,
					byBlueprint,
				)
			: value;
	}
	return value;
}

/**
 * `value` of `properties` with the values of the `sensitive` keys and of
 * every property declared `sensitive`, at any depth, masked. With
 * `byBlueprint`, a nested blueprint of a record also masks the keys that
 * record declares `sensitive`.
 */
export function maskCollection(
	properties: IBlueprintCollection,
	value: Readonly<Record<string, unknown>>,
	sensitive: readonly string[] = [],
	byBlueprint = false,
): Readonly<Record<string, unknown>> {
	return Object.freeze(
		Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				maskField(properties[key], item, sensitive.includes(key), byBlueprint),
			]),
		),
	);
}

/**
 * `value` of `field` (a blueprint or a list) as it may leave the process:
 * every property declared `sensitive` (a `Password`) masked at any depth of
 * blueprints, lists and variants, records by their `toJSON`, and the keys a
 * record declares `sensitive` where the blueprint is the one of that record.
 */
export function maskValueOf(field: BlueprintField, value: unknown): unknown {
	return maskField(field, value, false, true);
}
