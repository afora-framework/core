import { Database } from "bun:sqlite";
import { inMemoryProvider, providerFrom } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { drizzleProvider } from "@afora/drizzle";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Settings } from "./domain/environments";
import { tablesFor } from "./schema.ts";

/**
 * The database `url` names: none is memory, and a path or `:memory:` is SQLite,
 * whose tables `app.migrate` creates. Any `scheme://` is refused, so that
 * nothing is kept in a file or in memory by surprise.
 */
export function databaseOf(url: string | undefined): IRepositoryProvider {
	if (url === undefined) return inMemoryProvider();
	const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1];
	if (scheme !== undefined) {
		// Only the scheme: the rest of a URL may hold a password.
		throw new Error(`MEMBERSHIPS_DB: ${scheme}:// is not supported.`);
	}
	if (url === "") {
		throw new Error("MEMBERSHIPS_DB is empty: leave it unset to use memory.");
	}
	return drizzleProvider({
		db: drizzle(new Database(url)),
		tables: tablesFor("sqlite"),
		migrations: "apply",
		createTables: true,
	});
}

/**
 * The database of the application, made by `App.start()` from the `Settings`
 * variables; afora.json names it as the key `database` of its `providers`.
 */
export const database = providerFrom(Settings, (env) =>
	databaseOf(env.MEMBERSHIPS_DB),
);
