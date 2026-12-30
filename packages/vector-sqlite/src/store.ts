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
/**
 * A plain identifier, short of the names SQLite keeps for itself. Lower case
 * only: SQLite takes `Docs` and `docs` for one table.
 */
const TABLE = /^(?!sqlite_)[a-z_][a-z0-9_]{0,62}$/;
/** How long a write waits for that of another process, in milliseconds. */
const BUSY_MS = 5000;

/** What {@link sqliteVectorStore} takes. */
export interface SqliteVectorStoreOptions {
	/** The file of the database, made when it is missing. Its folder is not. */
	readonly path: string;
	/**
	 * The name of the table, `afora_vectors` by default, in lower case;
	 * `<table>:tags` and `<table>:identity` are made beside it, names that no
	 * other `table` can be. One index per name in a file.
	 */
	readonly table?: string;
}

/** A {@link VectorStore} that holds a file open. */
export interface SqliteVectorStore extends VectorStore {
	/**
	 * The ids of the items that pass `filter`, every id without one, in the
	 * order of their ids: those after `after`, `limit` of them at most (1 to
	 * 1000), and fewer only when no more are left.
	 */
	ids(options: {
		filter?: Filter;
		after?: string;
		limit: number;
	}): Promise<string[]>;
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
 * Conditions joined with AND, in halves: a chain of them is as deep as it is
 * long, and SQLite refuses a tree of a thousand.
 */
const allOf = (conditions: readonly string[]): string => {
	if (conditions.length === 1) return conditions[0] as string;
	const half = Math.ceil(conditions.length / 2);
	return `(${allOf(conditions.slice(0, half))} AND ${allOf(conditions.slice(half))})`;
};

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
		values: wanted.flatMap(([key, value]): unknown[] => [
			JSON.stringify(key),
			scalarOf(value),
		]),
	};
};

const whereOf = (conditions: readonly string[]) =>
	conditions.length ? `WHERE ${allOf(conditions)}` : "";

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
 * An id as the bytes of its UTF-16 code units, big end first: any string is
 * kept, and bytes compare as `<` compares strings in the memory store.
 */
function keyOf(id: string): Uint8Array {
	const bytes = new Uint8Array(id.length * 2);
	for (let at = 0; at < id.length; at++) {
		const unit = id.charCodeAt(at);
		bytes[at * 2] = unit >> 8;
		bytes[at * 2 + 1] = unit & 0xff;
	}
	return bytes;
}

function idOf(key: Uint8Array): string {
	let id = "";
	for (let at = 0; at < key.length; at += 2) {
		id += String.fromCharCode(((key[at] ?? 0) << 8) | (key[at + 1] ?? 0));
	}
	return id;
}

