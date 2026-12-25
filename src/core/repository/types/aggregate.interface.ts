import type { RepositoryQuery } from "./query.interface";
import type { EntityKeyOf, EntityValueOf } from "./repository.interface";

/** The periods a date groups by: a week starts on Monday. */
export type AggregatePeriod = "hour" | "day" | "week" | "month" | "year";

/** An amount that carries its currency, as `moneyOf()` holds it. */
type Carried = { readonly amount: number; readonly currency: string };

/** The keys of `Entity` whose values are of the type `Wanted`. */
type KeyHolding<Entity, Wanted> = unknown extends Entity
	? string
	: {
			[Key in EntityKeyOf<Entity>]: Key extends keyof EntityValueOf<Entity>
				? [NonNullable<EntityValueOf<Entity>[Key]>] extends [Wanted]
					? Key
					: never
				: never;
		}[EntityKeyOf<Entity>];

type Scalar = string | number | bigint | boolean;

/**
 * What `aggregate` groups by: the values of a key, the periods of a key that
 * holds a date, in a time zone (`"UTC"` by default; a key of dates without a
 * time takes none), or the currency of a key that holds an amount with one,
 * given as `currency`.
 *
 * @experimental
 */
export type AggregateGroup<Entity = unknown> =
	| KeyHolding<Entity, Scalar>
	| {
			readonly key: KeyHolding<Entity, string>;
			readonly every: AggregatePeriod;
			/** An IANA name, as `"America/Sao_Paulo"`. */
			readonly zone?: string | undefined;
	  }
	| { readonly currency: KeyHolding<Entity, Carried> };

/**
 * What `aggregate` gives of each group: how many entities it has (`"count"`),
 * or the sum, the average, the smallest, the largest or the number of
 * distinct values of a key.
 *
 * @experimental
 */
export type AggregateValue<Entity = unknown> =
	| "count"
	| { readonly sum: KeyHolding<Entity, number | Carried> }
	| { readonly avg: KeyHolding<Entity, number | Carried> }
	| { readonly min: KeyHolding<Entity, number | string | Carried> }
	| { readonly max: KeyHolding<Entity, number | string | Carried> }
	| { readonly countDistinct: KeyHolding<Entity, Scalar> };

/**
 * What `aggregate` takes.
 *
 * @experimental
 */
export interface AggregateOptions<
	Entity = unknown,
	By extends
		readonly AggregateGroup<Entity>[] = readonly AggregateGroup<Entity>[],
	Give extends Readonly<Record<string, AggregateValue<Entity>>> = Readonly<
		Record<string, AggregateValue<Entity>>
	>,
> extends Pick<
		RepositoryQuery<Entity>,
		"where" | "withDeleted" | "withExpired"
	> {
	/** The groups; left out, every entity is of one group, which is always given. */
	readonly by?: By;
	/** What to give of each group, by the name it is given under. */
	readonly give: Give;
	/** The most groups there may be, up to 10,000 (1,000 by default): with more, the query is refused, never cut. */
	readonly maxGroups?: number | undefined;
}

type ValueAt<Entity, Key> = Key extends keyof EntityValueOf<Entity>
	? EntityValueOf<Entity>[Key]
	: unknown;

type GroupName<Group> = Group extends string
	? Group
	: Group extends { readonly key: infer Key extends string }
		? Key
		: "currency";

type GroupValue<Entity, Group> = Group extends string
	? ValueAt<Entity, Group>
	: string;

/** Whether every entity has a value for what `Group` reads. */
type IsHeld<Entity, Group> =
	undefined extends ValueAt<
		Entity,
		Group extends string
			? Group
			: Group extends { readonly key: infer Key }
				? Key
				: Group extends { readonly currency: infer Key }
					? Key
					: never
	>
		? false
		: true;

