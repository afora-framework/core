/**
 * The response of a contract as `?lang=` answers it: each localized field is
 * the value of one language.
 */
import { blueprintFromProperties } from "../blueprint/blueprint";
import { clearableOf } from "../blueprint/clearable";
import { clearedFieldOf } from "../blueprint/cleared";
import { hasLocalized } from "../blueprint/has-localized";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList, listOf } from "../blueprint/list";
import { localizedInfoOf } from "../blueprint/localized-info";
import { optionalOf } from "../blueprint/optional";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	BlueprintVariants,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant, variantOf } from "../blueprint/variant";

const propertiesOf = (properties: object): IBlueprintCollection =>
	Object.fromEntries(
		Object.entries(properties as IBlueprintCollection).map(([key, field]) => [
			key,
			oneLanguageOf(field as BlueprintField),
		]),
	) as IBlueprintCollection;

/**
 * `field` with every localized field, at any depth, as the field of its
 * default language; `field` itself when it holds none. A record that holds one
 * is checked as the object it is sent as.
 */
export function oneLanguageOf(field: BlueprintField): BlueprintField {
	if (!hasLocalized(field)) return field;
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) {
		return clearableOf(oneLanguageOf(cleared)) as BlueprintField;
	}
	if (isBlueprintList(field)) {
		const list = listOf(oneLanguageOf(field.item), field) as BlueprintField;
		return field.optional ? optionalOf(list) : list;
	}
	if (isBlueprintVariant(field)) {
		const variant = variantOf(
			field.key,
			propertiesOf(field.variants) as unknown as BlueprintVariants,
		) as BlueprintField;
		return field.optional ? optionalOf(variant) : variant;
	}
	const record = recordFieldOf(field);
	const blueprint = (record?.record.blueprint ?? field) as AnyBlueprint;
	if (!isBlueprint(blueprint)) return field;
	const optional = record ? record.optional : blueprint.optional;
	const info = localizedInfoOf(blueprint);
	const one = (
		info
			? blueprint.properties[info.default]
			: blueprintFromProperties(
					blueprint.plugins,
					propertiesOf(blueprint.properties),
				)
	) as BlueprintField;
	return optional ? optionalOf(one) : one;
}
