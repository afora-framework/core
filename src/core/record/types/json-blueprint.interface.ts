import type { TOptional, TSchema, TString, TUnknown } from "typebox";
import type {
	AnyRecordClass,
	BlueprintData,
	BlueprintField,
	IBlueprint,
	IBlueprintList,
	IBlueprintVariant,
	OptionalRecord,
} from "../../blueprint/types/blueprint.interface";
import type { PropertyClass } from "../../property/property";
import type { IPropertyType } from "../../property/types/property-type.interface";
import type { RecordSensitiveKeys } from "./plugin.interface";
import type { Masked } from "./record.interface";

/** The plain value of `Field`, as its schema describes it. */
type DataOf<Field> = Field extends BlueprintField
	? BlueprintData<{ readonly field: Field }> extends {
			readonly field?: infer Data;
		}
		? NonNullable<Data>
		: unknown
	: unknown;

/** Whether `Field`, as a key of a blueprint, accepts `undefined`. */
type IsOptional<Field> = Field extends {
	// biome-ignore lint/suspicious/noExplicitAny: only the schema is read
	readonly type: IPropertyType<infer SchemaType, any>;
}
	? SchemaType extends TOptional<TSchema>
		? true
		: false
	: Field extends { readonly optional: true }
		? true
		: false;

/**
 * The field of a masked value of `Field`: text for a property that holds one
 * scalar, any value for the rest, whose every leaf is masked.
 */
type MaskedField<Field> = PropertyClass<
	IsOptional<Field> extends true
		? TOptional<MaskedSchema<Field>>
		: MaskedSchema<Field>,
	Masked<DataOf<Field>>
>;

type MaskedSchema<Field> = Field extends {
	readonly type: IPropertyType<TSchema, infer Value>;
}
	? [Value] extends [string | number | boolean | bigint | undefined]
		? TString
		: TUnknown
	: TUnknown;

/** The keys `Class` declares `sensitive`. */
type SensitiveKeysOf<Class> = Class extends {
	readonly [RecordSensitiveKeys]?: infer Keys;
}
	? unknown extends Keys
		? never
		: Keys
	: never;

/** The field that describes what `toJSON` gives for `Field`. */
export type JsonFieldOf<Field> = Field extends AnyRecordClass
	? RecordJsonBlueprint<Field>
	: Field extends OptionalRecord<infer Record>
		? IBlueprint<RecordJsonProperties<Record>, true>
		: Field extends { readonly type: { readonly sensitive: true } }
			? MaskedField<Field>
			: Field extends { readonly type: unknown }
				? Field
				: Field extends IBlueprint<infer Properties, infer Optional>
					? IBlueprint<
							{ [Key in keyof Properties]: JsonFieldOf<Properties[Key]> },
							Optional
						>
					: Field extends IBlueprintList<infer Item, infer Optional>
						? IBlueprintList<JsonFieldOf<Item>, Optional>
						: Field extends IBlueprintVariant<
									infer Key,
									infer Variants,
									infer Optional
								>
							? IBlueprintVariant<
									Key,
									{
										[Tag in keyof Variants]: Variants[Tag] extends AnyRecordClass
											? RecordJsonBlueprint<Variants[Tag]>
											: JsonFieldOf<Variants[Tag]>;
									},
									Optional
								>
							: Field;

/** The fields of the blueprint of what `toJSON` of a record of `Class` gives. */
type RecordJsonProperties<Class extends AnyRecordClass> =
	Class["blueprint"] extends IBlueprint<infer Properties, boolean>
		? {
				[Key in keyof Properties]: Key extends SensitiveKeysOf<Class>
					? MaskedField<Properties[Key]>
					: JsonFieldOf<Properties[Key]>;
			}
		: never;

/**
 * The blueprint of what `toJSON` of a record (an entity too) of `Class`
 * gives, made by {@link recordJsonOf}.
 */
export type RecordJsonBlueprint<Class extends AnyRecordClass> = IBlueprint<
	RecordJsonProperties<Class>
>;
