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
import { isMarked } from "./marks";
import { secretKeysOf, sensitiveKeysOf } from "./mask";

/**
 * The path of the first sensitive key of `blueprint`, at any depth of
 * blueprints, lists, variants and records; `undefined` when it has none.
 * Sensitive is what a record or a response of it would mask, and what the
 * input of a standard use case takes as a secret. With `only`, looks below those keys of `blueprint` alone. @internal
 */
export function sensitivePathOf(
	blueprint: AnyBlueprint,
	only?: readonly string[],
): string | undefined {
	const seen = new Set<object>();
	const inCollection = (
		properties: IBlueprintCollection,
		sensitive: readonly string[],
		path: readonly string[],
	): string | undefined => {
		for (const [key, field] of Object.entries(properties)) {
			if (path.length === 0 && only?.includes(key) === false) continue;
			const here = [...path, key];
			if (sensitive.includes(key)) return here.join(".");
			const found = inField(field, here);
			if (found !== undefined) return found;
		}
		return undefined;
	};
	const inField = (
		field: BlueprintField,
		path: readonly string[],
	): string | undefined => {
		if (isMarked(field, "sensitive")) return path.join(".");
		if (isBlueprintList(field)) return inField(field.item, path);
		if (isBlueprintVariant(field)) {
			for (const variant of Object.values(
				field.variants as BlueprintVariants,
			)) {
				const found = inField(variant as BlueprintField, path);
				if (found !== undefined) return found;
			}
			return undefined;
		}
		const record = recordFieldOf(field)?.record;
		const held = record === undefined ? field : record.blueprint;
		if (!isBlueprint(held) || seen.has(record ?? held)) return undefined;
		seen.add(record ?? held);
		const declared =
			(record as { readonly options?: { readonly sensitive?: string[] } })
				?.options?.sensitive ?? [];
		return inCollection(
			held.properties,
			[...declared, ...sensitiveKeysOf(held), ...secretKeysOf(held)],
			path,
		);
	};
	return inField(blueprint as BlueprintField, []);
}

/**
 * A text of the sensitive keys of the blueprints `field` holds, at any depth,
 * by a record or by their property: another one when one of them gets more.
 * @internal
 */
export function sensitiveMarksOf(field: BlueprintField): string {
	const seen = new Set<object>();
	const marks: (readonly string[])[] = [];
	const visit = (held: BlueprintField): void => {
		if (isBlueprintList(held)) {
			visit(held.item);
			return;
		}
		if (isBlueprintVariant(held)) {
			for (const variant of Object.values(held.variants as BlueprintVariants)) {
				visit(variant as BlueprintField);
			}
			return;
		}
		const blueprint = recordFieldOf(held)?.record.blueprint ?? held;
		if (!isBlueprint(blueprint) || seen.has(blueprint)) return;
		seen.add(blueprint);
		const fields = Object.entries(blueprint.properties as IBlueprintCollection);
		// A view masks a key by its property.
		const marked = fields.filter(([, child]) =>
			isMarked(child, "sensitive", { lists: true }),
		);
		marks.push([...sensitiveKeysOf(blueprint), ...marked.map(([key]) => key)]);
		for (const [, child] of fields) visit(child);
	};
	visit(field);
	return JSON.stringify(marks);
}
