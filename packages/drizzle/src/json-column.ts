import { type Column, entityKind, type SQL, sql } from "drizzle-orm";

/** Reads the text of a JSON column of Postgres. */
export type JsonReader = (text: string) => unknown;

/** Distinguishes a stored JSON `null` from a SQL `NULL` (missing value). */
export const JSON_NULL = Symbol("afora.drizzle.jsonNull");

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
 * What a read of `column` selects on Postgres. A JSON column is read as its
 * text and parsed here: some drivers parse it and some do not, and Drizzle
 * parses again what is a string by then, so the text "7" would be the number.
 */
export const readOf = (column: Column, read: JsonReader): Column | SQL =>
	column.columnType === "PgJsonb" || column.columnType === "PgJson"
		? sql`${column}::text`.mapWith((value: string) => {
				if (value === null || value === undefined) return null;
				const result = read(value);
				return result === null ? JSON_NULL : result;
			})
		: column;
