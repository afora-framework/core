import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import { isBlueprintVariant } from "../blueprint/variant";
import { currentTime } from "../clock";
import { isEncryptedKey } from "../entity/encrypted";
import {
	branchesOf,
	holds,
	normalizedWhere,
	type ParsedWhere,
	parseWhere,
	type WhereReading,
} from "./conditions";
import { InvalidRepositoryQuery } from "./exceptions";
import {
	baseKeyOf,
	fieldAt,
	languageRefusal,
	localizedPathOf,
} from "./localized-path";
import { holdsWords, rankOf } from "./search";
import type {
	ProviderQuery,
	RepositoryOrder,
	RepositoryQuery,
} from "./types/query.interface";
import type {
	AnyRepositoryEntity,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import type { ProviderSearch } from "./types/search.interface";
import { valueAt } from "./value-at";
import {
	compareScalars,
	holdsHalfPair,
	holdsNul,
	isMembership,
	isMissingValue,
	plain,
	sameValue,
} from "./values";

export { isMissingValue, sameValue };

/** The options of a `RepositoryQuery`. */
const QUERY_OPTIONS = [
	"where",
	"orderBy",
	"limit",
	"offset",
	"withDeleted",
	"withExpired",
];

/**
 * Validates query structure and optionally normalizes domain values for
 * storage; `reading` says what of its `where` is not taken as usual.
 */
export function prepareQuery(
	context: Pick<RepositoryContext, "entity" | "name">,
	input: unknown = {},
	map: (key: string, value: unknown) => unknown = (_key, value) => value,
	options: readonly string[] = QUERY_OPTIONS,
	reading: Pick<WhereReading, "equalityOnly" | "unknown"> = {},
): RepositoryQuery {
	const fail = (reason: string): never => {
		throw new InvalidRepositoryQuery({
			source: context.name,
			details: { reason },
		});
	};
	if (!plain(input)) return fail("Expected a query object.");
	for (const key of Object.keys(input))
		if (!options.includes(key)) fail(`Unknown query option "${key}".`);
	const properties = context.entity.blueprint.properties;
	const keyOf = (key: string) => {
		if (Object.hasOwn(properties, key)) return;
		if (localizedPathOf(context.entity, key) !== undefined) return;
		fail(
			languageRefusal(context.entity, key) ?? `Unknown query field "${key}".`,
		);
	};
	for (const name of ["limit", "offset"] as const) {
		const value = input[name];
		if (
			value !== undefined &&
			(typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
		)
			fail(`Expected a nonnegative integer for ${name}.`);
	}
	if (input.withDeleted !== undefined && typeof input.withDeleted !== "boolean")
		fail("Expected withDeleted to be boolean.");
	if (input.withExpired !== undefined && typeof input.withExpired !== "boolean")
		fail("Expected withExpired to be boolean.");
	let where: Record<string, unknown> | undefined;
	if (input.where !== undefined) {
		if (!plain(input.where)) return fail("Expected where to be an object.");
		const read = { ...reading, source: context.name, map };
		const branches = branchesOf(context.entity, input.where, read);
		for (const key of Object.keys(input.where))
			if (key !== "or" || branches === undefined) keyOf(key);
		for (const branch of branches ?? [])
			for (const key of Object.keys(branch)) keyOf(key);
		// Not every database takes a NUL: a repository answers the same on all.
		for (const conditions of [input.where, ...(branches ?? [])])
			for (const [key, value] of Object.entries(conditions)) {
				if (key === "or" && branches !== undefined) continue;
				if (holdsNul(value)) fail(`"${key}" takes a text without a NUL.`);
				// With issues, so that an output answers it as invalid input.
				if (holdsHalfPair(value))
					throw new InvalidRepositoryQuery({
						source: context.name,
						details: {
							reason: `"${key}" takes a text without half a surrogate pair.`,
							issues: [
								{
									code: "invalid_value",
									path: [key],
									message: "Expected a text without half a surrogate pair.",
									source: context.name,
								},
							],
						},
					});
			}
		where = normalizedWhere(context.entity, input.where, read);
	}
	if (input.orderBy !== undefined) {
		if (!Array.isArray(input.orderBy))
			return fail("Expected orderBy to be an array.");
		for (const order of input.orderBy) {
			if (
				!plain(order) ||
				typeof order.key !== "string" ||
				Object.keys(order).some((key) => key !== "key" && key !== "direction")
			)
				return fail("Expected an order with key and optional direction.");
			keyOf(order.key);
			if (isEncryptedKey(context.entity, baseKeyOf(context.entity, order.key)))
				fail(`"${order.key}" is encrypted and cannot be ordered by.`);
			if (
				order.direction !== undefined &&
				order.direction !== "asc" &&
				order.direction !== "desc"
			)
				fail("Expected order direction asc or desc.");
			const field = fieldAt(context.entity, order.key);
			if (
				isBlueprint(field) ||
				isBlueprintList(field) ||
				isBlueprintVariant(field) ||
				recordFieldOf(field)
			)
				fail("Only scalar fields may be ordered.");
		}
	}
	return { ...input, ...(where ? { where } : {}) } as RepositoryQuery;
}

/**
 * Whether the date of `value` is at or before `now`; a missing or unreadable
 * date never expires.
 */
function isExpired(value: unknown, now: number): boolean {
	if (value === undefined || value === null) return false;
	const at =
		value instanceof Date
			? value.getTime()
			: typeof value === "string"
				? Date.parse(value)
				: Number.NaN;
	return !Number.isNaN(at) && at <= now;
}

/** The time of `query.now`, or the current one. */
function nowOf(query: ProviderQuery): number {
	const now = query.now === undefined ? Number.NaN : Date.parse(query.now);
	return Number.isNaN(now) ? currentTime() : now;
}

/** Whether `data` is alive and not expired, as far as `query` asks. */
function isLiveRow(
	data: RepositoryData,
	query: ProviderQuery,
	expiry: string | undefined,
	now: number,
): boolean {
	return (
		(query.withDeleted === true || data.deletedAt === undefined) &&
		(expiry === undefined ||
			query.withExpired === true ||
			!isExpired(data[expiry], now))
	);
}

/**
 * Whether `data` is a row of `query`: alive unless `withDeleted`, not expired
 * by `expiry` (the key of `context.expiry`) unless `withExpired`, and matching
 * `where`, where a missing value (`undefined` or `null`), also inside `in`,
 * matches no row. It reads equality and `in` only: a provider that lists
 * `capabilities.operators` uses `rowMatcherOf`.
 */
export function matchesQuery(
	data: RepositoryData,
	query: ProviderQuery,
	expiry?: string,
	now: number = expiry === undefined ? 0 : nowOf(query),
): boolean {
	return (
		isLiveRow(data, query, expiry, now) &&
		Object.entries(query.where ?? {}).every(([key, value]) =>
			isMembership(value)
				? value.in.some(
						(candidate) =>
							!isMissingValue(candidate) &&
							sameValue(valueAt(data, key), candidate),
					)
				: !isMissingValue(value) && sameValue(valueAt(data, key), value),
		)
	);
}

/**
 * Whether a row is one of `query`, as `matchesQuery` says it, with the
 * operators of `capabilities.operators` and `search` too. The query is read
 * once, for any number of rows.
 */
export function rowMatcherOf(
	{ entity, expiry }: Pick<RepositoryContext, "entity" | "expiry">,
	query: ProviderQuery,
): (row: RepositoryData) => boolean {
	const { all, any } = parseWhere(entity, query.where);
	const now = expiry === undefined ? 0 : nowOf(query);
	const meets = (conditions: ParsedWhere["all"], row: RepositoryData) => {
		for (const [key, condition] of conditions) {
			if (!holds(condition, valueAt(row, key))) return false;
		}
		return true;
	};
	return (row) =>
		isLiveRow(row, query, expiry?.key, now) &&
		meets(all, row) &&
		(any === undefined || any.some((branch) => meets(branch, row))) &&
		(query.search === undefined || holdsWords(row, query.search));
}

/** Where `a` goes relative to `b` in `orders`: missing values first when ascending, last when descending. */
function compareRows(
	orders: readonly RepositoryOrder[],
	a: RepositoryData,
	b: RepositoryData,
): number {
	for (const { key, direction } of orders) {
		const [x, y] = [valueAt(a, key), valueAt(b, key)];
		const [missingX, missingY] = [
			x === undefined || x === null,
			y === undefined || y === null,
		];
		let result =
			missingX || missingY
				? Number(!missingX) - Number(!missingY)
				: compareScalars(x, y);
		if (direction === "desc") result = -result;
		if (result !== 0) return result;
	}
	return 0;
}

/** Sorts `rows` by `query.orderBy`; stable. */
function orderRows(
	rows: readonly RepositoryData[],
	query: RepositoryQuery,
): RepositoryData[] {
	const orders = query.orderBy ?? [];
	return [...rows].sort((a, b) => compareRows(orders, a, b));
}

/** `rows`, those that answer `search` best first and ties by id. */
function rankRows(
	rows: readonly RepositoryData[],
	search: ProviderSearch,
): RepositoryData[] {
	const byId = [{ key: "id" }] as const;
	return rows
		.map((row) => ({ row, rank: rankOf(row, search) }))
		.sort((a, b) => b.rank - a.rank || compareRows(byId, a.row, b.row))
		.map(({ row }) => row);
}

/** The rows that come strictly after the values of `after`, one for each order. */
function rowsAfter(
	rows: readonly RepositoryData[],
	orders: readonly RepositoryOrder[],
	after: readonly unknown[],
): RepositoryData[] {
	const position = Object.fromEntries(
		orders.map(({ key }, index) => [key, after[index]]),
	);
	return rows.filter((row) => compareRows(orders, row, position) > 0);
}

/** The rows of `group` of a query: the first ones of each value of its key, or how many there are. */
function groupRows(
	rows: readonly RepositoryData[],
	{ key, limit, count }: NonNullable<ProviderQuery["group"]>,
): RepositoryData[] {
	const seen = new Map<unknown, number>();
	const first = rows.filter((row) => {
		const held = seen.get(row[key]) ?? 0;
		seen.set(row[key], held + 1);
		return limit === undefined || held < limit;
	});
	return count === true
		? [...seen].map(([group, count]) => ({ group, count }))
		: first;
}

/**
 * The rows of `query` after ordering, `after`, offset and limit. Without
 * `entity`, its `where` is read as `matchesQuery` does: equality and `in` only.
 */
export function selectRows(
	rows: Iterable<RepositoryData>,
	query: ProviderQuery,
	expiry?: string,
	entity?: AnyRepositoryEntity,
): RepositoryData[] {
	const now = expiry === undefined ? 0 : nowOf(query);
	const matches =
		entity === undefined
			? (data: RepositoryData) => matchesQuery(data, query, expiry, now)
			: rowMatcherOf(
					{
						entity,
						...(expiry === undefined ? {} : { expiry: { key: expiry } }),
					},
					query,
				);
	const found = [...rows].filter(matches);
	const ordered =
		query.search === undefined || entity === undefined
			? orderRows(found, query)
			: rankRows(found, query.search);
	const matched =
		query.after === undefined
			? ordered
			: rowsAfter(ordered, query.orderBy ?? [], query.after);
	if (query.group !== undefined) return groupRows(matched, query.group);
	const start = query.offset ?? 0;
	return matched.slice(
		start,
		query.limit === undefined ? undefined : start + query.limit,
	);
}
