import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { isProperty } from "../property/is-property";
import type {
	CountedSequence,
	SequenceSettings,
} from "../property/types/property-type.interface";
import { rawTypeOf } from "../schema/schema";
import { EntityClassBrand } from "./event";
import { InvalidSequence } from "./exceptions";

/**
 * Under this key, a class made by `entityOf` holds its sequences by key, when
 * it has any. @internal
 */
export const EntitySequences: unique symbol = Symbol("entitySequences");

/** The settings of the sequence `field` holds, if it is one. */
function settingsOf(field: unknown): SequenceSettings | undefined {
	const property = fieldOf(field as BlueprintField);
	return isProperty(property) ? property.type.sequence : undefined;
}

/** Whether `field` holds one text or number, or one entity (stored by its id). */
function countsBy(field: unknown): boolean {
	const record = recordFieldOf(field);
	if (record !== undefined) {
		return !record.optional && EntityClassBrand in record.record;
	}
	const property = fieldOf(field as BlueprintField);
	if (!isProperty(property) || property.type.optional === true) return false;
	const { type } = rawTypeOf(property.type.schema) as {
		readonly type?: unknown;
	};
	return (
		type === undefined ||
		type === "string" ||
		type === "number" ||
		type === "integer"
	);
}

/** The sequences of an entity class by key; `undefined` when it has none. */
export function sequencesOf(
	entityClass: unknown,
): Readonly<Record<string, SequenceSettings>> | undefined {
	return (
		entityClass as {
			readonly [EntitySequences]?: Readonly<Record<string, SequenceSettings>>;
		}
	)[EntitySequences];
}

/**
 * The sequences of an entity class as a repository scoped by `scope` counts
 * them: with the old names of the keys that were renamed.
 */
export function countedSequencesOf(
	entityClass: unknown,
	scope: string | undefined,
): Readonly<Record<string, CountedSequence>> | undefined {
	const sequences = sequencesOf(entityClass);
	if (sequences === undefined) return undefined;
	const { properties } = (
		entityClass as {
			readonly blueprint: { readonly properties: IBlueprintCollection };
		}
	).blueprint;
	const counted: Record<string, CountedSequence> = {};
	for (const [key, settings] of Object.entries(sequences)) {
		const renamedFrom: Record<string, string> = {};
		for (const name of [key, settings.per, scope]) {
			if (name === undefined || !Object.hasOwn(properties, name)) continue;
			const property = fieldOf(properties[name] as BlueprintField);
			const older = isProperty(property)
				? property.type.renamedFrom
				: undefined;
			if (older !== undefined) renamedFrom[name] = older;
		}
		counted[key] =
			Object.keys(renamedFrom).length === 0
				? settings
				: Object.freeze({ ...settings, renamedFrom });
	}
	return Object.freeze(counted);
}

/**
 * Throws `InvalidSequence` when `properties`, the keys of the entity `source`
 * with those of its plugins, hold a sequence that is not one of `declared`,
 * its own: inside a blueprint, a list, a variant or a record, or in a plugin.
 * An entity they hold is stored apart, with its own. What is held in several
 * places is read once.
 */
export function assertOwnSequences(
	source: string,
	properties: IBlueprintCollection,
	declared: Readonly<Record<string, SequenceSettings>> | undefined,
): void {
	const seen = new Set<unknown>();
	const visit = (field: unknown, path: string): void => {
		if (settingsOf(field) !== undefined) {
			throw new InvalidSequence({
				source,
				details: {
					reason: `"${path}" is a sequence, which must be a key of the blueprint of the entity itself: only those get a number.`,
				},
			});
		}
		if (typeof field === "object" && field !== null) {
			if (seen.has(field)) return;
			seen.add(field);
		}
		if (isBlueprintList(field)) {
			visit(field.item, path);
		} else if (isBlueprint(field)) {
			walk(field.properties, `${path}.`);
		} else if (isBlueprintVariant(field)) {
			for (const variant of Object.values(field.variants)) visit(variant, path);
		} else {
			const record = recordFieldOf(field)?.record;
			if (record === undefined || EntityClassBrand in record) return;
			if (seen.has(record)) return;
			seen.add(record);
			walk(record.blueprint.properties, `${path}.`);
		}
	};
	const walk = (fields: IBlueprintCollection, path: string): void => {
		for (const [key, field] of Object.entries(fields)) {
			if (path === "" && declared && Object.hasOwn(declared, key)) continue;
			visit(field, `${path}${key}`);
		}
	};
	walk(properties, "");
}

/** Whether `key` is a sequence of the entities of `entityClass`, or the key one is counted by: neither changes. */
export function isCountedKey(entityClass: unknown, key: string): boolean {
	const sequences = sequencesOf(entityClass);
	return (
		sequences !== undefined &&
		(Object.hasOwn(sequences, key) ||
			Object.values(sequences).some(({ per }) => per === key))
	);
}

/**
 * The sequences the blueprint `properties` of the entity `source` declares,
 * by key, checked; `undefined` when it declares none. Throws
 * `InvalidSequence` for a `per` that is not a key to count by, or that may
 * change, and for a sequence in a list.
 */
export function declaredSequencesOf(
	source: string,
	properties: Readonly<Record<string, unknown>>,
	options: {
		readonly change?: readonly string[];
		readonly sensitive?: readonly string[];
	},
): Readonly<Record<string, SequenceSettings>> | undefined {
	let found: Record<string, SequenceSettings> | undefined;
	const fail = (reason: string): never => {
		throw new InvalidSequence({ source, details: { reason } });
	};
	for (const [key, field] of Object.entries(properties)) {
		if (isBlueprintList(field) && settingsOf(field.item) !== undefined) {
			fail(`"${key}" is a list, and a sequence is one number.`);
		}
		const settings = settingsOf(field);
		if (settings === undefined) continue;
		found ??= {};
		found[key] = settings;
		if (options.change?.includes(key)) {
			fail(
				`"${key}" is assigned by create and never changes: take it out of change.`,
			);
		}
		const { per } = settings;
		if (per === undefined) continue;
		if (!Object.hasOwn(properties, per)) {
			fail(
				`"${key}" is counted per "${per}", which is not a key of its blueprint.`,
			);
		}
		const counted = properties[per];
		if (settingsOf(counted) !== undefined || !countsBy(counted)) {
			fail(
				`"${key}" is counted per "${per}", which must be a required key holding a text, a number or an entity.`,
			);
		}
		if (options.change?.includes(per)) {
			fail(
				`"${key}" is counted per "${per}", which then never changes: take it out of change.`,
			);
		}
		if (
			options.sensitive?.includes(per) ||
			(isProperty(counted) && counted.type.sensitive === true)
		) {
			fail(
				`"${key}" is counted per "${per}", which is sensitive: the store would keep its value with the counter.`,
			);
		}
	}
	return found === undefined ? undefined : Object.freeze(found);
}
