import { InvalidRepositoryDeclaration } from "@afora/core";
import { bigint, pgTable, text as pgText } from "drizzle-orm/pg-core";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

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

/** The table of the counters of sequences, by dialect. */
export type DrizzleSequencesTable<Dialect extends "sqlite" | "postgres"> =
	Dialect extends "postgres" ? typeof pgSequences : typeof sqliteSequences;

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
export function drizzleSequencesTable<Dialect extends "sqlite" | "postgres">(
	dialect: Dialect,
): DrizzleSequencesTable<Dialect> {
	if (dialect !== "sqlite" && dialect !== "postgres") {
		throw new InvalidRepositoryDeclaration({
			source: "drizzleSequencesTable",
			details: { reason: 'Expected dialect to be "sqlite" or "postgres".' },
		});
	}
	return (
		dialect === "postgres" ? pgSequences : sqliteSequences
	) as DrizzleSequencesTable<Dialect>;
}

/** The DDL of the table, for `migrations`: nothing when it exists. */
export const sequencesDdlOf = (postgres: boolean): string =>
	`CREATE TABLE IF NOT EXISTS "${SEQUENCES_TABLE}" ("counter" text PRIMARY KEY NOT NULL, "value" ${postgres ? "bigint" : "integer"} NOT NULL);`;
