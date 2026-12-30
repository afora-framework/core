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
	getTableColumns,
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
		if (!mysql) continue;
		for (const column of Object.values(getTableColumns(table))) {
			const type = column.getSQLType().toLowerCase();
			if (/^(?:timestamp|datetime(?!\([3-6]\)))/.test(type))
				refuseDate(getTableName(table), column.name, type);
		}
	}
}

const CHAR = /^char\b/i;
const INTEGER = /^(?:(?:tiny|small|medium|big)?int|serial|year)/i;

/* The columns the database has as `char` or as an integer, whatever is declared. */
const trimmed = new WeakSet<Column>();
const integral = new WeakSet<Column>();

/**
 * Whether `column` would store another value than `value`: a `char` drops the
 * spaces at the end of a text, and an integer rounds a fraction.
 */
export const altered = (column: Column, value: unknown): string | undefined => {
	const type = column.getSQLType();
	if (
		typeof value === "string" &&
		value.endsWith(" ") &&
		(trimmed.has(column) || CHAR.test(type))
	)
		return "ends with a space, which a char column drops";
	if (
		typeof value === "number" &&
		!Number.isInteger(value) &&
		column.dataType !== "boolean" &&
		(integral.has(column) || INTEGER.test(type))
	)
		return "has a fraction, which an integer column rounds";
	return undefined;
};

/** A column that would round or move a date and time, with the one to use. */
function refuseDate(table: string, column: string, type: string): never {
	invalid(
		`The column "${column}" of the table "${table}" is ${type}, which does not keep a date and time as it is written, to the millisecond and in UTC: declare it datetime("${column}", { mode: "date", fsp: 3 }) and change it with "SET time_zone = '+00:00'; ALTER TABLE \`${table}\` MODIFY \`${column}\` datetime(3)" (add NOT NULL where the column has it). MODIFY also drops the DEFAULT and ON UPDATE of the column: write again those it has.`,
	);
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
		const found = await columnsOf(exec, mapping, mapping.table);
		// A table that is not there fails its statement, and is looked at again.
		if (found === undefined) return;
		const { collationOf, typeOf } = found;
		for (const column of Object.values(mapping.columns)) {
			if (!mapping.dialect.holdsDates?.(column)) continue;
			const name = columnNameOf(column, settings.dialect);
			const type = typeOf(name);
			if (
				type !== undefined &&
				/^(?:timestamp|datetime(?!\([3-6]\)))/.test(type)
			)
				refuseDate(getTableName(mapping.table), name, type);
		}
		// A comparison or an order of the others says its collation.
		for (const column of [
			...Object.values(mapping.columns),
			...mapping.kept.map(({ column }) => column),
		]) {
			const name = columnNameOf(column, settings.dialect);
			if (!isBinary(collationOf(name))) mapping.dialect.markLoose?.(column);
			const type = typeOf(name) ?? "";
			if (CHAR.test(type)) trimmed.add(column);
			if (INTEGER.test(type)) integral.add(column);
		}
		const refuse = (what: string, collation: unknown) =>
			invalid(
				`${what} has the collation ${collation}, which takes texts that differ for the same: use utf8mb4_0900_bin, as drizzleTableOf does.`,
			);
		for (const key of keys) {
			const column = mapping.columns[key];
			if (column === undefined) continue;
			const name = columnNameOf(column, settings.dialect);
			const type = typeOf(name);
			if (type !== undefined && CHAR.test(type))
				invalid(
					`The column of "${key}" of "${context.name}" is ${type}, which drops the spaces at the end of a text, so two that differ are stored as one: change it to a varchar of the same length and collation.`,
				);
			const collation = collationOf(name);
			if (!isBinary(collation))
				refuse(`The column of "${key}" of "${context.name}"`, collation);
		}
		if (numbered) {
			const counters = settings.tables[SEQUENCES_TABLE];
			const collation = (
				await columnsOf(exec, mapping, counters ?? SEQUENCES_TABLE)
			)?.collationOf("counter");
			if (collation !== undefined && !isBinary(collation))
				refuse(`The column "counter" of "${SEQUENCES_TABLE}"`, collation);
		}
		done.add(label);
		checked.set(mapping.table, done);
	};
}

/** The first result of a statement of mysql2: its rows. */
const rowsFrom = async (
	exec: { execute(query: SQL): PromiseLike<unknown> },
	query: SQL,
): Promise<Record<string, unknown>[]> =>
	((await exec.execute(query)) as [Record<string, unknown>[]])[0];

/**
 * The collation and the type of each column of `table`, by its SQL name;
 * `undefined` when the database has no such table.
 */
async function columnsOf(
	exec: { execute(query: SQL): PromiseLike<unknown> },
	{ dialect }: Mapping,
	table: DrizzleTable | string,
) {
	const name = typeof table === "string" ? table : getTableName(table);
	const schema =
		typeof table === "string" ? undefined : dialect.tableConfig(table).schema;
	const columns = await rowsFrom(
		exec,
		sql`select column_name as name, collation_name as collation, column_type as type from information_schema.columns where table_schema = coalesce(${schema ?? null}, database()) and table_name = ${name}`,
	);
	if (columns.length === 0) return undefined;
	const byName = new Map(
		columns.map((each) => [dialect.foldName(String(each.name)), each]),
	);
	const of = (column: string) => byName.get(dialect.foldName(column));
	return {
		collationOf: (column: string): unknown => of(column)?.collation,
		typeOf: (column: string) => of(column)?.type?.toString().toLowerCase(),
	};
}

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
		const other = altered(column, value);
		if (other !== undefined) refuseValue(context, key, `${what} ${other}.`);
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
