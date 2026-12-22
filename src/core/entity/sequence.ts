import { fieldOf } from "../blueprint/callable";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isProperty } from "../property/is-property";
import type { SequenceSettings } from "../property/types/property-type.interface";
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
