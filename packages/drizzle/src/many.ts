import { type Column, inArray, type SQL } from "drizzle-orm";

/** A Drizzle database or transaction, as the provider drives them. */
// biome-ignore lint/suspicious/noExplicitAny: the builders of the two dialects share no type
type Executor = any;

/** Statements run one after another, each given the rows of the one before. */
// biome-ignore lint/suspicious/noExplicitAny: a query builder, and its rows
type Statements<Result> = Generator<any, Result, any[]>;

/** Thrown to undo a write that reached more rows than its limit. */
export const PAST_LIMIT = Symbol("past the limit");

/** How many ids go in one statement: a driver takes 65,535 parameters, or fewer. */
const IDS = 5000;

/** The rows a write reaches, and what it sets; without `changes` it removes them. */
interface ManyTarget {
	readonly table: unknown;
	readonly id: Column;
	readonly matches: SQL | undefined;
	readonly changes: Readonly<Record<string, unknown>> | undefined;
}

/**
 * Writes every row of `target` and gives how many they are, or throws
 * `PAST_LIMIT` when they are more than `limit`. It runs in a transaction, which
 * so undoes what was written.
 *
 * On Postgres the rows are held first, in the order of their ids: a call at
 * once that changes one is waited for, and the row is reached only if it still
 * matches. SQLite has one writer, and starts with the write: a transaction that
 * reads first may be refused it.
 */
export function* manyWrittenBy(
	tx: Executor,
	{ table, id, matches, changes }: ManyTarget,
	limit: number,
	postgres: boolean,
): Statements<number> {
	const found = tx
		.select({ id })
		.from(table)
		.where(matches)
		.orderBy(id)
		.limit(limit + 1);
	const write = (which: SQL) =>
		(changes === undefined ? tx.delete(table) : tx.update(table).set(changes))
			.where(which)
			.returning({ id });
	if (!postgres) {
		const written = yield write(inArray(id, found));
		if (written.length > limit) throw PAST_LIMIT;
		return written.length;
	}
	const held = yield found.for(
		changes === undefined ? "update" : "no key update",
	);
	if (held.length > limit) throw PAST_LIMIT;
	const ids = held.map((row: { readonly id: unknown }) => row.id);
	let count = 0;
	for (let from = 0; from < ids.length; from += IDS) {
		const written = yield write(inArray(id, ids.slice(from, from + IDS)));
		count += written.length;
	}
	return count;
}
