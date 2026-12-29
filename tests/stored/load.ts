/**
 * Puts a fixture of `dump.ts` back into an empty store, as it was written.
 */
import { Database } from "bun:sqlite";
import {
	CreateTableCommand,
	type DynamoDBClient,
	PutItemCommand,
} from "@aws-sdk/client-dynamodb";
import {
	type DynamoDbDump,
	FTS5_TABLES,
	type PostgresDump,
	type SqliteDump,
} from "./dump";

const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** A SQLite database at `path` holding what `dump` recorded. */
export function loadSqlite(dump: SqliteDump, path: string): Database {
	const db = new Database(path, { create: true });
	for (const statement of dump.ddl) db.run(statement);
	const virtual = dump.ddl
		.map((statement) => /^CREATE VIRTUAL TABLE "([^"]+)"/.exec(statement)?.[1])
		.filter((name) => name !== undefined);
	const internal = new Set(
		virtual.flatMap((name) => FTS5_TABLES.map((suffix) => `${name}_${suffix}`)),
	);
	for (const [table, rows] of Object.entries(dump.rows)) {
		if (table === "sqlite_sequence" || internal.has(table)) continue;
		for (const row of rows) insert(db, table, row);
	}
	// SQLite lets no one write the tables of an FTS5 index: it is filled from
	// the words it held, in the columns c0, c1... of its content.
	for (const name of virtual) {
		const columns = (
			db.query(`PRAGMA table_info(${quoted(name)})`).all() as { name: string }[]
		).map((column) => column.name);
		for (const row of dump.rows[`${name}_content`] ?? [])
			insert(db, name, {
				_rowid_: row.id,
				...Object.fromEntries(
					columns.map((column, index) => [column, row[`c${index}`]]),
				),
			});
	}
	// Last, over what the inserts above counted: what was given last.
	const sequences = dump.rows.sqlite_sequence ?? [];
	if (sequences.length > 0) db.run("DELETE FROM sqlite_sequence");
	for (const row of sequences) insert(db, "sqlite_sequence", row);
	for (const statement of dump.after) db.run(statement);
	return db;
}

function insert(
	db: Database,
	table: string,
	row: Readonly<Record<string, unknown>>,
): void {
	const { _rowid_, ...columns } = row;
	const names = Object.keys(columns);
	const values = Object.values(columns).map((value) =>
		typeof value === "object" && value !== null
			? Buffer.from((value as { base64: string }).base64, "base64")
			: value,
	);
	if (_rowid_ !== undefined && table !== "sqlite_sequence") {
		names.unshift("rowid");
		values.unshift(_rowid_);
	}
	db.query(
		`INSERT OR REPLACE INTO ${quoted(table)} (${names.map(quoted).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
	).run(...(values as never[]));
}

/** `Bun.SQL`, as far as the load uses it. */
interface Queries {
	unsafe(query: string, values?: unknown[]): PromiseLike<unknown>;
}

/** Fills an empty database with what `dump` recorded. */
export async function loadPostgres(
	dump: PostgresDump,
	db: Queries,
): Promise<void> {
	for (const statement of dump.ddl) await db.unsafe(statement);
	for (const [table, rows] of Object.entries(dump.rows)) {
		for (const row of rows) {
			const names = Object.keys(row);
			const values = names.map((name, index) => {
				const type = dump.types[table]?.[name];
				const given = `CAST($${index + 1} AS text)`;
				return type === "bytea"
					? `decode(${given}, 'base64')`
					: `CAST(${given} AS ${type})`;
			});
			await db.unsafe(
				`INSERT INTO ${quoted(table)} (${names.map(quoted).join(", ")}) OVERRIDING SYSTEM VALUE VALUES (${values.join(", ")})`,
				Object.values(row),
			);
		}
	}
	for (const statement of dump.sequences) await db.unsafe(statement);
}

/** Creates the table `TableName` with the items `dump` recorded. */
export async function loadDynamoDb(
	dump: DynamoDbDump,
	client: DynamoDBClient,
	TableName: string,
): Promise<void> {
	await client.send(
		new CreateTableCommand({
			...(dump.table as object),
			TableName,
			BillingMode: "PAY_PER_REQUEST",
		} as ConstructorParameters<typeof CreateTableCommand>[0]),
	);
	for (const item of dump.items)
		await client.send(new PutItemCommand({ TableName, Item: item as never }));
}
