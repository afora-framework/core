import type {
	Static,
	TArray,
	TObject,
	TOptional,
	TReadonly,
	TSchema,
	TUnsafe,
} from "typebox";
import type { ParseResult } from "../../parse/types/parse.interface";
import type { propertyOf } from "../../property/property";
import type { OptionalProperty } from "../../property/types/optional-property.type";
import type { AnyPropertyConstructor } from "../../property/types/property-collection.type";
import type {
	CallableProperty,
	StoredFields,
} from "../../property/types/property-options.interface";
import type { IPropertyType } from "../../property/types/property-type.interface";
import type { ISchema } from "../../schema/types/schema.interface";
import type { StandardSchemaV1 } from "../../standard/standard-schema";
import type { Kind } from "../../symbols/kind";
import type { listOf } from "../list";
import type { optionalOf } from "../optional";
import type { variantOf } from "../variant";
import type {
	IBlueprintFactories,
	IBlueprintPlugin,
} from "./blueprint-plugin.interface";

/** `Value`, or `undefined` too when `Optional` is `true`. */
type OptionalValue<Value, Optional extends boolean> = Optional extends true
	? Value | undefined
	: Value;

/** Any blueprint, whatever its properties, optional or not. */
// biome-ignore lint/suspicious/noExplicitAny: any blueprint, whatever its properties
export type AnyBlueprint = IBlueprint<any, boolean>;

/**
 * Any variant field, whatever its key and its variants, optional or not.
 * Written out, not as `IBlueprintVariant` of anything: every field of every
 * blueprint is compared with it, and this way nothing is worked out for that.
 */
export interface AnyBlueprintVariant {
	readonly [Kind]: "variant";
	readonly key: string;
	// biome-ignore lint/suspicious/noExplicitAny: any variants
	readonly variants: any;
	readonly optional: boolean;
	// biome-ignore lint/suspicious/noExplicitAny: whatever the field takes and gives
	readonly "~standard": StandardSchemaV1.Props<any, any>;
	safeParse(value: unknown): ParseResult<unknown>;
}

/**
 * Anything that parses a value the same two ways: a blueprint, a list, a
 * variant (optional or not), or a record class. `safeParse` and
 * `~standard.validate` give the same result, never throw for an invalid value,
 * and report issue paths from the value itself (a list starts at the index).
 */
export interface AnyParsable {
	readonly "~standard": StandardSchemaV1.Props<unknown, unknown>;
	safeParse(value: unknown): ParseResult<unknown>;
}

/** Any list, whatever its item, optional or not. */
// biome-ignore lint/suspicious/noExplicitAny: any list, whatever its item
export type AnyBlueprintList = IBlueprintList<any, boolean>;

/**
 * Any class made by `recordOf`, or extending one, e.g. `User`: as a field, it
 * holds an instance of the class.
 */
export interface AnyRecordClass {
	readonly [Kind]: "record";
	readonly blueprint: AnyBlueprint;
	// biome-ignore lint/suspicious/noExplicitAny: any record, whatever its value
	new (value: any): object;
	/** An instance of the record for `value`, or every issue that rejects it. */
	safeParse(value: unknown): ParseResult<object>;
	/** The Standard Schema of the record, whose `validate` gives an instance. */
	readonly "~standard": StandardSchemaV1.Props;
}

/** `Record` as a field that accepts `undefined`, made by `optionalOf`. */
export interface OptionalRecord<Record extends AnyRecordClass> {
	readonly [Kind]: "record";
	readonly record: Record;
	readonly optional: true;
	/** The Standard Schema of the record that also accepts `undefined`. */
	readonly "~standard": StandardSchemaV1.Props<
		StandardSchemaV1.InferInput<Record> | undefined,
		InstanceType<Record> | undefined
	>;
}

/** Any record made optional by `optionalOf`. */
export type AnyOptionalRecord = OptionalRecord<AnyRecordClass>;

/** The field a clearable one takes besides `null`. Declared only. */
declare const Cleared: unique symbol;

