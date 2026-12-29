/**
 * The stores the readers load a fixture into, one for each load, dropped by
 * `cleanUp`: a SQLite file, a Postgres database and a DynamoDB table of their
 * own.
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { drizzleProvider } from "@afora/drizzle";
import { dynamoDbProvider } from "@afora/dynamodb";
import { DeleteTableCommand, DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { SQL } from "bun";
import { drizzle as onPostgres } from "drizzle-orm/bun-sql";
import { drizzle as onSqlite } from "drizzle-orm/bun-sqlite";
import { configure, resetRuntime } from "../../src/index";
import { manualClock } from "../../src/testing/clock";
import { loadDynamoDb, loadPostgres, loadSqlite } from "./load";

const fixtures = join(import.meta.dirname, "fixtures");

export const postgresUrl = process.env.AFORA_POSTGRES_URL;
export const endpoint = process.env.DYNAMODB_ENDPOINT;
if (process.env.GITHUB_ACTIONS && !(postgresUrl && endpoint))
	throw new Error("Set AFORA_POSTGRES_URL and DYNAMODB_ENDPOINT in CI.");

export const STORES = ["sqlite", "postgres", "dynamodb"] as const;
export type Store = (typeof STORES)[number];
export const available: Record<Store, boolean> = {
	sqlite: true,
	postgres: postgresUrl !== undefined,
	dynamodb: endpoint !== undefined,
};

export const dynamoClient = () =>
	new DynamoDBClient({
		endpoint: endpoint ?? "http://localhost:8000",
		region: "local",
		credentials: { accessKeyId: "local", secretAccessKey: "local" },
	});

export const fixture = (version: string, file: string) =>
	Bun.file(join(fixtures, version, file)).json();

/**
 * The runtime of a reader, with a clock a minute after the fixture was
 * written: nothing expires by itself, however old the fixture is.
 */
export async function clockAt(version: string) {
	const { recordedAt } = await fixture(version, "manifest.json");
	const clock = manualClock(Date.parse(recordedAt) + 60_000);
	resetRuntime();
	configure({ clock });
	return clock;
}

/** What a failure of the readers says, before the difference itself. */
export const WHAT_TO_DO = `What an earlier version stored is not read as it was.
  - never edit a recorded fixture: published versions wrote those rows;
  - a new key has to be optional, or declared with \`fill\` or \`upgrade\`;
  - a renamed key needs \`renamedFrom\`;
  - a changed value, key pattern, digest or cursor needs the old one read too.
If the application of the test changed with the API, change it in tests/stored/app/.
`;

/** `body`, whose failure says what to do about it. */
export const told = (body: () => Promise<void>) => async () => {
	try {
		await body();
	} catch (error) {
		if (error instanceof Error) {
			error.message = `${WHAT_TO_DO}\n${error.message}`;
		}
		throw error;
	}
};

/** What to undo once a test is done with the stores it made. */
const cleanups: (() => unknown)[] = [];
let made = 0;

export async function cleanUp(): Promise<void> {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

/** A fresh store that holds `dump`, and a provider on it. */
export async function openStore(
	// biome-ignore lint/suspicious/noExplicitAny: the JSON of a fixture
	dump: any,
	store: Store,
	options: {
		readonly tables: (
			dialect: "sqlite" | "postgres",
		) => Record<string, unknown>;
		readonly indexes?: false | readonly string[];
	},
) {
	const name = `stored_read_${process.pid}_${++made}`;
	const drizzleOn = (db: unknown, dialect: "sqlite" | "postgres") =>
		drizzleProvider({
			db: db as never,
			tables: options.tables(dialect) as never,
			migrations: "apply",
		});
	if (store === "sqlite") {
		const scratch = join(import.meta.dirname, `.tmp-${name}`);
		await mkdir(scratch, { recursive: true });
		const db = loadSqlite(dump, join(scratch, "store.sqlite"));
		cleanups.push(async () => {
			db.close();
			await rm(scratch, { recursive: true, force: true });
		});
		return drizzleOn(onSqlite(db), "sqlite");
	}
	if (store === "postgres") {
		const admin = new SQL(postgresUrl as string, { max: 1 });
		await admin.unsafe(`CREATE DATABASE ${name}`);
		const url = new URL(postgresUrl as string);
		url.pathname = `/${name}`;
		const connection = new SQL(url.href, { max: 2 });
		cleanups.push(async () => {
			await connection.close();
			await admin.unsafe(`DROP DATABASE ${name}`);
			await admin.close();
		});
		await loadPostgres(dump, connection);
		return drizzleOn(onPostgres({ client: connection }), "postgres");
	}
	const client = dynamoClient();
	const TableName = name.replaceAll("_", "-");
	await loadDynamoDb(dump, client, TableName);
	cleanups.push(async () => {
		await client.send(new DeleteTableCommand({ TableName }));
		client.destroy();
	});
	return dynamoDbProvider({
		table: TableName,
		client,
		indexes: options.indexes as string[],
	});
}
