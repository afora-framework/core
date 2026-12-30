/*
 * The writes of MySQL and MariaDB, which give no row back (#681). The row is
 * locked and read first, checked, and then written by its id, all in one
 * transaction. How many rows a statement says it changed decides nothing: a
 * flag of the client says whether those left as they were count.
 */
import { type Column, eq, type SQL, sql } from "drizzle-orm";
import {
	inOneTransaction,
	inOwnTransaction,
	isMysqlTransaction,
} from "./mysql-connection";
import type { DrizzleTable } from "./provider";

/** A Drizzle database or transaction of MySQL. */
// biome-ignore lint/suspicious/noExplicitAny: the generics of Drizzle are driver specific
type Executor = any;

/** What a write of one row refuses it for, once it is held. */
export interface LockedRow {
	readonly table: DrizzleTable;
	/** The condition on the id, and its column. */
	readonly row: SQL;
	readonly id: Column;
	/** The tenant of the call, and its column as a read selects it. */
	readonly tenant:
		| {
				readonly selected: Column | SQL;
				refuses(stored: unknown): boolean;
				mismatch(): Error;
		  }
		| undefined;
	/** The column of the version and the one expected, when one is. */
	readonly version:
		| { readonly column: Column; readonly expected: number }
		| undefined;
	notFound(): Error;
	conflict(stored: unknown): Error;
}

/**
 * Holds the row, refuses it when it is not there, is of another tenant or of
 * another version, and `write`s, in one transaction: none of it can change in
 * between.
 */
export const writeLocked = (
	exec: Executor,
	{ table, row, id, tenant, version, notFound, conflict }: LockedRow,
	write: (tx: Executor) => Promise<unknown>,
): Promise<void> =>
	inOneTransaction(exec, async (tx) => {
		const [stored] = (await tx
			.select({
				id,
				...(tenant ? { tenant: tenant.selected } : {}),
				...(version ? { version: version.column } : {}),
			})
			.from(table)
			.where(row)
			.for("update")) as { tenant?: unknown; version?: unknown }[];
		if (!stored) throw notFound();
		if (tenant?.refuses(stored.tenant)) throw tenant.mismatch();
		// A row stored before the entity was versioned has no version (null): it
		// reads back as version 1.
		if (version && (stored.version ?? 1) !== version.expected)
			throw conflict(stored.version);
		await write(tx);
	});

/** A row by the keys of the Drizzle table, as a read of it selects them. */
type Row = Record<string, unknown>;

/** Where a write reads the row it wrote back from. */
interface Written {
	readonly table: DrizzleTable;
	/** The condition on the id. */
	readonly row: SQL;
	/** What a read selects, by data key. */
	readonly selection: Readonly<Record<string, Column | SQL>>;
}

const readBack = async (
	tx: Executor,
	{ table, row, selection }: Written,
): Promise<Row> => {
	const [stored] = (await tx.select(selection).from(table).where(row)) as Row[];
	return stored as Row;
};

/**
 * Holds the row that `matches`, `write`s it by its id and gives it as stored;
 * `undefined`, with nothing written, when none matches.
 */
export const patchLocked = (
	exec: Executor,
	written: Written & { readonly id: Column; readonly matches: SQL | undefined },
	write: (tx: Executor) => Promise<unknown>,
): Promise<Row | undefined> =>
	inOneTransaction(exec, async (tx) => {
		const [held] = (await tx
			.select({ id: written.id })
			.from(written.table)
			.where(written.matches)
			.for("update")) as Row[];
		if (!held) return undefined;
		await write(tx);
		return readBack(tx, written);
	});

/** What `increment` does to one row. */
export interface LockedIncrement extends Written {
	readonly id: Column;
	readonly tenant: LockedRow["tenant"];
	/** The column of the soft delete, when the table has one. */
	readonly deleted: Column | undefined;
	/** Whether the stored row has not expired, for an entity that expires. */
	readonly fresh: SQL | undefined;
	/** What it sets on a row that is there. */
	readonly changes: Row;
	/** The row to insert when none is there; its id is left alone on a replace. */
	readonly create: Row | undefined;
	/** The key of the id in the Drizzle table. */
	readonly idProperty: string;
	notFound(): Error;
	/** The violation of an id that is taken. */
	takenId(): Error;
	/** Whether `error` is that violation. */
	isTakenId(error: unknown): boolean;
	/** Runs a statement that writes, its unique violation told. */
	write(statement: () => PromiseLike<unknown>): Promise<unknown>;
}

/**
 * Adds to the row of the id, held first: `undefined` when there is none. An
 * expired one is replaced by `create`.
 */
