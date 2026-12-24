import { type TObject, type TSchema, Type } from "typebox";
import { collectionParserOf } from "../parse/parse";
import { isProperty } from "../property/is-property";
import { propertyOf } from "../property/property";
import { rawTypeOf, schemaOf } from "../schema/schema";
import { withStandard } from "../standard/standard";
import { Kind } from "../symbols/kind";
import { callableOf, fieldOf } from "./callable";
import { clearedFieldOf } from "./cleared";
import {
	ReservedBlueprintKey,
	UndeclaredBlueprintProperty,
} from "./exceptions";
import { isBlueprint } from "./is-blueprint";
import { isBlueprintList, listOf } from "./list";
import { optionalOf } from "./optional";
import { withParse } from "./parse";
import { recordFieldOf } from "./record-field";
import { deriveBlueprint } from "./sources";
import type {
	AnyBlueprint,
	BlueprintBuilder,
	BlueprintContext,
	BlueprintDefinition,
	BlueprintField,
	BlueprintSchema,
	BlueprintSource,
	BlueprintVariants,
	IBlueprint,
	IBlueprintCollection,
} from "./types/blueprint.interface";
import type {
	IBlueprintFactories,
	IBlueprintPlugin,
} from "./types/blueprint-plugin.interface";
import { blueprintOfVariant, isBlueprintVariant, variantOf } from "./variant";

/**
 * A `blueprintOf` that builds blueprints from `base`, plugins or blueprints,
 * e.g. `blueprintBuilderOf(Std)`; sources given to it come after `base`.
 */
export function blueprintBuilderOf<
	const Base extends readonly BlueprintSource[],
>(...base: Base): BlueprintBuilder<Base> {
	return ((
		sourcesOrDefine:
			| readonly BlueprintSource[]
			| BlueprintDefinition<readonly BlueprintSource[], IBlueprintCollection>,
		maybeDefine?: BlueprintDefinition<
			readonly BlueprintSource[],
			IBlueprintCollection
		>,
	): IBlueprint<IBlueprintCollection> => {
		const [sources, define] =
			typeof sourcesOrDefine === "function"
				? [[] as readonly BlueprintSource[], sourcesOrDefine]
				: [
						sourcesOrDefine,
						maybeDefine as BlueprintDefinition<
							readonly BlueprintSource[],
							IBlueprintCollection
						>,
					];
		const all: readonly BlueprintSource[] = [...base, ...sources];

		return create(
			all.flatMap((source) =>
				isBlueprint(source) ? source.plugins : [source],
			),
			{ ...define(contextOf(all)) },
		);
	}) as BlueprintBuilder<Base>;
}

/** The blueprint of `properties`, built from `plugins`. */
export function blueprintFromProperties(
	plugins: readonly IBlueprintPlugin[],
	properties: IBlueprintCollection,
): IBlueprint<IBlueprintCollection> {
	return create(plugins, { ...properties });
}

/**
 * Keys no blueprint declares: as keys of a parsed value they would reach its
 * prototype (`value.__proto__ = input`) or look like a class.
 */
const PROTOTYPE_KEYS = ["__proto__", "constructor", "prototype"] as const;

function create(
	plugins: readonly IBlueprintPlugin[],
	properties: IBlueprintCollection,
): IBlueprint<IBlueprintCollection> {
	for (const key of PROTOTYPE_KEYS) {
		if (Object.hasOwn(properties, key)) {
			throw new ReservedBlueprintKey({
				source: "blueprint",
				details: { key },
			});
		}
	}
	const shape: Record<string, TSchema> = {};
	for (const [key, field] of Object.entries(properties)) {
		properties[key] = fieldOf(field);
		shape[key] = schemaOfField(key, properties[key]);
	}

	const SchemaConstructor = schemaOf(
		"blueprint",
		Type.Object(shape) as BlueprintSchema<IBlueprintCollection>,
	);

	const safeParse = collectionParserOf(properties, "blueprint");
	const blueprint = {
		[Kind]: "blueprint" as const,
		plugins: Object.freeze([...new Set(plugins)]),
		properties: Object.freeze(properties),
		schema: new SchemaConstructor(),
		optional: false,
		safeParse,
		join: ((...others: readonly AnyBlueprint[]) => {
			const joined = joinOf([blueprint, ...others]);
			// What the records of each blueprint declare follows the join.
			deriveBlueprint(joined, [blueprint, ...others]);
			return joined;
		}) as IBlueprint<IBlueprintCollection>["join"],
	} as IBlueprint<IBlueprintCollection>;

	return Object.freeze(
		withParse(withStandard(blueprint, safeParse), safeParse, "blueprint"),
	);
}

/**
 * The blueprint of the fields of `blueprints`, a later one replacing a key of
 * an earlier one, with no lineage: the blueprint of a record or entity, which
 * its own options mark, is joined with it (`blueprint.join` keeps the lineage).
 * @internal
 */
export function joinOf(
	blueprints: readonly AnyBlueprint[],
): IBlueprint<IBlueprintCollection> {
	return create(
		blueprints.flatMap((source) => source.plugins),
		// `fromEntries`, not `Object.assign`, so that a `__proto__` key stays a key
		// (and is rejected) instead of setting the prototype.
		Object.fromEntries(
			blueprints.flatMap((source) => Object.entries(source.properties)),
		),
	);
}

/** Functions every context has, to make fields inline, as `ctx.listOf(ctx.id)`. */
const HELPERS = { listOf, optionalOf, propertyOf, variantOf } as const;

