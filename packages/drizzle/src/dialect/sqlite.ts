import { getTableName, inArray, sql } from "drizzle-orm";
import {
	getTableConfig,
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { columnNameOf, type TableConfig } from "../create-table";
import { searchStatementsOf } from "../words";
import type { SqlDialect } from ".";

/** The first and the second half of a sum of integers, that no number of rows overflows. */
const HALF = 4_294_967_296n;

export const sqliteDialect: SqlDialect = {
	name: "sqlite",
	quote: (identifier) => `"${identifier.replaceAll('"', '""')}"`,
	literal: (value) => `'${value.replaceAll("'", "''")}'`,
	booleanLiteral: (value) => (value ? "1" : "0"),
	bytesLiteral: (hex) => `X'${hex}'`,
	tableConfig: (table) =>
		getTableConfig(table as never) as unknown as TableConfig,
	uniqueConstraints: false,
	alterForeignKeys: false,
	enumTypes: false,
	generatedMode: (declared) => declared ?? "virtual",
	orderOf: () => "",
	using: () => "",
	column(kind, name) {
		switch (kind) {
			case "text":
				return text(name);
			case "integer":
				return integer(name);
			case "real":
				return real(name);
			case "boolean":
				return integer(name, { mode: "boolean" });
			case "json":
				return text(name, { mode: "json" });
		}
	},
	serialColumn: (name) => integer(name).primaryKey({ autoIncrement: true }),
	table: (name, columns, extra) => sqliteTable(name, columns, extra as never),
	index: (name) => index(name),
	uniqueIndex: (name) => uniqueIndex(name),
	orderedIndex: (name, equal, order) =>
		index(name).on(
			...([...equal, ...(order === undefined ? [] : [order.value])] as [
				never,
				...never[],
			]),
		),
	searchStatements: (table, columns, ddl) =>
		searchStatementsOf(table, columns, ddl),
	// It is no index of the table: `searchStatements` makes it.
	searchIsIndex: false,
	searchIndexes: () => [],
	run: (exec, query) => exec.run(query),
	/*
	 * Drizzle names the columns of a read of one table without it, and SQLite
	 * reads a quoted name no column has as a text: `"mood"` would give the value
	 * "mood" in every row. With its table, a column that is missing is an error,
	 * as on Postgres. It is written once, as every read uses it, and a `numeric`
	 * read as a `bigint` comes as text, as Drizzle reads it: the driver would
	 * round it.
	 */
	selection(column, ddl) {
		const name = `${sqliteDialect.quote(getTableName(column.table))}.${sqliteDialect.quote(columnNameOf(column, ddl))}`;
		return sql
			.raw(
				column.columnType === "SQLiteNumericBigInt"
					? `cast(${name} as text)`
					: name,
			)
			.mapWith(column);
	},
	collated: (column) => sql`${column}`,
	// The order the rows were inserted in.
	tie: () => sql`rowid`,
	plainIdOrder: false,
	holdsText: () => true,
	comparesText: () => true,
	// The binary collation, so that a `NOCASE` column compares exactly.
	equalBytes: (column, value) =>
		sql`${column} = ${sql.param(value, column)} COLLATE BINARY`,
	comparedText: (column, operator, _value, stored) =>
		sql`${column} ${sql.raw(operator)} ${sql.param(stored, column)} COLLATE BINARY`,
	asText: (column) => sql`${column}`,
	contains: (text, value) => sql`instr(${text}, ${value}) > 0`,
	languageValue: (column, language) =>
		sql`json_extract(${column}, ${sql.raw(`'$."${language}"'`)})`,
	boundBoolean: (value) => Number(value),
	// Its transactions run one at a time.
	rowLocks: false,
	hold: (builder) => builder,
	searchCatalog: (names) => ({
		from: sql`sqlite_master`,
		where: inArray(sql`name`, names),
	}),
	searchNoun: "FTS5 table",
	conflictOnIdOnly: false,
	abortsTransaction: false,
	amountPart: (column, part) =>
		sql`json_extract(${column}, ${sql.raw(`'$.${part}'`)})`,
	grouped: (column) =>
		column.dataType === "string"
			? sql`${column} COLLATE BINARY`
			: sql`${column}`,
	secondOf(column) {
		if (column.dataType !== "date")
			return sql`CAST(strftime('%s', ${column}) AS integer)`;
		return (column as { readonly mode?: string }).mode === "timestamp_ms"
			? sql`(${column} - ((${column} % 1000) + 1000) % 1000) / 1000`
			: sql`${column}`;
	},
	period(every, local) {
		const format = (pattern: string, moved = "") =>
			`strftime('${pattern}', ${local}, 'unixepoch'${moved})`;
		switch (every) {
			case "hour":
				return format("%Y-%m-%dT%H:00:00");
			case "week":
				return format("%Y-%m-%d", ", 'weekday 0', '-6 days'");
			case "month":
				return format("%Y-%m");
			case "year":
				return format("%Y");
			default:
				return format("%Y-%m-%d");
		}
	},
	// SQLite has no decimals: integers in two halves, floats added here.
	sumOf(name, value, { integer: whole }, addUp) {
		if (whole)
			return {
				fields: {
					[`${name}h`]: `CAST(sum(${value} >> 32) AS text)`,
					[`${name}l`]: `CAST(sum(${value} & 4294967295) AS text)`,
				},
				read(row) {
					const [high, low] = [row[`${name}h`], row[`${name}l`]] as string[];
					return high === null || high === undefined
						? null
						: String(BigInt(high) * HALF + BigInt(low as string));
				},
			};
		return {
			fields: {
				[name]: `group_concat(CASE WHEN ${value} IS NOT NULL THEN printf('%!.17g', ${value}) END)`,
			},
			read: (row) =>
				typeof row[name] === "string"
					? addUp((row[name] as string).split(",").map(Number))
					: null,
		};
	},
};
