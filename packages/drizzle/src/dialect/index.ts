/*
 * One object per SQL dialect (#681): whatever differs between them is asked of
 * it, so no caller tells the dialects apart.
 */
import { type Column, getTableColumns } from "drizzle-orm";
import type { DdlDialect, TableConfig } from "../create-table";
import type { DrizzleTable } from "../provider";
import type { ColumnKind, DrizzleDialect } from "../table";
import { postgresDialect } from "./postgres";
import { sqliteDialect } from "./sqlite";

/** A column builder of either dialect. */
// biome-ignore lint/suspicious/noExplicitAny: the builders share no type
export type Builder = any;

export interface SqlDialect {
	readonly name: DrizzleDialect;
	/** A SQL identifier. */
	quote(identifier: string): string;
	/** A text as a literal of DDL, which binds no value. */
	literal(value: string): string;
	booleanLiteral(value: boolean): string;
	/** The bytes written as `hex`. */
	bytesLiteral(hex: string): string;
	tableConfig(table: DrizzleTable): TableConfig;
	/**
	 * Whether a unique key is a constraint of its table, written in it; else it
	 * is a unique index.
	 */
	readonly uniqueConstraints: boolean;
	/** Whether a foreign key is added once every table is there. */
	readonly alterForeignKeys: boolean;
	/** Whether an enum column is of a type of its own, which DDL does not create. */
	readonly enumTypes: boolean;
	/** How a generated column is kept, given what it declares. */
	generatedMode(declared: "virtual" | "stored" | undefined): string;
	/** What follows a column of an index, from its `indexConfig`. */
	orderOf(key: {
		readonly indexConfig?: {
			readonly order?: "asc" | "desc";
			readonly nulls?: "first" | "last";
			readonly opClass?: string;
		};
	}): string;
	/** The method of an index, written after its table. */
	using(method: string | undefined): string;

	/** The column of a kind, as `drizzleTableOf` declares it. */
	column(kind: ColumnKind, name: string): Builder;
	/** The `id` the database assigns. */
	serialColumn(name: string): Builder;
	table(
		name: string,
		columns: Record<string, Builder>,
		extra: (table: Record<string, unknown>) => unknown[],
	): DrizzleTable;
	index(name: string): Builder;
	uniqueIndex(name: string): Builder;
	/**
	 * An index on the columns of `equal` then on `order`, the value of the key
	 * read in order and the `id` of the table.
	 */
	orderedIndex(
		name: string,
		equal: readonly unknown[],
		order?: {
			readonly value: unknown;
			/** Whether `value` is an expression and no column. */
			readonly expression: boolean;
			readonly id: unknown;
		},
	): unknown;
	/** The statements that make the search of a table beside its indexes. */
	searchStatements(
		table: DrizzleTable,
		columns: Readonly<Record<string, Column>>,
		ddl: DdlDialect,
	): string[];
	/** Whether the search of a table is one of its indexes. */
	readonly searchIsIndex: boolean;
	/** The indexes of the table that serve its search. */
	searchIndexes(
		name: string,
		columns: readonly unknown[],
		language: string | undefined,
	): unknown[];
}

const named: Readonly<Record<DrizzleDialect, () => SqlDialect>> = {
	sqlite: () => sqliteDialect,
	postgres: () => postgresDialect,
};

/** The dialect of a name `drizzleTableOf` takes; `undefined` for any other. */
export const dialectNamed = (name: unknown): SqlDialect | undefined =>
	typeof name === "string" && Object.hasOwn(named, name)
		? named[name as DrizzleDialect]()
		: undefined;

/** The dialect of the columns of a table: that of Postgres, or SQLite. */
export const dialectOfColumns = (columns: readonly Column[]): SqlDialect =>
	columns.some((column) => column.columnType.startsWith("Pg"))
		? postgresDialect
		: sqliteDialect;

export const dialectOfTable = (table: DrizzleTable): SqlDialect =>
	dialectOfColumns(Object.values(getTableColumns(table)));
