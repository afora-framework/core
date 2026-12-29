/*
 * The transactions of MySQL and MariaDB (#681). Each one is READ COMMITTED: a
 * read sees what others committed, and a locking read holds rows, not the gaps
 * between them.
 */
import type { Connection } from "./provider";

/** A Drizzle database or transaction of MySQL. */
// biome-ignore lint/suspicious/noExplicitAny: the generics of Drizzle are driver specific
type Executor = any;

const READ_COMMITTED = { isolationLevel: "read committed" } as const;

/**
 * Runs `work` in the transaction `exec` is, or else in one of its own: what a
 * write of several statements needs.
 */
export const inOneTransaction = <Result>(
	exec: Executor,
	work: (tx: Executor) => Promise<Result>,
): Promise<Result> =>
	// Only a transaction rolls back.
	typeof exec.rollback === "function"
		? work(exec)
		: exec.transaction(work, READ_COMMITTED);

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