/** Any field made by `clearableOf`. */
interface AnyClearableField {
	// biome-ignore lint/suspicious/noExplicitAny: whatever the field takes besides null
	readonly [Cleared]: any;
	// biome-ignore lint/suspicious/noExplicitAny: whatever the field takes and gives
	readonly "~standard": StandardSchemaV1.Props<any, any>;
	safeParse?(value: unknown): ParseResult<unknown>;
}

/**
 * `Field` as `clearableOf` makes it: an optional field that takes `null` too.
 *
 * @experimental
 */
export interface ClearableField<Field extends BlueprintField>
	extends AnyClearableField {
	readonly [Cleared]: Field;
	readonly "~standard": StandardSchemaV1.Props<
		FieldValue<Field, "input"> | null | undefined,
		FieldValue<Field, "value"> | null | undefined
	>;
}

/**
 * What a blueprint key holds: a property, a blueprint for a nested object, a
 * record, a list of any of them, or one of several blueprints told apart by a
 * key.
 */
export type BlueprintField =
	| AnyPropertyConstructor
	| AnyBlueprint
	| AnyBlueprintList
	| AnyRecordClass
	| AnyOptionalRecord
	| AnyBlueprintVariant
	| AnyClearableField;

/** Fields by key, e.g. `{ name: Name, address: Address }`. */
export type IBlueprintCollection = Record<string, BlueprintField>;

/** What a blueprint picks its fields from: a plugin, or another blueprint. */
export type BlueprintSource = IBlueprintPlugin | AnyBlueprint;

/**
 * How a record field is described: `"data"` is the object of its blueprint,
 * `"value"` an instance of its class, and `"input"` either of the two, or the
 * plain object of its blueprint's input.
 */
type FieldMode = "data" | "value" | "input";

/**
 * The schema of a single field of a blueprint, its records as `Mode` says. A
 * field of `any` (as `AnyBlueprint`'s) is any schema, or a record would
 * recurse into `AnyBlueprint` endlessly.
 */
type FieldSchema<Field, Mode extends FieldMode> = 0 extends 1 & Field
	? TSchema
	: Field extends {
				// biome-ignore lint/suspicious/noExplicitAny: only the schema is inferred
				readonly type: IPropertyType<infer SchemaType extends TSchema, any>;
			}
		? SchemaType
		: Field extends AnyRecordClass
			? RecordSchema<Field, Mode>
			: Field extends OptionalRecord<infer Record>
				? TOptional<RecordSchema<Record, Mode>>
				: Field extends {
							readonly properties: infer Properties extends
								IBlueprintCollection;
							readonly optional: infer Optional;
						}
					? Optional extends true
						? TOptional<CollectionSchema<Properties, Mode>>
						: CollectionSchema<Properties, Mode>
					: Field extends {
								readonly item: infer Item;
								readonly optional: infer Optional;
							}
						? Optional extends true
							? TOptional<TArray<FieldSchema<Item, Mode>>>
							: TArray<FieldSchema<Item, Mode>>
						: VariantSchema<Field, Mode>;

/**
 * The schema of a variant field: its value as it is, since a union of objects
 * is only read for whether the key is optional. Apart from `FieldSchema`, so
 * that a field that is not a variant costs one comparison there.
 */
type VariantSchema<Field, Mode extends FieldMode> = Field extends {
	readonly key: infer Key extends string;
	readonly variants: infer Variants;
	readonly optional: infer Optional;
}
	? Optional extends true
		? TOptional<TUnsafe<VariantValue<Key, Variants, Mode>>>
		: TUnsafe<VariantValue<Key, Variants, Mode>>
	: Field extends { readonly [Cleared]: infer Inner }
		? TOptional<TUnsafe<FieldValue<Inner, Mode> | null>>
		: never;

/** Declares the records a field of a record class takes besides its own. */
export declare const RecordAccepts: unique symbol;

/** The values besides its instances and plain input that a field of `Record` takes. */
type AcceptedBy<Record> = Record extends {
	readonly [RecordAccepts]?: infer Accepts;
}
	? unknown extends Accepts
		? never
		: NonNullable<Accepts>
	: never;

