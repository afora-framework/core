import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isOptionalField } from "../blueprint/is-optional";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyRecordClass,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { isProperty } from "../property/is-property";
import { propertyLineageOf } from "../property/lineage";
import { pluginsOf } from "../record/plugin";
import { rawTypeOf } from "../schema/schema";
import type {
	FormulaKeyKind,
	FormulaModel,
	FormulaModelKey,
} from "./types/formula.interface";

/** The kind of a text, by the format of its schema. */
const TEXT_KINDS: Readonly<Record<string, FormulaKeyKind>> = {
	"date-time": "dateTime",
	date: "date",
	email: "email",
};

/** The properties whose kind is not known: the placeholders of a spec for the opaque ones. */
const opaqueProperties = new WeakSet<object>();
const opaqueKeys = new WeakSet<FormulaModelKey>();

/**
 * Says that the kind of a key of `Property` is not known, as that of an opaque
 * property in a spec: a formula that reads it is refused, since what it gives
 * could differ from what the application has.
 *
 * @experimental
 */
export function opaqueFormulaKey(Property: object): void {
	opaqueProperties.add(Property);
}

/** Whether the kind of `key` is not known. @internal */
export const isOpaqueKey = (key: FormulaModelKey): boolean =>
	opaqueKeys.has(key);

interface RawSchema {
	readonly type?: unknown;
	readonly format?: unknown;
	readonly enum?: readonly unknown[];
	readonly anyOf?: readonly RawSchema[];
}

function kindOfSchema(schema: RawSchema): FormulaKeyKind {
	const { type, format } = schema;
	if (type === "string") {
		return (
			(typeof format === "string" && Object.hasOwn(TEXT_KINDS, format)
				? TEXT_KINDS[format]
				: undefined) ?? "text"
		);
	}
	if (type === "integer" || type === "number" || type === "boolean") {
		return type;
	}
	// One of several texts (`enumOf`), or of several formats (`Ip`).
	if (
		schema.enum?.every((value) => typeof value === "string") ||
		schema.anyOf?.every((option) => option.type === "string")
	) {
		return "text";
	}
	return "other";
}

/** Whether `Property`, or what it refines, extends or makes optional, is made by `moneyOf`. */
function isMoney(Property: unknown): boolean {
	for (
		let current = Property;
		typeof current === "function";
		current = Object.getPrototypeOf(current)
	) {
		const lineage = propertyLineageOf(current);
		if (lineage === undefined) continue;
		return lineage.kind === "factory"
			? lineage.factory === "moneyOf"
			: isMoney(lineage.base);
	}
	return false;
}

/** What kind of value `given`, a field of a blueprint, holds. @internal */
export function formulaKeyKindOf(given: BlueprintField): FormulaKeyKind {
	const field = fieldOf(given) as unknown;
	const record = recordFieldOf(field)?.record;
	if (record !== undefined) {
		// The identity of an entity is a key of its blueprint.
		return Object.hasOwn(record.blueprint.properties, "id") &&
			"destroy" in record.prototype
			? "entity"
			: "record";
	}
	if (isBlueprintList(field)) return "list";
	if (isBlueprint(field) || isBlueprintVariant(field)) return "object";
	if (!isProperty(field)) return "other";
	if (isMoney(field)) return "money";
	return kindOfSchema(rawTypeOf(field.type.schema as never) as RawSchema);
}

/** The model `name` with `keys`, its record plugins being `plugins`. @internal */
export function formulaModelOf(
	name: string,
	keys: Readonly<Record<string, FormulaModelKey>>,
	plugins: readonly string[],
): FormulaModel {
	return Object.freeze({
		name,
		keys: Object.freeze({ ...keys }),
		plugins: Object.freeze([...plugins]),
		has: (plugin: string) => plugins.includes(plugin),
	});
}

/**
 * What a formula reads of the entity class `Entity`, named `name`: its keys
 * but those of `identity`, and its plugins. @internal
 */
export function classModelOf(
	name: string,
	Entity: AnyRecordClass,
	identity: readonly string[],
): FormulaModel {
	const { options } = Entity as unknown as {
		readonly options: Readonly<
			Record<"sensitive" | "unique" | "change", readonly string[]>
		>;
	};
	const applied = pluginsOf(Entity);
	const keys: Record<string, FormulaModelKey> = {};
	for (const [key, field] of Object.entries(Entity.blueprint.properties)) {
		if (identity.includes(key)) continue;
		const plugin = applied.find((candidate) => candidate.keys.includes(key));
		const read = Object.freeze({
			kind: formulaKeyKindOf(field as BlueprintField),
			optional: isOptionalField(fieldOf(field as BlueprintField) as never),
			sensitive: options.sensitive.includes(key),
			unique: options.unique.includes(key),
			change: options.change.includes(key),
			...(plugin === undefined ? {} : { plugin: plugin.name }),
		});
		if (opaqueProperties.has(fieldOf(field as BlueprintField) as object)) {
			opaqueKeys.add(read);
		}
		keys[key] = read;
	}
	return formulaModelOf(
		name,
		keys,
		applied.map((plugin) => plugin.name),
	);
}
