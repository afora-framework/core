/** The blueprint fields of the rows `aggregate` gives, by their shape. */
import { Type } from "typebox";
import { blueprintFromProperties } from "../blueprint/blueprint";
import { optionalOf } from "../blueprint/optional";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { propertyOf } from "../property/property";
import type { AggregateShape } from "./aggregate";
import type { AnyRepositoryEntity } from "./types/repository.interface";

const Text = propertyOf({ name: "text", schema: Type.String() });
const Whole = propertyOf({ name: "integer", schema: Type.Integer() });
const Amount = propertyOf({ name: "number", schema: Type.Number() });
/** An amount with its currency, as a sum of `moneyOf()` gives it. */
const Money = blueprintFromProperties([], { amount: Whole, currency: Text });

const FIELDS = {
	text: Text,
	integer: Whole,
	number: Amount,
	money: Money,
} as const;

/**
 * A field for each name of `shape`: that of the entity's key for a group by
 * key, and never for a value, which the bounds of a key do not hold.
 */
export function aggregateFields(
	entity: AnyRepositoryEntity,
	shape: readonly AggregateShape[],
): Record<string, BlueprintField> {
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField>
	>;
	return Object.fromEntries(
		shape.map(({ name, kind, key, optional }) => {
			const field =
				kind === "key"
					? (properties[key as string] as BlueprintField)
					: FIELDS[kind];
			return [name, optional ? optionalOf(field) : field];
		}),
	);
}
