import { clearedFieldOf } from "./cleared";
import { isBlueprint } from "./is-blueprint";
import { isBlueprintList } from "./list";
import type { IBlueprintCollection } from "./types/blueprint.interface";
import { isBlueprintVariant } from "./variant";

/**
 * The path of the first key of `properties` that `clearableOf` made, at any
 * depth of blueprints, lists and variants; `undefined` when there is none. A
 * record is left out, as it was checked when it was declared.
 * @internal
 */
export function clearablePathOf(
	properties: IBlueprintCollection,
	seen: Set<object> = new Set(),
): readonly string[] | undefined {
	const visit = (field: unknown): readonly string[] | undefined => {
		if (isBlueprintList(field)) return visit(field.item);
		if (isBlueprintVariant(field)) {
			for (const variant of Object.values(field.variants as object)) {
				const found = visit(variant);
				if (found) return found;
			}
			return undefined;
		}
		if (!isBlueprint(field) || seen.has(field)) return undefined;
		seen.add(field);
		return clearablePathOf(field.properties, seen);
	};
	for (const [key, field] of Object.entries(properties)) {
		const found = clearedFieldOf(field) === undefined ? visit(field) : [];
		if (found) return [key, ...found];
	}
	return undefined;
}
