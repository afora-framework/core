/*
 * The transactions of MySQL and MariaDB (#681). Each one is READ COMMITTED: a
 * read sees what others committed, and a locking read holds rows, not the gaps
 * between them.
 */
import { sql } from "drizzle-orm";
import type { Connection } from "./provider";

/** A Drizzle database or transaction of MySQL. */
// biome-ignore lint/suspicious/noExplicitAny: the generics of Drizzle are driver specific
type Executor = any;

const READ_COMMITTED = { isolationLevel: "read committed" } as const;

/** Whether `exec` is a transaction: only a transaction rolls back. */
export const isMysqlTransaction = (exec: Executor): boolean =>
	typeof exec.rollback === "function";

/**
 * Runs `work` in a transaction of its own over the database `db`, READ
 * COMMITTED, whatever the server begins one with.
 */
export const inOwnTransaction = <Result>(
	db: Executor,
	work: (tx: Executor) => Promise<Result>,
): Promise<Result> => db.transaction(work, READ_COMMITTED);

/**
 * Runs `work` in the transaction `exec` is, or else in one of its own: what a
 * write of several statements needs.
 */
export const inOneTransaction = <Result>(
	exec: Executor,
	work: (tx: Executor) => Promise<Result>,
): Promise<Result> =>
	isMysqlTransaction(exec) ? work(exec) : inOwnTransaction(exec, work);

let savepoints = 0;

/** Runs `work` in a savepoint of the transaction `tx`. */
export const inSavepoint = async <Result>(
	tx: Executor,
	work: () => Promise<Result>,
): Promise<Result> => {
	const name = `afora_sp_${++savepoints}`;
	await tx.execute(sql.raw(`SAVEPOINT ${name}`));
	try {
		const result = await work();
		await tx.execute(sql.raw(`RELEASE SAVEPOINT ${name}`));
		return result;
	} catch (error) {
		// What threw is told, not that the savepoint is gone with it.
		await tx.execute(sql.raw(`ROLLBACK TO SAVEPOINT ${name}`)).catch(() => {});
		throw error;
	}
};

/** The connection of a transaction: one nested in it is a savepoint. */
const nestedConnection = (tx: Executor): Connection => ({
	exec: tx,
	transaction: (work) =>
		tx.transaction((inner: Executor) => work(nestedConnection(inner))),
	over: () => false,
});

/** The pool of a mysql2 database, whose transactions are READ COMMITTED. */
export const mysqlConnection = (db: Executor): Connection => ({
	exec: db,
	transaction: (work) =>
		db.transaction(
			(tx: Executor) => work(nestedConnection(tx)),
			READ_COMMITTED,
		),
	over: () => false,
});
