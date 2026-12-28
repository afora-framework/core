/**
 * A value read in one language: every localized field of it replaced by the
 * value of one language. Apart from `blueprint.ts`, which does not load it.
 */
import { isMarked } from "../record/marks";
import { sensitiveKeysOf } from "../record/mask";
import { clearedFieldOf } from "./cleared";
import { isBlueprint } from "./is-blueprint";
import { isBlueprintList } from "./list";
import { localizedInfoOf } from "./localized-info";
import { isRecordClass, recordFieldOf } from "./record-field";
import type { AnyBlueprint, BlueprintField } from "./types/blueprint.interface";
import type { LocalizedInfo } from "./types/localized.interface";
import { isBlueprintVariant, variantNameOf, variantOfValue } from "./variant";

type Obj = Readonly<Record<string, unknown>>;

/** The languages the values of one call were read in, and what was asked. */
interface Reading {
	/** The tags asked for, the preferred one first. */
	readonly asked: readonly string[];
	readonly used: Set<string>;
}

/**
 * The declared language the first of `asked` to match one finds, by the lookup
 * of RFC 4647 (`en-US` finds `en`); the default when none does.
 */
function languageOf(info: LocalizedInfo, asked: readonly string[]): string {
	const declared = [info.default, ...info.others];
	for (const tag of asked) {
		const parts = tag.toLowerCase().split("-");
		while (parts.length > 0) {
			const range = parts.join("-");
			const found = declared.find((one) => one.toLowerCase() === range);
			if (found !== undefined) return found;
			parts.pop();
			// A single letter or digit left at the end says nothing alone.
			if (parts.at(-1)?.length === 1) parts.pop();
		}
	}
	return info.default;
}

/** The value of `values` in the language asked, or the first of its chain. */
function pick(
	info: LocalizedInfo,
	values: Obj,
	reading: Reading,
	masked: boolean,
): unknown {
	const language = languageOf(info, reading.asked);
	const fallback = Object.hasOwn(info.fallback, language)
		? (info.fallback[language] as readonly string[])
		: [];
	for (const one of [language, ...fallback, info.default]) {
		const value = values[one];
		if (value === undefined || value === null) continue;
		// Which languages a masked field holds is not told.
		if (!masked) reading.used.add(one);
		return value;
	}
	return undefined;
}

/** A record as its `toJSON` gives it; anything else as it is. */
function plainOf(value: object): Obj {
	return isRecordClass(value.constructor)
		? (value as { toJSON(): Obj }).toJSON()
		: (value as Obj);
}

function readBlueprint(
	blueprint: AnyBlueprint,
	value: unknown,
	reading: Reading,
	masked: boolean,
): unknown {
	if (typeof value !== "object" || value === null) return value;
	const plain = plainOf(value);
	const info = localizedInfoOf(blueprint);
	if (info) {
		const property = blueprint.properties[info.default] as BlueprintField;
		return pick(
			info,
			plain,
			reading,
			masked || isMarked(property, "sensitive"),
		);
	}
	const sensitive = sensitiveKeysOf(blueprint);
	return Object.fromEntries(
		Object.entries(plain).map(([key, item]) => [
			key,
			Object.hasOwn(blueprint.properties, key)
				? read(
						blueprint.properties[key] as BlueprintField,
						item,
						reading,
						masked || sensitive.includes(key),
					)
				: item,
		]),
	);
}

function read(
	field: BlueprintField,
	value: unknown,
	reading: Reading,
	masked: boolean,
): unknown {
	if (value === undefined || value === null) return value;
	const cleared = clearedFieldOf(field);
	if (cleared !== undefined) return read(cleared, value, reading, masked);
	if (isBlueprintList(field)) {
		return Array.isArray(value)
			? value.map((item) => read(field.item, item, reading, masked))
			: value;
	}
	if (isBlueprintVariant(field)) {
		const name = variantNameOf(field, value);
		const plain =
			name === undefined
				? value
				: { [field.key]: name, ...plainOf(value as object) };
		const variant = variantOfValue(field, plain);
		return variant ? readBlueprint(variant, plain, reading, masked) : value;
	}
	const record = recordFieldOf(field)?.record;
	if (record) {
		return readBlueprint(record.blueprint, value, reading, masked);
	}
	return isBlueprint(field)
		? readBlueprint(field, value, reading, masked)
		: value;
}

/**
 * `value`, of `field` (a blueprint, a list or any other field), with every
 * localized field, at any depth, replaced by its value in `lang` or in the
 * first language of its chain that has one: the fallback of the language, then
 * the default. A tag is matched by the lookup of RFC 4647; of a list of them,
 * the preferred first, the first that matches counts. `used` lists the
 * languages that were read, those of a masked field left out. A record is read
 * by its `toJSON`, and `value` is not changed.
 */
export function inLanguage(
	field: BlueprintField,
	value: unknown,
	lang: string | readonly string[],
): { readonly value: unknown; readonly used: readonly string[] } {
	const reading: Reading = {
		asked: typeof lang === "string" ? [lang] : lang,
		used: new Set(),
	};
	return { value: read(field, value, reading, false), used: [...reading.used] };
}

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
