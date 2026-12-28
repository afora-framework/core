import { VectorStoreUnavailable } from "./exceptions";

/** What the store needs of `bun:sqlite` and of `node:sqlite`. */
interface Statement {
	run(...values: unknown[]): unknown;
	all(...values: unknown[]): unknown[];
}

export interface Connection {
	exec(sql: string): void;
	prepare(sql: string): Statement;
	close(): void;
}

interface Database extends Connection {
	loadExtension(path: string): void;
}

export const SOURCE = "sqliteVectorStore";

const reasonOf = (error: unknown) =>
	(error instanceof Error ? error.message : String(error)).split("\n")[0];

const unavailable = (reason: string, cause: unknown) =>
	new VectorStoreUnavailable({ source: SOURCE, details: { reason }, cause });

const isBun = () => typeof process.versions.bun === "string";

/** Where the extension of `sqlite-vec` is, loaded only when a store is used. */
async function extensionPath(): Promise<string> {
	try {
		const sqliteVec = await import("sqlite-vec");
		return sqliteVec.getLoadablePath();
	} catch (error) {
		throw unavailable(
			`sqlite-vec could not be loaded (${reasonOf(error)}). Install it: bun add sqlite-vec, or npm install sqlite-vec`,
			error,
		);
	}
}

async function databaseOf(path: string): Promise<Database> {
	if (isBun()) {
		const { Database } = await import("bun:sqlite");
		return new Database(path) as unknown as Database;
	}
	const { DatabaseSync } = await import("node:sqlite");
	return new DatabaseSync(path, {
		allowExtension: true,
	}) as unknown as Database;
}

/** A connection to the file, with the extension loaded. */
export async function connect(path: string): Promise<Connection> {
	const extension = await extensionPath();
	let database: Database;
	try {
		database = await databaseOf(path);
	} catch (error) {
		throw unavailable(
			`"${path}" could not be opened (${reasonOf(error)})`,
			error,
		);
	}
	try {
		database.loadExtension(extension);
	} catch (error) {
		database.close();
		throw unavailable(
			isBun() && process.platform === "darwin"
				? `the SQLite of macOS loads no extension (${reasonOf(error)}). Before any database is open, call Database.setCustomSQLite of bun:sqlite with one that does, for example "/opt/homebrew/opt/sqlite/lib/libsqlite3.dylib" after brew install sqlite`
				: `sqlite-vec could not be loaded into SQLite (${reasonOf(error)})`,
			error,
		);
	}
	return database;
}