type RecordSchema<
	Record extends AnyRecordClass,
	Mode extends FieldMode,
> = Mode extends "value"
	? TUnsafe<InstanceType<Record>>
	: Mode extends "input"
		? TUnsafe<InstanceType<Record> | RecordInput<Record> | AcceptedBy<Record>>
		: Record["blueprint"] extends IBlueprint<infer Properties, boolean>
			? BlueprintSchema<Properties>
			: never;

/**
 * The plain value the constructor of `Record` takes: the input of its
 * blueprint, or, for an entity, that input with its identity optional. Any
 * object for a record of any blueprint.
 */
type RecordInput<Record extends AnyRecordClass> =
	ConstructorParameters<Record>[0] extends infer Input
		? 0 extends 1 & Input
			? object
			: Input
		: never;

type CollectionSchema<
	Properties extends IBlueprintCollection,
	Mode extends FieldMode,
> = TObject<{
	[Key in keyof Properties]: FieldSchema<Properties[Key], Mode>;
}>;

/**
 * The schema of a single field of a blueprint; a record is its blueprint's object.
 * @internal
 */
export type BlueprintPropertySchema<Field> = FieldSchema<Field, "data">;

/** The object schema described by a collection, one key per field. */
export type BlueprintSchema<Properties extends IBlueprintCollection> =
	CollectionSchema<Properties, "data">;

/**
 * The value of a single field of a blueprint, its records as `Mode` says:
 * `Static` of its `FieldSchema`, read from the fields themselves. A property
 * gives the value its type carries, so `Static` is never measured on a
 * generic schema, which costs TypeScript about a second on every check.
 */
type FieldValue<Field, Mode extends FieldMode> = 0 extends 1 & Field
	? Static<TSchema>
	: Field extends {
				readonly type: IPropertyType<infer SchemaType, infer Value>;
			}
		? 0 extends 1 & SchemaType
			? Static<TSchema>
			: Value
		: Field extends AnyRecordClass
			? RecordValueOf<Field, Mode>
			: Field extends OptionalRecord<infer Record>
				? RecordValueOf<Record, Mode>
				: Field extends {
							readonly properties: infer Properties extends
								IBlueprintCollection;
						}
					? CollectionValue<Properties, Mode>
					: Field extends { readonly item: infer Item }
						? FieldValue<Item, Mode>[]
						: Field extends {
									readonly key: infer Key extends string;
									readonly variants: infer Variants;
								}
							? VariantValue<Key, Variants, Mode>
							: Field extends { readonly [Cleared]: infer Inner }
								? FieldValue<Inner, Mode> | null
								: never;

/**
 * The value of a variant field: for each variant, its own value with `Key`
 * set to its name, so that `value[Key]` tells which one it is. Anything for a
 * field of any variants (as `AnyBlueprintVariant`'s).
 */
type VariantValue<
	Key extends string,
	Variants,
	Mode extends FieldMode,
> = 0 extends 1 & Variants
	? // biome-ignore lint/suspicious/noExplicitAny: the value of any variant field
		any
	: {
			[Tag in keyof Variants & string]: VariantMember<
				Key,
				Tag,
				Variants[Tag],
				Mode
			>;
		}[keyof Variants & string];

/**
 * The value of one variant named `Tag`. A blueprint gives its value with the
 * key. A record class gives an instance, which has no key and is told apart
 * by its class; what it takes is an instance or its plain input with the key,
 * and its plain data has the key.
 */
type VariantMember<
	Key extends string,
	Tag,
	Variant,
	Mode extends FieldMode,
> = Variant extends AnyRecordClass
	? Mode extends "value"
		? InstanceType<Variant>
		: Mode extends "input"
			?
					| InstanceType<Variant>
					| Evaluate<{ readonly [Name in Key]: Tag } & RecordInput<Variant>>
			: Evaluate<
					{ readonly [Name in Key]: Tag } & RecordValueOf<Variant, "data">
				>
	: Evaluate<{ readonly [Name in Key]: Tag } & FieldValue<Variant, Mode>>;

/** The value of a record field, as `RecordSchema` describes it. */
type RecordValueOf<
	Record extends AnyRecordClass,
	Mode extends FieldMode,
