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
	type Column,
	entityKind,
	getTableName,
	is,
	type SQL,
	sql,
	Table,
} from "drizzle-orm";
import { columnNameOf } from "./create-table";
import { dialectOfDb, dialectOfTable } from "./dialect";
import { type MysqlServer, readSession } from "./mysql-session";
import type { DrizzleTable, Mapping, Settings } from "./provider";
import { SEQUENCES_TABLE } from "./sequences";

const SOURCE = "drizzle";

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: SOURCE,
		details: { reason },
	});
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
			session = await readSession(exec);
			server.mariadb = session.mariadb;
		}
		const mapping = mappingOf(context);
		const scope = context.scope?.key;
		const keys = [
			...new Set(["id", ...context.unique, ...(scope ? [scope] : [])]),
		];
		const numbered = context.sequences !== undefined;
		const label = `${keys.join(",")}${numbered ? "|sequences" : ""}`;
		const done = checked.get(mapping.table) ?? new Set<string>();
		if (done.has(label)) return;
		const collationOf = await collationsOf(exec, mapping, mapping.table);
		// A table that is not there fails its statement, and is looked at again.
		if (collationOf === undefined) return;
		// A comparison or an order of the others says its collation.
		for (const column of [
			...Object.values(mapping.columns),
			...mapping.kept.map(({ column }) => column),
		]) {
			if (!isBinary(collationOf(columnNameOf(column, settings.dialect))))
				mapping.dialect.markLoose?.(column);
		}
		const refuse = (what: string, collation: unknown) =>
			invalid(
				`${what} has the collation ${collation}, which takes texts that differ for the same: use utf8mb4_0900_bin, as drizzleTableOf does.`,
			);
		for (const key of keys) {
			const column = mapping.columns[key];
			if (column === undefined) continue;
			const collation = collationOf(columnNameOf(column, settings.dialect));
			if (!isBinary(collation))
				refuse(`The column of "${key}" of "${context.name}"`, collation);
		}
		if (numbered) {
			const counters = settings.tables[SEQUENCES_TABLE];
			const collation = (
				await collationsOf(exec, mapping, counters ?? SEQUENCES_TABLE)
			)?.("counter");
			if (collation !== undefined && !isBinary(collation))
				refuse(`The column "counter" of "${SEQUENCES_TABLE}"`, collation);
		}
		done.add(label);
		checked.set(mapping.table, done);
	};
}

/**
 * The collation of each column of `table`, by its SQL name; `undefined` when
 * the database has no such table.
 */
async function collationsOf(
	exec: { execute(query: SQL): PromiseLike<unknown> },
	{ dialect }: Mapping,
	table: DrizzleTable | string,
): Promise<((name: string) => unknown) | undefined> {
	const name = typeof table === "string" ? table : getTableName(table);
	const schema =
		typeof table === "string" ? undefined : dialect.tableConfig(table).schema;
	const columns = await rowsFrom(
		exec,
		sql`select column_name as name, collation_name as collation from information_schema.columns where table_schema = coalesce(${schema ?? null}, database()) and table_name = ${name}`,
	);
	if (columns.length === 0) return undefined;
	const collations = new Map(
		columns.map((each) => [
			dialect.foldName(String(each.name)),
			each.collation,
		]),
	);
	return (column) => collations.get(dialect.foldName(column));
}

/** The first result of a statement of mysql2: its rows. */
const rowsFrom = async (
	exec: { execute(query: SQL): PromiseLike<unknown> },
	query: SQL,
): Promise<Record<string, unknown>[]> =>
	((await exec.execute(query)) as [Record<string, unknown>[]])[0];

/** The characters a `char` or `varchar` column takes. */
const lengthOf = (type: string): number | undefined => {
	const found = /^(?:var)?char\((\d+)\)/i.exec(type)?.[1];
	return found === undefined ? undefined : Number(found);
};

/** Refuses a value of `key` before the statement: an output answers 400. */
export function refuseValue(
	context: RepositoryContext,
	key: string,
	reason: string,
): never {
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
}

/**
 * Refuses a value of `row` (by the key of the Drizzle table) that is not of the
 * kind of its column, or a text longer than it, before the statement: the error
 * names the key. The server counts characters, not UTF-16 units.
 */
export function assertFits(
	context: RepositoryContext,
	mapping: Mapping,
	row: Readonly<Record<string, unknown>>,
): void {
	const check = (
		key: string,
		property: string,
		column: Column,
		what: string,
	) => {
		const value = row[property];
		if (mapping.dialect.writable?.(column, value) === false)
			refuseValue(context, key, `${what} is not of the kind of its column.`);
		const length = lengthOf(column.getSQLType());
		if (typeof value !== "string" || length === undefined) return;
		if (value.length <= length) return;
		const characters = [...value].length;
		if (characters <= length) return;
		refuseValue(
			context,
			key,
			`${what} has ${characters} characters, and its column takes ${length}.`,
		);
	};
	for (const [key, column] of Object.entries(mapping.columns))
		check(key, mapping.property[key] as string, column, `"${key}"`);
	for (const { key, property, column, what } of mapping.kept)
		check(key, property, column, `The ${what} of "${key}"`);
}
