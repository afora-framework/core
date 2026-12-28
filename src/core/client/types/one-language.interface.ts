/**
 * The type of a response as `?lang=` answers it: each localized field is the
 * value of one language, as `oneLanguageOf` checks it.
 */
import type {
	AnyRecordClass,
	OptionalRecord,
} from "../../blueprint/types/blueprint.interface";
import type { LocalizedDefault } from "../../blueprint/types/localized.interface";
import type { AnyContract } from "../../contract/types/contract.interface";
import type { ResponseOf } from "../../use-case/response";

/** Whether a value of `Field` can hold a localized field, at any depth. */
type HasLocalized<Field> = 0 extends 1 & Field
	? false
	: Field extends { readonly type: object }
		? false
		: Field extends AnyRecordClass
			? HasLocalizedIn<Field["blueprint"]["properties"]>
			: Field extends OptionalRecord<infer Record>
				? HasLocalizedIn<Record["blueprint"]["properties"]>
				: Field extends { readonly properties: infer Properties }
					? [DefaultKeyOf<Properties>] extends [never]
						? HasLocalizedIn<Properties>
						: true
					: Field extends { readonly item: infer Item }
						? HasLocalized<Item>
						: Field extends { readonly variants: infer Variants }
							? HasLocalizedIn<Variants>
							: false;

type HasLocalizedIn<Fields> = true extends {
	[Key in keyof Fields]: HasLocalized<Fields[Key]>;
}[keyof Fields]
	? true
	: false;

/** The keys of `Properties` that hold the default language of a localized field. */
type DefaultKeyOf<Properties> = {
	[Key in keyof Properties]: Properties[Key] extends LocalizedDefault
		? Key
		: never;
}[keyof Properties];

/** The properties of an object field, a record or a blueprint. */
type PropertiesOf<Field> = Field extends AnyRecordClass
	? Field["blueprint"]["properties"]
	: Field extends OptionalRecord<infer Record>
		? Record["blueprint"]["properties"]
		: Field extends { readonly properties: infer Properties }
			? Properties
			: never;

/** `Value`, an object of `Properties`, in one language: only the keys they declare. */
type OneLanguageObject<Properties, Value> = Value extends object
	? [DefaultKeyOf<Properties>] extends [never]
		? {
				[Key in keyof Value as Key extends keyof Properties
					? Key
					: never]: OneLanguageValue<
					Properties[Key & keyof Properties],
					Value[Key]
				>;
			}
		: Value[DefaultKeyOf<Properties> & keyof Value]
	: Value;

/** The value of the variant of `Variants` that `Value` names by `Tag`. */
type OneLanguageVariant<
	Tag extends PropertyKey,
	Variants,
	Value,
> = Value extends { readonly [Key in Tag]: infer Name extends keyof Variants }
	? { readonly [Key in Tag]: Name } & OneLanguageObject<
			PropertiesOf<Variants[Name]>,
			Value
		>
	: Value;

/** `Value`, of `Field`, with every localized field as the value of one language. */
type OneLanguageValue<Field, Value> =
	HasLocalized<Field> extends false
		? Value
		: Field extends { readonly item: infer Item }
			? Value extends readonly (infer Each)[]
				? readonly OneLanguageValue<Item, Each>[]
				: Value
			: Field extends {
						readonly key: infer Tag extends string;
						readonly variants: infer Variants;
					}
				? OneLanguageVariant<Tag, Variants, Value>
				: OneLanguageObject<PropertiesOf<Field>, Value>;

/** Whether a call of `Contract` may ask for one language. */
export type TakesLang<Contract extends AnyContract> =
	"lang" extends keyof Contract["blueprint"]["properties"]
		? false
		: HasLocalized<Contract["response"]>;

/**
 * What a call of `Contract` with `lang` resolves with.
 * @internal
 */
export type OneLanguageResult<Contract extends AnyContract> = OneLanguageValue<
	Contract["response"],
	ResponseOf<Contract["response"]>
>;
