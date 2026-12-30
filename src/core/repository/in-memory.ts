import type { IdValue } from "../entity/types/id.interface";
import { declaredRecordNameOf, recordNameOf } from "../record/name";
import { type AsyncContextStorage, newAsyncStorage } from "../runtime-scope";
import { aggregateRows } from "./aggregate";
import type { QueryOperator } from "./conditions";
import {
	InvalidRepositoryDeclaration,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
	TenantMismatch,
} from "./exceptions";
import { keyOutsideOf } from "./many";
import { providerOf } from "./provider";
import { matchesQuery, rowMatcherOf, sameValue, selectRows } from "./query";
import { sequenceCounterOf, sequenceNumberOf } from "./sequence";
import { ExpectedRow, expectedRowOf, sameStored } from "./stored-row";
import type { ProviderManyWrite } from "./types/many.interface";
import type {
	AnyRepositoryEntity,
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import type {
	MigrationJournal,
	MigrationJournalEntry,
} from "./types/schema.interface";
import { valueAt } from "./value-at";

/**
 * The provider of `inMemoryProvider`: it runs transactions, reads by cursor
 * and by group,
 * honors expected versions, increments atomically, leaves expired records
 * out, serves ranges, assigns `Serial` ids and the numbers of sequences, and keeps the
 * tenants of scoped repositories apart.
 */
export type InMemoryProvider = IRepositoryProvider & {
	/**
	 * Empties the provider once no transaction is running: every table, and
	 * the `Serial` ids and the sequences start again at 1. With `entity` (the name an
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
		readonly groups: true;
		readonly versioning: true;
		readonly atomic: true;
		readonly expiry: true;
		readonly generatedIds: true;
		readonly scopes: true;
		readonly sequences: true;
		readonly localized: true;
		readonly operators: readonly string[];
	};
};

const OPERATORS: readonly QueryOperator[] = Object.freeze([
	"gt",
	"gte",
	"lt",
	"lte",
	"not",
	"or",
	"startsWith",
	"contains",
]);

type Table = Map<IdValue, RepositoryData>;
/** By declared name (a string), or by entity class for an entity without one. */
type Tables = Map<string | object, Table>;

/**
 * What a scope holds: the tables, and in each one the last number of each
 * counter of its sequences. A transaction works on a copy of both, so one
 * rolled back leaves no gap.
 */
interface Store {
	readonly tables: Tables;
	readonly sequences: Map<string | object, Map<string, number>>;
}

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
function snapshotOf({ tables, sequences }: Store): Store {
	return {
		tables: new Map([...tables].map(([key, table]) => [key, new Map(table)])),
		sequences: new Map(
			[...sequences].map(([key, counters]) => [key, new Map(counters)]),
		),
	};
}

/** `row` as `writeMany` leaves it. */
function writtenRow(
	row: RepositoryData,
	{ clear = [], deltas = {}, set, versioned }: ProviderManyWrite,
): RepositoryData {
	const next: Record<string, unknown> = { ...row, ...copy(set ?? {}) };
	for (const [key, delta] of Object.entries(deltas)) {
		const value = row[key];
		next[key] = (typeof value === "number" ? value : 0) + delta;
	}
	for (const key of clear) delete next[key];
	if (versioned) {
		next.version = (typeof row.version === "number" ? row.version : 1) + 1;
	}
	return next;
}

const copy = (data: RepositoryData): RepositoryData => structuredClone(data);

/**
 * The last id assigned in each table, shared by every scope of a provider:
 * as a database sequence, a transaction rolled back does not give its ids
 * back.
 */
type Counters = Map<string | object, number>;

/** A running transaction of a scope. */
interface Holder {
	/** Resolves when it has ended. */
	readonly done: Promise<void>;
	/** How many operations were asked of it, and of those nested in it. */
	asked: number;
}

/** How long a transaction does nothing before a call that it is waiting for is refused. */
const IDLE_LIMIT_MS = 5_000;

/**
 * The transactions around the code running now; `null` on a runtime without
 * `AsyncLocalStorage`, where such a call is not told apart and waits.
 */
let around: AsyncContextStorage<ReadonlySet<Holder>> | null | undefined;

/**
 * Waits for `holder` to end. A call made from inside it, which it may be
 * awaiting and would then never end, is refused once it does nothing for
 * `IDLE_LIMIT_MS`.
 */
async function settled(holder: Holder): Promise<void> {
	if (!around?.getStore()?.has(holder)) return holder.done;
	let done = false;
	void holder.done.then(() => {
		done = true;
	});
	while (!done) {
		const { asked } = holder;
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			holder.done,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, IDLE_LIMIT_MS);
			}),
		]);
		clearTimeout(timer);
		if (!done && holder.asked === asked) {
			throw new InvalidRepositoryDeclaration({
				source: "inMemory",
				details: {
					reason:
						"A call waits for the transaction it was made from, which may be waiting for it: use the repositories of this.dependencies (the provider of the transaction), not those outside it.",
				},
			});
		}
	}
}

