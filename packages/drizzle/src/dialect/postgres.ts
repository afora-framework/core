import { sql } from "drizzle-orm";
import {
	bigint,
	boolean,
	doublePrecision,
	getTableConfig,
	index,
	jsonb,
	pgTable,
	text,
	uniqueIndex,
} from "drizzle-orm/pg-core";
import type { TableConfig } from "../create-table";
import { vectorOf } from "../words";
import type { SqlDialect } from ".";
import { sqliteDialect } from "./sqlite";

/** Whether a column is text, which `COLLATE "C"` applies to. */
const isPgText = (column: unknown): boolean =>
	/^Pg(Text|Varchar|Char)/.test((column as { columnType: string }).columnType);

/**
 * The tail of an index that serves an `orderBy` as the provider asks for it
 * (`orderOf` in provider.ts): the key ascending with missing values first
 * (read backwards it is descending with them last), then the id. Text is
 * bytewise, `COLLATE "C"`, as in the query; other types carry no collation. A
 * collated key is an expression, whose order drizzle-kit writes as it is
 * given. The id is never missing, so it is ordered without saying where
 * missing values go, in the query too.
 */
function orderedColumns(key: unknown, id: unknown): unknown[] {
	const last = isPgText(id)
		? (id as { op(value: string): unknown }).op('COLLATE "C"')
		: id;
	// The key can be the id itself (the same column object): once is enough.
	if (key === id) return [last];
	const ordered = (column: unknown) =>
		(column as { asc(): { nullsFirst(): unknown } }).asc().nullsFirst();
	// `.op()` writes the collation as the operator class of the column, which
	// drizzle-kit reads back as the same index; a `sql` expression would read
	// back as a plain column, and `push` would drop and recreate it on each run.
	const head = isPgText(key)
		? (ordered(key) as { op(value: string): unknown }).op(
				'COLLATE "C" ASC NULLS FIRST',
			)
		: ordered(key);
	return [head, last];
}

export const postgresDialect: SqlDialect = {
	name: "postgres",
	quote: (identifier) => sqliteDialect.quote(identifier),
	literal: (value) => sqliteDialect.literal(value),
	booleanLiteral: (value) => String(value),
	bytesLiteral: (hex) => `'\\x${hex}'`,
	tableConfig: (table) =>
		getTableConfig(table as never) as unknown as TableConfig,
	uniqueConstraints: true,
	alterForeignKeys: true,
	enumTypes: true,
	generatedMode: () => "stored",
	/*
	 * The operator class of an index of `drizzleTableOf` holds its collation and
	 * its whole order (`COLLATE "C" ASC NULLS FIRST`), which is not written
	 * twice.
	 */
	orderOf(key) {
		const { order = "asc", nulls, opClass } = key.indexConfig ?? {};
		const operator = opClass === undefined ? "" : ` ${opClass}`;
		if (/\s(ASC|DESC|NULLS (FIRST|LAST))$/i.test(operator)) return operator;
		const direction = order === "desc" ? " DESC" : "";
		// What Postgres does without it: last ascending, first descending.
		const usual = order === "desc" ? "first" : "last";
		return nulls === undefined || nulls === usual
			? `${operator}${direction}`
			: `${operator}${direction} NULLS ${nulls.toUpperCase()}`;
	},
	using: (method) => ` USING ${method ?? "btree"}`,
	column(kind, name) {
		switch (kind) {
			case "text":
				return text(name);
			case "integer":
				return bigint(name, { mode: "number" });
			case "real":
				return doublePrecision(name);
			case "boolean":
				return boolean(name);
			case "json":
				return jsonb(name);
		}
	},
	serialColumn: (name) =>
		bigint(name, { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
	table: (name, columns, extra) => pgTable(name, columns, extra as never),
	index: (name) => index(name),
	uniqueIndex: (name) => uniqueIndex(name),
	// The order the provider asks for, so that the index serves it.
	orderedIndex(name, equal, order) {
		const tail =
			order === undefined
				? []
				: order.expression
					? [
							sql`${order.value} ASC NULLS FIRST`,
							// The id alone, as `orderedColumns` writes it for a key that is it.
							...orderedColumns(order.id, order.id),
						]
					: orderedColumns(order.value, order.id);
		return index(name).on(...([...equal, ...tail] as [never, ...never[]]));
	},
	searchStatements: () => [],
	searchIsIndex: true,
	searchIndexes: (name, columns, language) =>
		columns.length === 0
			? []
			: [index(name).using("gin", vectorOf(columns, language) as never)],
};