> = Mode extends "value"
	? InstanceType<Record>
	: Mode extends "input"
		? InstanceType<Record> | RecordInput<Record> | AcceptedBy<Record>
		: Record["blueprint"] extends IBlueprint<infer Properties, boolean>
			? CollectionValue<Properties, "data">
			: never;

/*
 * The keys of an object schema by their modifiers, as TypeBox sorts them to
 * build its value. They only read the marks of the schemas, never `Static`.
 * The first test of each key is against the bare mark: against
 * `TReadonly<TSchema>` or `TOptional<TSchema>`, which add nothing to it, it
 * cost about 8% of every edit.
 */
type ReadonlyMark = { readonly "~readonly": true };
type OptionalMark = { readonly "~optional": true };
type ReadonlyOptionalKeys<Schemas> = {
	[Key in keyof Schemas]: Schemas[Key] extends ReadonlyMark
		? Schemas[Key] extends TOptional<Schemas[Key]>
			? Key
			: never
		: never;
}[keyof Schemas];
type ReadonlyKeys<Schemas> = {
	[Key in keyof Schemas]: Schemas[Key] extends ReadonlyMark
		? Schemas[Key] extends TOptional<Schemas[Key]>
			? never
			: Key
		: never;
}[keyof Schemas];
type OptionalKeys<Schemas> = {
	[Key in keyof Schemas]: Schemas[Key] extends OptionalMark
		? Schemas[Key] extends TReadonly<Schemas[Key]>
			? never
			: Key
		: never;
}[keyof Schemas];
type RequiredKeys<Schemas> = keyof Omit<
	Schemas,
	ReadonlyOptionalKeys<Schemas> | ReadonlyKeys<Schemas> | OptionalKeys<Schemas>
>;

/**
 * `Static` of `CollectionSchema`, built as TypeBox builds the value of an
 * object (the same keys and modifiers, in the same order, so it displays the
 * same), but from the value of each field. `Result` is a parameter so that no
 * alias names the object.
 */
export type CollectionValue<
	Properties extends IBlueprintCollection,
	Mode extends FieldMode,
	Schemas = { [Key in keyof Properties]: FieldSchema<Properties[Key], Mode> },
	Values extends Record<PropertyKey, unknown> = {
		[Key in keyof Properties]: FieldValue<Properties[Key], Mode>;
	},
	WithModifiers extends Record<PropertyKey, unknown> = Evaluate<
		Readonly<Partial<Pick<Values, ReadonlyOptionalKeys<Schemas>>>> &
			Readonly<Pick<Values, ReadonlyKeys<Schemas>>> &
			Partial<Pick<Values, OptionalKeys<Schemas>>> &
			Required<Pick<Values, RequiredKeys<Schemas>>>
	>,
	Result = keyof Properties extends never
		? object
		: { [Key in keyof WithModifiers]: WithModifiers[Key] },
> = Result;

type Evaluate<Type> = { [Key in keyof Type]: Type[Key] } & {};

/**
 * The value accepted by a collection; optional fields become optional keys,
 * and a record field takes an instance of its class, e.g. `{ author: User }`.
 */
export type BlueprintValue<Properties extends IBlueprintCollection> =
	CollectionValue<Properties, "value">;

/**
 * What a blueprint accepts to build its value: as `BlueprintValue`, but a
 * record field also takes the plain input of its blueprint, which becomes an
 * instance of the record, e.g. `{ author: { name: "Jane" } }`.
 */
export type BlueprintInput<Properties extends IBlueprintCollection> =
	CollectionValue<Properties, "input">;

/**
 * The plain value of a collection, as its schema describes it: a record
 * field is the object of the record's blueprint, as its `toJSON` gives.
 */
export type BlueprintData<Properties extends IBlueprintCollection> =
	CollectionValue<Properties, "data">;

type Override<Base, Overrides> = {
	[Key in keyof Base | keyof Overrides]: Key extends keyof Overrides
		? Overrides[Key]
		: Key extends keyof Base
			? Base[Key]
			: never;
};

