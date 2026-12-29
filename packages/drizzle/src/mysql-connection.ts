/*
 * The transactions of MySQL and MariaDB (#681). Each one is READ COMMITTED: a
 * read sees what others committed, and a locking read holds rows, not the gaps
 * between them.
 *
 * After a deadlock the server has rolled the whole transaction back and commits
 * each statement that follows by itself; after a lock wait timeout it may have
 * done the same (`innodb_rollback_on_timeout`). Either one loses the
 * transaction: nothing more of it is sent but a rollback, and it ends with that
 * error, even if its work caught it.
 */
import { sql } from "drizzle-orm";
import { losesTransaction } from "./driver-error";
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

/** Why the whole transaction is lost, once it is. */
interface Whole {
	by?: { readonly error: unknown };
}

/** Throws what lost the transaction, when something did. */
const assertKept = ({ by }: Whole): void => {
	if (by) throw by.error;
};

/** `work` over a transaction, which fails if it was lost meanwhile. */
const kept = async <Result>(
	whole: Whole,
	work: () => Promise<Result>,
): Promise<Result> => {
	const result = await work();
	assertKept(whole);
	return result;
};

/** The connection of a transaction: one nested in it is a savepoint. */
const nestedConnection = (tx: Executor, whole: Whole): Connection => ({
	exec: tx,
	transaction: async (work) => {
		assertKept(whole);
		return inSavepoint(tx, () =>
			kept(whole, () => work(nestedConnection(tx, whole))),
		);
	},
	over: () => whole.by !== undefined,
	lost: () => whole.by,
	failed: (error) => {
		if (losesTransaction(error)) whole.by ??= { error };
	},
});

/** The pool of a mysql2 database, whose transactions are READ COMMITTED. */
export const mysqlConnection = (db: Executor): Connection => ({
	exec: db,
	transaction: (work) => {
		const whole: Whole = {};
		return inOwnTransaction(db, (tx) =>
			kept(whole, () => work(nestedConnection(tx, whole))),
		);
	},
	over: () => false,
});