const addToHeld = async (
	tx: Executor,
	spec: LockedIncrement,
): Promise<Row | undefined> => {
	const { table, row, id, tenant, deleted, fresh, changes, create } = spec;
	const [held] = (await tx
		.select({
			id,
			...(tenant ? { tenant: tenant.selected } : {}),
			...(deleted ? { deleted } : {}),
			...(fresh ? { fresh: sql<number>`(${fresh})` } : {}),
		})
		.from(table)
		.where(row)
		.for("update")) as Row[];
	if (!held) return undefined;
	if (tenant?.refuses(held.tenant)) throw tenant.mismatch();
	// A soft-deleted row keeps its id, as an insert finds.
	if (deleted && held.deleted !== null)
		throw create ? spec.takenId() : spec.notFound();
	const expired = fresh !== undefined && Number(held.fresh) !== 1;
	if (expired && !create) throw spec.notFound();
	const { [spec.idProperty]: _, ...replaced } = create ?? {};
	await spec.write(() =>
		tx
			.update(table)
			.set(expired ? replaced : changes)
			.where(row),
	);
	return readBack(tx, spec);
};

const insertCreated = async (
	tx: Executor,
	spec: LockedIncrement,
): Promise<Row> => {
	await spec.write(() => tx.insert(spec.table).values(spec.create as Row));
	return readBack(tx, spec);
};

/** The calls a transaction of its own is begun for, the id taken each time. */
const ATTEMPTS = 3;

/** Thrown to roll back a transaction whose insert found the id taken. */
class Taken {
	constructor(readonly violation: unknown) {}
}

/**
 * The row is created by one call alone: the others find the id taken, roll
 * back and start over. One that stayed would keep a lock it shares with the
 * others, and they would deadlock to add to the row.
 */
const createInOwnTransaction = async (
	db: Executor,
	spec: LockedIncrement,
): Promise<Row> => {
	for (let attempt = 1; ; attempt++) {
		try {
			return await inOwnTransaction(db, async (tx) => {
				const added = await addToHeld(tx, spec);
				if (added) return added;
				try {
					return await insertCreated(tx, spec);
				} catch (error) {
					if (spec.isTakenId(error)) throw new Taken(error);
					throw error;
				}
			});
		} catch (error) {
			if (!(error instanceof Taken)) throw error;
			if (attempt === ATTEMPTS) throw error.violation;
		}
	}
};

/**
 * The transaction is the caller's, which cannot start over: the call that
 * finds the id taken holds the row and adds to it. Calls that create one row
 * at once may then deadlock, and the database ends some of them.
 */
const createInCallersTransaction = async (
	tx: Executor,
	spec: LockedIncrement,
): Promise<Row> => {
	const added = await addToHeld(tx, spec);
	if (added) return added;
	try {
		return await insertCreated(tx, spec);
	} catch (error) {
		if (!spec.isTakenId(error)) throw error;
		const taken = await addToHeld(tx, spec);
		if (taken) return taken;
		throw error;
	}
};

/** Adds to the row of an id or, with `create`, inserts it; all or nothing. */
export const incrementLocked = (
	exec: Executor,
	spec: LockedIncrement,
): Promise<Row> => {
	if (spec.create === undefined)
		return inOneTransaction(exec, async (tx) => {
			const added = await addToHeld(tx, spec);
			if (added) return added;
			throw spec.notFound();
		});
	return isMysqlTransaction(exec)
		? createInCallersTransaction(exec, spec)
		: createInOwnTransaction(exec, spec);
};

/** A statement, or what it read. */
// biome-ignore lint/suspicious/noExplicitAny: a query builder, and its rows
type Statements<Result> = Generator<any, Result, any[]>;

/**
 * The next number of `counter`, which is held until the transaction ends:
 * two of one counter wait for each other. `first` is what a counter that is
 * not there starts with.
 */
export function* nextNumber(
	tx: Executor,
	// biome-ignore lint/suspicious/noExplicitAny: the table of the counters
	counters: any,
	counter: string,
	first: SQL,
): Statements<number> {
	const next = { value: sql`${counters.value} + 1` };
	const where = eq(counters.counter, counter);
	const read = () =>
		tx
			.select({ value: counters.value })
			.from(counters)
			.where(where)
			.for("update");
	let [held] = yield read();
	if (held) {
		yield tx.update(counters).set(next).where(where);
		return Number(held.value) + 1;
	}
	// A counter made meanwhile is added to, after it is committed.
	yield tx
		.insert(counters)
		.values({ counter, value: first })
		.onDuplicateKeyUpdate({ set: next });
	[held] = yield read();
	return Number(held?.value);
}