/**
 * The fields of every source, in order, handed to a blueprint to pick from;
 * a later source replaces a key of an earlier one with the same name.
 */
export type BlueprintPluginContext<
	Sources extends readonly { readonly properties: IBlueprintCollection }[],
> = Sources extends readonly [
	infer Head extends { readonly properties: IBlueprintCollection },
	...infer Tail extends readonly {
		readonly properties: IBlueprintCollection;
	}[],
]
	? Override<Head["properties"], BlueprintPluginContext<Tail>>
	: Record<never, never>;

/**
 * The field factories of every plugin source, in order; a later source
 * replaces a factory of an earlier one with the same name.
 * @internal
 */
export type BlueprintFactoryContext<
	Sources extends readonly BlueprintSource[],
> = Sources extends readonly [
	infer Head,
	...infer Tail extends readonly BlueprintSource[],
]
	? Override<
			Head extends { readonly factories?: infer Factories }
				? NonNullable<Factories> extends infer Defined extends
						IBlueprintFactories
					? string extends keyof Defined
						? Record<never, never>
						: Defined
					: Record<never, never>
				: Record<never, never>,
			BlueprintFactoryContext<Tail>
		>
	: Record<never, never>;

/**
 * The fields of the joined blueprints; a later one replaces a key of an earlier one.
 * @internal
 */
export type JoinedProperties<
	Blueprints extends readonly { readonly properties: IBlueprintCollection }[],
> =
	BlueprintPluginContext<Blueprints> extends infer Properties extends
		IBlueprintCollection
		? Properties
		: never;

/**
 * A list of every field of a collection, e.g. `{ tags: IBlueprintList<Tag> }`.
 * @internal
 */
export type ListProperties<Properties> = {
	readonly [Key in keyof Properties]: Properties[Key] extends BlueprintField
		? IBlueprintList<Properties[Key]>
		: never;
};

/** The source fields of a context, less those a factory replaces. */
type ContextFields<Sources extends readonly BlueprintSource[]> = Omit<
	BlueprintPluginContext<Sources>,
	keyof BlueprintFactoryContext<Sources>
>;

/** The functions every context has, to make fields inline, as `ctx.listOf(ctx.id)`. */
export interface BlueprintHelpers {
	readonly listOf: typeof listOf;
	readonly optionalOf: typeof optionalOf;
	readonly propertyOf: typeof propertyOf;
	readonly variantOf: typeof variantOf;
}

/**
 * What a blueprint's definition picks from: every source field, the field
 * factories of its plugins (which replace a field with the same name), the
 * `BlueprintHelpers`, plus
 * `optional`, the same fields accepting `undefined`, and `list`, a list of
 * each field, with `list.optional` for the lists accepting `undefined`.
 */
export type BlueprintContext<Sources extends readonly BlueprintSource[]> =
	CallableProperties<ContextFields<Sources>> &
		BlueprintFactoryContext<Sources> &
		BlueprintHelpers & {
			readonly optional: CallableProperties<
				OptionalProperties<ContextFields<Sources>>
			>;
			readonly list: ListProperties<ContextFields<Sources>> & {
				readonly optional: OptionalProperties<
					ListProperties<ContextFields<Sources>>
				>;
			};
		};

/**
 * Every field of a collection, its properties callable with options, as
 * `ctx.number({ min: 1 })`.
 * @internal
 */
export type CallableProperties<Fields> = {
	readonly [Key in keyof Fields]: Fields[Key] extends AnyPropertyConstructor
		? CallableProperty<Fields[Key]>
		: Fields[Key];
};

/**
 * The optional version of every field of a collection, blueprints and records included.
 * @internal
 */
export type OptionalProperties<Properties> = {
	readonly [Key in keyof Properties]: Properties[Key] extends AnyPropertyConstructor
		? OptionalProperty<Properties[Key]>
		: Properties[Key] extends AnyBlueprint
			? OptionalBlueprint<Properties[Key]>
			: Properties[Key] extends AnyBlueprintList
				? OptionalBlueprintList<Properties[Key]>
				: Properties[Key] extends AnyRecordClass
					? OptionalRecord<Properties[Key]>
					: Properties[Key] extends AnyOptionalRecord
						? Properties[Key]
						: Properties[Key] extends {
									readonly key: infer Name extends string;
									readonly variants: infer Variants extends BlueprintVariants;
								}
							? IBlueprintVariant<Name, Variants, true>
							: never;
};

