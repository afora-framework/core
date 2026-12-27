import { optionalOf } from "../../core/blueprint/optional";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import type { AnyPropertyConstructor } from "../../core/property/types/property-collection.type";
import { isScalarProperty } from "../../core/record/json-blueprint";
import {
	holdsIntegers,
	keyReaderFor,
	type OrderKind,
	orderKindOf,
} from "../../core/repository/conditions";
import { holdsNul } from "../../core/repository/values";
import { isPlain } from "../../core/use-case/steps/references";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { invalidUseCaseValue } from "../../core/use-case/use-case";
import {
	Integer,
	NumberProperty,
	StringProperty,
} from "../properties/primitives";
import { DateProperty, DateTime } from "../properties/time";
import type { Options, Owner } from "./shared";

/** The ends of a range, each a key of the input: `createdAt.gte`. */
const ENDS = ["gt", "gte", "lt", "lte"] as const;

type Values = Readonly<Record<string, unknown>>;

/** What the option `filter` of `list` adds: optional keys of the input, and the conditions they give. */
export interface ListFilters {
	readonly input: Readonly<Record<string, BlueprintField>>;
	/** The conditions of the filters `input` gives; one left out asks nothing. */
	whereOf(input: Values): Record<string, unknown>;
}

/** Refuses the input `name` of the use case `source`. */
const refuse = (source: string, name: string, message: string): never =>
	invalidUseCaseValue(
		[{ code: "invalid_value", path: [name], message, source: name }],
		source,
		"input",
	);

/** The value of the input `name`, to match a key by equality; one no database compares is invalid input. */
export const matchedOf = (
	source: string,
	input: Values,
	name: string,
): unknown =>
	holdsNul(input[name])
		? refuse(source, name, "must be a text without a NUL")
		: input[name];

/** What the input takes for an end of a range: the type of the key, without its bounds. */
function endFieldOf(target: UseCaseTargetInfo, key: string, order: OrderKind) {
	switch (order) {
		case "number":
			return holdsIntegers(target.entity, key) ? Integer : NumberProperty;
		case "date":
			return DateProperty;
		case "date-time":
			return DateTime;
		default:
			return StringProperty;
	}
}

/**
 * The option `filter` of `list`, checked: keys that hold a scalar value, not
 * sensitive, that neither `owner`, the scope nor `where` (`matched`) match
 * already. `source` is the name of the use case. `undefined` when there is none.
 */
export function listFiltersOf(
	target: UseCaseTargetInfo,
	{ filter }: Options,
	owner: Owner | undefined,
	matched: ReadonlySet<string>,
	source: string,
): ListFilters | undefined {
	if (filter === undefined) return undefined;
	if (!Array.isArray(filter)) {
		return target.unavailable(
			"the option filter must be a list of keys, or of { key, range: true }",
		);
	}
	const input: Record<string, BlueprintField> = {};
	const equal: (readonly [key: string, from: string])[] = [];
	const ranges: string[] = [];
	const seen = new Set<string>();
	for (const item of filter as readonly unknown[]) {
		const range = isPlain(item);
		if (
			range
				? typeof item.key !== "string" ||
					item.range !== true ||
					Object.keys(item).length !== 2
				: typeof item !== "string"
		) {
			target.unavailable(
				"the option filter must be a list of keys, or of { key, range: true }",
			);
		}
		const plan = target.field(String(range ? item.key : item));
		const { key } = plan;
		if (seen.has(key)) target.unavailable(`filter names "${key}" twice`);
		seen.add(key);
		if (
			plan.kind !== "property" ||
			plan.sensitive ||
			!isScalarProperty(plan.field as AnyPropertyConstructor)
		) {
			target.unavailable(
				`filter "${key}" must be a key that holds a scalar value and is not sensitive`,
			);
		}
		if (owner?.plan.key === key) {
			target.unavailable(
				`filter "${key}" is the owner key, which owner already matches`,
			);
		}
		if (target.scope?.key === key) {
			target.unavailable(
				`filter "${key}" is the key of the scope of the repository, which every read already matches`,
			);
		}
		if (matched.has(key)) {
			target.unavailable(
				`filter "${key}" is in where, which already matches it`,
			);
		}
		if (!range) {
			if (key === "limit" || key === "offset") {
				target.unavailable(`filter "${key}" would take the input of the page`);
			}
			input[plan.input.key] = optionalOf(plan.input.field);
			equal.push([key, plan.input.key]);
			continue;
		}
		const order = orderKindOf(target.entity, key);
		if (order === undefined) {
			return target.unavailable(
				`filter "${key}" has no order, so it takes no range`,
			);
		}
		const field = optionalOf(endFieldOf(target, key, order) as BlueprintField);
		for (const end of ENDS) input[`${key}.${end}`] = field;
		ranges.push(key);
	}
	const reader = keyReaderFor(target.entity);
	return {
		input,
		whereOf(given) {
			const where: Record<string, unknown> = {};
			for (const [key, from] of equal) {
				if (given[from] !== undefined)
					where[key] = matchedOf(source, given, from);
			}
			for (const key of ranges) {
				const ends = ENDS.filter((end) => given[`${key}.${end}`] !== undefined);
				if (ends.length === 0) continue;
				for (const end of ends) {
					const name = `${key}.${end}`;
					if (ends.includes(`${end}e` as (typeof ENDS)[number])) {
						refuse(source, name, `cannot go with "${name}e"`);
					}
					// The format of an input takes a leap second, which no time is.
					const expected = reader.boundRefusal(
						key,
						matchedOf(source, given, name),
					);
					if (expected !== undefined) {
						refuse(source, name, `must be ${expected}`);
					}
				}
				where[key] = Object.fromEntries(
					ends.map((end) => [end, given[`${key}.${end}`]]),
				);
			}
			return where;
		},
	};
}
