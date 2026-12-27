import { currentTime } from "../clock";
import { EncryptedValueUnreadable } from "../encryption/exceptions";
import type { IdValue } from "../entity/types/id.interface";
import { Exception } from "../exception/exception";
import { recordDataOf } from "../record/abstract-record";
import { recordNameOf } from "../record/name";
import { encryptedProviderOf } from "../repository/encrypted";
import {
	InvalidRepositoryData,
	InvalidRepositoryDeclaration,
	RepositoryConcurrencyConflict,
	RepositoryLimitExceeded,
} from "../repository/exceptions";
import { type Operations, overlaid } from "../repository/overlay";
import { contextOf, type RepositoryState } from "../repository/state";
import type { ProviderManyWrite } from "../repository/types/many.interface";
import type {
	IRepositoryProvider,
	RepositoryContext,
	RepositoryData,
} from "../repository/types/repository.interface";
import { upcastRows, withSchemaVersion } from "../repository/upcast";
import type { ExecutionScope } from "../use-case/scope";
import { scopedProvider } from "../use-case/scope";
import { changesOf, incrementsOf, retold } from "./changes";
import { AuditLogAppendOnly, AuditLogRequired } from "./exceptions";
import { bounded } from "./size";
import { inTurn, keepingEntries, leaveUntold, type Turn } from "./transaction";
import type {
	AuditAction,
	AuditChange,
	AuditPrevious,
} from "./types/audit.interface";

/**
 * The most rows one write may reach in an audited repository: each has an
 * entry of its own, stored one by one in the same transaction.
 */
const MAX_AUDITED_ROWS = 1000;

/** The keys the entity of the log has, beside its identity. */
export const AUDIT_ENTRY_KEYS = [
	"entity",
	"entityId",
	"action",
	"operation",
	"useCase",
	"actor",
	"principal",
	"scopes",
	"name",
	"tenant",
	"changes",
	"previous",
	"keptUntil",
] as const;

/** What an entry tells of one write of one row. */
interface Told {
	readonly action: AuditAction;
	readonly id: unknown;
	/** A row the write reached, which holds its tenant. */
	readonly row: RepositoryData | undefined;
	readonly changes: readonly AuditChange[];
	readonly previous: AuditPrevious;
}

/** Who writes, as an entry holds it: never what proved it, nor what it claims. */
function callerOf(scope: ExecutionScope | undefined, tenant: string) {
	const origin = scope?.origin;
	if (origin === undefined) return { actor: "system", scopes: [] };
	const { principal } = origin;
	if (!principal) return { actor: "anonymous", scopes: [] };
	const { tenants } = principal;
	const inTenant: unknown =
		tenant !== "" && tenants !== undefined && Object.hasOwn(tenants, tenant)
			? tenants[tenant]
			: undefined;
	const held = [
		...principal.scopes,
		...(Array.isArray(inTenant) ? (inTenant as readonly string[]) : []),
	];
	return {
		actor: "caller",
		principal: principal.subject,
		scopes: [...new Set(held)],
	};
}

/** Stores the entry of `told` through `raw`, the store as the write used it. */
async function record(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
	raw: IRepositoryProvider,
	context: RepositoryContext,
	{ action, id, row, changes, previous }: Told,
): Promise<void> {
	const { log } = state;
	if (log === undefined) throw new AuditLogRequired({ source: state.name });
	const key = state.scope?.key;
	const tenant =
		key === undefined ? "" : String(row?.[key] ?? context.scope?.value ?? "");
	const { operation, useCase, name } = scope?.audit ?? {};
	const Entry = log.state.entity as unknown as new (value: unknown) => object;
	const entry = new Entry({
		entity: recordNameOf(state.entity),
		entityId: String(id),
		action,
		operation,
		useCase,
		name,
		...callerOf(scope, tenant),
		tenant,
		changes: bounded(changes),
		previous,
		keptUntil:
			log.retentionMs === undefined
				? undefined
				: new Date(currentTime() + log.retentionMs).toISOString(),
	});
	await raw.insert(
		contextOf(log.state),
		withSchemaVersion(log.state.entity, recordDataOf(entry)),
	);
}

/** What is known of the values before, once the write was made: less when another crossed it. */
type Sure = (previous: AuditPrevious) => AuditPrevious;

/** Whether `provider` runs a transaction, and one that ends with its work. */
const runsTransactions = (provider: IRepositoryProvider): boolean => {
	const { capabilities, transaction } = provider;
	return (
		typeof transaction === "function" &&
		capabilities?.transactions !== false &&
		(capabilities?.locks === true || capabilities?.many === true)
	);
};

