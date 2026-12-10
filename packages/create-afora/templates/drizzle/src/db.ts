import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

/** DATABASE_PATH, else a database in memory under `bun test` and data.sqlite otherwise. */
const path =
	process.env.DATABASE_PATH ??
	(process.env.NODE_ENV === "test" ? ":memory:" : "data.sqlite");

/** The database of the provider (afora.json: provider.options.db). */
export const db = drizzle(new Database(path));

// The migrations of drizzle/, made by drizzle-kit from src/domain/schema.ts.
migrate(db, { migrationsFolder: `${import.meta.dir}/../drizzle` });
