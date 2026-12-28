/**
 * What tells a localized field from any other nested blueprint. In `core`, for
 * what reads it there, and apart from `blueprint.ts`, which does not load it.
 */
import { isMarked } from "../record/marks";
import { isBlueprint } from "./is-blueprint";
import { isBlueprintList } from "./list";
import type { AnyBlueprint, BlueprintField } from "./types/blueprint.interface";
import type { LocalizedInfo } from "./types/localized.interface";

/**
 * By the properties of a blueprint, which its optional copy
 * (`optionalOf(blueprint)`) gives too.
 */
const localized = new WeakMap<object, LocalizedInfo>();

/** Marks `blueprint` as a localized field of the languages of `info`. */
export function markLocalized(
	blueprint: AnyBlueprint,
	info: LocalizedInfo,
): void {
	localized.set(blueprint.properties, info);
}

/**
 * The languages of `blueprint` when it is a localized field, or its optional
 * version; `undefined` for any other blueprint.
 */
export function localizedInfoOf(
	blueprint: AnyBlueprint,
): LocalizedInfo | undefined {
	return localized.get(blueprint.properties);
}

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
