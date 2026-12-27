import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	BlueprintVariants,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import type { Issue } from "../parse/types/parse.interface";

/** How many issues are told. */
const TOLD = 5;

/** The fields `key` names in `fields`, which are what one place may hold. */
function below(
	fields: readonly BlueprintField[],
	key: string | number,
): BlueprintField[] {
	return fields.flatMap((given): BlueprintField[] => {
		const field = fieldOf(given) as BlueprintField;
		if (isBlueprintList(field)) {
			return typeof key === "number" ? [field.item] : [];
		}
		if (isBlueprintVariant(field)) {
			return below(
				Object.values(field.variants as BlueprintVariants) as BlueprintField[],
				key,
			);
		}
		const held = recordFieldOf(field)?.record.blueprint ?? field;
		if (!isBlueprint(held)) return [];
		const properties = held.properties as IBlueprintCollection;
		return Object.hasOwn(properties, key)
			? [properties[key] as BlueprintField]
			: [];
	});
}

/**
 * What `blueprint` refuses of a value a stranger wrote, for a log: the place
 * and the code of each issue. A key the blueprint does not declare is `*`,
 * and no value, nor a message that may quote one, is given. @internal
 */
export function safeIssuesOf(
	blueprint: AnyBlueprint,
	issues: readonly Issue[],
): string {
	const told = issues.slice(0, TOLD).map(({ path, code }) => {
		let fields: BlueprintField[] = [blueprint as BlueprintField];
		const place: string[] = [];
		for (const key of path) {
			fields = below(fields, key);
			place.push(fields.length === 0 ? "*" : String(key));
			if (fields.length === 0) break;
		}
		return `${place.length === 0 ? "the value" : place.join(".")} (${code})`;
	});
	const more = issues.length - told.length;
	return `${told.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}
