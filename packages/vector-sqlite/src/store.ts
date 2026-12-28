import {
	EmbedderMismatch,
	type Filter,
	type IndexIdentity,
	InvalidRetrieval,
	InvalidVector,
	type Metadata,
	type VectorStore,
} from "@afora/rag/experimental";
import { type Connection, connect, SOURCE } from "./driver";
import { InvalidVectorStore, VectorStoreUnavailable } from "./exceptions";

const MAX_LIMIT = 1000;
/** A plain identifier, short of the names SQLite keeps for itself. */
const TABLE = /^(?!sqlite_)[A-Za-z_][A-Za-z0-9_]{0,62}$/i;
/** How long a write waits for that of another process, in milliseconds. */
const BUSY_MS = 5000;

/** What {@link sqliteVectorStore} takes. */
export interface SqliteVectorStoreOptions {
	/** The file of the database, made when it is missing. Its folder is not. */
	readonly path: string;
	/**
	 * The name of the table, `afora_vectors` by default; `<table>_tags` and
	 * `<table>_identity` are made beside it. One index per name in a file.
	 */
	readonly table?: string;
}

/** A {@link VectorStore} that holds a file open. */
export interface SqliteVectorStore extends VectorStore {
	/**
	 * The ids of the items that pass the filter, `{}` for all, in the order of
	 * their ids: those after `after`, `limit` of them at most (1 to 1000).
	 */
	ids(
		filter: Filter,
		options: { readonly after?: string; readonly limit: number },
	): Promise<readonly string[]>;
	/** Releases the file; the next call opens it again. */
	close(): void;
}

function assertLimit(limit: number): void {
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
		throw new InvalidRetrieval({
			source: SOURCE,
			details: { reason: `limit must be an integer from 1 to ${MAX_LIMIT}` },
		});
	}
}

/**
 * The conditions of a filter, one for each key, and the values they bind: the
 * one meaning of a filter for `search` and `ids`.
 */
const conditionsOf = (filter: Filter | undefined, tags: string) => {
	const wanted = Object.entries(filter ?? {});
	return {
		conditions: wanted.map(
			() => `id IN (SELECT id FROM ${tags} WHERE key = ? AND value = ?)`,
		),
		values: wanted.flatMap(([key, value]) => [
			JSON.stringify(key),
			scalarOf(value),
		]),
	};
};

const invalidStore = (reason: string) =>
	new InvalidVectorStore({ source: SOURCE, details: { reason } });
const invalidVector = (reason: string) =>
	new InvalidVector({ source: SOURCE, details: { reason } });

function assertFinite(vector: readonly number[]): void {
	// by index, so that a hole in a sparse array is seen
	for (let index = 0; index < vector.length; index++) {
		if (!Number.isFinite(vector[index])) {
			throw invalidVector(`the number at ${index} is not finite`);
		}
	}
}

function assertLength(vector: readonly number[], dimensions: number): void {
	if (vector.length !== dimensions) {
		throw invalidVector(
			`it has ${vector.length} numbers, the index has ${dimensions} dimensions`,
		);
	}
}

/** The vector at length 1, or all zeros, as the float32 of sqlite-vec. */
function blobOf(vector: readonly number[]): Uint8Array {
	let largest = 0;
	for (const value of vector) largest = Math.max(largest, Math.abs(value));
	const unit = new Float32Array(vector.length);
	if (largest !== 0) {
		// scaled first, so that the squares of very large numbers do not overflow
		const scaled = vector.map((value) => value / largest);
		let squares = 0;
		for (const value of scaled) squares += value * value;
		const length = Math.sqrt(squares);
		scaled.forEach((value, at) => {
			unit[at] = value / length;
		});
	}
	return new Uint8Array(unit.buffer);
}

/**
 * The rows of `<table>_tags` of some metadata: each key with each value it
 * matches, both as JSON, so that the database compares text and no more.
 */
function tagsOf(metadata: Metadata): [string, string][] {
	return Object.entries(metadata).flatMap(([key, value]) =>
		(Array.isArray(value) ? value : [value])
			.filter((item) => item !== undefined)
			.map((item): [string, string] => [
				JSON.stringify(key),
				JSON.stringify(item),
			]),
	);
}