/**
 * What the writes of an audited repository do through `raw`, its store (that
 * of the transaction of the call, when `isHeld`): each reads what it needs
 * first, writes, and adds the entry, as one.
 */
function auditedOperations(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
	raw: IRepositoryProvider,
	inTransaction: boolean,
): Operations {
	const provider = encryptedProviderOf(state, raw);

	/**
	 * Runs `work` over the store of the call. Outside of a transaction it gets
	 * one of its own, where the store has them: an entry is then never lost.
	 */
	const together = async <Result>(
		work: (
			raw: IRepositoryProvider,
			isHeld: boolean,
			sure: Sure,
		) => Promise<Result>,
		nested = false,
	): Promise<Result> => {
		if (state.log === undefined) {
			throw new AuditLogRequired({ source: state.name });
		}
		const holds = raw.capabilities?.locks === true;
		const write = (turn?: Turn) => {
			const sure: Sure = (previous) =>
				previous === "held" && turn?.isCrossed ? "read" : previous;
			return (inTransaction && !nested) || !runsTransactions(raw)
				? work(raw, inTransaction && holds, sure)
				: ((
						raw.transaction as NonNullable<IRepositoryProvider["transaction"]>
					).call(raw, (child: IRepositoryProvider) =>
						work(child, holds, sure),
					) as Promise<Result>);
		};
		return inTransaction ? inTurn(raw, write) : write();
	};

	/**
	 * Tells of a write that was made. In the transaction of a call, one that
	 * cannot be told undoes it whole, whoever catches the error.
	 */
	const telling = async (
		store: IRepositoryProvider,
		tell: () => Promise<void> | undefined,
	): Promise<void> => {
		try {
			await tell();
		} catch (error) {
			if (inTransaction) leaveUntold(store, error);
			throw error;
		}
	};

	/** The rows as the entity has them now; `undefined` when one cannot be read. */
	const inShape = (rows: readonly RepositoryData[]) => {
		try {
			return upcastRows(state, rows);
		} catch (error) {
			if (isUnreadable(error)) return undefined;
			throw error;
		}
	};
	/** The row `id` as it is before a write, and how sure that is. */
	const readBefore = async (
		store: IRepositoryProvider,
		context: RepositoryContext,
		id: IdValue,
		isHeld: boolean,
	): Promise<{ row?: RepositoryData; previous: AuditPrevious }> => {
		try {
			const row = await encryptedProviderOf(state, store).findOne(context, {
				where: { id },
				withDeleted: true,
				...(context.expiry === undefined
					? {}
					: {
							withExpired: true,
							now: new Date(currentTime()).toISOString(),
						}),
				...(isHeld ? { lock: true as const } : {}),
			});
			const [shaped] = row === undefined ? [] : (inShape([row]) ?? []);
			return shaped === undefined
				? { previous: "none" }
				: { row: shaped, previous: isHeld ? "held" : "read" };
		} catch (error) {
			// The write may replace a row that no longer opens.
			if (isUnreadable(error)) return { previous: "none" };
			throw error;
		}
	};

	const { increment, patch, transaction, writeMany } = provider;
	return {
		insert: (context, data) =>
			together(async (store) => {
				const given = await encryptedProviderOf(state, store).insert(
					context,
					data,
				);
				const row = { ...data, ...given?.sequences };
				await telling(store, () =>
					record(state, scope, store, context, {
						action: "create",
						id: data.id ?? given?.id,
						row,
						changes: changesOf(state.entity, undefined, row),
						previous: "held",
					}),
				);
				return given;
			}),
		update: (context, data, options) =>
			together(async (store, isHeld, sure) => {
				const id = data.id as IdValue;
				const { row, previous } = await readBefore(store, context, id, isHeld);
				await encryptedProviderOf(state, store).update(context, data, options);
				await telling(store, () => {
					const told = toldOfOne(state, row, data, sure(previous));
					return (
						told &&
						record(state, scope, store, context, { ...told, id, row: data })
					);
				});
			}),
		remove: (context, id, options) =>
			together(async (store, isHeld, sure) => {
				const { row, previous } = await readBefore(store, context, id, isHeld);
				await encryptedProviderOf(state, store).remove(context, id, options);
				await telling(store, () =>
					record(state, scope, store, context, {
						action: "delete",
						id,
						row,
						changes: changesOf(state.entity, row, undefined),
						previous: sure(previous),
					}),
				);
			}),
		...(typeof increment === "function"
			? {
					increment: (context, id, deltas, options) =>
						together(async (store) => {
							const own = encryptedProviderOf(state, store);
							const row = await (own.increment as typeof increment).call(
								own,
								context,
								id,
								deltas,
								options,
							);
							await telling(store, () => {
								const [shaped = row] = inShape([row]) ?? [];
								// An increment of a repository sets `updatedAt`: a row without
								// it is the one it created.
								const isCreated =
									options?.create !== undefined && !hasValue(row, "updatedAt");
								const changes = isCreated
									? changesOf(state.entity, undefined, shaped)
									: [
											...incrementsOf(state.entity, deltas, { after: shaped }),
											...changesOf(
												state.entity,
												undefined,
												shaped,
												Object.keys(options?.set ?? {}),
											),
										];
								if (!isCreated && changes.length === 0) return undefined;
								return record(state, scope, store, context, {
									action: isCreated ? "create" : "update",
									id,
									row: shaped,
									changes,
									previous: isCreated ? "held" : "none",
								});
							});
							return row;
						}),
				}
			: {}),
		...(typeof patch === "function"
			? {
					patch: (context, id, set, options) =>
						together(async (store, isHeld, sure) => {
							const before = await readBefore(store, context, id, isHeld);
							const own = encryptedProviderOf(state, store);
							const row = await (own.patch as typeof patch).call(
								own,
								context,
								id,
								set,
								options,
							);
							if (row === undefined) return undefined;
							await telling(store, () => {
								const [shaped = row] = inShape([row]) ?? [];
								const told = toldOfOne(
									state,
									before.row,
									shaped,
									sure(before.previous),
									[...Object.keys(set), ...(options?.clear ?? [])],
								);
								return (
									told &&
									record(state, scope, store, context, {
										...told,
										id,
										row: shaped,
									})
								);
							});
							return row;
						}),
				}
			: {}),
		...(typeof writeMany === "function"
			? {
					writeMany: (context, query, write) => {
						if (!runsTransactions(raw)) {
							throw new InvalidRepositoryDeclaration({
								source: state.name,
								details: {
									reason: `"${state.name}" has audit: true, and a write over many rows stores their entries in one transaction, which its provider does not run.`,
								},
							});
						}
						return together(async (store, isHeld, sure) => {
							const own = encryptedProviderOf(state, store);
							const limit = Math.min(write.limit, MAX_AUDITED_ROWS);
							const found = await own.findMany(context, {
								...query,
								orderBy: [{ key: "id", direction: "asc" }],
								limit: limit + 1,
								...(isHeld ? { lock: true as const } : {}),
							});
							if (found.length > limit) {
								throw new RepositoryLimitExceeded({
									source: state.name,
									details: { action: nameOf(write), limit },
								});
							}
							if (found.length === 0) return { count: 0 };
							const ids = found.map(({ id }) => id as IdValue);
							// Only the rows read are written, so that none is left untold.
							const written = await (own.writeMany as typeof writeMany).call(
								own,
								context,
								{ ...query, where: { ...query.where, id: { in: ids } } },
								write,
							);
							if (written === undefined || written.outside !== undefined) {
								return written;
							}
							if (written.count !== found.length) {
								// Undone with the transaction: there is no telling which.
								throw new RepositoryConcurrencyConflict({
									source: state.name,
									details: { id: ids[0] as IdValue, expected: 1 },
								});
							}
							await telling(store, async () => {
								const rows = inShape(found);
								const known =
									rows === undefined ? "none" : sure(isHeld ? "held" : "read");
								for (const [index, id] of ids.entries()) {
									const told = toldOfMany(state, write, rows?.[index]);
									if (told === undefined && known === "held") continue;
									await record(state, scope, store, context, {
										...(told ?? (toldOfMany(state, write, undefined) as Did)),
										id,
										row: rows?.[index] ?? found[index],
										previous: told === undefined ? "none" : known,
									});
								}
							});
							return written;
						}, true);
					},
				}
			: {}),
		...(typeof transaction === "function"
			? {
					// What comes after `run` is of afora's own, and passes as it is.
					transaction: ((
						run: (child: IRepositoryProvider) => Promise<unknown>,
						...rest: unknown[]
					) =>
						(raw.transaction as (...args: unknown[]) => Promise<unknown>).call(
							raw,
							keepingEntries(raw, (child: IRepositoryProvider) =>
								run(auditing(state, scope, child, true)),
							),
							...rest,
						)) as never,
				}
			: {}),
	} satisfies Partial<IRepositoryProvider> as Operations;
}