/**
 * The function {@link blueprintOf} takes: it gets the context `ctx` of the
 * sources (the factories of their plugins, `listOf`, `optionalOf`, `propertyOf`
 * and `variantOf`) and gives the fields of the blueprint.
 */
export type BlueprintDefinition<
	Sources extends readonly BlueprintSource[],
	Properties extends IBlueprintCollection,
> = (ctx: BlueprintContext<Sources>) => Properties;

/**
 * A blueprint: an object shape of named fields, made by {@link blueprintOf}. It
 * parses a value with `safeParse` or its Standard Schema (`~standard`), joins
 * others with `join`, and is a field of another blueprint or the base of a
 * record (see {@link recordOf}). `Optional` is `true` for one that, as a field,
 * accepts `undefined`.
 */
export interface IBlueprint<
	Properties extends IBlueprintCollection,
	Optional extends boolean = false,
> {
	readonly [Kind]: "blueprint";
	/** The plugins it was built from, its joined blueprints' included. */
	readonly plugins: readonly IBlueprintPlugin[];
	/** The fields picked by the blueprint's definition. */
	readonly properties: Properties;
	/** The general schema of every field of the blueprint. */
	readonly schema: ISchema<
		BlueprintSchema<Properties>,
		BlueprintData<Properties>
	>;
	/** Whether, as a field of another blueprint, it accepts `undefined`. */
	readonly optional: Optional;
	/**
	 * The value of the blueprint for `value`, each field handled, or every
	 * issue that rejects it; never throws. An optional blueprint accepts
	 * `undefined`.
	 */
	safeParse(
		value: unknown,
	): ParseResult<OptionalValue<BlueprintValue<Properties>, Optional>>;
	/**
	 * The value `safeParse` gives for `value`, or throws `InvalidBlueprintValue`
	 * with its issues in `details.issues`.
	 */
	parse(value: unknown): OptionalValue<BlueprintValue<Properties>, Optional>;
	/**
	 * The Standard Schema of the blueprint: `validate` gives the handled object,
	 * its records as instances, or the issues that reject the value; an optional
	 * blueprint accepts `undefined`.
	 */
	readonly "~standard": StandardSchemaV1.Props<
		Optional extends true
			? BlueprintInput<Properties> | undefined
			: BlueprintInput<Properties>,
		OptionalValue<BlueprintValue<Properties>, Optional>
	>;
	/**
	 * A new blueprint with the fields of this one and of `blueprints`; a later
	 * one replaces a key of an earlier one.
	 */
	join<const Blueprints extends readonly AnyBlueprint[]>(
		...blueprints: Blueprints
	): IBlueprint<
		JoinedProperties<
			readonly [{ readonly properties: Properties }, ...Blueprints]
		>
	>;
}

/**
 * What `blueprintBuilderOf` returns: `blueprintOf`, building blueprints from
 * the `Base` sources, and from more sources given before the definition.
 */
export interface BlueprintBuilder<Base extends readonly BlueprintSource[]> {
	/** Builds a blueprint from the base sources. */
	<Properties extends IBlueprintCollection>(
		define: BlueprintDefinition<Base, Properties>,
	): IBlueprint<StoredFields<Properties>>;
	/**
	 * Builds a blueprint from the base sources and `sources`, plugins or
	 * blueprints, which come after them and so can replace any of their keys.
	 */
	<
		const Sources extends readonly BlueprintSource[],
		Properties extends IBlueprintCollection,
	>(
		sources: Sources,
		define: BlueprintDefinition<readonly [...Base, ...Sources], Properties>,
	): IBlueprint<StoredFields<Properties>>;
}

