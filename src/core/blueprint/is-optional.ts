import { isProperty } from "../property/is-property";
import { recordFieldOf } from "./record-field";
import type { BlueprintField } from "./types/blueprint.interface";

/** Whether a field accepts `undefined`. @internal */
export function isOptionalField(field: BlueprintField): boolean {
	if (isProperty(field)) return field.type.optional === true;
	const record = recordFieldOf(field);
	if (record) return record.optional;
	return (field as { readonly optional?: boolean }).optional === true;
}
