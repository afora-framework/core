/*
 * What the session of a MySQL or MariaDB connection has to be (#681), asked
 * before what relies on it: the operations, `migrate` and the journal.
 */
import { InvalidRepositoryDeclaration } from "@afora/core";
import { type SQL, sql } from "drizzle-orm";

/** What the session checks learn of the server. */
export interface MysqlServer {
	mariadb: boolean;
}

function invalid(reason: string): never {
	throw new InvalidRepositoryDeclaration({
		source: "drizzle",
		details: { reason },
	});
}

/** Whether `version` is at least `least`, both as `8.0.21`. */
function atLeast(version: string, least: readonly number[]): boolean {
	const parts = (/^\d+(?:\.\d+)*/.exec(version)?.[0] ?? "")
		.split(".")
		.map(Number);
	for (const [index, wanted] of least.entries()) {
		const found = parts[index] ?? 0;
		if (found !== wanted) return found > wanted;
	}
	return true;
}

/** What the session of a connection says of itself. */
export interface MysqlSession {
	readonly mode: string;
	readonly charset: string;
	readonly autocommit: unknown;
	readonly version: string;
	/** `max_sort_length`: the bytes of a value MariaDB sorts by. */
	readonly sortLength?: unknown;
}

/** The server of `session`, refused when what it writes could not be relied on. */
export function serverOf({
	mode,
	charset,
	autocommit,
	version,
	sortLength = 1024,
}: MysqlSession): MysqlServer {
	const modes = mode.toUpperCase().split(",");
	const mariadb = /mariadb/i.test(version);
	if (!atLeast(version, mariadb ? [11, 4, 5] : [8, 0, 21]))
		invalid(
			`@afora/drizzle needs MySQL 8.0.21 or MariaDB 11.4.5 at least, and the server is ${version}.`,
		);
	if (
		!modes.includes("STRICT_TRANS_TABLES") &&
		!modes.includes("STRICT_ALL_TABLES")
	)
		invalid(
			"The sql_mode of the session is not strict, so MySQL would cut or change a value without saying: add STRICT_TRANS_TABLES or STRICT_ALL_TABLES.",
		);
	if (modes.includes("NO_BACKSLASH_ESCAPES"))
		invalid(
			"The sql_mode of the session has NO_BACKSLASH_ESCAPES, under which the escaping of mysql2 does not hold: take it out.",
		);
	if (modes.includes("PAD_CHAR_TO_FULL_LENGTH"))
		invalid(
			"The sql_mode of the session has PAD_CHAR_TO_FULL_LENGTH, under which a char column gives back a value that was not written: take it out.",
		);
	if (charset !== "utf8mb4")
		invalid(
			`The character_set_client of the session is ${charset}: it must be utf8mb4.`,
		);
	if (Number(autocommit) !== 1)
		invalid(
			"The session has autocommit off, under which a write is not committed: turn it on.",
		);
	if (mariadb && Number(sortLength) < 1024)
		invalid(
			`The max_sort_length of the session is ${sortLength}, under which MariaDB sorts only the start of a text, and a walk by id could give another order: set it to 1024, its default, or more.`,
		);
	return { mariadb };
}

/** The server of the session of `exec`, refused when it cannot be relied on. */
export const readSession = async (exec: {
	execute(query: SQL): PromiseLike<unknown>;
}): Promise<MysqlServer> => {
	const [[row]] = (await exec.execute(
		sql`select @@sql_mode as mode, @@character_set_client as charset, @@autocommit as autocommit, version() as version, @@max_sort_length as sortLength`,
	)) as [[MysqlSession]];
	return serverOf(row);
};
