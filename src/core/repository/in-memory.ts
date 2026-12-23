import type { IdValue } from "../entity/types/id.interface";
import { declaredRecordNameOf, recordNameOf } from "../record/name";
import {
	InvalidRepositoryDeclaration,
	InvalidRepositoryIncrement,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
} from "./exceptions";
import { providerOf } from "./provider";
import { matchesQuery, nowOf, sameValue, selectRows } from "./query";
import { ExpectedRow, expectedRowOf, sameStored } from "./stored-row";
import type {
	AnyRepositoryEntity,
	IncrementBounds,
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import type {
	MigrationJournal,
	MigrationJournalEntry,
} from "./types/schema.interface";

/**
 * The provider of `inMemoryProvider`: it runs transactions, reads by cursor,
 * honors expected versions, increments atomically, leaves expired records
 * out and assigns `Serial` ids.
 */
export type InMemoryProvider = IRepositoryProvider & {
	/**
	 * Empties the provider once no transaction is running: every table, and
	 * the `Serial` sequences start again at 1. With `entity` (the name an
	 * entity declares, its class name without one, or the class itself),
	 * only the table of that entity and its sequence. It also empties its
	 * `journal`, or only the entries of that entity.
	 */
	clear(entity?: string | AnyRepositoryEntity): Promise<void>;
	/** The plans `app.migrate` applied through it, kept in memory. */
	readonly journal: MigrationJournal;
	readonly capabilities: {
		readonly transactions: true;
		readonly keyset: true;
		readonly versioning: true;
		readonly atomic: true;
		readonly expiry: true;
		readonly generatedIds: true;
	};
};

type Table = Map<IdValue, RepositoryData>;
/** By declared name (a string), or by entity class for an entity without one. */
type Tables = Map<string | object, Table>;

const tableKeys = new WeakMap<object, string | object>();

/**
 * The key of the table of `entity`: the name it declares (`name`, or a
 * `static recordName`, as the context `app.migrate` makes for a previous
 * name), as a database names its tables; the class itself otherwise, since
 * every entity without a name is called after its class (`entity` when
 * anonymous), which two unrelated entities can share.
 */
function tableKeyOf(entity: object): string | object {
	let key = tableKeys.get(entity);
	if (key === undefined) {
		key = declaredRecordNameOf(entity) ?? entity;
		tableKeys.set(entity, key);
	}
	return key;
}

/** The id of a stored value. */
function idOf(data: RepositoryData): IdValue {
	return data.id as IdValue;
}

/** Stored rows are private and replaced, never mutated, so copying the maps isolates a snapshot. */
function snapshotOf(tables: Tables): Tables {
	return new Map([...tables].map(([key, table]) => [key, new Map(table)]));
}

const copy = (data: RepositoryData): RepositoryData => structuredClone(data);

function assertInBounds(
	context: RepositoryContext,
	values: Readonly<Record<string, unknown>>,
	bounds: Readonly<Record<string, IncrementBounds>> | undefined,
): void {
	if (bounds === undefined) return;
	const issues: {
		readonly code: "invalid_value";
		readonly path: readonly string[];
		readonly message: string;
		readonly source: string;
	}[] = [];
	for (const [key, limit] of Object.entries(bounds)) {
		const value = values[key];
		if (typeof value !== "number") continue;
		if (limit.minimum !== undefined && value < limit.minimum) {
			issues.push({
				code: "invalid_value",
				path: [key],
				message: `Expected at least ${limit.minimum}.`,
				source: context.name,
			});
		} else if (limit.maximum !== undefined && value > limit.maximum) {
			issues.push({
				code: "invalid_value",
				path: [key],
				message: `Expected at most ${limit.maximum}.`,
				source: context.name,
			});
		} else if (
			limit.exclusiveMinimum !== undefined &&
			value <= limit.exclusiveMinimum
		) {
			issues.push({
				code: "invalid_value",
				path: [key],
				message: `Expected more than ${limit.exclusiveMinimum}.`,
				source: context.name,
			});
		} else if (
			limit.exclusiveMaximum !== undefined &&
			value >= limit.exclusiveMaximum
		) {
			issues.push({
				code: "invalid_value",
				path: [key],
				message: `Expected less than ${limit.exclusiveMaximum}.`,
				source: context.name,
			});
		}
	}
	if (issues.length === 0) return;
	throw new InvalidRepositoryIncrement({
		source: context.name,
		details: {
			reason: `"${context.name}" cannot increment ${issues.map((issue) => `"${issue.path[0]}"`).join(", ")}.`,
			issues,
		},
	});
}

/**
 * The last id assigned in each table, shared by every scope of a provider:
 * as a database sequence, a transaction rolled back does not give its ids
 * back.
 */
type Counters = Map<string | object, number>;

/** A scope over `initial`: the provider, and how to end it. `outerEnded` is of the scope a transaction is nested in. */
function scopeOf(
	initial: Tables,
	root: boolean,
	counters: Counters,
	outerEnded: () => boolean = () => false,
) {
	let tables = initial;
	let held: Promise<void> | undefined;
	let closed = false;
	const ended = () => closed || outerEnded();
	const assertOpen = () => {
		if (!ended()) return;
		throw new InvalidRepositoryDeclaration({
			source: "inMemory",
			details: {
				reason: "The transaction has ended; its provider cannot be used.",
			},
		});
	};

	const tableOf = (context: RepositoryContext): Table => {
		const key = tableKeyOf(context.entity);
		let table = tables.get(key);
		if (!table) {
			table = new Map();
			tables.set(key, table);
		}
		return table;
	};

	/** Runs `work` once no transaction of this scope is active, with no gap in between. */
	const whenIdle = async <Result>(work: () => Result): Promise<Result> => {
		while (held) await held;
		assertOpen();
		return work();
	};

	const assertUnique = (
		context: RepositoryContext,
		data: RepositoryData,
	): void => {
		for (const stored of tableOf(context).values()) {
			if (idOf(stored) === idOf(data)) continue;
			const key = context.unique.find(
				(key) => data[key] !== undefined && sameValue(stored[key], data[key]),
			);
			if (key !== undefined) {
				throw new RepositoryUniqueViolation({
					source: context.name,
					details: { key },
				});
			}
		}
	};

	const provider: IRepositoryProvider = {
		capabilities: Object.freeze({
			transactions: true,
			keyset: true,
			versioning: true,
			atomic: true,
			expiry: true,
			generatedIds: true,
			[ExpectedRow]: true,
		}),
		findOne: (context, query = {}) =>
			whenIdle(() => {
				const [first] = selectRows(
					tableOf(context).values(),
					{ ...query, limit: Math.min(query.limit ?? 1, 1) },
					context.expiry?.key,
				);
				return first === undefined ? undefined : copy(first);
			}),
		findMany: (context, query = {}) =>
			whenIdle(() =>
				selectRows(tableOf(context).values(), query, context.expiry?.key).map(
					copy,
				),
			),
		insert: (context, data) =>
			whenIdle(() => {
				const table = tableOf(context);
				// No id: the next one of the table's sequence. As in a database,
				// a row inserted with an id of its own does not move it.
				if (data.id === undefined) {
					const key = tableKeyOf(context.entity);
					const next = (counters.get(key) ?? 0) + 1;
					counters.set(key, next);
					const row: Record<string, unknown> = { id: next, ...data };
					row.id = next;
					if (table.has(next)) {
						throw new RepositoryUniqueViolation({
							source: context.name,
							details: { key: "id" },
						});
					}
					assertUnique(context, row);
					table.set(next, copy(row));
					return { id: next };
				}
				if (table.has(idOf(data))) {
					throw new RepositoryUniqueViolation({
						source: context.name,
						details: { key: "id" },
					});
				}
				assertUnique(context, data);
				table.set(idOf(data), copy(data));
				return undefined;
			}),
		update: (context, data, options = {}) =>
			whenIdle(() => {
				const table = tableOf(context);
				const stored = table.get(idOf(data));
				if (!stored) {
					throw new RepositoryEntityNotFound({
						source: context.name,
						details: { id: idOf(data) },
					});
				}
				const { expectedVersion: expected } = options;
				// A row stored before the entity was versioned holds no version:
				// it reads back as version 1, so 1 matches it.
				const current = stored.version ?? 1;
				const row = expectedRowOf(options);
				if (
					(expected !== undefined && current !== expected) ||
					(row !== undefined && !sameStored(stored, row, false))
				) {
					throw new RepositoryConcurrencyConflict({
						source: context.name,
						details: {
							id: idOf(data),
							expected:
								expected ??
								(typeof row?.version === "number" ? row.version : 1),
							...(typeof stored.version === "number"
								? { actual: stored.version }
								: {}),
						},
					});
				}
				assertUnique(context, data);
				table.set(idOf(data), copy(data));
			}),
		increment: (context, id, deltas, options = {}) =>
			whenIdle(() => {
				const table = tableOf(context);
				const found = table.get(id);
				const expiry = context.expiry?.key;
				// An expired row is gone: created again, or not found.
				const expired =
					found !== undefined &&
					expiry !== undefined &&
					!matchesQuery(found, { withDeleted: true, now: options.now }, expiry);
				const stored = expired ? undefined : found;
				if (!stored || stored.deletedAt != null) {
					if (!options.create) {
						throw new RepositoryEntityNotFound({
							source: context.name,
							details: { id },
						});
					}
					// A soft-deleted row keeps its id, as an insert finds.
					if (stored) {
						throw new RepositoryUniqueViolation({
							source: context.name,
							details: { key: "id" },
						});
					}
					const created = { ...options.create, id };
					assertInBounds(context, created, options.bounds);
					assertUnique(context, created);
					// Replaces an expired row.
					table.set(id, copy(created));
					return copy(created);
				}
				const next: Record<string, unknown> = { ...stored, ...options.set };
				for (const [key, delta] of Object.entries(deltas)) {
					const value = stored[key];
					next[key] = (typeof value === "number" ? value : 0) + delta;
				}
				assertInBounds(context, next, options.bounds);
				table.set(id, copy(next));
				return copy(next);
			}),
		remove: (context, id) =>
			whenIdle(() => {
				if (!tableOf(context).delete(id)) {
					throw new RepositoryEntityNotFound({
						source: context.name,
						details: { id },
					});
				}
			}),
		count: (context, query = {}) =>
			whenIdle(() => {
				const expiry = context.expiry?.key;
				const now = expiry === undefined ? 0 : nowOf(query);
				let total = 0;
				for (const data of tableOf(context).values()) {
					if (matchesQuery(data, query, expiry, now)) total++;
				}
				return total;
			}),
		async transaction(run) {
			let release!: () => void;
			const child = await whenIdle(() => {
				held = new Promise<void>((resolve) => {
					release = resolve;
				});
				return scopeOf(snapshotOf(tables), false, counters, ended);
			});
			try {
				const result = await run(child.provider);
				// The transaction around it did not wait: it ended without this one.
				assertOpen();
				tables = child.close();
				return result;
			} finally {
				child.close();
				held = undefined;
				release();
			}
		},
	};

	// The root alone can be emptied and keeps the journal; the provider of a
	// transaction cannot and has none.
	if (root) {
		// By entity, its plans by checksum in the order they were recorded:
		// the last one is the plan its store is at.
		const journal = new Map<string, Map<string, MigrationJournalEntry>>();
		const latestOf = (entity: string): string | undefined => {
			const plans = journal.get(entity);
			return plans === undefined ? undefined : [...plans.keys()].at(-1);
		};
		Object.defineProperty(provider, "journal", {
			enumerable: true,
			value: Object.freeze({
				applied: async (entity: string, checksum: string) =>
					latestOf(entity) === checksum,
				record: async (entry: MigrationJournalEntry) => {
					if (latestOf(entry.entity) === entry.checksum) return;
					const plans = journal.get(entry.entity) ?? new Map();
					plans.delete(entry.checksum);
					plans.set(entry.checksum, structuredClone(entry));
					journal.set(entry.entity, plans);
				},
			} satisfies MigrationJournal),
		});
		const matches = (key: string | object, entity: string | object) =>
			typeof entity === "string"
				? key === entity ||
					(typeof key !== "string" && recordNameOf(key as never) === entity)
				: key === tableKeyOf(entity);
		Object.defineProperty(provider, "clear", {
			enumerable: true,
			value: (entity?: string | AnyRepositoryEntity) =>
				whenIdle(() => {
					if (entity === undefined) {
						tables.clear();
						counters.clear();
						journal.clear();
						return;
					}
					if (
						(typeof entity !== "string" && typeof entity !== "function") ||
						entity === ""
					) {
						throw new InvalidRepositoryDeclaration({
							source: "inMemory",
							details: {
								reason:
									"Expected clear to take the name of an entity or its class.",
							},
						});
					}
					for (const key of [...tables.keys()]) {
						if (matches(key, entity)) tables.delete(key);
					}
					for (const key of [...counters.keys()]) {
						if (matches(key, entity)) counters.delete(key);
					}
					journal.delete(
						typeof entity === "string" ? entity : recordNameOf(entity),
					);
				}),
		});
	}

	return {
		provider,
		/** Ends the scope, giving back what it holds. */
		close() {
			if (!root) closed = true;
			return tables;
		},
	};
}

/**
 * A provider that keeps the values in memory, one table per entity name it
 * declares (or per entity class, without one), enforcing its unique keys. Each `repositoryOf` without a provider gets its
 * own; repositories given the same one share the tables of their entities.
 * Its `transaction` works on isolated snapshots: commits on success, discards
 * on rejection, runs one at a time and makes other operations wait; nested
 * transactions are savepoints. Its `journal` keeps the plans `app.migrate`
 * applied, in memory.
 */
export function inMemoryProvider(): InMemoryProvider {
	return providerOf({
		name: "inMemory",
		options: {},
		create: () =>
			scopeOf(new Map(), true, new Map()).provider as InMemoryProvider,
	});
}
