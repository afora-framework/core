/*
 * One object per SQL dialect (#681): whatever differs between them is asked of
 * it, so no caller tells the dialects apart.
 */
import type { ProviderGroup, ProviderMeasure } from "@afora/core/adapters";
import { type Column, getTableColumns, type SQL } from "drizzle-orm";
import type { DdlDialect, TableConfig, TableIndex } from "../create-table";
import type { JsonReader } from "../json-column";
import type { LanguageKind } from "../localized";
import type { DrizzleTable } from "../provider";
import type { SearchOfTable } from "../scope-registry";
import type { ColumnKind, DrizzleDialect } from "../table";
import { isMysqlDatabase, mysqlDialect, type textLengthsOf } from "./mysql";
import { postgresDialect } from "./postgres";
import { sqliteDialect } from "./sqlite";

/** A column builder of any dialect. */
// biome-ignore lint/suspicious/noExplicitAny: the builders share no type
export type Builder = any;

/** What a string is, for a dialect whose column says it. */
export interface TextShape {
	readonly format?: string | undefined;
	/** The characters the column takes; any number without it. */
	readonly length?: number | undefined;
}

/** A comparison of an order. */
type Comparison = ">" | ">=" | "<" | "<=";

/** The exact sum of `list`, numbers or the text of decimals, as the text of a decimal. */
export type AddUp = (list: readonly (number | string)[]) => string;

