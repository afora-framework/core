import { InvalidRepositoryDeclaration } from "@afora/core";
import {
	customType,
	bigint as mysqlBigint,
	mysqlTable,
} from "drizzle-orm/mysql-core";
import { bigint, pgTable, text as pgText } from "drizzle-orm/pg-core";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { dialectNamed, type SqlDialect } from "./dialect";
import type { DrizzleDialect } from "./table";

/** The name of the table of the counters, in SQL and in the `tables` of the provider. */
export const SEQUENCES_TABLE = "afora_sequences";

const sqliteSequences = sqliteTable(SEQUENCES_TABLE, {
	counter: text("counter").primaryKey(),
	value: integer("value").notNull(),
});

const pgSequences = pgTable(SEQUENCES_TABLE, {
	counter: pgText("counter").primaryKey(),
	value: bigint("value", { mode: "number" }).notNull(),
});

const counterKey = customType<{ data: string }>({
	// Lazily: the dialects are made after this module may be read.
	dataType: () => (dialectNamed("mysql") as SqlDialect).counterKeyType,
});

const mysqlSequences = mysqlTable(SEQUENCES_TABLE, {
	counter: counterKey("counter").primaryKey(),
	value: mysqlBigint("value", { mode: "number" }).notNull(),
});

const sequences = {
	sqlite: sqliteSequences,
	postgres: pgSequences,
	mysql: mysqlSequences,
};

/** The table of the counters of sequences, by dialect. */
export type DrizzleSequencesTable<Dialect extends DrizzleDialect> =
	Dialect extends "postgres"
		? typeof pgSequences
		: Dialect extends "mysql"
			? typeof mysqlSequences
			: typeof sqliteSequences;

/**
 * The table that keeps the last number of each counter of the sequences
 * (`sequenceOf`) of every entity: `afora_sequences`, with `counter` (text, the
 * primary key) and `value` (an integer). A database whose entities have
 * sequences needs it: export it from the Drizzle schema, next to the other
 * tables, and give it to the provider in `tables`, as `afora_sequences`.
 *
 * @example
 * ```ts
 * export const deploy = drizzleTableOf(Deploy, { dialect: "sqlite" });
 * export const afora_sequences = drizzleSequencesTable("sqlite");
 *
 * drizzleProvider({ db, tables: { Deploy: deploy, afora_sequences } });
 * ```
 */
export function drizzleSequencesTable<Dialect extends DrizzleDialect>(
	dialect: Dialect,
): DrizzleSequencesTable<Dialect> {
	if (!Object.hasOwn(sequences, dialect)) {
		throw new InvalidRepositoryDeclaration({
			source: "drizzleSequencesTable",
			details: {
				reason: 'Expected dialect to be "sqlite", "postgres" or "mysql".',
			},
		});
	}
	return sequences[dialect] as DrizzleSequencesTable<Dialect>;
}

/** The DDL of the table, for `migrations`: nothing when it exists. */
export const sequencesDdlOf = ({
	quote,
	counterKeyType,
	counterType,
}: SqlDialect): string =>
	`CREATE TABLE IF NOT EXISTS ${quote(SEQUENCES_TABLE)} (${quote("counter")} ${counterKeyType} PRIMARY KEY NOT NULL, ${quote("value")} ${counterType} NOT NULL);`;
