import { Type } from "typebox";
import { blueprintFromProperties } from "../blueprint/blueprint";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList, listOf } from "../blueprint/list";
import { optionalOf } from "../blueprint/optional";
import { isRecordClass, recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant, variantOf } from "../blueprint/variant";
import { isProperty } from "../property/is-property";
import { propertyOf } from "../property/property";
import type { AnyPropertyConstructor } from "../property/types/property-collection.type";
import { InvalidRecordJson } from "./exceptions";
import { sensitiveKeysOf } from "./mask";
import type { RecordJsonBlueprint } from "./types/json-blueprint.interface";

/**
 * A masked property: text. Itself `sensitive`, so that a value given unmasked
 * (a record instead of its `toJSON`) is still masked when it is sent.
 */
const MaskedText = propertyOf({
	name: "masked",
	schema: Type.String(),
	sensitive: true,
});
/** A masked object or list: any value, whose every leaf is masked; `sensitive` too. */
const MaskedValue = propertyOf({
	name: "masked",
	schema: Type.Unknown(),
	sensitive: true,
});

/** The blueprints already made, so that one class always gives the same. */
const made = new WeakMap<AnyRecordClass, AnyBlueprint>();
/** Those `jsonFieldOf` makes with `byBlueprint`. */
const madeByBlueprint = new WeakMap<AnyRecordClass, AnyBlueprint>();

/**
 * The blueprint of what `toJSON` of a record of `Record` gives, an entity's
 * identity (`id`, `createdAt`, `updatedAt`, `deletedAt`...) included: the
 * value a use case responding with the record sends, as a client reads it.
 * Each key keeps its property, except a key the record declares `sensitive`
 * and a property declared `sensitive` (a `Password`), which are their mask
 * (text, or any value for an object or a list); a nested record is the
 * blueprint of its own `toJSON`, at any depth of blueprints, lists and
 * variants. Its value is a plain frozen object, not an instance, so it fits
 * the `response` of a contract a client imports. One class always gives the
 * same blueprint.
 *
 * @throws {@link InvalidRecordJson} when `Record` is not a class made by `recordOf` or `entityOf`.
 *
 * @example
 * ```ts
 * import { blueprintOf, entityOf, recordJsonOf } from "@afora/core";
 *
 * class Todo extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
 *
 * const TodoJson = recordJsonOf(Todo);
 * const parsed = TodoJson.safeParse(new Todo({ title: "Write" }).toJSON());
 * parsed.issues; // undefined: id, createdAt and title are its keys
 * ```
 */
export function recordJsonOf<Record extends AnyRecordClass>(
	Record: Record,
): RecordJsonBlueprint<Record> {
	if (!isRecordClass(Record)) {
		throw new InvalidRecordJson({
			source: "recordJsonOf",
			details: { reason: "Expected a class made by recordOf or entityOf." },
		});
	}
	return jsonBlueprintOf(Record) as unknown as RecordJsonBlueprint<Record>;
}

/** The keys `Record` declares `sensitive`. */
export function sensitiveKeysOfRecord(
	Record: AnyRecordClass,
): readonly string[] {
	const { options } = Record as {
		readonly options?: { readonly sensitive?: readonly string[] };
	};
	return options?.sensitive ?? [];
}

function jsonBlueprintOf(
	Record: AnyRecordClass,
	byBlueprint = false,
): AnyBlueprint {
	const cache = byBlueprint ? madeByBlueprint : made;
	const known = cache.get(Record);
	if (known) return known;
	const sensitive = [
		...sensitiveKeysOfRecord(Record),
		...(byBlueprint ? sensitiveKeysOf(Record.blueprint) : []),
	];
	const properties: IBlueprintCollection = {};
	for (const [key, field] of Object.entries(
		Record.blueprint.properties as IBlueprintCollection,
	)) {
		properties[key] = sensitive.includes(key)
			? maskedFieldOf(field)
			: jsonFieldOf(field, byBlueprint);
	}
	const blueprint = blueprintFromProperties(
		Record.blueprint.plugins,
		properties,
	) as AnyBlueprint;
	cache.set(Record, blueprint);
	return blueprint;
}

/**
 * The field that describes what `toJSON` gives for `field`. With
 * `byBlueprint`, what `maskValueOf` gives for it: the keys a record declares
 * `sensitive` are masked in its blueprint wherever it is.
 */
export function jsonFieldOf(
	field: BlueprintField,
	byBlueprint = false,
): BlueprintField {
	const record = recordFieldOf(field);
	if (record) {
		const blueprint = jsonBlueprintOf(record.record, byBlueprint);
		return record.optional ? optionalOf(blueprint) : blueprint;
	}
	if (isProperty(field)) {
		return field.type.sensitive ? maskedFieldOf(field) : field;
	}
	if (isBlueprint(field)) {
		const properties: IBlueprintCollection = {};
		const sensitive = byBlueprint ? sensitiveKeysOf(field) : [];
		for (const [key, item] of Object.entries(
			field.properties as IBlueprintCollection,
		)) {
			properties[key] = sensitive.includes(key)
				? maskedFieldOf(item)
				: jsonFieldOf(item, byBlueprint);
		}
		const blueprint = blueprintFromProperties(field.plugins, properties);
		return field.optional ? optionalOf(blueprint) : blueprint;
	}
	if (isBlueprintList(field)) {
		const list = listOf(jsonFieldOf(field.item, byBlueprint), {
			minItems: field.minItems,
			maxItems: field.maxItems,
		});
		return field.optional ? optionalOf(list) : list;
	}
	if (isBlueprintVariant(field)) {
		const variants: { [tag: string]: AnyBlueprint } = {};
		for (const [tag, variant] of Object.entries(field.variants)) {
			variants[tag] = jsonFieldOf(
				variant as BlueprintField,
				byBlueprint,
			) as AnyBlueprint;
		}
		const variant = variantOf(field.key, variants);
		return field.optional ? optionalOf(variant) : variant;
	}
	return field;
}

/** The field of `field` masked: text for a property, any value otherwise. */
export function maskedFieldOf(field: BlueprintField): AnyPropertyConstructor {
	const optional = isProperty(field)
		? field.type.optional === true
		: (recordFieldOf(field)?.optional ??
			(field as { readonly optional?: boolean }).optional === true);
	const masked = isProperty(field) ? MaskedText : MaskedValue;
	return (optional ? optionalOf(masked) : masked) as AnyPropertyConstructor;
}
