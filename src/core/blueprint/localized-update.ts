/**
 * What an update takes for a localized field, and how it is put over what is
 * stored: some of the languages, the others kept.
 */
import type { IPropertyType } from "../property/types/property-type.interface";
import { blueprintFromProperties } from "./blueprint";
import { clearableOf } from "./clearable";
import { optionalOf } from "./optional";
import type { AnyBlueprint, BlueprintField } from "./types/blueprint.interface";
import type { LocalizedInfo } from "./types/localized.interface";

const cache = new WeakMap<object, AnyBlueprint>();

/**
 * The input of an update for the localized field `blueprint`, of the
 * languages `info`: every language optional, and `null` for one the value may
 * leave out, which removes it. The default takes no `null`.
 */
export function localizedChangeOf(
	blueprint: AnyBlueprint,
	info: LocalizedInfo,
): AnyBlueprint {
	// By the properties, which the optional version of the field shares.
	const cached = cache.get(blueprint.properties);
	if (cached) return cached;
	const property = blueprint.properties[info.default] as BlueprintField & {
		readonly type: IPropertyType<never>;
	};
	const change = blueprintFromProperties([], {
		[info.default]: optionalOf(property),
		...Object.fromEntries(
			info.others.map((language) => [language, clearableOf(property)]),
		),
	});
	cache.set(blueprint.properties, change);
	return change;
}

type Values = Readonly<Record<string, unknown>>;

/**
 * `given`, some of the languages of a localized value, over `current`:
 * `undefined` leaves a language as it is and `null` removes it. `null` for the
 * whole value stays `null`. Gives `undefined` when no language is named, or
 * only ones to remove from a value that is not there: there is nothing to
 * change.
 */
export function mergeLocalized(current: unknown, given: unknown): unknown {
	if (given === undefined || given === null) return given;
	const named = Object.entries(given as Values).filter(
		([, value]) => value !== undefined,
	);
	if (named.length === 0) return undefined;
	const merged: Record<string, unknown> = { ...(current as Values) };
	for (const [language, value] of named) {
		if (value === null) delete merged[language];
		else merged[language] = value;
	}
	return current === undefined && Object.keys(merged).length === 0
		? undefined
		: merged;
}
