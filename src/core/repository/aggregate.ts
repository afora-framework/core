import { fieldOf } from "../blueprint/callable";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isProperty } from "../property/is-property";
import { propertyLineageOf } from "../property/lineage";
import { recordNameOf } from "../record/name";
import { rawTypeOf } from "../schema/schema";
import { isScalarKey, orderKindOf } from "./conditions";
import {
	type Decimal,
	decimalOf,
	numberOf,
	plus,
	quotientOf,
	roundedQuotientOf,
	textOf,
	ZERO,
} from "./decimal";
import { InvalidRepositoryQuery } from "./exceptions";
import { PERIODS, periodOf, zoneOffsetsOf } from "./period";
import type {
	AggregatePeriod,
	ProviderAggregate,
	ProviderAggregation,
	ProviderGroup,
	ProviderMeasure,
} from "./types/aggregate.interface";
import type { RepositoryQuery } from "./types/query.interface";
import type {
	AnyRepositoryEntity,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import { compareScalars } from "./values";

type Json = Readonly<Record<string, unknown>>;

const DEFAULT_GROUPS = 1000;
const MAX_GROUPS = 10_000;
/** The most groupings, and the most values, of one query. */
const MAX_BY = 8;
const MAX_GIVE = 32;
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const OPTIONS = ["where", "withDeleted", "withExpired"];
const FUNCTIONS = ["sum", "avg", "min", "max", "countDistinct"] as const;
type AggregateFunction = (typeof FUNCTIONS)[number];

const isPlain = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** How a key holds an amount of money: with its currency, or in one the declaration fixes. */
type Money = "carried" | "fixed";

/** How `property` holds an amount of money; `undefined` for any other property. */
function moneyOfProperty(property: unknown): Money | undefined {
	let made = property;
	while (typeof made === "function") {
		const lineage = propertyLineageOf(made);
		if (lineage?.kind === "factory") {
			if (lineage.factory !== "moneyOf") return undefined;
			return typeof lineage.args.currency === "string" ? "fixed" : "carried";
		}
		// Refined, made optional, or a class of its own over the one that was made.
		made = lineage?.base ?? Object.getPrototypeOf(made);
	}
	return undefined;
}

/** What `aggregate` reads of a key. */
interface AggregatedKey {
	readonly scalar: boolean;
	readonly order: ReturnType<typeof orderKindOf>;
	readonly money: Money | undefined;
	readonly integer: boolean;
	/** Whether an entity may hold no value for it. */
	readonly optional: boolean;
}

function keyOf(
	entity: AnyRepositoryEntity,
	key: unknown,
	at: string,
	fail: (reason: string) => never,
): AggregatedKey {
	const fields = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField>
	>;
	if (typeof key !== "string" || !Object.hasOwn(fields, key)) {
		return fail(
			`${at} names "${String(key)}", which is not a key of ${recordNameOf(entity)}.`,
		);
	}
	if ((entity.options.sensitive as readonly string[]).includes(key)) {
		return fail(
			`${at} names "${key}", which is sensitive: it is neither grouped nor aggregated.`,
		);
	}
	const property = fieldOf(fields[key] as BlueprintField);
	if (!isProperty(property)) {
		return fail(`${at} names "${key}", which does not hold a single value.`);
	}
	if (property.type.sensitive) {
		return fail(
			`${at} names "${key}", which is sensitive: it is neither grouped nor aggregated.`,
		);
	}
	const { type } = rawTypeOf(property.type.schema) as { type?: unknown };
	return {
		scalar: isScalarKey(entity, key),
		order: orderKindOf(entity, key),
		money: moneyOfProperty(property),
		integer: type === "integer",
		optional: property.type.optional === true,
	};
}

/** What one name of `give` is made of: where its parts are in the rows of the provider. */
interface Given {
	readonly name: string;
	readonly give: "count" | AggregateFunction;
	readonly key: string;
	readonly order: AggregatedKey["order"];
	readonly money: Money | undefined;
	readonly integer: boolean;
	readonly optional: boolean;
	/** The index of the value, of the number of values, and of the first and last currency. */
	readonly at: number;
	readonly count: number;
	readonly currencies: readonly [number, number] | undefined;
}

/**
 * One name of the rows: what its value is (that of the entity's key, a text, a
 * whole number, a number or an amount with its currency), and whether a row may
 * lack it.
 */
export interface AggregateShape {
	readonly name: string;
	readonly kind: "key" | "text" | "integer" | "number" | "money";
	/** For `kind: "key"`, the key of the entity whose value it is. */
	readonly key?: string;
	readonly optional: boolean;
}

/** `aggregate` read and checked: what to ask of the provider, and what to give of its rows. */
export interface ReadAggregate {
	readonly query: Pick<
		RepositoryQuery,
		"where" | "withDeleted" | "withExpired"
	>;
	readonly asked: ProviderAggregation;
	/** The names of the rows, those of `by` and then those of `give`. */
	readonly shape: readonly AggregateShape[];
	rowsOf(given: readonly ProviderAggregate[]): Record<string, unknown>[];
}

/**
 * The options of `aggregate` of the repository of `context`, checked.
 *
 * @throws {@link InvalidRepositoryQuery} for a key that is unknown, sensitive or of a kind the function does not take, and for more groups than `maxGroups`.
 */
export function readAggregate(
	{ name: source, entity }: Pick<RepositoryContext, "name" | "entity">,
	options: unknown,
): ReadAggregate {
	const fail = (reason: string): never => {
		throw new InvalidRepositoryQuery({ source, details: { reason } });
	};
	if (!isPlain(options)) {
		return fail(
			'"aggregate" takes { where, by, give }, with give the values to give by name.',
		);
	}
	const unknown = Object.keys(options).find(
		(key) => ![...OPTIONS, "by", "give", "maxGroups"].includes(key),
	);
	if (unknown !== undefined) fail(`"aggregate" takes no "${unknown}".`);
	const { by = [], give, maxGroups = DEFAULT_GROUPS } = options;
	if (
		!Number.isInteger(maxGroups) ||
		(maxGroups as number) < 1 ||
		(maxGroups as number) > MAX_GROUPS
	) {
		fail(`"maxGroups" must be a whole number from 1 to ${MAX_GROUPS}.`);
	}
	if (!Array.isArray(by) || by.length > MAX_BY) {
		return fail(`"by" must be a list of at most ${MAX_BY} groups.`);
	}
	const names = new Set<string>();
	const taken = (name: string) => {
		if (names.has(name)) fail(`"aggregate" gives "${name}" twice.`);
		names.add(name);
	};
	const groups = by.map((group: unknown) => {
		const { name, optional, ...read } = groupOf(entity, group, fail);
		taken(name);
		return { name, optional, read };
	});
	if (
		!isPlain(give) ||
		Object.keys(give).length === 0 ||
		Object.keys(give).length > MAX_GIVE
	) {
		return fail(
			`"give" must be an object of 1 to ${MAX_GIVE} values, as { orders: "count", revenue: { sum: "total" } }.`,
		);
	}
	const measures: ProviderMeasure[] = [];
	const asked = new Map<string, number>();
	/** Where the provider gives `measure`: asked once, however many values read it. */
	const ask = (measure: ProviderMeasure): number => {
		const id = `${measure.give} ${measure.part ?? ""} ${measure.key}`;
		let at = asked.get(id);
		if (at === undefined) {
			at = measures.push(Object.freeze(measure)) - 1;
			asked.set(id, at);
		}
		return at;
	};
	const given = Object.entries(give).map(([name, value]): Given => {
		if (!NAME.test(name) || name === "__proto__") {
			fail(`"${name}" of "give" must be an identifier.`);
		}
		taken(name);
		return givenOf(entity, name, value, ask, fail);
	});
	// Without `by` there may be no entity, and only a count is then sure.
	const grouped = groups.length > 0;
	return {
		shape: Object.freeze([
			...groups.map(
				({ name, optional, read }): AggregateShape =>
					read.every === undefined && read.part === undefined
						? { name, kind: "key", key: read.key, optional }
						: { name, kind: "text", optional },
			),
			...given.map((one): AggregateShape => {
				const counts = one.give === "count" || one.give === "countDistinct";
				return {
					name: one.name,
					kind: counts ? "integer" : kindOf(one),
					optional: !counts && (!grouped || one.optional),
				};
			}),
		]),
		query: Object.fromEntries(
			OPTIONS.flatMap((key) =>
				options[key] === undefined ? [] : [[key, options[key]]],
			),
		),
		asked: Object.freeze({
			by: Object.freeze(groups.map(({ read }) => Object.freeze(read))),
			give: Object.freeze(measures),
			// One more, to know that there are too many.
			limit: (maxGroups as number) + 1,
		}),
		rowsOf(rows) {
			if (rows.length > (maxGroups as number)) {
				fail(
					`"aggregate" found more than ${maxGroups} groups: ask fewer rows by where, longer periods, or a larger maxGroups (up to ${MAX_GROUPS}).`,
				);
			}
			const found =
				rows.length === 0 && groups.length === 0
					? [{ count: 0, by: [], give: measures.map(() => null) }]
					: [...rows];
			for (const at of groups.keys()) {
				// The last group is sorted first: a sort keeps the order of what ties.
				const index = groups.length - 1 - at;
				found.sort((a, b) => compareGroups(a.by[index], b.by[index]));
			}
			return found.map((row) => {
				const result: Record<string, unknown> = {};
				for (const [at, { name }] of groups.entries()) {
					const value = plainOf(row.by[at]);
					if (value !== undefined) result[name] = value;
				}
				for (const one of given) {
					const value = resultOf(row, one, fail);
					if (value !== undefined) result[one.name] = value;
				}
				return result;
			});
		},
	};
}

/** What a sum, an average, a minimum or a maximum is. */
function kindOf({
	give,
	order,
	money,
	integer,
}: Given): "text" | "integer" | "number" | "money" {
	if (money === "carried") return "money";
	if (order !== "number") return "text";
	// The average of whole numbers is one only for money, which is rounded.
	return integer && (give !== "avg" || money !== undefined)
		? "integer"
		: "number";
}

/** `value` as a row gives it: a date as its text, and a missing one as `undefined`. */
const plainOf = (value: unknown): unknown =>
	value instanceof Date ? value.toISOString() : (value ?? undefined);

/** Where a group goes relative to another: that of the missing values first. */
function compareGroups(a: unknown, b: unknown): number {
	const [x, y] = [plainOf(a), plainOf(b)];
	return x === undefined || y === undefined
		? Number(x !== undefined) - Number(y !== undefined)
		: compareScalars(x, y);
}

function groupOf(
	entity: AnyRepositoryEntity,
	group: unknown,
	fail: (reason: string) => never,
): ProviderGroup & { readonly name: string; readonly optional: boolean } {
	if (typeof group === "string") {
		const { scalar, optional } = keyOf(entity, group, "by", fail);
		if (!scalar) {
			fail(
				`by names "${group}", which does not hold a scalar. An amount groups by its currency: { currency: "${group}" }.`,
			);
		}
		return { name: group, key: group, optional };
	}
	const names = isPlain(group) ? Object.keys(group) : [];
	if (names.join() === "currency") {
		const { currency } = group as Json;
		const { money, optional } = keyOf(entity, currency, "by", fail);
		if (money !== "carried") {
			fail(
				`by names the currency of "${currency}", which holds no amount with its currency.`,
			);
		}
		return {
			name: "currency",
			key: currency as string,
			part: "currency",
			optional,
		};
	}
	const { key, every, zone } = group as Json;
	if (
		!names.includes("key") ||
		!names.includes("every") ||
		names.some((name) => !["key", "every", "zone"].includes(name))
	) {
		fail(
			'A group of "by" must be a key, { key, every, zone } or { currency: key }.',
		);
	}
	if (!PERIODS.includes(every as AggregatePeriod)) {
		fail(`"every" of "${key}" must be one of ${PERIODS.join(", ")}.`);
	}
	const { order, optional } = keyOf(entity, key, "by", fail);
	const read = { name: key as string, key: key as string, optional };
	const period = every as AggregatePeriod;
	if (order === "date") {
		if (zone !== undefined || period === "hour") {
			fail(
				`"${key}" holds a date without a time, so it takes no ${zone === undefined ? '"hour"' : '"zone"'}.`,
			);
		}
		return { ...read, every: period };
	}
	if (order !== "date-time") {
		fail(`"${key}" holds no date, so it groups by no "every".`);
	}
	const offsets =
		zone === undefined || typeof zone === "string"
			? zoneOffsetsOf(zone ?? "UTC")
			: undefined;
	if (offsets === undefined) {
		return fail(
			`"zone" of "${key}" must be the name of a time zone, as "America/Sao_Paulo", not ${JSON.stringify(zone)}.`,
		);
	}
	return { ...read, every: period, offsets };
}

function givenOf(
	entity: AnyRepositoryEntity,
	name: string,
	value: unknown,
	ask: (measure: ProviderMeasure) => number,
	fail: (reason: string) => never,
): Given {
	if (value === "count") {
		return {
			name,
			give: "count",
			key: "",
			order: undefined,
			money: undefined,
			integer: true,
			optional: false,
			at: -1,
			count: -1,
			currencies: undefined,
		};
	}
	const [give, ...others] = isPlain(value) ? Object.keys(value) : [];
	if (
		others.length > 0 ||
		!FUNCTIONS.includes(give as AggregateFunction) ||
		give === undefined
	) {
		return fail(
			`"${name}" of "give" must be "count" or one of ${FUNCTIONS.map((one) => `{ ${one}: key }`).join(", ")}.`,
		);
	}
	const fn = give as AggregateFunction;
	const key = (value as Json)[fn] as string;
	const { scalar, order, money, integer, optional } = keyOf(
		entity,
		key,
		name,
		fail,
	);
	const numeric = order === "number" || money === "carried";
	if (fn === "countDistinct" ? !scalar : !numeric) {
		if (fn === "countDistinct" || fn === "sum" || fn === "avg" || !order) {
			fail(
				`"${name}" asks the ${fn} of "${key}", which holds no ${fn === "countDistinct" ? "scalar" : fn === "sum" || fn === "avg" ? "number" : "value with an order"}.`,
			);
		}
	}
	const part = money === "carried" ? ({ part: "amount" } as const) : {};
	const whole = integer || money === "carried";
	const sums = fn === "sum" || fn === "avg";
	return {
		name,
		give: fn,
		key,
		order: numeric ? "number" : order,
		money,
		integer: whole,
		optional,
		at: ask(
			sums
				? { give: "sum", key, ...part, integer: whole }
				: { give: fn === "countDistinct" ? "distinct" : fn, key, ...part },
		),
		count: fn === "avg" ? ask({ give: "count", key, ...part }) : -1,
		currencies:
			money === "carried"
				? [
						ask({ give: "min", key, part: "currency" }),
						ask({ give: "max", key, part: "currency" }),
					]
				: undefined,
	};
}

/** The value of `given` in a row; `undefined` for one of no value. */
function resultOf(
	row: ProviderAggregate,
	given: Given,
	fail: (reason: string) => never,
): unknown {
	const { name, give, key, money } = given;
	if (give === "count") return Number(row.count);
	const value = plainOf(row.give[given.at]);
	if (give === "countDistinct") return Number(value ?? 0);
	if (value === undefined) return undefined;
	if (given.order !== "number") return value;
	const wrong = (what: string) =>
		fail(`"${name}" cannot give the ${give} of "${key}": ${what}.`);
	const sum = decimalOf(value);
	if (sum === undefined) return wrong("it holds a value that is no number");
	let amount: number;
	if (give !== "avg") amount = numberOf(sum);
	else {
		const count = Number(row.give[given.count]);
		amount =
			money === undefined
				? quotientOf(sum, count)
				: Number(roundedQuotientOf(sum, count));
	}
	const exact = given.integer && (give !== "avg" || money !== undefined);
	if (exact ? !Number.isSafeInteger(amount) : !Number.isFinite(amount)) {
		return wrong(
			"the result is larger than a number holds exactly. Ask fewer rows by where, or smaller groups",
		);
	}
	// -0 is no amount.
	amount += 0;
	if (given.currencies === undefined) return amount;
	const [currency, last] = given.currencies.map((at) => row.give[at]);
	if (currency !== last) {
		wrong(
			`it holds amounts in ${currency} and ${last}, which do not add up. Group by { currency: "${key}" }, or ask one currency by where`,
		);
	}
	return { amount, currency };
}

/** The value of `key` of `row`, or the part of the amount it holds. */
function heldBy(
	row: RepositoryData,
	{ key, part }: { readonly key: string; readonly part?: string },
): unknown {
	const value = row[key];
	const held =
		part === undefined || !isPlain(value) ? value : (value as Json)[part];
	return held instanceof Date ? held.toISOString() : (held ?? undefined);
}

/** What tells one value from another: `-0` is 0, and `1` is not `"1"`. */
const identityOf = (value: unknown): string =>
	`${typeof value} ${String(value)}`;

/** One value of a group, as the rows come. */
interface Tally {
	count: number;
	/** `undefined` once a value is no decimal. */
	sum: Decimal | undefined;
	best: unknown;
	readonly seen: Set<string>;
}

/**
 * The groups of `rows`, for a provider that holds them in memory: the rows
 * must match the query already (`rowMatcherOf`).
 */
export function aggregateRows(
	rows: Iterable<RepositoryData>,
	{ by, give, limit }: ProviderAggregation,
): ProviderAggregate[] {
	const groups = new Map<
		string,
		{ count: number; readonly by: unknown[]; readonly tallies: Tally[] }
	>();
	const groupAt = (values: unknown[]) => {
		const id = JSON.stringify(values.map(identityOf));
		let group = groups.get(id);
		if (group === undefined && groups.size < limit) {
			group = {
				count: 0,
				by: values.map((value) => value ?? null),
				tallies: give.map(() => ({
					count: 0,
					sum: ZERO,
					best: undefined,
					seen: new Set(),
				})),
			};
			groups.set(id, group);
		}
		return group;
	};
	if (by.length === 0) groupAt([]);
	for (const row of rows) {
		const group = groupAt(
			by.map((one) => {
				const value = heldBy(row, one);
				if (value === undefined || one.every === undefined) return value;
				return periodOf(value, one.every, one.offsets);
			}),
		);
		if (group === undefined) continue;
		group.count++;
		for (const [at, measure] of give.entries()) {
			const value = heldBy(row, measure);
			if (value === undefined) continue;
			const tally = group.tallies[at] as Tally;
			tally.count++;
			if (measure.give === "sum") {
				const number = decimalOf(value);
				tally.sum = tally.sum && number && plus(tally.sum, number);
			} else if (measure.give === "distinct") tally.seen.add(identityOf(value));
			else if (measure.give !== "count") {
				const order =
					tally.best === undefined ? 0 : compareScalars(value, tally.best);
				if (
					tally.best === undefined ||
					(measure.give === "min" ? order < 0 : order > 0)
				) {
					tally.best = value;
				}
			}
		}
	}
	return [...groups.values()].map(({ count, by: values, tallies }) => ({
		count,
		by: values,
		give: tallies.map((tally, at) => {
			const asked = give[at]?.give;
			if (asked === "count") return tally.count;
			if (asked === "distinct") return tally.seen.size;
			if (tally.count === 0) return null;
			return asked === "sum"
				? tally.sum === undefined
					? "NaN"
					: textOf(tally.sum)
				: tally.best;
		}),
	}));
}
