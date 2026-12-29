/*
 * What MySQL and MariaDB are refused for (#681): a driver that is no mysql2
 * pool, a session that would cut, escape or hold back what is written, a
 * column that takes two values for one, and a text longer than its column.
 */
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "@afora/core";
import type { RepositoryContext } from "@afora/core/adapters";
import {
	entityKind,
	getTableName,
	is,
	type SQL,
	sql,
	Table,
} from "drizzle-orm";
import { columnNameOf } from "./create-table";
import { dialectOfDb, dialectOfTable } from "./dialect";
import type { DrizzleTable, Mapping, Settings } from "./provider";

const SOURCE = "drizzle";

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: SOURCE,
		details: { reason },
	});
}

/** What the session checks learn of the server. */
export interface MysqlServer {
	mariadb: boolean;
}

/**
 * Refuses, as the provider is declared, a MySQL database that is not a mysql2
 * pool, and a table of another dialect than its database.
 */
export function assertMysqlDeclaration(
	db: unknown,
	tables: Readonly<Record<string, DrizzleTable>>,
): void {
	const mysql = dialectOfDb(db).name === "mysql";
	if (mysql) {
		const { session, rollback } = db as {
			readonly session?: { readonly client?: object };
			readonly rollback?: unknown;
		};
		const kind = (
			session?.constructor as { [entityKind]?: string } | undefined
		)?.[entityKind];
		if (typeof rollback === "function")
			invalid(
				"On MySQL the db must be a mysql2 pool, not a transaction: the provider opens its own.",
			);
		if (
			kind !== "MySql2Session" ||
			!session?.client ||
			!("getConnection" in session.client)
		)
			invalid(
				"On MySQL the db must be drizzle-orm/mysql2 over a pool (mysql2 createPool): a single connection and other drivers are not supported.",
			);
	}
	for (const [name, table] of Object.entries(tables)) {
		if (!is(table, Table)) continue;
		if ((dialectOfTable(table).name === "mysql") !== mysql)
			invalid(
				`The table "${name}" and the database are of different dialects: derive it with the dialect of the db.`,
			);
	}
}

/** Whether `version` is at least `least`, both as `8.0.21`. */
function atLeast(version: string, least: readonly number[]): boolean {
	const parts = (/^\d+(?:\.\d+)*/.exec(version)?.[0] ?? "")
		.split(".")
		.map(Number);
	for (const [index, wanted] of least.entries()) {
		const found = parts[index] ?? 0;
		if (found !== wanted) return found > wanted;
	}
	return true;
}

/** What the session of a connection says of itself. */
export interface MysqlSession {
	readonly mode: string;
	readonly charset: string;
	readonly autocommit: unknown;
	readonly version: string;
}

/** The server of `session`, refused when what it writes could not be relied on. */
export function serverOf({
	mode,
	charset,
	autocommit,
	version,
}: MysqlSession): MysqlServer {
	const modes = mode.toUpperCase().split(",");
	const mariadb = /mariadb/i.test(version);
	if (!atLeast(version, mariadb ? [11, 4, 5] : [8, 0, 21]))
		invalid(
			`@afora/drizzle needs MySQL 8.0.21 or MariaDB 11.4.5 at least, and the server is ${version}.`,
		);
	if (
		!modes.includes("STRICT_TRANS_TABLES") &&
		!modes.includes("STRICT_ALL_TABLES")
	)
		invalid(
			"The sql_mode of the session is not strict, so MySQL would cut or change a value without saying: add STRICT_TRANS_TABLES or STRICT_ALL_TABLES.",
		);
	if (modes.includes("NO_BACKSLASH_ESCAPES"))
		invalid(
			"The sql_mode of the session has NO_BACKSLASH_ESCAPES, under which the escaping of mysql2 does not hold: take it out.",
		);
	if (charset !== "utf8mb4")
		invalid(
			`The character_set_client of the session is ${charset}: it must be utf8mb4.`,
		);
	if (Number(autocommit) !== 1)
		invalid(
			"The session has autocommit off, under which a write is not committed: turn it on.",
		);
	return { mariadb };
}

