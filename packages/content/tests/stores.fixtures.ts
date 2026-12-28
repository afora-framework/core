import { Database } from "bun:sqlite";
import { inMemoryProvider } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { Delivery } from "@afora/core/experimental";
import {
	type DrizzleDialect,
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleSequencesTable,
	drizzleTableOf,
} from "@afora/drizzle";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { entities } from "./content.fixtures";
import { translatedEntities } from "./translated.fixtures";
import { treeEntities } from "./tree.fixtures";

/** A database content runs on; `make` gives it empty. */
export interface TestDatabase {
	readonly name: string;
	make(): Promise<IRepositoryProvider>;
	close(): Promise<void>;
}

const providerOf = (
	db: DrizzleProviderOptions["db"],
	dialect: DrizzleDialect,
) =>
	drizzleProvider({
		db,
		tables: {
			PostRepository: drizzleTableOf(entities.Post, { dialect }),
			PostRevisionRepository: drizzleTableOf(entities.PostRevision, {
				dialect,
			}),
			ArticleRepository: drizzleTableOf(translatedEntities.Article, {
				dialect,
			}),
			ArticleRevisionRepository: drizzleTableOf(
				translatedEntities.ArticleRevision,
				{ dialect },
			),
			PageRepository: drizzleTableOf(treeEntities.Page, { dialect }),
			DeliveryRepository: drizzleTableOf(Delivery, { dialect }),
			afora_sequences: drizzleSequencesTable(dialect),
		},
		migrations: "apply",
		createTables: true,
	});

const memory: TestDatabase = {
	name: "memory",
	make: async () => inMemoryProvider(),
	close: async () => {},
};

function sqlite(): TestDatabase {
	const open: Database[] = [];
	return {
		name: "SQLite",
		make: async () => {
			const database = new Database(":memory:");
			open.push(database);
			return providerOf(drizzleSqlite(database), "sqlite");
		},
		close: async () => {
			for (const database of open.splice(0)) database.close();
		},
	};
}

/** A schema of its own for each store, in the server at `url`. */
function postgres(url: string): TestDatabase {
	const open: { client: SQL; schema: string }[] = [];
	return {
		name: "Postgres",
		make: async () => {
			const schema = `afora_content_${process.pid}_${open.length}`;
			const client = new SQL(url, {
				max: 10,
				connection: { search_path: schema, lock_timeout: "10s" },
			} as never);
			await client.unsafe(`CREATE SCHEMA ${schema}`);
			open.push({ client, schema });
			return providerOf(drizzlePostgres({ client }), "postgres");
		},
		close: async () => {
			for (const { client, schema } of open.splice(0)) {
				await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
				await client.close();
			}
		},
	};
}

const url = process.env.AFORA_POSTGRES_URL;

/** Memory and SQLite, and Postgres when `AFORA_POSTGRES_URL` names a server. */
export const databases: readonly TestDatabase[] = [
	memory,
	sqlite(),
	...(url === undefined ? [] : [postgres(url)]),
];