function jsonOf(metadata: Metadata): string {
	return JSON.stringify(metadata, (key, value) => {
		if (typeof value === "number" && !Number.isFinite(value)) {
			throw invalidStore(
				`the metadata "${key}" is ${value}, which JSON does not keep`,
			);
		}
		return value;
	});
}

/** A scalar as JSON; `null`, which no tag holds, for anything else. */
const scalarOf = (value: unknown): string =>
	typeof value === "string" ||
	typeof value === "boolean" ||
	Number.isFinite(value)
		? JSON.stringify(value)
		: "null";

async function isBusyRetried<T>(run: () => T): Promise<T> {
	const until = Date.now() + BUSY_MS;
	for (;;) {
		try {
			return run();
		} catch (error) {
			const busy = /database is (locked|busy)/i.test(
				error instanceof Error ? error.message : "",
			);
			if (!busy || Date.now() > until) throw error;
			await new Promise((resolve) => setTimeout(resolve, 25));
		}
	}
}

/**
 * A vector store in a SQLite file, for `bun:sqlite` on Bun and `node:sqlite`
 * on Node, with the `sqlite-vec` extension. The search is exact: cosine over
 * every row that passes the filter, so it never gives fewer than `limit` when
 * enough rows pass, and its time grows with the rows.
 *
 * The file is opened on the first call. It is the store's own: several
 * processes of one machine may share it, and nothing else should write to its
 * tables.
 *
 * @experimental
 */