const hasValue = (row: RepositoryData, key: string): boolean =>
	row[key] !== undefined && row[key] !== null;

const isUnreadable = (error: unknown): boolean =>
	error instanceof Exception &&
	(error.is(InvalidRepositoryData) || error.is(EncryptedValueUnreadable));

/** What a write that leaves the row `after` did to `before`. */
function actionOf(
	before: RepositoryData | undefined,
	after: RepositoryData,
): AuditAction {
	const isDeleted = hasValue(after, "deletedAt");
	if (before === undefined) return isDeleted ? "delete" : "update";
	if (hasValue(before, "deletedAt") === isDeleted) return "update";
	return isDeleted ? "delete" : "restore";
}

const nameOf = ({ remove, set, deltas }: ProviderManyWrite): string =>
	remove === true || (set !== undefined && Object.hasOwn(set, "deletedAt"))
		? "deleteMany"
		: Object.keys(deltas ?? {}).length > 0
			? "incrementMany"
			: "patchMany";

/**
 * What a write of one row did: `after` is the row since, and `written` the
 * keys it wrote, all by default. `undefined` when it changed nothing, which
 * only a row that was held can say: one that was read may have been changed
 * since, and back by this write. It then says what was written, and that what
 * was there is not known.
 */
function toldOfOne(
	{ entity }: RepositoryState,
	before: RepositoryData | undefined,
	after: RepositoryData,
	previous: AuditPrevious,
	written?: readonly string[],
): Pick<Told, "action" | "changes" | "previous"> | undefined {
	const changes = changesOf(entity, before, after, written);
	const action = actionOf(before, after);
	if (before === undefined || action !== "update" || changes.length > 0) {
		return { action, changes, previous };
	}
	if (previous === "held") return undefined;
	const now = changesOf(entity, undefined, after, written);
	return { action, changes: now, previous: "none" };
}

