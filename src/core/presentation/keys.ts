/** The keys of a blueprint, a record or an entity, as a presentation sees them. */
import { fieldOf } from "../blueprint/callable";
import { clearedFieldOf } from "../blueprint/cleared";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { isProperty } from "../property/is-property";
import { propertyLineageOf } from "../property/lineage";
import { sensitiveKeysOf } from "../record/mask";
import { IdentifiedRecord } from "../record/plugin";
import { rawTypeOf } from "../schema/schema";
import {
	joinedPresentedKeys,
	type PresentedKey,
	type PresentedKeys,
} from "./check";

type TypeFacts = {
	readonly name?: string;
	readonly sensitive?: boolean;
	readonly schema: unknown;
};

const typeOf = (Property: unknown): TypeFacts =>
	(Property as { readonly type: TypeFacts }).type;

type Schema = {
	readonly type?: unknown;
	readonly enum?: readonly unknown[];
	readonly const?: unknown;
	readonly anyOf?: readonly Schema[];
};

/** The values a schema allows, when it lists them. */
function valuesOf(schema: Schema): readonly string[] | undefined {
	if (schema.type === "boolean") return ["true", "false"];
	if (schema.enum !== undefined) return schema.enum.map(String);
	if (schema.anyOf?.every((item) => item.const !== undefined)) {
		return schema.anyOf.map((item) => String(item.const));
	}
	return undefined;
}

function propertyKey(Property: unknown): PresentedKey {
	const type = typeOf(Property);
	const sensitive = type.sensitive === true;
	// The kind is that of the property the chain of `with` starts from.
	let root = Property;
	let factory: string | undefined;
	for (;;) {
		const lineage = propertyLineageOf(root);
		if (lineage?.kind === "refined" || lineage?.kind === "optional") {
			root = lineage.base;
			continue;
		}
		if (lineage?.kind === "factory") factory = lineage.factory;
		break;
	}
	const schema = rawTypeOf(type.schema as never) as Schema;
	const name = typeOf(root).name;
	const values = valuesOf(schema);
	const shape =
		schema.type === "array"
			? "list"
			: factory === "moneyOf" ||
					values !== undefined ||
					(factory !== "fileOf" &&
						name !== "json" &&
						name !== "file" &&
						["string", "number", "integer"].includes(schema.type as string))
				? "one"
				: "other";
	return {
		sensitive,
		shape,
		...(values === undefined ? {} : { values }),
		...(values === undefined && schema.type === "string" ? { text: true } : {}),
	};
}

/** What a presentation sees of one field of a blueprint. */
function presentedKey(field: unknown): PresentedKey {
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) return presentedKey(cleared);
	if (isProperty(field)) return propertyKey(fieldOf(field));
	if (isBlueprintList(field)) {
		return { ...presentedKey(field.item), shape: "list" };
	}
	if (isBlueprint(field)) {
		return {
			sensitive: false,
			shape: "other",
			keys: () => presentedBlueprintKeys(field),
		};
	}
	if (isBlueprintVariant(field)) {
		return {
			sensitive: false,
			shape: "other",
			keys: () =>
				variantKeys(
					field.key,
					field.variants as Readonly<Record<string, unknown>>,
				),
		};
	}
	const record = recordFieldOf(field);
	if (record === undefined) return { sensitive: false, shape: "other" };
	const identified = IdentifiedRecord in record.record;
	return {
		sensitive: false,
		// An entity is stored by its id, and reads as one reference.
		shape: identified ? "one" : "other",
		keys: () => presentedRecordKeys(record.record),
	};
}

/** The keys of the variants of a variant, those of one name sensitive when one is. */
function variantKeys(
	tag: string,
	variants: Readonly<Record<string, unknown>>,
): PresentedKeys {
	let found: PresentedKeys = {
		[tag]: { sensitive: false, shape: "one", values: Object.keys(variants) },
	};
	for (const variant of Object.values(variants)) {
		const record = recordFieldOf(variant);
		found = joinedPresentedKeys(
			found,
			record
				? presentedRecordKeys(record.record)
				: presentedBlueprintKeys(variant as AnyBlueprint),
		);
	}
	return found;
}

/** The keys of a blueprint, with what the records of it mask. */
export function presentedBlueprintKeys(blueprint: AnyBlueprint): PresentedKeys {
	return presentedKeysOf(
		blueprint.properties as IBlueprintCollection,
		sensitiveKeysOf(blueprint),
	);
}

/** The keys of `properties`; those of `sensitive` are masked whatever their property says. */
export function presentedKeysOf(
	properties: IBlueprintCollection,
	sensitive: readonly string[] = [],
): PresentedKeys {
	return Object.fromEntries(
		Object.entries(properties).map(([key, field]) => {
			const held = presentedKey(field);
			return [
				key,
				sensitive.includes(key) ? { ...held, sensitive: true } : held,
			];
		}),
	);
}

/** The keys of a record or an entity class, with what its options mask. */
export function presentedRecordKeys(Record: AnyRecordClass): PresentedKeys {
	const { options } = Record as {
		readonly options?: { readonly sensitive?: readonly string[] };
	};
	return presentedKeysOf(
		Record.blueprint.properties as IBlueprintCollection,
		options?.sensitive,
	);
}
