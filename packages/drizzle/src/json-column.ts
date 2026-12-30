import { type Column, entityKind, type SQL, sql } from "drizzle-orm";

/** Reads the text of a JSON column of Postgres or MySQL. */
export type JsonReader = (text: string) => unknown;

const parsed: JsonReader = (text) => JSON.parse(text);

/**
 * Bun SQL encodes the JSON it is given once more, so what it stores is a JSON
 * string that holds the JSON. A value another client stored as it is, such as
 * the default of a column, is no such string.
 */
const parsedTwice: JsonReader = (text) => {
	const value = parsed(text);
	if (typeof value !== "string") return value;
	try {
		return parsed(value);
	} catch {
		return value;
	}
};

/** How the JSON columns of a Postgres `db` are read. */
export function jsonReaderOf(db: unknown): JsonReader {
	const session = (db as { readonly session?: object }).session;
	const kind = (
		session?.constructor as { [entityKind]?: string } | undefined
	)?.[entityKind];
	return kind === "BunSQLSession" ? parsedTwice : parsed;
}

/**
 * What a read of `column` selects on Postgres and MySQL. A JSON column is read
 * as its text and parsed here: some drivers parse it and some do not (MariaDB
 * keeps JSON as a text), and Drizzle parses again what is a string by then, so
 * the text "7" would be the number.
 */
export const readOf = (column: Column, read: JsonReader): Column | SQL => {
	if (column.columnType === "MySqlJson")
		return sql`cast(${column} as char)`.mapWith(read);
	return column.columnType === "PgJsonb" || column.columnType === "PgJson"
		? sql`${column}::text`.mapWith(read)
		: column;
};
