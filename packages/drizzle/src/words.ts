import { InvalidRepositoryQuery } from "@afora/core";
import type { ProviderSearch } from "@afora/core/adapters";
import { type Column, getTableName, type SQL, sql } from "drizzle-orm";
import { columnNameOf, type DdlDialect, quote } from "./create-table";
import { headOf } from "./names";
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

/** What the names of the search of a table start with; Postgres keeps 63 bytes of one. */
const prefixOf = (table: string, postgres: boolean): string =>
	`${postgres ? headOf(table, 47) : table}_search_`;

/**
 * The name of the search of `table` over the `columns` of words. On Postgres
 * the digest is of the table too, since its name may be cut.
 */
export const searchNameOf = (
	table: string,
	columns: readonly string[],
	postgres: boolean,
	language?: string,
): string =>
	`${prefixOf(table, postgres)}${digestOf(postgres ? [table, columns, language ?? "simple"] : columns)}`;

/** Whether `name` is of a search of `table`, of these keys or of others. */
export const isSearchName = (
	name: string,
	table: string,
	postgres: boolean,
): boolean => {
	const prefix = prefixOf(table, postgres);
	return (
		name.startsWith(prefix) && /^[0-9a-f]{8}$/.test(name.slice(prefix.length))
	);
};

/** The configuration of Postgres for a language, one of the list `repositoryOf` takes. */
const configurationOf = (language = "simple"): SQL => {
	if (!/^[a-z]+$/.test(language)) throw new TypeError(`Bad language.`);
	return sql.raw(`'${language}'::regconfig`);
};

/** The `tsvector` of the columns of words, as the index and the query write it. */
export function vectorOf(columns: readonly unknown[], language?: string): SQL {
	const texts = columns.map((column) => sql`coalesce(${column}, '')`);
	return sql`to_tsvector(${configurationOf(language)}, ${sql.join(texts, sql` || ' ' || `)})`;
}

/** The names of what follows a table of SQLite to search it. */
const triggersOf = (name: string) =>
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
	postgres: boolean,
): string[] {
	const search = searchOfTable.get(table);
	if (search === undefined) return [];
	if (postgres) return [search.name];
	return [
		search.name,
		`${search.name}_ids`,
		...triggersOf(search.name).map(({ name }) => name),
	];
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
export const dropSearchOf = (name: string): string[] => [
	...triggersOf(name).map(
		(trigger) => `DROP TRIGGER IF EXISTS ${quote(trigger.name)};`,
	),
	`DROP TABLE IF EXISTS ${quote(name)};`,
	`DROP TABLE IF EXISTS ${quote(`${name}_ids`)};`,
];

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
	const postgres = dialect.name === "postgres";
	const properties = [...search.columns.values()];
	const byProperty = new Map(
		kept.map(({ property, column }) => [property, column]),
	);
	if (postgres) {
		const vector = vectorOf(
			properties.map((property) => byProperty.get(property)),
			search.language,
		);
		const words = sql`plainto_tsquery(${configurationOf(search.language)}, ${asked.words.join(" ")})`;
		return {
			properties,
			matching: sql`${vector} @@ ${words}`,
			// 1: a longer text counts less.
			order: sql`ts_rank(${vector}, ${words}, 1) DESC`,
		};
	}
	const id = columns.id as Column;
	const [found, ids] = [
		sql.identifier(search.name),
		sql.identifier(`${search.name}_ids`),
	];
	// Each word is a string of FTS5, which holds letters and digits alone.
	const words = asked.words.map((word) => `"${word}"`).join(" ");
	return {
		properties,
		matching: sql`${id} IN (SELECT i."id" FROM ${found} f JOIN ${ids} i ON i."n" = f.rowid WHERE f.${found} MATCH ${words})`,
		order: sql`${rankOf(
			properties.map((property) => byProperty.get(property) as Column),
			asked.words,
		)} DESC`,
	};
}

/**
 * The rank of a row on SQLite, that of `rankOf` in core: more for each time the
 * `columns` hold one of `words`, less for a longer row. Every word has two
 * spaces on each side, so that two of the same side by side count twice.
 */
function rankOf(columns: readonly Column[], words: readonly string[]): SQL {
	const text = sql`(' ' || replace(${sql.join(
		columns.map((column) => sql`coalesce(nullif(${column}, '') || ' ', '')`),
		sql` || `,
	)}, ' ', '  '))`;
	const lost = (part: SQL) =>
		sql`(length(${text}) - length(replace(${text}, ${part}, '')))`;
	// Two spaces for each word, and the first.
	const total = sql`(${lost(sql`' '`)} / 200.0)`;
	return sql.join(
		words.map((word) => {
			const times = sql`(${lost(sql`${` ${word} `}`)} / ${sql.raw(`${Array.from(word).length + 2}.0`)})`;
			return sql`${times} / (${times} + 0.5 + ${total})`;
		}),
		sql` + `,
	);
}