/** The sum of a measure: the fields it selects and how a row of them is read. */
interface SumStatement {
	/** The text of each field, by name. */
	readonly fields: Readonly<Record<string, string>>;
	read(row: Readonly<Record<string, unknown>>): unknown;
}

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
	/**
	 * Whether the indexes and unique keys of a new table are written in its
	 * `CREATE TABLE`, so that the statement makes all of them or nothing.
	 */
	readonly inlineIndexes: boolean;
	/** The name of an index or a constraint, as the database takes it. */
	madeName(name: string): string;
	/** What follows the primary key of a column the database numbers. */
	readonly autoIncrement: string;
	/** What follows `DEFAULT` for `column`, whose literal is `literal`. */
	defaultClause(column: Column, literal: string): string;
	/**
	 * Where an index leaves no row out: a generated column that marks the rows
	 * whose `folded` text is still to be filled from `source`, to be indexed.
	 */
	readonly pendingColumn?: (
		name: string,
		source: string,
		folded: string,
	) => Builder;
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

	/** Whether `drizzleTableOf` takes an index with `search`. */
	readonly hasSearch: boolean;
	/** Whether an index may be on an expression, as that of a localized field is. */
	readonly indexesExpressions: boolean;
	/** The lengths of the text columns, where an index needs one (see `textLengthsOf`). */
	readonly textLengths?: typeof textLengthsOf;
	/** The column of a kind, as `drizzleTableOf` declares it. */
	column(kind: ColumnKind, name: string, shape?: TextShape): Builder;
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

	// The queries and writes of the provider.

	/** Sends a statement that reads no row. */
	// biome-ignore lint/suspicious/noExplicitAny: a database or a transaction
	run(exec: any, query: SQL): unknown;
	/** What a read of `column` selects. */
	selection(column: Column, ddl: DdlDialect, json: JsonReader): Column | SQL;
	/** A column as an order compares it: text by code point. */
	collated(column: Column): SQL;
	/**
	 * What `column` is grouped by, where grouping it as it is would take texts
	 * that differ for the same.
	 */
	readonly grouping?: (column: Column) => SQL | undefined;
	/**
	 * Whether a server that sorts only the start of a long value sorts all of
	 * `column` (MariaDB).
	 */
	readonly sortsWhole?: (column: Column) => boolean;
	/** Whether `column` holds a date and time, which is no text to look in. */
	readonly holdsDates?: (column: Column) => boolean;
	/** What orders the rows that tie, `id` being the column of the id. */
	tie(id: Column): SQL;
	/**
	 * Whether the id is ordered without saying where missing values go, and ends
	 * the order.
	 */
	readonly plainIdOrder: boolean;
	/** Whether a row can hold this text. */
	holdsText(text: string): boolean;
	/** Whether a column is compared as a text, byte for byte. */
	comparesText(column: Column): boolean;
	/** `column` equals the text `value`, byte for byte. */
	equalBytes(column: Column, value: string): SQL;
	/**
	 * Whether the server, its session and the columns of a table are checked
	 * before an operation.
	 */
	readonly needsChecks?: true;
	/** Whether a value written is checked against its column before the statement. */
	readonly checksWrites?: true;
	/**
	 * Whether the provider begins the transactions and savepoints itself, at
	 * READ COMMITTED, and not those of Drizzle.
	 */
	readonly ownsTransactions?: true;
	/**
	 * Whether an operation of a transaction has the connection to itself: after
	 * a deadlock, one already on its way would be committed by itself.
	 */
	readonly operationsRunAlone?: true;
	/**
	 * A column of text read byte for byte, whatever its collation, where an
	 * equality says it beside the plain one.
	 */
	readonly bytes?: (column: Column) => SQL;
	/** Told that the collation of `column` takes texts that differ for the same. */
	readonly markLoose?: (column: Column) => void;
	/** Refuses the session of `exec` when what it writes could not be relied on. */
	readonly assertSession?: (
		// biome-ignore lint/suspicious/noExplicitAny: a database or a transaction
		exec: any,
	) => Promise<unknown>;
	/**
	 * The column of a text compared by code point with `value`, `stored` as the
	 * column takes it; `plain` is the comparison of the column as it is.
	 */
	comparedText(
		column: Column,
		operator: Comparison,
		value: unknown,
		stored: unknown,
		plain: () => SQL,
	): SQL;
	/** A column as the text `contains` looks in. */
	asText(column: Column): SQL;
	/** Whether `text` holds `value`. */
	contains(text: SQL, value: string): SQL;
	/** The value of `language` in the JSON of a localized `column`. */
	languageValue(column: unknown, language: string, kind: LanguageKind): SQL;
	/** A boolean of a language as it is compared. */
	boundBoolean(value: boolean): boolean | number;
	/** Whether a transaction holds rows it read, by locking them. */
	readonly rowLocks: boolean;
	/** `builder`, holding the rows it reads, where the database locks rows. */
	// biome-ignore lint/suspicious/noExplicitAny: a query builder
	hold(builder: any, strength: "update" | "no key update"): any;
	/** Where the catalog lists what searches a table, and the rows named `names`. */
	searchCatalog(names: readonly string[]): {
		readonly from: SQL;
		readonly where: SQL;
	};
	/** Whether a write gives the rows it wrote (`RETURNING`). */
	readonly returning: boolean;
	/** Whether an order says where missing values go (`NULLS FIRST` and `LAST`). */
	readonly placesNulls: boolean;
	/**
	 * Whether `value` is of the kind `column` holds, for a database that would
	 * turn any other into one of it, or write an object into the statement.
	 */
	readonly bindable?: (column: Column, value: unknown) => boolean;
	/** Whether a write may bind `value` to `column`: the same, of what it sends. */
	readonly writable?: (column: Column, value: unknown) => boolean;
	/** `column`, a JSON one, holds `value`, whatever the order of its keys. */
	readonly equalJson?: (
		column: Column,
		value: unknown,
		mariadb: boolean,
	) => SQL;
	/** The name of the index a unique violation names; `undefined` for any other error. */
	readonly duplicateIndex?: (cause: {
		readonly code: string;
		readonly message: string;
	}) => string | undefined;
	/** What a search is called in a message. */
	readonly searchNoun: string;
	/**
	 * Whether an insert that conflicts on the id may meet another unique index
	 * first.
	 */
	readonly conflictOnIdOnly: boolean;
	/**
	 * Whether a statement that fails aborts its transaction, whose `COMMIT` is
	 * then no error.
	 */
	readonly abortsTransaction: boolean;

	// `aggregate`.

	/** A part of an amount kept in the JSON of `column`. */
	amountPart(column: Column, part: "amount" | "currency"): SQL;
	/** The value of a column as it is grouped and counted. */
	grouped(column: Column, isText: boolean): SQL;
	/** The second (since 1970) of a date (`dateOnly`), or of a date and time. */
	secondOf(column: Column, dateOnly: boolean): SQL;
	/** The period that holds the second `local`, as `periodOf` writes it. */
	period(every: ProviderGroup["every"], local: string): string;
	/** One text after another, where `||` is not that. */
	readonly joined?: (first: string, second: string) => string;
	/** The sum of `value`, selected as `name`; `refuse` is told why it cannot. */
	sumOf(
		name: string,
		value: string,
		measure: ProviderMeasure,
		addUp: AddUp,
		refuse: (reason: string) => never,
	): SumStatement;

	// `migrate` and the names of a database.

	/**
	 * Whether DDL runs in a transaction, so that a run that stops leaves the
	 * database as it was. Where it commits by itself, each statement of a plan
	 * leaves a state the next run goes on from.
	 */
	readonly transactionalDdl: boolean;
	/** The statement of a unique index; the names are quoted. */
	addUniqueIndex(name: string, table: string, columns: string): string;
	/** The statement that drops an index of `table`; the names are quoted. */
	dropIndex(name: string, table: string): string;
	/** The type of a column of folded text added to a table, `column` being its declaration. */
	addedTextType(column: Column): string;
	/** Whether `index` is one over the rows whose text is still to be kept. */
	marksPending(index: TableIndex): boolean;
	/** What follows the name of the generated column of `pendingColumn` in DDL. */
	readonly pendingDefinition?: (source: string, folded: string) => string;
	/** The journal, where it is not the one of SQLite and Postgres. */
	readonly journal?: {
		/** The type of a column of the journal. */
		type(key: string): string;
		/** Records an entry, the last of its entity; `values` are in the order of `columns`. */
		record(
			// biome-ignore lint/suspicious/noExplicitAny: a database or a transaction
			db: any,
			table: string,
			columns: readonly string[],
			values: readonly unknown[],
		): Promise<unknown>;
	};
	/**
	 * Runs `work`, the only one on the database to hold this lock, which goes
	 * with its connection; where DDL does not wait for another migration.
	 */
	readonly migrationLock?: <Result>(
		// biome-ignore lint/suspicious/noExplicitAny: a database of the dialect
		db: any,
		work: (
			// biome-ignore lint/suspicious/noExplicitAny: a database of the dialect
			held: any,
		) => Promise<Result>,
	) => Promise<Result>;
	/**
	 * The foreign keys `table` has in the database, where a run that stops can
	 * leave a table without those it declares.
	 */
	readonly existingForeignKeys?: (
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		table: string,
	) => Promise<
		{ readonly columns: readonly string[]; readonly target: string }[]
	>;

	/** An identifier as the database keeps it. */
	storedName(name: string): string;
	/** A name as the database compares it. */
	foldName(name: string): string;
	/** Whether dropping a column drops the indexes on it too. */
	readonly dropsIndexesOfColumn: boolean;
	/** The type of the name of a counter of sequences, its primary key. */
	readonly counterKeyType: string;
	/** The type of the value of a counter of sequences. */
	readonly counterType: string;
	/** What a statement reads, as the driver gives it (see `rowsOf`). */
	// biome-ignore lint/suspicious/noExplicitAny: a database or a transaction
	read(db: any, query: SQL): unknown;
	/** The current schema, for a database that has schemas. */
	readonly currentSchema: SQL | undefined;
	/**
	 * The SQL names of the columns `table` has in the database, in `schema` or,
	 * without one, in the current one.
	 */
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	existingColumns(db: any, table: string, schema?: string): Promise<string[]>;
	/**
	 * The columns of text of `table` that a statement can write, by name, with
	 * whether each may be null: what the folded text and the words are kept in.
	 */
	textColumns(
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		table: string,
		schema?: string,
	): Promise<ReadonlyMap<string, boolean>>;
	/**
	 * The SQL type of each column of `table`, by name as compared: only where a
	 * unique key over a column of another type would not be the one declared.
	 */
	readonly columnTypes?: (
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		table: string,
		schema?: string,
	) => Promise<ReadonlyMap<string, string>>;
	/** The names the tables and the indexes of the current schema have. */
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	namesTaken(db: any): Promise<string[]>;
	/** The indexes of `table`, in `schema` or, without one, in the current one. */
	existingIndexes(
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		table: string,
		schema?: string,
	): Promise<TableIndex[]>;
	/**
	 * The other schema a name without one resolves to, when the current schema
	 * has no such table.
	 */
	// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
	schemaElsewhere(db: any, name: string): Promise<string | undefined>;
	/** Runs `statements` of DDL in one transaction, telling which one runs. */
	applyDdl(
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		statements: readonly string[],
		running: (statement: string | undefined) => void,
	): Promise<void>;

	// Full-text search.

	/** What the names of the search of a table start with. */
	searchPrefix(table: string): string;
	/** What the digest in the name of a search is of. */
	searchDigested(
		table: string,
		columns: readonly string[],
		language: string | undefined,
	): unknown;
	/** The names of what is made for the search `name`. */
	searchObjects(name: string): readonly string[];
	/** The rows that hold every one of `words`, and their order, best first. */
	searchQuery(
		search: SearchOfTable,
		id: Column,
		columns: readonly Column[],
		words: readonly string[],
	): { readonly matching: SQL; readonly order: SQL };
	/**
	 * The names of the searches the database has over `table` that are not
	 * `declared`, and whether the one it declares lacks something. One is afora's
	 * by what it is made of, and not by its name alone.
	 */
	searchesOf(
		// biome-ignore lint/suspicious/noExplicitAny: dialect specific database
		db: any,
		table: DrizzleTable,
		indexes: readonly string[],
		declared: ReadonlySet<string>,
	): Promise<{ readonly lacking: boolean; readonly stale: string[] }>;
}

