import { isRecordClass, recordFieldOf } from "../blueprint/record-field";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant, variantNameOf } from "../blueprint/variant";
import { isPlain } from "../use-case/steps/references";

/**
 * `value` of `field` as a hook of a formula is given it: a deep copy, frozen,
 * with a record as plain data, its values in clear, so that nothing the hook
 * does to it reaches the use case. A value of any other class, as a file, is
 * given as it is. @internal
 */
export function hookCopyOf(value: unknown, field?: BlueprintField): unknown {
	if (typeof value !== "object" || value === null) return value;
	if (Array.isArray(value)) {
		const item = (field as { readonly item?: BlueprintField } | undefined)
			?.item;
		return Object.freeze(value.map((each) => hookCopyOf(each, item)));
	}
	if (value instanceof Date) return new Date(value);
	if (value instanceof Uint8Array) return new Uint8Array(value);
	if (isRecordClass(value.constructor)) {
		const tag =
			isBlueprintVariant(field) && variantNameOf(field, value) !== undefined
				? { [field.key]: variantNameOf(field, value) }
				: {};
		const fields = value.constructor.blueprint.properties as Readonly<
			Record<string, BlueprintField>
		>;
		// The keys are getters of the prototype, which `toJSON` masks.
		const keys = Object.keys((value as { toJSON(): object }).toJSON());
		return Object.freeze({
			...tag,
			...Object.fromEntries(
				keys.map((key) => [
					key,
					hookCopyOf((value as Record<string, unknown>)[key], fields[key]),
				]),
			),
		});
	}
	if (!isPlain(value)) return value;
	const fields = (recordFieldOf(field)?.record.blueprint ?? field) as
		| { readonly properties?: Readonly<Record<string, BlueprintField>> }
		| undefined;
	return Object.freeze(
		Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				key,
				hookCopyOf(item, fields?.properties?.[key]),
			]),
		),
	);
}