/** Keys of the context that are not fields, so no source can declare them. */
const RESERVED_KEYS = ["optional", "list", ...Object.keys(HELPERS)];

/**
 * An object with an enumerable getter for each of `keys`, which makes its
 * value with `make` when it is first read and gives that same value after.
 */
function lazyMirror(
	keys: readonly string[],
	make: (key: string) => BlueprintField,
): IBlueprintCollection {
	const fields: IBlueprintCollection = {};
	for (const key of keys) {
		let field: BlueprintField | undefined;
		Object.defineProperty(fields, key, {
			get: () => {
				field ??= make(key);
				return field;
			},
			enumerable: true,
		});
	}
	return fields;
}

/**
 * The fields of every source, the factories of its plugins (which replace a
 * field with the same name), `listOf`, `optionalOf`, `propertyOf` and
 * `variantOf`, the
 * optional versions of the fields under
 * `optional`, and a list of each under `list`, with `list.optional` for the
 * optional lists.
 */
function contextOf(
	sources: readonly BlueprintSource[],
): BlueprintContext<readonly BlueprintSource[]> {
	for (const key of RESERVED_KEYS) {
		const reserving = sources.find((source) =>
			Object.hasOwn(source.properties, key),
		);
		if (reserving) {
			throw new ReservedBlueprintKey({
				source: isBlueprint(reserving) ? "blueprint" : reserving.name,
				details: { key },
			});
		}
	}

	const factories: IBlueprintFactories = Object.assign(
		{},
		...sources.map((source) =>
			isBlueprint(source) ? {} : (source.factories ?? {}),
		),
	);
	for (const key of RESERVED_KEYS) {
		if (Object.hasOwn(factories, key)) {
			const reserving = sources.find(
				(source) =>
					!isBlueprint(source) && Object.hasOwn(source.factories ?? {}, key),
			) as IBlueprintPlugin;
			throw new ReservedBlueprintKey({
				source: reserving.name,
				details: { key },
			});
		}
	}

	const available: IBlueprintCollection = Object.assign(
		{},
		...sources.map((source) => source.properties),
	);
	for (const key of Object.keys(factories)) delete available[key];
	const mirror = (
		fields: IBlueprintCollection,
		map: (field: BlueprintField) => BlueprintField,
	): IBlueprintCollection =>
		Object.fromEntries(
			Object.entries(fields).map(([key, field]) => [key, map(field)]),
		);
	const callable = (field: BlueprintField): BlueprintField =>
		isProperty(field) ? callableOf(field) : field;

	// `optional`, `list` and `list.optional` hold a field for every key, made
	// when the key is first read: a blueprint reads few of them, and making
	// them all (an optional property, a list, a callable) cost most of the
	// time `blueprintOf` took with Std.
	const keys = Object.keys(available);
	const list = lazyMirror(keys, (key) =>
		listOf(available[key] as BlueprintField),
	);
	const optional = lazyMirror(keys, (key) =>
		callable(optionalOf(available[key] as BlueprintField)),
	);
	const listOptional = Object.freeze(
		lazyMirror(keys, (key) => optionalOf(list[key] as BlueprintField)),
	);
	Object.defineProperty(list, "optional", {
		value: listOptional,
		enumerable: true,
	});

	return Object.freeze({
		...mirror(available, callable),
		...factories,
		...HELPERS,
		optional: Object.freeze(optional),
		list: Object.freeze(
			list as IBlueprintCollection & { readonly optional: typeof listOptional },
		),
	}) as BlueprintContext<readonly BlueprintSource[]>;
}

/**
 * The schema of `field`; a blueprint becomes a nested object, as does a record,
 * by its blueprint, a list an array, and a variant field a union of objects.
 */
function schemaOfField(
	key: string,
	field: BlueprintField | undefined,
): TSchema {
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) {
		return Type.Optional(
			Type.Union([schemaOfField(key, cleared), Type.Null()]),
		);
	}
	if (isBlueprintList(field)) {
		const { item, minItems, maxItems } = field;
		const schema = Type.Array(schemaOfField(key, item), {
			...(minItems === undefined ? {} : { minItems }),
			...(maxItems === undefined ? {} : { maxItems }),
		});
		return field.optional ? Type.Optional(schema) : schema;
	}
	if (isBlueprint(field)) {
		const schema = rawTypeOf(field.schema);
		return field.optional ? Type.Optional(schema) : schema;
	}
	if (isBlueprintVariant(field)) {
		// Each variant is the object of its blueprint with the key first, as a literal.
		const schema = Type.Union(
			Object.entries(field.variants as BlueprintVariants).map(
				([tag, variant]) => {
					const object = rawTypeOf(
						blueprintOfVariant(variant).schema,
					) as TObject;
					return {
						...object,
						properties: {
							[field.key]: Type.Literal(tag),
							...object.properties,
						},
						required: [field.key, ...(object.required ?? [])],
					} as TSchema;
				},
			),
		);
		return field.optional ? Type.Optional(schema) : schema;
	}
	const record = recordFieldOf(field);
	if (record) {
		const schema = rawTypeOf(record.record.blueprint.schema);
		return record.optional ? Type.Optional(schema) : schema;
	}
	if (isProperty(field)) {
		return rawTypeOf(field.type.schema);
	}

	throw new UndeclaredBlueprintProperty({
		source: "blueprint",
		details: { key },
	});
}