/** The first result of a statement of mysql2: its rows. */
const rowsFrom = async (
	exec: { execute(query: SQL): PromiseLike<unknown> },
	query: SQL,
): Promise<Record<string, unknown>[]> =>
	((await exec.execute(query)) as [Record<string, unknown>[]])[0];

/** A collation under which two texts are equal only when they are the same. */
const isBinary = (collation: unknown): boolean =>
	// A column with no collation holds no text, or bytes.
	collation === null ||
	collation === "binary" ||
	collation === "utf8mb4_0900_bin" ||
	String(collation).endsWith("_nopad_bin");

/**
 * The checks that need the server, run before an operation with its own
 * executor, so that one in a transaction takes no other connection: those of
 * the session once, and those of the columns once for each table.
 */
export function mysqlChecksOf(
	settings: Settings,
	server: MysqlServer,
	mappingOf: (context: RepositoryContext) => Mapping,
) {
	let session: MysqlServer | undefined;
	const checked = new WeakMap<object, Set<string>>();
	return async (
		exec: { execute(query: SQL): PromiseLike<unknown> },
		context: RepositoryContext,
	): Promise<void> => {
		if (session === undefined) {
			const [row] = await rowsFrom(
				exec,
				sql`select @@sql_mode as mode, @@character_set_client as charset, @@autocommit as autocommit, version() as version`,
			);
			session = serverOf(row as unknown as MysqlSession);
			server.mariadb = session.mariadb;
		}
		const mapping = mappingOf(context);
		const scope = context.scope?.key;
		const keys = [
			...new Set(["id", ...context.unique, ...(scope ? [scope] : [])]),
		];
		const label = keys.join(",");
		const done = checked.get(mapping.table) ?? new Set<string>();
		if (done.has(label)) return;
		const table = getTableName(mapping.table);
		const { schema } = mapping.dialect.tableConfig(mapping.table);
		const columns = await rowsFrom(
			exec,
			sql`select column_name as name, collation_name as collation from information_schema.columns where table_schema = coalesce(${schema ?? null}, database()) and table_name = ${table}`,
		);
		// A table that is not there fails its statement, and is looked at again.
		if (columns.length === 0) return;
		for (const key of keys) {
			const column = mapping.columns[key];
			if (column === undefined) continue;
			const name = mapping.dialect.foldName(
				columnNameOf(column, settings.dialect),
			);
			const found = columns.find(
				(each) => mapping.dialect.foldName(String(each.name)) === name,
			);
			if (found !== undefined && !isBinary(found.collation))
				invalid(
					`The column of "${key}" of "${context.name}" has the collation ${found.collation}, which takes texts that differ for the same: use utf8mb4_0900_bin, as drizzleTableOf does.`,
				);
		}
		done.add(label);
		checked.set(mapping.table, done);
	};
}

/** The characters a `char` or `varchar` column takes. */
const lengthOf = (type: string): number | undefined => {
	const found = /^(?:var)?char\((\d+)\)/i.exec(type)?.[1];
	return found === undefined ? undefined : Number(found);
};

/**
 * Refuses a text of `row` (by the key of the Drizzle table) longer than its
 * column, before the statement: the error names the key. The server counts
 * characters, not UTF-16 units.
 */
export function assertFits(
	context: RepositoryContext,
	mapping: Mapping,
	row: Readonly<Record<string, unknown>>,
): void {
	const check = (key: string, property: string, type: string, what: string) => {
		const value = row[property];
		const length = lengthOf(type);
		if (typeof value !== "string" || length === undefined) return;
		if (value.length <= length) return;
		const characters = [...value].length;
		if (characters <= length) return;
		const reason = `${what} has ${characters} characters, and its column takes ${length}.`;
		throw new InvalidRepositoryQuery({
			source: context.name,
			details: {
				reason,
				issues: [
					{
						code: "invalid_value",
						path: [key],
						message: reason,
						source: context.name,
					},
				],
			},
		});
	};
	for (const [key, column] of Object.entries(mapping.columns))
		check(
			key,
			mapping.property[key] as string,
			column.getSQLType(),
			`"${key}"`,
		);
	for (const { key, property, column, what } of mapping.kept)
		check(key, property, column.getSQLType(), `The ${what} of "${key}"`);
}
