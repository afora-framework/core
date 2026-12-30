import { keyOutsideOf, type ProviderManyWrite } from "@afora/core/adapters";
import { type Column, inArray, type SQL } from "drizzle-orm";
import type { SqlDialect } from "./dialect";

/** A Drizzle database or transaction, as the provider drives them. */
// biome-ignore lint/suspicious/noExplicitAny: the builders of the two dialects share no type
type Executor = any;

/** Statements run one after another, each given the rows of the one before. */
// biome-ignore lint/suspicious/noExplicitAny: a query builder, and its rows
type Statements<Result> = Generator<any, Result, any[]>;

/** Thrown to undo a write that reached more rows than its limit. */
export const PAST_LIMIT = Symbol("past the limit");

/** Thrown to undo a write that took a key of a row out of its bounds. */
export class OutsideBounds {
	constructor(readonly keys: readonly string[]) {}
}

/** The id of a row written, beside its keys. */
const ID = "$id";

/** How many ids go in one statement: a driver takes 65,535 parameters, or fewer. */
const IDS = 5000;

/** The rows a write reaches, and what it sets; without `changes` it removes them. */
interface ManyTarget {
	readonly table: unknown;
	readonly id: Column;
	readonly matches: SQL | undefined;
	readonly changes: Readonly<Record<string, unknown>> | undefined;
	/** The columns it adds to, by key, and what each may hold after. */
	readonly added: Readonly<Record<string, Column>>;
	readonly bounds: ProviderManyWrite["bounds"];
}

/**
 * Writes every row of `target` and gives how many they are, or throws
 * `PAST_LIMIT` when they are more than `limit`, or `OutsideBounds` when a
 * number leaves what it may hold. It runs in a transaction, which
 * so undoes what was written.
 *
 * On Postgres the rows are held first, in the order of their ids: a call at
 * once that changes one is waited for, and the row is reached only if it still
 * matches. SQLite has one writer, and starts with the write: a transaction that
 * reads first may be refused it.
 */
export function* manyWrittenBy(
	tx: Executor,
	{ table, id, matches, changes, added, bounds }: ManyTarget,
	limit: number,
	dialect: SqlDialect,
): Statements<number> {
	const found = tx
		.select({ id })
		.from(table)
		.where(matches)
		.orderBy(id)
		.limit(limit + 1);
	const write = (which: SQL) =>
		(changes === undefined
			? tx.delete(table)
			: tx.update(table).set(changes)
		).where(which);
	const fields = { ...added, [ID]: id };
	const inside = (rows: readonly Record<string, unknown>[]): number => {
		for (const row of rows) {
			const key = keyOutsideOf(row, bounds);
			if (key !== undefined) throw new OutsideBounds([key]);
		}
		return rows.length;
	};
	if (!dialect.rowLocks) {
		const written = yield write(inArray(id, found)).returning(fields);
		if (written.length > limit) throw PAST_LIMIT;
		return inside(written);
	}
	const held = yield dialect.hold(
		found,
		changes === undefined ? "update" : "no key update",
	);
	if (held.length > limit) throw PAST_LIMIT;
	const ids = held.map((row: { readonly id: unknown }) => row.id);
	let count = 0;
	for (let from = 0; from < ids.length; from += IDS) {
		const chunk = ids.slice(from, from + IDS);
		const which = inArray(id, chunk);
		if (dialect.returning) {
			count += inside(yield write(which).returning(fields));
			continue;
		}
		// Every row is held, so each is written; what the numbers came to is read.
		yield write(which);
		if (Object.keys(added).length > 0)
			inside(yield tx.select(fields).from(table).where(which));
		count += chunk.length;
	}
	return count;
}