type Did = Pick<Told, "action" | "changes">;

/** What a write over many rows did to `before`, one of them; `undefined` when it changed nothing. */
function toldOfMany(
	{ entity }: RepositoryState,
	write: ProviderManyWrite,
	before: RepositoryData | undefined,
): Did | undefined {
	if (write.remove === true) {
		return { action: "delete", changes: changesOf(entity, before, undefined) };
	}
	const { set = {}, clear = [], deltas = {} } = write;
	const written = [...Object.keys(set), ...clear];
	const after = {
		...before,
		...set,
		...Object.fromEntries(clear.map((key) => [key, undefined])),
	};
	const action = actionOf(before, after);
	const changes = [
		...changesOf(entity, before, after, written),
		...incrementsOf(entity, deltas, before === undefined ? {} : { before }),
	];
	return before !== undefined && action === "update" && changes.length === 0
		? undefined
		: { action, changes };
}

const auditing = (
	state: RepositoryState,
	scope: ExecutionScope | undefined,
	raw: IRepositoryProvider,
	inTransaction: boolean,
): IRepositoryProvider =>
	overlaid(
		encryptedProviderOf(state, raw),
		auditedOperations(state, scope, raw, inTransaction),
	);

/** The operations of a provider that write. */
const WRITES = [
	"insert",
	"update",
	"remove",
	"increment",
	"patch",
	"writeMany",
	"transaction",
] as const;

/**
 * The entry `row` without what its entity declares sensitive today: a key may
 * have become so after the entry was stored.
 */
function asToldNow(
	audited: RepositoryState["audited"],
	row: RepositoryData,
): RepositoryData {
	const entity = audited?.get(row.entity as string);
	if (entity === undefined || !Array.isArray(row.changes)) return row;
	return {
		...row,
		changes: (row.changes as readonly AuditChange[]).map((change) =>
			retold(entity, change),
		),
	};
}

/** `provider` for a repository of the log, whose own methods read it only. */
function readingOnly(
	{ name: source, audited }: RepositoryState,
	provider: IRepositoryProvider,
): IRepositoryProvider {
	return overlaid(provider, {
		findOne: async (...args: Parameters<IRepositoryProvider["findOne"]>) => {
			const row = await provider.findOne(...args);
			return row && asToldNow(audited, row);
		},
		findMany: async (...args: Parameters<IRepositoryProvider["findMany"]>) =>
			(await provider.findMany(...args)).map((row) => asToldNow(audited, row)),
		...Object.fromEntries(
			WRITES.map((operation) => [
				operation,
				async () => {
					throw new AuditLogAppendOnly({ source, details: { operation } });
				},
			]),
		),
	});
}

/**
 * The provider the repository of `state` reads and writes through in a call
 * of `scope`: with an entry for each write when it is audited, without writes
 * when it is the log, and as it is for any other.
 */
export function throughAudit(
	state: RepositoryState,
	scope: ExecutionScope | undefined,
): IRepositoryProvider {
	const raw = scopedProvider(scope, state.provider);
	if (state.audit === undefined) return encryptedProviderOf(state, raw);
	return state.audit === "log"
		? readingOnly(state, encryptedProviderOf(state, raw))
		: auditing(
				state,
				scope,
				raw,
				scope?.providers.has(state.provider) === true,
			);
}