export function sqliteVectorStore({
	path,
	table = "afora_vectors",
}: SqliteVectorStoreOptions): SqliteVectorStore {
	if (typeof path !== "string" || path === "") {
		throw invalidStore("path must be the name of a file");
	}
	if (typeof table !== "string" || !TABLE.test(table)) {
		throw invalidStore(
			"table must be 1 to 63 letters, digits and _, not starting with a digit or with sqlite_",
		);
	}

	const items = `"${table}"`;
	const tags = `"${table}_tags"`;
	const identities = `"${table}_identity"`;
	let opening: Promise<Connection> | undefined;
	let opened: Connection | undefined;

	async function create(): Promise<Connection> {
		const connection = await connect(path);
		try {
			connection.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
			// changing the journal of a file another process holds answers at once
			await isBusyRetried(() => connection.exec("PRAGMA journal_mode = WAL"));
			await isBusyRetried(() =>
				written(connection, () => {
					connection.exec(
						`CREATE TABLE IF NOT EXISTS ${identities} (one INTEGER PRIMARY KEY CHECK (one = 1), embedder TEXT NOT NULL, dimensions INTEGER NOT NULL);
						CREATE TABLE IF NOT EXISTS ${items} (id TEXT PRIMARY KEY, vector BLOB NOT NULL, metadata TEXT NOT NULL);
						CREATE TABLE IF NOT EXISTS ${tags} (key TEXT NOT NULL, value TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (key, value, id)) WITHOUT ROWID;
						CREATE INDEX IF NOT EXISTS "${table}_tags_id" ON ${tags} (id);`,
					);
				}),
			);
		} catch (error) {
			connection.close();
			throw new VectorStoreUnavailable({
				source: SOURCE,
				details: {
					reason: `"${path}" is not a database this store can use (${error instanceof Error ? error.message : error})`,
				},
				cause: error,
			});
		}
		opened = connection;
		return connection;
	}

	/** The connection, opened once; a failure is tried again on the next call. */
	const database = () => {
		opening ??= create().catch((error: unknown) => {
			opening = undefined;
			throw error;
		});
		return opening;
	};

	/** `run` in a transaction that holds the lock of writing from its start. */
	function written<T>(connection: Connection, run: () => T): T {
		connection.exec("BEGIN IMMEDIATE");
		try {
			const result = run();
			connection.exec("COMMIT");
			return result;
		} catch (error) {
			connection.exec("ROLLBACK");
			throw error;
		}
	}

	const identityIn = (connection: Connection): IndexIdentity | undefined => {
		const [row] = connection
			.prepare(`SELECT embedder, dimensions FROM ${identities}`)
			.all() as IndexIdentity[];
		return row && { embedder: row.embedder, dimensions: row.dimensions };
	};

	const removal = (connection: Connection) => {
		const tagged = connection.prepare(`DELETE FROM ${tags} WHERE id = ?`);
		const item = connection.prepare(`DELETE FROM ${items} WHERE id = ?`);
		return (id: string) => {
			tagged.run(id);
			item.run(id);
		};
	};

	return {
		async identity() {
			return identityIn(await database());
		},

		async claim({ embedder, dimensions }) {
			const connection = await database();
			written(connection, () => {
				const claimed = identityIn(connection);
				if (!claimed) {
					connection
						.prepare(
							`INSERT INTO ${identities} (one, embedder, dimensions) VALUES (1, ?, ?)`,
						)
						.run(embedder, dimensions);
				} else if (
					claimed.embedder !== embedder ||
					claimed.dimensions !== dimensions
				) {
					throw new EmbedderMismatch({
						source: SOURCE,
						details: { index: claimed, given: { embedder, dimensions } },
					});
				}
			});
		},

		async upsert(given) {
			const connection = await database();
			written(connection, () => {
				const claimed = identityIn(connection);
				if (!claimed) {
					throw invalidVector(
						"the index has no identity yet: call claim before upsert",
					);
				}
				const remove = removal(connection);
				const insert = connection.prepare(
					`INSERT INTO ${items} (id, vector, metadata) VALUES (?, ?, ?)`,
				);
				const tag = connection.prepare(
					`INSERT OR IGNORE INTO ${tags} (key, value, id) VALUES (?, ?, ?)`,
				);
				// one that is refused rolls back those written before it
				for (const { id, vector, metadata } of given) {
					assertLength(vector, claimed.dimensions);
					assertFinite(vector);
					const json = jsonOf(metadata);
					remove(id);
					insert.run(id, blobOf(vector), json);
					for (const [key, value] of tagsOf(metadata)) tag.run(key, value, id);
				}
			});
		},

		async search(vector, { limit, filter }) {
			assertLimit(limit);
			assertFinite(vector);
			const connection = await database();
			const claimed = identityIn(connection);
			if (!claimed) return [];
			assertLength(vector, claimed.dimensions);
			const { conditions, values } = conditionsOf(filter, tags);
			const where = conditions.length
				? `WHERE ${conditions.join(" AND ")}`
				: "";
			const rows = connection
				.prepare(
					// a distance to or from a zero vector is NULL, and scores 0
					`SELECT id, metadata, coalesce(1 - vec_distance_cosine(vector, ?), 0) AS score FROM ${items} ${where} ORDER BY score DESC, id LIMIT ?`,
				)
				.all(blobOf(vector), ...values, limit) as {
				id: string;
				metadata: string;
				score: number;
			}[];
			return rows.map(({ id, metadata, score }) => ({
				id,
				score,
				metadata: JSON.parse(metadata) as Metadata,
			}));
		},

		async ids(filter, { after, limit }) {
			assertLimit(limit);
			const connection = await database();
			const { conditions, values } = conditionsOf(filter, tags);
			if (after !== undefined) {
				conditions.push("id > ?");
				values.push(after);
			}
			const where = conditions.length
				? `WHERE ${conditions.join(" AND ")}`
				: "";
			const rows = connection
				.prepare(`SELECT id FROM ${items} ${where} ORDER BY id LIMIT ?`)
				.all(...values, limit) as { id: string }[];
			return rows.map((row) => row.id);
		},

		async remove(ids) {
			const connection = await database();
			written(connection, () => {
				const remove = removal(connection);
				for (const id of ids) remove(id);
			});
		},

		async clear() {
			const connection = await database();
			written(connection, () => {
				for (const name of [tags, items, identities]) {
					connection.exec(`DELETE FROM ${name}`);
				}
			});
		},

		close() {
			opened?.close();
			opened = undefined;
			opening = undefined;
		},
	};
}
