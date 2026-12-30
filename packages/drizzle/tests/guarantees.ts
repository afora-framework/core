/**
 * The stores of `docs/guarantees.md` this package serves, for
 * `scripts/gen-guarantees.ts` and `guarantees.test.ts`.
 */
import { Database } from "bun:sqlite";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { guaranteeEntities } from "@afora/core/testing";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzleMysql } from "drizzle-orm/mysql2";
import { createPool } from "mysql2/promise";
import {
	type DrizzleDialect,
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "../src/index";

/** Fresh, empty providers over one database, and how to leave it. */
export interface GuaranteeStore {
	make(): IRepositoryProvider | Promise<IRepositoryProvider>;
	close(): Promise<void>;
}

const tablesOf = (dialect: DrizzleDialect) => ({
	...Object.fromEntries(
		guaranteeEntities.map(({ name, entity, scope, indexes }) => [
			name,
			drizzleTableOf(entity, {
				dialect,
				...(scope === undefined ? {} : { scope }),
				...(indexes === undefined ? {} : { indexes }),
			}),
		]),
	),
	afora_sequences: drizzleSequencesTable(dialect),
});

const providerOf = (
	db: DrizzleProviderOptions["db"],
	dialect: DrizzleDialect,
) =>
	drizzleProvider({
		db,
		tables: tablesOf(dialect),
		migrations: "apply",
		createTables: true,
	});

/** A database in memory for each provider. */
export function sqliteStore(): GuaranteeStore {
	const open: Database[] = [];
	return {
		make: () => {
			const sqlite = new Database(":memory:");
			open.push(sqlite);
			return providerOf(drizzleSqlite(sqlite), "sqlite");
		},
		close: async () => {
			for (const sqlite of open) sqlite.close();
		},
	};
}

/** A schema of its own in the database at `url`, emptied for each provider. */
export async function postgresStore(url: string): Promise<GuaranteeStore> {
	const schema = `afora_guarantees_${process.pid}`;
	const client = new SQL(url, {
		max: 10,
		connection: { search_path: schema, lock_timeout: "10s" },
	} as never);
	await client.unsafe(`CREATE SCHEMA ${schema}`);
	return {
		make: async () => {
			const tables: { name: string }[] = await client.unsafe(
				`SELECT tablename AS name FROM pg_tables WHERE schemaname = '${schema}' AND tablename <> 'afora_migrations'`,
			);
			if (tables.length > 0) {
				const names = tables.map(({ name }) => `"${name}"`).join(", ");
				await client.unsafe(`TRUNCATE ${names}`);
			}
			return providerOf(drizzlePostgres({ client }), "postgres");
		},
		close: async () => {
			await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
			await client.close();
		},
	};
}

/**
 * A database of its own on the MySQL or MariaDB server of `url`, emptied for
 * each provider. The pool has more connections than the checks hold
 * transactions at once, so that a read beside them finds one.
 */
export async function mysqlStore(url: string): Promise<GuaranteeStore> {
	const target = new URL(url);
	const name = `${target.pathname.slice(1) || "afora"}_guarantees_${process.pid}`;
	target.pathname = "";
	const server = createPool({ uri: target.href, connectionLimit: 1 });
	await server.query(`drop database if exists \`${name}\``);
	await server.query(`create database \`${name}\` character set utf8mb4`);
	target.pathname = name;
	const client = createPool({ uri: target.href, connectionLimit: 20 });
	client.on("connection", (connection) => {
		connection.query("set innodb_lock_wait_timeout = 10");
	});
	return {
		make: async () => {
			const connection = await client.getConnection();
			try {
				const [tables] = await connection.query(
					"select table_name as name from information_schema.tables where table_schema = database() and table_name <> 'afora_migrations'",
				);
				await connection.query("set foreign_key_checks = 0");
				try {
					for (const { name } of tables as { name: string }[])
						await connection.query(`delete from \`${name}\``);
				} finally {
					await connection.query("set foreign_key_checks = 1");
				}
			} finally {
				connection.release();
			}
			return providerOf(drizzleMysql(client), "mysql");
		},
		close: async () => {
			await client.end();
			await server.query(`drop database \`${name}\``);
			await server.end();
		},
	};
}
