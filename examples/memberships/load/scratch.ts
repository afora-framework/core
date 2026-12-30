/** A database for one run, and what removes it. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQL } from "bun";

export interface Scratch {
	/** What `MEMBERSHIPS_DB` is set to. */
	readonly url: string;
	drop(): Promise<void>;
}

export type DatabaseKind = "sqlite" | "postgres";

/** A connection of the run itself, not named as those of the application. */
export const probeOf = (url: string) =>
	new SQL(url, { max: 1, connection: { application_name: "load-probe" } });

let made = 0;

/**
 * SQLite: a new file in a temporary directory. Postgres: the database of `url`
 * when it has no table, else a `load_<pid>` beside it, dropped at the end.
 */
export async function scratch(
	kind: DatabaseKind,
	url = process.env.MEMBERSHIPS_PG_URL,
): Promise<Scratch> {
	if (kind === "sqlite") {
		const directory = await mkdtemp(join(tmpdir(), "load-"));
		return {
			url: join(directory, "memberships.db"),
			drop: () => rm(directory, { recursive: true, force: true }),
		};
	}
	// Never SQLite in its place.
	if (!url) throw new Error("--database postgres needs MEMBERSHIPS_PG_URL.");
	const admin = probeOf(url);
	const [{ tables }] = await admin`
		select count(*)::int as tables from pg_tables
		where schemaname not in ('pg_catalog', 'information_schema')`;
	if (tables === 0) {
		await admin.end();
		return { url, drop: async () => {} };
	}
	made += 1;
	const name = `load_${process.pid}_${made}`;
	await admin.unsafe(`create database ${name}`);
	const own = new URL(url);
	own.pathname = `/${name}`;
	return {
		url: own.href,
		drop: async () => {
			await admin.unsafe(`drop database if exists ${name} with (force)`);
			await admin.end();
		},
	};
}
