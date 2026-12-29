import {
	getTableConfig,
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { TableConfig } from "../create-table";
import { searchStatementsOf } from "../words";
import type { SqlDialect } from ".";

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
};
