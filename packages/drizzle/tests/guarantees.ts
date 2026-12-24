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
