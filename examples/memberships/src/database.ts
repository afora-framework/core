import { Database } from "bun:sqlite";
import { inMemoryProvider, providerFrom } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { drizzleProvider } from "@afora/drizzle";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { Settings } from "./domain/environments";
import { tablesFor } from "./schema.ts";

/**
 * Postgres over `drizzle-orm/bun-sql`. The pool is fixed at 10: a variable for
 * it would change the spec. Its connections are named, so that they can be told
 * apart in `pg_stat_activity`.
 */
function postgresOf(url: string): IRepositoryProvider {
	let client: SQL;
	try {
		client = new SQL(url, {
			max: 10,
			connection: { application_name: "memberships" },
		});
	} catch {
		// What the driver says of a URL it cannot read may hold the password.
		throw new Error("MEMBERSHIPS_DB: not a postgres:// URL.");
	}
	return {
		...drizzleProvider({
			db: drizzlePostgres({ client }),
			tables: tablesFor("postgres"),
			migrations: "apply",
			createTables: true,
		}),
		close: () => client.end(),
	};
}

/**
 * The database `url` names: none is memory, a `postgres://` or `postgresql://`
 * address is Postgres, and a path or `:memory:` is SQLite. `app.migrate`
 * creates the tables of both. Any other `scheme://` is refused, so that nothing
 * is kept in a file or in memory by surprise.
 */
export function databaseOf(url: string | undefined): IRepositoryProvider {
	if (url === undefined) return inMemoryProvider();
	const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1];
	if (/^postgres(ql)?$/i.test(scheme ?? "")) return postgresOf(url);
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