/**
 * The rows of `<table>:tags` of some metadata: each key with each value it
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

const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

const isBusy = (error: unknown) =>
	/database (table )?is (locked|busy)/i.test(reasonOf(error));

const unavailable = (reason: string, cause: unknown) =>
	new VectorStoreUnavailable({ source: SOURCE, details: { reason }, cause });

const busy = (path: string, cause: unknown) =>
	unavailable(
		`"${path}" is busy: another process held it for more than ${BUSY_MS / 1000} seconds. Try again when it is done`,
		cause,
	);

async function retriedWhileBusy<T>(run: () => T): Promise<T> {
	const until = Date.now() + BUSY_MS;
	for (;;) {
		try {
			return run();
		} catch (error) {
			if (!isBusy(error) || Date.now() > until) throw error;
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
			"table must be 1 to 63 lower case letters, digits and _, not starting with a digit or with sqlite_",
		);
	}

	// `:` is in no `table`, so these are the names of no other store
	const names = [table, `${table}:tags`, `${table}:identity`, `${table}:by_id`];
	const [items, tags, identities, byId] = names.map((name) => `"${name}"`) as [
		string,
		string,
		string,
		string,
	];
	let opening: Promise<Connection> | undefined;

	/**
	 * Whether the tables are there, asked without the lock of writing. A
	 * `table` that is there without the others was not made by this store.
	 */
	function made(connection: Connection): boolean {
		const found = connection
			.prepare("SELECT name FROM sqlite_master WHERE name IN (?, ?, ?, ?)")
			.all(...names) as { name: string }[];
		if (found.length === names.length) return true;
		if (found.length > 0) {
			throw unavailable(
				`"${path}" already holds "${found[0]?.name}", which this store did not make: give it another table or another file`,
				undefined,
			);
		}
		return false;
	}

	async function create(): Promise<Connection> {
		const connection = await connect(path);
		try {
			connection.exec(`PRAGMA busy_timeout = ${BUSY_MS}`);
			// a file that is ready is only read, so that a writer holds nobody off
			if (!(await retriedWhileBusy(() => made(connection)))) {
				// changing the journal of a file another process holds answers at once
				await retriedWhileBusy(() =>
					connection.exec("PRAGMA journal_mode = WAL"),
				);
				await retriedWhileBusy(() =>
					written(connection, () => {
						// another process may have made them since they were asked for
						if (made(connection)) return;
						connection.exec(
							`CREATE TABLE ${identities} (one INTEGER PRIMARY KEY CHECK (one = 1), embedder TEXT NOT NULL, dimensions INTEGER NOT NULL);
							CREATE TABLE ${items} (id BLOB PRIMARY KEY, vector BLOB NOT NULL, metadata TEXT NOT NULL);
							CREATE TABLE ${tags} (key TEXT NOT NULL, value TEXT NOT NULL, id BLOB NOT NULL, PRIMARY KEY (key, value, id)) WITHOUT ROWID;
							CREATE INDEX ${byId} ON ${tags} (id);`,
						);
					}),
				);
			}
		} catch (error) {
			connection.close();
			if (error instanceof VectorStoreUnavailable) throw error;
			if (isBusy(error)) throw busy(path, error);
			throw unavailable(
				`"${path}" is not a database this store can use (${reasonOf(error)})`,
				error,
			);
		}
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

	/** What the calls of the port run: a busy file is said to be busy. */
	async function used<T>(run: (connection: Connection) => T): Promise<T> {
		const connection = await database();
		try {
			return run(connection);
		} catch (error) {
			throw isBusy(error) ? busy(path, error) : error;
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
		return (key: Uint8Array) => {
			tagged.run(key);
			item.run(key);
		};
	};

	return {
		identity: () => used(identityIn),

		claim: ({ embedder, dimensions }) =>
			used((connection) =>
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
				}),
			),

		upsert: (given) =>
			used((connection) =>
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
						const stored = keyOf(id);
						remove(stored);
						insert.run(stored, blobOf(vector), json);
						for (const [key, value] of tagsOf(metadata)) {
							tag.run(key, value, stored);
						}
					}
				}),
			),

		async search(vector, { limit, filter }) {
			assertLimit(limit);
			assertFinite(vector);
			return used((connection) => {
				const claimed = identityIn(connection);
				if (!claimed) return [];
				assertLength(vector, claimed.dimensions);
				const { conditions, values } = conditionsOf(filter, tags);
				const rows = connection
					.prepare(
						// a distance to or from a zero vector is NULL, and scores 0
						`SELECT id, metadata, coalesce(1 - vec_distance_cosine(vector, ?), 0) AS score FROM ${items} ${whereOf(conditions)} ORDER BY score DESC, id LIMIT ?`,
					)
					.all(blobOf(vector), ...values, limit) as {
					id: Uint8Array;
					metadata: string;
					score: number;
				}[];
				return rows.map(({ id, metadata, score }) => ({
					id: idOf(id),
					score,
					metadata: JSON.parse(metadata) as Metadata,
				}));
			});
		},

		async ids({ filter, after, limit }) {
			assertLimit(limit);
			return used((connection) => {
				const { conditions, values } = conditionsOf(filter, tags);
				if (after !== undefined) {
					conditions.push("id > ?");
					values.push(keyOf(after));
				}
				const rows = connection
					.prepare(
						`SELECT id FROM ${items} ${whereOf(conditions)} ORDER BY id LIMIT ?`,
					)
					.all(...values, limit) as { id: Uint8Array }[];
				return rows.map((row) => idOf(row.id));
			});
		},

		remove: (ids) =>
			used((connection) =>
				written(connection, () => {
					const remove = removal(connection);
					for (const id of ids) remove(keyOf(id));
				}),
			),

		clear: () =>
			used((connection) =>
				written(connection, () => {
					for (const name of [tags, items, identities]) {
						connection.exec(`DELETE FROM ${name}`);
					}
				}),
			),

		close() {
			const pending = opening;
			opening = undefined;
			// after the calls already waiting for it, which asked first
			pending?.then(
				(connection) => connection.close(),
				() => {},
			);
		},
	};
}