/** A scope over `initial`: the provider, and how to end it. `outerEnded` is of the scope a transaction is nested in, and `outerAsked` tells it of each operation. */
function scopeOf(
	initial: Store,
	root: boolean,
	counters: Counters,
	outerEnded: () => boolean = () => false,
	outerAsked: () => void = () => {},
) {
	let store = initial;
	let held: Holder | undefined;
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
		let table = store.tables.get(key);
		if (!table) {
			table = new Map();
			store.tables.set(key, table);
		}
		return table;
	};

	/**
	 * `data` with the next number of each sequence of `context`, and `keep`,
	 * which stores the counters once the row is accepted: a rejected insert
	 * leaves no gap. A row that comes with a number keeps it.
	 */
	const numbered = (context: RepositoryContext, data: RepositoryData) => {
		const key = tableKeyOf(context.entity);
		const row: Record<string, unknown> = { ...data };
		const numbers: Record<string, number> = {};
		const last = new Map<string, number>();
		for (const name of Object.keys(context.sequences ?? {})) {
			const { id } = sequenceCounterOf(context, name, data);
			let current = store.sequences.get(key)?.get(id);
			if (current === undefined) {
				// The first number of a counter follows the highest one stored.
				current = 0;
				const older = context.sequences?.[name]?.renamedFrom?.[name] ?? name;
				for (const stored of tableOf(context).values()) {
					const number = sequenceNumberOf(stored[name] ?? stored[older]);
					if (number === undefined || number <= current) continue;
					if (sequenceCounterOf(context, name, stored).id === id) {
						current = number;
					}
				}
			}
			const given = sequenceNumberOf(data[name]);
			const number = given ?? current + 1;
			row[name] = number;
			numbers[name] = number;
			last.set(id, Math.max(current, number));
		}
		return {
			row,
			numbers,
			keep() {
				const held = store.sequences.get(key) ?? new Map<string, number>();
				for (const [id, number] of last) held.set(id, number);
				store.sequences.set(key, held);
			},
		};
	};

	/** Runs `work` once no transaction of this scope is active, with no gap in between. */
	const whenIdle = async <Result>(work: () => Result): Promise<Result> => {
		outerAsked();
		while (held) await settled(held);
		assertOpen();
		return work();
	};

	const assertUnique = (
		context: RepositoryContext,
		data: RepositoryData,
	): void => {
		const scope = context.scope?.key;
		for (const stored of tableOf(context).values()) {
			if (idOf(stored) === idOf(data)) continue;
			// The unique keys of a scoped repository hold inside each tenant.
			if (scope !== undefined && !sameValue(stored[scope], data[scope])) {
				continue;
			}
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

	/** Throws `TenantMismatch` when `stored` is of another tenant than the call. */
	const assertTenant = (
		{ name, scope }: RepositoryContext,
		stored: RepositoryData,
	): void => {
		if (scope?.value === undefined || stored[scope.key] === scope.value) return;
		throw new TenantMismatch({
			source: name,
			details: { key: scope.key, id: idOf(stored) },
		});
	};

	const provider: IRepositoryProvider = {
		capabilities: Object.freeze({
			transactions: true,
			keyset: true,
			groups: true,
			versioning: true,
			atomic: true,
			patch: true,
			aggregates: true,
			search: true,
			many: true,
			expiry: true,
			generatedIds: true,
			scopes: true,
			sequences: true,
			localized: true,
			operators: OPERATORS,
			// Transactions run one at a time: what one read, no other changes.
			locks: true,
			[ExpectedRow]: true,
		}),
		findOne: (context, query = {}) =>
			whenIdle(() => {
				const [first] = selectRows(
					tableOf(context).values(),
					{ ...query, limit: Math.min(query.limit ?? 1, 1) },
					context.expiry?.key,
					context.entity,
				);
				return first === undefined ? undefined : copy(first);
			}),
		findMany: (context, query = {}) =>
			whenIdle(() =>
				selectRows(
					tableOf(context).values(),
					query,
					context.expiry?.key,
					context.entity,
				).map(copy),
			),
		insert: (context, given) =>
			whenIdle(() => {
				const table = tableOf(context);
				const sequence =
					context.sequences === undefined
						? undefined
						: numbered(context, given);
				const data = sequence?.row ?? given;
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
					sequence?.keep();
					return {
						id: next,
						...(sequence && { sequences: sequence.numbers }),
					};
				}
				if (table.has(idOf(data))) {
					throw new RepositoryUniqueViolation({
						source: context.name,
						details: { key: "id" },
					});
				}
				assertUnique(context, data);
				table.set(idOf(data), copy(data));
				if (sequence === undefined) return undefined;
				sequence.keep();
				return { id: idOf(data), sequences: sequence.numbers };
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
				assertTenant(context, stored);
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
				if (found !== undefined) assertTenant(context, found);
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
				table.set(id, copy(next));
				return copy(next);
			}),
		patch: (context, id, set, options = {}) =>
			whenIdle(() => {
				const table = tableOf(context);
				const stored = table.get(id);
				const { scope, expiry } = context;
				const matches =
					stored !== undefined &&
					stored.deletedAt == null &&
					(scope?.value === undefined || stored[scope.key] === scope.value) &&
					(options.absent ?? []).every((key) => valueAt(stored, key) == null) &&
					matchesQuery(
						stored,
						{ where: options.where, withDeleted: true, now: options.now },
						expiry?.key,
					);
				if (!matches) return undefined;
				const next: Record<string, unknown> = { ...stored, ...set };
				for (const key of options.clear ?? []) delete next[key];
				if (options.versioned) {
					next.version =
						(typeof stored.version === "number" ? stored.version : 1) + 1;
				}
				assertUnique(context, next);
				table.set(id, copy(next));
				return copy(next);
			}),
		writeMany: (context, query, write) =>
			whenIdle(() => {
				const table = tableOf(context);
				const matches = rowMatcherOf(context, query);
				const rows = [...table].filter(
					([, row]) =>
						matches(row) &&
						(context.scope?.value === undefined ||
							row[context.scope.key] === context.scope.value),
				);
				if (rows.length > write.limit) return undefined;
				const written = write.remove
					? []
					: rows.map(([id, row]) => [id, writtenRow(row, write)] as const);
				for (const [, row] of written) {
					const key = keyOutsideOf(row, write.bounds);
					if (key !== undefined) return { count: 0, outside: [key] };
				}
				if (write.remove) for (const [id] of rows) table.delete(id);
				for (const [id, row] of written) table.set(id, row);
				return { count: rows.length };
			}),
		remove: (context, id, options = {}) =>
			whenIdle(() => {
				const table = tableOf(context);
				const stored = table.get(id);
				if (!stored) {
					throw new RepositoryEntityNotFound({
						source: context.name,
						details: { id },
					});
				}
				assertTenant(context, stored);
				const { expectedVersion: expected } = options;
				if (expected !== undefined && (stored.version ?? 1) !== expected) {
					throw new RepositoryConcurrencyConflict({
						source: context.name,
						details: {
							id,
							expected,
							...(typeof stored.version === "number"
								? { actual: stored.version }
								: {}),
						},
					});
				}
				table.delete(id);
			}),
		count: (context, query = {}) =>
			whenIdle(() => {
				const matches = rowMatcherOf(context, query);
				let total = 0;
				for (const data of tableOf(context).values()) {
					if (matches(data)) total++;
				}
				return total;
			}),
		aggregate: (context, query, aggregation) =>
			whenIdle(() => {
				const matches = rowMatcherOf(context, query);
				const rows = [...tableOf(context).values()].filter(matches);
				return aggregateRows(rows, aggregation);
			}),
		async transaction(run) {
			let release!: () => void;
			let holder!: Holder;
			const child = await whenIdle(() => {
				holder = {
					done: new Promise<void>((resolve) => {
						release = resolve;
					}),
					asked: 0,
				};
				held = holder;
				return scopeOf(snapshotOf(store), false, counters, ended, () => {
					holder.asked++;
					outerAsked();
				});
			});
			try {
				if (around === undefined) around = newAsyncStorage();
				const result = await (around
					? around.run(new Set([...(around.getStore() ?? []), holder]), () =>
							run(child.provider),
						)
					: run(child.provider));
				// The transaction around it did not wait: it ended without this one.
				assertOpen();
				store = child.close();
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
						store.tables.clear();
						store.sequences.clear();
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
					for (const held of [store.tables, store.sequences]) {
						for (const key of [...held.keys()]) {
							if (matches(key, entity)) held.delete(key);
						}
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
			return store;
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
			scopeOf({ tables: new Map(), sequences: new Map() }, true, new Map())
				.provider as InMemoryProvider,
	});
}
