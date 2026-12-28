/**
 * What tells a localized field from any other nested blueprint. In `core`, for
 * what reads it there, and apart from `blueprint.ts`, which does not load it.
 */
import type { AnyBlueprint } from "./types/blueprint.interface";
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
