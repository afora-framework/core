/**
 * Whether a schema holds a localized field. Apart from `in-language.ts`, which
 * reads records: the client asks too.
 */
import { clearedFieldOf } from "./cleared";
import { isBlueprint } from "./is-blueprint";
import { isBlueprintList } from "./list";
import { localizedInfoOf } from "./localized-info";
import { recordFieldOf } from "./record-field";
import type { BlueprintField } from "./types/blueprint.interface";
import { isBlueprintVariant } from "./variant";

/** Whether a value of `field` can hold a localized field, at any depth. */
export function hasLocalized(
	field: BlueprintField,
	seen: Set<unknown> = new Set(),
): boolean {
	if (seen.has(field)) return false;
	seen.add(field);
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) return hasLocalized(cleared, seen);
	if (isBlueprintList(field)) return hasLocalized(field.item, seen);
	if (isBlueprintVariant(field)) {
		return Object.values(field.variants as Record<string, BlueprintField>).some(
			(one) => hasLocalized(one, seen),
		);
	}
	const blueprint = recordFieldOf(field)?.record.blueprint ?? field;
	return (
		isBlueprint(blueprint) &&
		(localizedInfoOf(blueprint) !== undefined ||
			Object.values(
				blueprint.properties as Record<string, BlueprintField>,
			).some((one) => hasLocalized(one, seen)))
	);
}
