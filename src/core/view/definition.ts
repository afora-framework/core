import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type { IBlueprintCollection } from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { isProperty } from "../property/is-property";
import type {
	AnyView,
	ViewFields,
	ViewIncludes,
	ViewSource,
} from "./types/view.interface";

/*
 * What tells a view, apart from `viewOf`: the steps ask it, and a bundle such
 * as `@afora/core/steps` must not get the properties `viewOf` declares.
 */

export type Json = Readonly<Record<string, unknown>>;

/** What a view was declared with, and how it is made from the JSON of its source. */
export interface ViewDefinition {
	readonly of: ViewSource;
	readonly include: ViewIncludes | undefined;
	readonly fields: ViewFields;
	readonly fromJson: (json: unknown) => Json;
}

/** The definition of each view, by its fields, which an optional copy of it shares. */
const definitions = new WeakMap<object, ViewDefinition>();

/** Keeps the definition of the view whose fields are `properties`. */
export function setViewDefinition(
	properties: IBlueprintCollection,
	definition: ViewDefinition,
): void {
	definitions.set(properties, definition);
}

/** The definition of a view; `undefined` for anything else. */
export function viewDefinitionOf(value: unknown): ViewDefinition | undefined {
	return isBlueprint(value) ? definitions.get(value.properties) : undefined;
}

/** Whether `value` is a view made by `viewOf`. */
export function isView(value: unknown): value is AnyView {
	return viewDefinitionOf(value) !== undefined && "present" in Object(value);
}

/** Whether `field` is one a blueprint may have. */
export const isField = (field: unknown): boolean =>
	isProperty(field) ||
	isBlueprint(field) ||
	isBlueprintList(field) ||
	isBlueprintVariant(field) ||
	recordFieldOf(field) !== undefined;
