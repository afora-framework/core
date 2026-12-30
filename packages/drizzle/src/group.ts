import type { RepositoryData } from "@afora/core/adapters";
import { type Column, type SQL, sql } from "drizzle-orm";
import type { SqlDialect } from "./dialect";
import type { DrizzleTable } from "./provider";

/** What a query reads by the values of one key: `ProviderQuery.group`, on any version of `@afora/core`. */
export interface QueryGroup {
	readonly key: string;
	readonly limit?: number;
	readonly count?: true;
}

/** The columns of the rows a `group` with `count` gives. */
export const countedBy = (selected: Column | SQL) => ({
	group: selected,
	count: sql<number>`count(*)`,
});

/** A row of `countedBy`: Postgres gives a count as text. */
export const countOf = (row: RepositoryData): RepositoryData => ({
	...row,
	count: Number(row.count),
});

/**
 * The rows of `table` that match `where` and are, in `orderBy`, among the
 * first `limit` of those with the same value of `column`: a window over the
 * same rows, in the statement that reads them.
 */
export function firstOfEach(
	dialect: SqlDialect,
	table: DrizzleTable,
	id: Column,
	column: Column,
	limit: number,
	where: SQL | undefined,
	orderBy: readonly SQL[],
): SQL {
	const matching = where === undefined ? sql`` : sql` WHERE ${where}`;
	const [own, position, ranked] = [
		"afora_id",
		"afora_position",
		"afora_ranked",
	].map((name) => sql.raw(dialect.quote(name)));
	const of = dialect.grouping?.(column) ?? column;
	return sql`${id} IN (SELECT ${own} FROM (SELECT ${id} AS ${own}, ROW_NUMBER() OVER (PARTITION BY ${of} ORDER BY ${sql.join([...orderBy], sql`, `)}) AS ${position} FROM ${table}${matching}) AS ${ranked} WHERE ${position} <= ${limit})`;
}