/** What a value of `give` is given as. */
type GivenValue<Entity, Value> = Value extends
	| "count"
	| { readonly countDistinct: unknown }
	? number
	: Value extends
				| { readonly sum: infer Key }
				| { readonly avg: infer Key }
				| { readonly min: infer Key }
				| { readonly max: infer Key }
		? NonNullable<ValueAt<Entity, Key>>
		: never;

type IsCount<Value> = Value extends
	| "count"
	| { readonly countDistinct: unknown }
	? true
	: false;

/** Whether every group has the value `Value` of `give`. */
type IsGiven<Entity, By extends readonly unknown[], Value> =
	IsCount<Value> extends true
		? true
		: By extends readonly []
			? false
			: number extends By["length"]
				? false
				: IsHeld<Entity, Value[keyof Value]>;

/** What a value of `give` that every group has is given as. */
type SureValue<Entity, Value> =
	IsCount<Value> extends true ? number : GivenValue<Entity, Value>;

/**
 * A group `aggregate` gives: a plain value with what it is grouped by and what
 * was asked of it. A group of the entities without a value for a key lacks
 * that key, and so does a sum, an average, a minimum or a maximum of no value:
 * of a key every entity holds, only without `by`, where there may be no entity.
 *
 * @experimental
 */
export type AggregateRow<Entity, By extends readonly unknown[], Give> = Flat<
	{
		readonly [Group in By[number] as IsHeld<Entity, Group> extends true
			? GroupName<Group>
			: never]: GroupValue<Entity, Group>;
	} & {
		readonly [Group in By[number] as IsHeld<Entity, Group> extends true
			? never
			: GroupName<Group>]?: NonNullable<GroupValue<Entity, Group>>;
	} & {
		readonly [Name in keyof Give as IsGiven<Entity, By, Give[Name]> extends true
			? Name
			: never]: SureValue<Entity, Give[Name]>;
	} & {
		readonly [Name in keyof Give as IsGiven<Entity, By, Give[Name]> extends true
			? never
			: Name]?: GivenValue<Entity, Give[Name]>;
	}
>;

type Flat<Value> = { [Key in keyof Value]: Value[Key] };

/** An offset of a time zone, and the second (since 1970) it holds from. */
export interface ZoneOffset {
	readonly from: number;
	/** In seconds, east of UTC. */
	readonly seconds: number;
}

/** One of the groupings `IRepositoryProvider.aggregate` is given, checked. */
export interface ProviderGroup {
	readonly key: string;
	/** The currency of an amount that carries it (`{ amount, currency }`), and not the value of the key. */
	readonly part?: "currency";
	/** The period of the value, as `periodOf` writes it; without it, the value. */
	readonly every?: AggregatePeriod;
	/** For a date and time with `every`, the offsets of the time zone: the first holds before it too. */
	readonly offsets?: readonly ZoneOffset[];
}

/** One of the values `IRepositoryProvider.aggregate` is asked for, checked. */
export interface ProviderMeasure {
	/** `count` counts the rows with a value for the key, `distinct` the distinct ones. */
	readonly give: "count" | "distinct" | "sum" | "min" | "max";
	readonly key: string;
	/** A part of an amount that carries its currency, and not the value of the key. */
	readonly part?: "amount" | "currency";
	/** Whether the numbers it sums are integers. */
	readonly integer?: boolean;
}

/** What `IRepositoryProvider.aggregate` gets after the query. */
export interface ProviderAggregation {
	/** With none, every row is of one group. */
	readonly by: readonly ProviderGroup[];
	readonly give: readonly ProviderMeasure[];
	/** The most groups to give, whichever they are. */
	readonly limit: number;
}

/** A group, as `IRepositoryProvider.aggregate` gives it. */
export interface ProviderAggregate {
	/** How many rows it has. */
	readonly count: number;
	/** One for each of `by`: `null` for the rows without a value. */
	readonly by: readonly unknown[];
	/** One for each of `give`: a sum as the text of its exact decimal, and `null` for that of no value. */
	readonly give: readonly unknown[];
}