/**
 * The rows of a query, whatever the driver gives. Some give a row as an array
 * (`sqlite-proxy`): `names` has the columns of the query, in their order.
 */
export function rowsOf(
	result: unknown,
	names: readonly string[],
): Record<string, unknown>[] {
	const rows = Array.isArray(result)
		? result
		: (result as { rows?: unknown } | undefined)?.rows;
	if (!Array.isArray(rows)) return [];
	return rows.map((row) =>
		Array.isArray(row)
			? Object.fromEntries(names.map((name, index) => [name, row[index]]))
			: row,
	);
}

const named: Readonly<Record<DrizzleDialect, () => SqlDialect>> = {
	sqlite: () => sqliteDialect,
	postgres: () => postgresDialect,
	mysql: () => mysqlDialect,
};

/** The dialect of a name `drizzleTableOf` takes; `undefined` for any other. */
export const dialectNamed = (name: unknown): SqlDialect | undefined =>
	typeof name === "string" && Object.hasOwn(named, name)
		? named[name as DrizzleDialect]()
		: undefined;

/** The dialect of the columns of a table: that of MySQL or Postgres, or SQLite. */
export const dialectOfColumns = (columns: readonly Column[]): SqlDialect => {
	const of = (prefix: string) =>
		columns.some((column) => column.columnType.startsWith(prefix));
	if (of("MySql")) return mysqlDialect;
	return of("Pg") ? postgresDialect : sqliteDialect;
};

/**
 * The dialect of a database or a transaction. MySQL is asked first: it runs a
 * statement with `execute` as Postgres does, which SQLite does not have.
 */
export const dialectOfDb = (db: unknown): SqlDialect => {
	if (isMysqlDatabase(db)) return mysqlDialect;
	return typeof (db as { readonly execute?: unknown }).execute === "function"
		? postgresDialect
		: sqliteDialect;
};

export const dialectOfTable = (table: DrizzleTable): SqlDialect =>
	dialectOfColumns(Object.values(getTableColumns(table)));
