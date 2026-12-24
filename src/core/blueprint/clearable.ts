import { isProperty } from "../property/is-property";
import { derivePropertyOf } from "../property/refine";
import { withStandard } from "../standard/standard";
import { fieldOf } from "./callable";
import { clearedFieldOf, markCleared } from "./cleared";
import { isBlueprint } from "./is-blueprint";
import { isBlueprintList, standardListOf } from "./list";
import { optionalOf } from "./optional";
import { withParse } from "./parse";
import { deriveBlueprint } from "./sources";
import type {
	BlueprintField,
	ClearableField,
} from "./types/blueprint.interface";
import { isBlueprintVariant, standardVariantOf } from "./variant";

const cache = new WeakMap<BlueprintField, BlueprintField>();

/**
 * The version of `field` that takes `null` too, and gives it as `null`: the
 * field of an input that changes something, where a key left out keeps what
 * is stored and `null` clears it. It is always optional. A record or an entity
 * has no such field: there, a key with no value is absent.
 */
export function clearableOf<Field extends BlueprintField>(
	field: Field,
): ClearableField<Field>;
export function clearableOf(given: BlueprintField): unknown {
	const field = fieldOf(given);
	if (clearedFieldOf(field)) return field;
	const cached = cache.get(field);
	if (cached) return cached;
	const clearable = made(fieldOf(optionalOf(field)));
	cache.set(field, clearable);
	return clearable;
}

/** The clearable field of `optional`, of its own kind, so that what reads fields knows it. */
function made(optional: BlueprintField): BlueprintField {
	if (isProperty(optional)) {
		const Clearable = derivePropertyOf(optional, optional.type);
		Object.defineProperty(Clearable, "safeParse", {
			value: (value: unknown) =>
				value === null ? { value } : optional.safeParse(value),
			configurable: true,
			writable: true,
		});
		const narrowing = optional as unknown as {
			with(options: never): BlueprintField;
		};
		// What it checks is `optional`: the options narrow that one.
		Object.defineProperty(Clearable, "with", {
			value: (options: never) => clearableOf(narrowing.with(options)),
			configurable: true,
			writable: true,
		});
		markCleared(Clearable, optional);
		return Clearable;
	}
	if (isBlueprintList(optional)) {
		const list = { ...optional };
		markCleared(list, optional);
		return standardListOf(list);
	}
	if (isBlueprintVariant(optional)) {
		const variant = { ...optional };
		markCleared(variant, optional);
		return standardVariantOf(variant);
	}
	const parse = (value: unknown) =>
		value === null
			? { value }
			: (
					optional["~standard"] as {
						validate(value: unknown): { readonly value: unknown };
					}
				).validate(value);
	if (isBlueprint(optional)) {
		const blueprint = { ...optional, safeParse: parse };
		withParse(withStandard(blueprint, parse), parse, "blueprint");
		deriveBlueprint(blueprint as typeof optional, [optional]);
		markCleared(blueprint, optional);
		return Object.freeze(blueprint) as unknown as BlueprintField;
	}
	const record = withStandard({ ...optional }, parse);
	markCleared(record, optional);
	return Object.freeze(record) as BlueprintField;
}
