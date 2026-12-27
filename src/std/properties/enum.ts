import { type TEnum, type TEnumValue, type TOptional, Type } from "typebox";
import { recordPropertyLineage } from "../../core/property/lineage";
import { type PropertyClass, propertyOf } from "../../core/property/property";
import type { InputDefaultMark } from "../../core/property/types/property-type.interface";

/** A class declared with `enumOf`. */
export type EnumClass<
	Values extends TEnumValue[],
	Optional extends boolean = false,
> = PropertyClass<
	Optional extends true ? TOptional<TEnum<Values>> : TEnum<Values>,
	Values[number]
>;

/**
 * A property holding one of `values`, e.g.
 * `enumOf(["draft", "published"])`. Its demo value is the first one unless
 * `default` says otherwise. The standard `create` and `register` take a key
 * with a `default` as optional and give the entity the default when the input
 * leaves it out; the constructor of the entity and `update` do not use it.
 */
export function enumOf<
	const Values extends TEnumValue[],
	Optional extends boolean = false,
	// Holds `undefined` unless a `default` is given, also with written type arguments.
	const Default extends Values[number] | undefined = Values[number] | undefined,
>(
	values: readonly [...Values],
	{
		name = "enum",
		optional,
		default: given,
	}: {
		name?: string;
		optional?: Optional;
		default?: Default;
	} = {},
): EnumClass<Values, Optional> & InputDefaultMark<Default> {
	const _default = given ?? values[0];
	const Enum = propertyOf({
		name,
		schema: Type.Enum(values),
		optional,
		default: _default,
	});
	if (given !== undefined) Object.assign(Enum.type, { inputDefault: given });
	recordPropertyLineage(Enum, {
		kind: "factory",
		factory: "enumOf",
		args: Object.freeze({
			values: Object.freeze([...values]),
			...(name === "enum" ? {} : { name }),
			...(optional ? { optional: true } : {}),
			...(given === undefined ? {} : { default: given }),
		}),
	});
	return Enum as typeof Enum & InputDefaultMark<Default>;
}
