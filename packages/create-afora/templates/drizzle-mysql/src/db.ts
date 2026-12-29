import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { createPool } from "mysql2/promise";

const url = process.env.DATABASE_URL;
if (!url)
	throw new Error(
		"Set DATABASE_URL, for example mysql://root:secret@127.0.0.1:3306/app.",
	);

const pool = createPool(url);

/** The database of the provider (afora.json: provider.options.db). */
export const db = drizzle(pool);

/** Applies the migrations of drizzle/, made by drizzle-kit from src/domain/schema.ts. */
export const migrateDatabase = () =>
	migrate(db, { migrationsFolder: `${import.meta.dir}/../drizzle` });

/** Closes the connections of the pool. */
export const closeDatabase = () => pool.end();
