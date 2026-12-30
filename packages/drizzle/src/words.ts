import { InvalidRepositoryQuery } from "@afora/core";
import type { ProviderSearch } from "@afora/core/adapters";
import { type Column, getTableName, type SQL } from "drizzle-orm";
import { columnNameOf, type DdlDialect } from "./create-table";
import type { SqlDialect } from "./dialect";
import { sqliteDialect } from "./dialect/sqlite";
import type { DrizzleTable, Mapping } from "./provider";
import { searchOfTable } from "./scope-registry";

/*
 * Full-text search (#662). The table keeps the words of each key searched in a
 * column of its own, written with the value by every write path. On Postgres a
 * GIN index is over their `tsvector`; on SQLite an FTS5 table follows them by
 * triggers, so a transaction rolled back takes both back.
 *
 * The names carry what is searched: with other keys or another language the
 * index is another one, which `migrate` makes, taking the old one away.
 */

/** A digest of `value` in eight letters, to tell declarations apart. */
function digestOf(value: unknown): string {
	let hash = 0x811c9dc5;
	for (const char of JSON.stringify(value))
		hash = Math.imul(hash ^ (char.codePointAt(0) as number), 0x01000193);
	return (hash >>> 0).toString(16).padStart(8, "0");
}

/** The SQL name of the column with the words of the column `name`. */
export const wordsNameOf = (name: string): string => `${name}_words`;

/**
 * The name of the search of `table` over the `columns` of words, which ends in
 * a digest of what tells it apart from another.
 */
export const searchNameOf = (
	table: string,
	columns: readonly string[],
	engine: SqlDialect,
	language?: string,
): string =>
	`${engine.searchPrefix(table)}${digestOf(engine.searchDigested(table, columns, language))}`;

/** Whether `name` is of a search of `table`, of these keys or of others. */
export const isSearchName = (
	name: string,
	table: string,
	engine: SqlDialect,
): boolean => {
	const prefix = engine.searchPrefix(table);
	return (
		name.startsWith(prefix) && /^[0-9a-f]{8}$/.test(name.slice(prefix.length))
	);
};

/** The names of what follows a table of SQLite to search it. */
export const triggersOf = (name: string) =>
	(["insert", "update", "delete"] as const).map((event) => ({
		event,
		name: `${name}_${event}`,
	}));

/**
 * The names of what searches `table`: its index on Postgres, its tables and
 * triggers on SQLite; none when it has no search.
 */
export function searchObjectsOf(
	table: DrizzleTable,
	engine: SqlDialect,
): string[] {
	const search = searchOfTable.get(table);
	return search === undefined ? [] : [...engine.searchObjects(search.name)];
}

/**
 * The statements that make the search of a SQLite `table`, over the rows it
 * has: the FTS5 table, the number of each row in it (a `rowid` may change when
 * the file is compacted) and the triggers that follow the table. The words
 * come already split, so the tokenizer only takes them apart at the spaces.
 */
export function searchStatementsOf(
	table: DrizzleTable,
	columns: Readonly<Record<string, Column>>,
	dialect: DdlDialect,
): string[] {
	const search = searchOfTable.get(table);
	if (search === undefined) return [];
	const { quote } = sqliteDialect;
	const own = quote(getTableName(table));
	const id = columns.id as Column;
	const idName = quote(columnNameOf(id, dialect));
	const words = [...search.columns.values()].map((property) =>
		quote(columnNameOf(columns[property] as Column, dialect)),
	);
	const [found, ids] = [quote(search.name), quote(`${search.name}_ids`)];
	const list = words.join(", ");
	const valuesOf = (row: string) =>
		words.map((word) => `coalesce(${row}.${word}, '')`).join(", ");
	const numberOf = (row: string) =>
		`(SELECT "n" FROM ${ids} WHERE "id" = ${row}.${idName})`;
	const remove = (row: string) =>
		`DELETE FROM ${found} WHERE rowid = ${numberOf(row)}; DELETE FROM ${ids} WHERE "id" = ${row}.${idName};`;
	const add = `INSERT INTO ${ids} ("id") VALUES (new.${idName}); INSERT INTO ${found} (rowid, ${list}) VALUES (${numberOf("new")}, ${valuesOf("new")});`;
	const body = {
		// A row put in the place of another (`INSERT OR REPLACE`) deletes none.
		insert: `${remove("new")} ${add}`,
		update: `${remove("old")} ${add}`,
		delete: remove("old"),
	};
	const when = {
		insert: "INSERT",
		update: `UPDATE OF ${idName}, ${list}`,
		delete: "DELETE",
	};
	return [
		// A table dropped by hand takes its triggers alone.
		...dropSearchOf(search.name),
		`CREATE VIRTUAL TABLE ${found} USING fts5(${list}, tokenize = 'ascii');`,
		`CREATE TABLE ${ids} ("n" INTEGER PRIMARY KEY, "id" ${id.getSQLType()} NOT NULL UNIQUE);`,
		`INSERT INTO ${ids} ("id") SELECT ${idName} FROM ${own};`,
		`INSERT INTO ${found} (rowid, ${list}) SELECT i."n", ${valuesOf("t")} FROM ${own} t JOIN ${ids} i ON i."id" = t.${idName};`,
		...triggersOf(search.name).map(
			({ event, name }) =>
				`CREATE TRIGGER ${quote(name)} AFTER ${when[event]} ON ${own} BEGIN ${body[event]} END;`,
		),
	];
}

/** The statements that take away the search `name` of a SQLite table. */
export const dropSearchOf = (name: string): string[] => {
	const { quote } = sqliteDialect;
	return [
		...triggersOf(name).map(
			(trigger) => `DROP TRIGGER IF EXISTS ${quote(trigger.name)};`,
		),
		`DROP TABLE IF EXISTS ${quote(name)};`,
		`DROP TABLE IF EXISTS ${quote(`${name}_ids`)};`,
	];
};

/** How a query finds and orders the rows that hold the words of a search. */
export interface SearchStatement {
	/** The properties of the columns of words, which have to be filled. */
	readonly properties: readonly string[];
	/** The rows that hold every word. */
	readonly matching: SQL;
	/**
	 * Best first; the ties are left to the id. It reads the row alone: a rank
	 * that weighs a word by the other rows would tell of those left out.
	 */
	readonly order: SQL;
}

/** `asked` over the table of `mapping`, refused when the table keeps no words of its keys. */
export function searchStatementOf(
	source: string,
	{ table, dialect, columns, kept }: Mapping,
	asked: ProviderSearch,
): SearchStatement {
	const search = searchOfTable.get(table);
	if (
		search === undefined ||
		search.columns.size !== asked.keys.length ||
		!asked.keys.every((key) => search.columns.has(key)) ||
		search.language !== asked.language
	) {
		throw new InvalidRepositoryQuery({
			source,
			details: {
				reason: `The table of "${source}" does not keep the words of ${asked.keys.map((key) => `"${key}"`).join(", ")}: derive it with drizzleTableOf and the index with search of the repository, in indexes.`,
			},
		});
	}
	const properties = [...search.columns.values()];
	const byProperty = new Map(
		kept.map(({ property, column }) => [property, column]),
	);
	return {
		properties,
		...dialect.searchQuery(
			search,
			columns.id as Column,
			properties.map((property) => byProperty.get(property) as Column),
			asked.words,
		),
	};
}