/** `Blueprint` as a field that accepts `undefined`. */
export type OptionalBlueprint<Blueprint extends AnyBlueprint> =
	Blueprint extends IBlueprint<infer Properties, boolean>
		? IBlueprint<Properties, true>
		: never;

/**
 * The bounds of a list field, as `ctx.listOf(item, { minItems, maxItems })`
 * takes them: the fewest and the most items it accepts.
 */
export interface BlueprintListOptions {
	readonly minItems?: number;
	readonly maxItems?: number;
}

/** A field holding an array of `Item`, a property, a blueprint or a list. */
export interface IBlueprintList<
	Item extends BlueprintField,
	Optional extends boolean = false,
> extends BlueprintListOptions {
	readonly [Kind]: "list";
	readonly item: Item;
	/** Whether, as a field of a blueprint, it accepts `undefined`. */
	readonly optional: Optional;
	/**
	 * The Standard Schema of the list: `validate` gives a frozen array of the
	 * handled items, or the issues that reject the value.
	 */
	readonly "~standard": StandardSchemaV1.Props<
		ListShape<Item, "input", Optional>,
		ListShape<Item, "value", Optional>
	>;
	/** Same result as `~standard.validate`: `{ value }` or `{ issues }`, paths from the index. */
	safeParse(value: unknown): ParseResult<ListShape<Item, "value", Optional>>;
	/** The value `safeParse` gives, or throws `InvalidBlueprintValue` with its issues in `details.issues`. */
	parse(value: unknown): ListShape<Item, "value", Optional>;
}

/** The value of a list, e.g. `Article[]` for `listOf(Article)`. */
export type BlueprintListValue<List extends AnyBlueprintList> =
	List extends IBlueprintList<infer Item, boolean>
		? FieldValue<Item, "value">[]
		: never;

type ListShape<
	Item,
	Mode extends FieldMode,
	Optional extends boolean,
> = Optional extends true
	? FieldValue<Item, Mode>[] | undefined
	: FieldValue<Item, Mode>[];

/** The variants of a variant field, by the value its key has for each: blueprints, or record classes. */
export type BlueprintVariants = Readonly<
	Record<string, AnyBlueprint | AnyRecordClass>
>;

/**
 * A field holding one of the objects of `Variants`, told apart by the value
 * of `Key`, which is the name of the variant.
 */
export interface IBlueprintVariant<
	Key extends string,
	Variants extends BlueprintVariants,
	Optional extends boolean = false,
> {
	readonly [Kind]: "variant";
	/** The key that tells the variants apart; no variant declares it. */
	readonly key: Key;
	readonly variants: Variants;
	/** Whether, as a field of a blueprint, it accepts `undefined`. */
	readonly optional: Optional;
	/**
	 * The Standard Schema of the field: `validate` gives the frozen value of
	 * the variant the key names, or the issues that reject the value.
	 */
	readonly "~standard": StandardSchemaV1.Props<
		VariantShape<Key, Variants, "input", Optional>,
		VariantShape<Key, Variants, "value", Optional>
	>;
	/** Same result as `~standard.validate`: `{ value }` or `{ issues }`. */
	safeParse(
		value: unknown,
	): ParseResult<VariantShape<Key, Variants, "value", Optional>>;
	/** The value `safeParse` gives, or throws `InvalidBlueprintValue` with its issues in `details.issues`. */
	parse(value: unknown): VariantShape<Key, Variants, "value", Optional>;
}

type VariantShape<
	Key extends string,
	Variants,
	Mode extends FieldMode,
	Optional extends boolean,
> = Optional extends true
	? VariantValue<Key, Variants, Mode> | undefined
	: VariantValue<Key, Variants, Mode>;

/** `Variant` as a field that accepts `undefined`. */
export type OptionalBlueprintVariant<Variant extends AnyBlueprintVariant> =
	Variant extends IBlueprintVariant<infer Key, infer Variants, boolean>
		? IBlueprintVariant<Key, Variants, true>
		: never;

/** `List` as a field that accepts `undefined`. */
export type OptionalBlueprintList<List extends AnyBlueprintList> =
	List extends IBlueprintList<infer Item, boolean>
		? IBlueprintList<Item, true>
		: never;
