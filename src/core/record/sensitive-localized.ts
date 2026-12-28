import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { localizedInfoOf } from "../blueprint/localized-info";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isMarked } from "./marks";

/**
 * Whether `field` is a localized field of a property declared `sensitive`, or
 * a list of them: what a record lists in `options.sensitive`, as it does for
 * the property alone.
 */
export function isSensitiveLocalized(
	field: BlueprintField | undefined,
): boolean {
	if (isBlueprintList(field)) return isSensitiveLocalized(field.item);
	if (!isBlueprint(field)) return false;
	const info = localizedInfoOf(field);
	return (
		info !== undefined && isMarked(field.properties[info.default], "sensitive")
	);
}
