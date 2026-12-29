/*
 * The writes of MySQL and MariaDB, which give no row back (#681). The row is
 * locked and read first, checked, and then written by its id, all in one
 * transaction. How many rows a statement says it changed decides nothing: a
 * flag of the client says whether those left as they were count.
 */
import type { Column, SQL } from "drizzle-orm";
import { inOneTransaction } from "./mysql-connection";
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
