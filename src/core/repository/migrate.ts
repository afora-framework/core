import { InvalidSchemaMigration } from "../application/exceptions";
import {
	EntitySettings,
	isVersionedEntityClass,
	SCHEMA_VERSION_KEY,
} from "../entity/abstract-entity";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import { Exception } from "../exception/exception";
import { safeParseStored } from "../parse/stored";
import type { Issue } from "../parse/types/parse.interface";
import { recordNameOf } from "../record/name";
import { hasPlugin } from "../record/plugin";
import {
	isStaleRow,
	migratingProviderOf,
	sealedKeysOf,
	unreadableRow,
} from "./encrypted";
import {
	InvalidRepositoryData,
	InvalidRepositoryDeclaration,
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
} from "./exceptions";
import { resolveReferences } from "./references";
import { asNumbered } from "./sequence";
import { contextOf, type RepositoryState } from "./state";
import {
	canCompare,
	copyOfStored,
	ExpectedRow,
	HeldRow,
	sameStored,
} from "./stored-row";
import { EVERY_TENANT } from "./tenant";
import type { ProviderQuery } from "./types/query.interface";
import type {
	IRepositoryProvider,
	RelatedRepository,
	RepositoryContext,
	RepositoryData,
} from "./types/repository.interface";
import type {
	EntityMigrationReport,
	SchemaMigrationInvalidRow,
	SchemaPlan,
} from "./types/schema.interface";
import {
	fullUpcastPlanOf,
	runsCode,
	type UpcastPlan,
	type UpcastReport,
	upcast,
} from "./upcast";

/** How `migrateRepository` walks one repository. */
export interface RepositoryMigration {
	readonly mode: "check" | "apply";
	readonly destructive: boolean;
	readonly pageSize: number;
	/** The repositories of the application, one per entity, for `provider.migrate`. */
	readonly related?: readonly RelatedRepository[];
	/** Given to `provider.migrate` in `apply`, before the rows are walked. */
	readonly plan: SchemaPlan;
	/**
	 * The journal of the provider has `plan` as applied: `provider.migrate`
	 * is not called, the rows are walked as usual.
	 */
	readonly alreadyApplied?: boolean;
	/** Throws for the rows `grantsLeftUnder` finds, which would stay under that name. */
	readonly refuseLeft?: (previous: string) => never;
}

/** The entity class `entity` as named `name`, for a provider that names tables by it. */
const aliases = new WeakMap<object, Map<string, object>>();
function aliasOf(entity: object, name: string): object {
	let byName = aliases.get(entity);
	if (!byName) {
		byName = new Map();
		aliases.set(entity, byName);
	}
	let alias = byName.get(name);
	if (!alias) {
		const Entity = entity as new (...args: never[]) => object;
		alias = class extends Entity {};
		Object.defineProperty(alias, "name", { value: name });
		Object.defineProperty(alias, "recordName", { value: name });
		byName.set(name, alias);
	}
	return alias;
}

/**
 * The context of the rows the entity of `context` stored under its previous
 * name `name`: named `<name>Repository`, its entity a subclass whose record
 * name is `name`, so a provider that finds tables by either reads them.
 */
function previousContextOf(
	context: RepositoryContext,
	name: string,
): RepositoryContext {
	return Object.freeze({
		...context,
		entity: aliasOf(context.entity, name) as RepositoryContext["entity"],
		name: `${name}Repository`,
	});
}

/** The names under which the rows of `state` may still be, other than its own. */
function previousNamesOf(state: RepositoryState): readonly string[] {
	// A previous name that is the entity's own is its own table: moving its
	// rows to itself, then removing them, would delete them all.
	const own = recordNameOf(state.entity);
	const { name } = contextOf(state);
	return (
		(state.entity as { readonly [EntitySettings]?: EntityStorageSettings })[
			EntitySettings
		]?.previousNames ?? []
	).filter((previous) => previous !== own && `${previous}Repository` !== name);
}

/** The plugins of rows that say what someone may do: one that was deleted must not come back. */
const GRANTING = ["teamMember", "teamInvitation", "apiKey"];

/**
 * The previous name under which `state` still has rows, when they grant
 * something to someone: moved without being removed there, each one deleted
 * later would be moved again by the next migration.
 */
export async function grantsLeftUnder(
	state: RepositoryState,
): Promise<string | undefined> {
	if (!GRANTING.some((plugin) => hasPlugin(state.entity, plugin))) {
		return undefined;
	}
	for (const previous of previousNamesOf(state)) {
		const context = previousContextOf(contextOf(state), previous);
		const rows = await state.provider.findMany(context, {
			withDeleted: true,
			...(context.expiry === undefined ? {} : { withExpired: true }),
			limit: 1,
		});
		if (rows.length > 0) return previous;
	}
	return undefined;
}

/**
 * Calls `visit` with each page of the rows of `context`, by id, deleted and
 * expired ones included: by `after` when the provider reads by cursor, by
 * `offset` otherwise. `visit` gives how many rows of its page it removed.
 */
async function walk(
	provider: IRepositoryProvider,
	context: RepositoryContext,
	pageSize: number,
	visit: (rows: readonly RepositoryData[]) => Promise<number>,
): Promise<void> {
	const keyset = provider.capabilities?.keyset === true;
	let after: readonly unknown[] | undefined;
	let offset = 0;
	for (;;) {
		const query: ProviderQuery = {
			orderBy: [{ key: "id", direction: "asc" }],
			withDeleted: true,
			...(context.expiry === undefined ? {} : { withExpired: true }),
			limit: pageSize,
			...(keyset
				? after === undefined
					? {}
					: { after }
				: offset === 0
					? {}
					: { offset }),
		};
		const rows = await provider.findMany(context, query);
		if (rows.length === 0) return;
		const removed = await visit(rows);
		after = [(rows.at(-1) as RepositoryData).id];
		offset += rows.length - removed;
		if (rows.length < pageSize) return;
	}
}

/** The issues of `error`, thrown while a row was brought up or parsed. */
function issuesOf(source: string, error: unknown): readonly Issue[] {
	const issues = (error as { details?: { issues?: unknown } })?.details?.issues;
	if (Array.isArray(issues)) return issues as Issue[];
	const cause =
		error instanceof Exception && error.is(InvalidRepositoryData)
			? (error.cause ?? error)
			: error;
	return [
		{
			code: "invalid_value",
			path: [],
			message: cause instanceof Error ? cause.message : String(cause),
			source,
			...(cause instanceof Exception ? { cause } : {}),
		},
	];
}

/** A row brought up, or why it cannot be. */
type Upcasted =
	| {
			readonly row: RepositoryData;
			readonly current: RepositoryData;
			readonly report: UpcastReport;
	  }
	| { readonly row: RepositoryData; readonly invalid: readonly Issue[] };

type Brought = Extract<Upcasted, { current: RepositoryData }>;

/**
 * `row` in the current shape. An `upgrade` step may edit in place what the
 * row holds, so it gets a copy: `row` stays as it was read, to be compared.
 */
const broughtUp = (
	{ name }: RepositoryState,
	plan: UpcastPlan,
	row: RepositoryData,
	drop: boolean,
	report?: UpcastReport,
): RepositoryData =>
	upcast(name, plan, runsCode(plan) ? copyOfStored(row) : row, drop, report);

/**
 * `rows` in the current shape, each checked by the entity with the entities
 * it holds loaded: in one batch, or row by row when the batch fails, so one
 * missing reference names its row.
 */
async function upcastPage(
	state: RepositoryState,
	plan: UpcastPlan,
	rows: readonly RepositoryData[],
): Promise<readonly Upcasted[]> {
	const brought: Upcasted[] = rows.map((row) => {
		const unreadable = unreadableRow(row);
		if (unreadable !== undefined) {
			return { row, invalid: issuesOf(state.name, unreadable) };
		}
		const report: UpcastReport = {
			from: 1,
			renamed: [],
			filled: [],
			removed: [],
		};
		try {
			return {
				row,
				current: broughtUp(state, plan, row, true, report),
				report,
			};
		} catch (error) {
			return { row, invalid: issuesOf(state.name, error) };
		}
	});
	const valid = brought.filter(
		(item): item is Extract<Upcasted, { current: RepositoryData }> =>
			"current" in item,
	);
	const parse = (data: RepositoryData) => safeParseStored(state.entity, data);
	const resolvedOf = async (
		items: readonly Extract<Upcasted, { current: RepositoryData }>[],
	) =>
		resolveReferences(
			state,
			items.map((item) => item.current),
			new Map(),
			// The rows walked are those of every tenant, and so are what they hold.
			EVERY_TENANT,
		);
	let resolved: readonly (RepositoryData | readonly Issue[])[];
	try {
		resolved = await resolvedOf(valid);
	} catch {
		resolved = await Promise.all(
			valid.map(async (item) => {
				try {
					return (await resolvedOf([item]))[0] as RepositoryData;
				} catch (error) {
					return issuesOf(state.name, error);
				}
			}),
		);
	}
	const checked = new Map<RepositoryData, readonly Issue[]>();
	valid.forEach((item, index) => {
		const data = resolved[index] as RepositoryData | readonly Issue[];
		if (Array.isArray(data)) {
			checked.set(item.row, data);
			return;
		}
		const parsed = parse(data as RepositoryData);
		if (parsed.issues) checked.set(item.row, parsed.issues);
	});
	return brought.map((item) => {
		const issues = checked.get(item.row);
		return issues === undefined ? item : { row: item.row, invalid: issues };
	});
}

interface Tally {
	scanned: number;
	upToDate: number;
	upgraded: number;
	removalPending: number;
	movedFromPreviousNames: number;
	readonly invalid: SchemaMigrationInvalidRow[];
	readonly removedKeys: Set<string>;
}

/** What is written for `row`: the current shape, its undeclared keys kept unless `destructive`. */
function writtenOf(
	state: RepositoryState,
	plan: UpcastPlan,
	row: RepositoryData,
	destructive: boolean,
): RepositoryData {
	const data = broughtUp(state, plan, row, destructive);
	return plan.versioned
		? { ...data, [SCHEMA_VERSION_KEY]: plan.version }
		: data;
}

/** How many times a row that keeps changing is read again before the run fails. */
const REWRITE_ATTEMPTS = 100;

/** A row that needs nothing more. */
const SETTLED = Symbol("settled");

/** What became of a row to rewrite: written, or the row stored now, if any. */
type Stored = typeof SETTLED | RepositoryData | undefined;

/**
 * How a row of `context` is rewritten: only while it is still the one that
 * was read, as the application may be writing. Gives `SETTLED` once written;
 * otherwise nothing was, and it gives the row stored now, `undefined` once
 * removed.
 *
 * The version read tells for a row that has one; then the provider compares
 * the row itself, in its `update` or in a transaction that holds the row. What
 * is written there is made by `write` from the row held, so that a value that
 * cannot be compared is the one stored now. A provider that does none of these
 * writes the row as it was read, unless it finds a version other than the 1 a
 * row without one is read as.
 */
function rewriteOf(
	provider: IRepositoryProvider,
	context: RepositoryContext,
	versioned: boolean,
) {
	const { capabilities } = provider;
	const compares =
		(capabilities as { readonly [ExpectedRow]?: boolean } | undefined)?.[
			ExpectedRow
		] === true;
	const holds =
		capabilities?.transactions === true &&
		capabilities.locks === true &&
		typeof provider.transaction === "function";
	const read = (from: IRepositoryProvider, id: unknown, lock: boolean) =>
		from.findOne(context, {
			where: { id },
			withDeleted: true,
			...(context.expiry === undefined ? {} : { withExpired: true }),
			...(lock ? { lock, [HeldRow]: true } : {}),
		});
	return async (
		row: RepositoryData,
		write: (row: RepositoryData) => RepositoryData,
	): Promise<Stored> => {
		const byVersion = versioned && typeof row.version === "number";
		try {
			const compared = compares && (!holds || canCompare(row));
			if (!byVersion && !compared && holds) {
				const transaction = provider.transaction as (
					run: (tx: IRepositoryProvider) => Promise<Stored>,
					options: object,
				) => Promise<Stored>;
				const hold = async (tx: IRepositoryProvider): Promise<Stored> => {
					const now = await read(tx, row.id, true);
					if (now === undefined || !sameStored(now, row, true)) return now;
					await tx.update(context, write(now));
					return SETTLED;
				};
				return await transaction.call(provider, hold, {
					[HeldRow]: true,
				});
			}
			await provider.update(
				context,
				write(row),
				compared && !byVersion
					? ({ [ExpectedRow]: row } as object)
					: versioned
						? { expectedVersion: byVersion ? (row.version as number) : 1 }
						: undefined,
			);
			return SETTLED;
		} catch (error) {
			if (!(error instanceof Exception)) throw error;
			if (error.is(RepositoryEntityNotFound)) return undefined;
			if (!error.is(RepositoryConcurrencyConflict)) throw error;
			return await read(provider, row.id, false);
		}
	};
}

/** What a row needs: to be written, only to lose keys in a `destructive` run, or nothing. */
function stateOf(
	plan: UpcastPlan,
	{ row, report }: Brought,
	destructive: boolean,
): "upgraded" | "removalPending" | "upToDate" {
	const removal = report.removed.length > 0;
	if (
		(plan.versioned && report.from < plan.version) ||
		report.renamed.length > 0 ||
		report.filled.length > 0 ||
		report.reshaped === true ||
		isStaleRow(row) ||
		(removal && destructive)
	)
		return "upgraded";
	return removal ? "removalPending" : "upToDate";
}

/** Counts a row, as it was found or left, with what became of the `copies` of its encrypted values in clear. */
function count(
	tally: Tally,
	plan: UpcastPlan,
	item: Upcasted,
	destructive: boolean,
	copies: Copies,
): void {
	tally.scanned += 1;
	if ("invalid" in item) {
		tally.invalid.push({ id: String(item.row.id), issues: item.invalid });
		return;
	}
	for (const key of item.report.removed) tally.removedKeys.add(key);
	const id = String(item.row.id);
	const state = copies.cleared.has(id)
		? "upgraded"
		: stateOf(plan, item, destructive);
	tally[
		state === "upToDate" && copies.left.has(id) ? "removalPending" : state
	] += 1;
}

/** The ids of the rows whose copies in clear are gone, or would be, and of those that keep one. */
interface Copies {
	readonly cleared: Set<string>;
	readonly left: Set<string>;
	/** What to do about those left. */
	readonly notes: Set<string>;
}

/** Looks for the copies in clear of some rows, and with `apply` clears them. */
type CopiesInClear = (
	rows: readonly {
		readonly id: unknown;
		/** Its values in clear, by each name an encrypted key has had. */
		readonly values: Readonly<Record<string, unknown>>;
	}[],
	options: { readonly apply: boolean; readonly destructive: boolean },
) => Promise<{
	readonly cleared: readonly unknown[];
	readonly left: readonly unknown[];
	readonly notes: readonly string[];
}>;

/**
 * What clears the text a provider kept beside a key to search it by, once the
 * key is encrypted: `copiesInClear(context, { keys })`,
 * a method of its own, gives it, or `undefined` for a table with none.
 */
async function copiesInClearOf(
	state: RepositoryState,
	provider: IRepositoryProvider,
	context: RepositoryContext,
	options: { readonly apply: boolean; readonly destructive: boolean },
): Promise<(items: readonly Upcasted[], copies: Copies) => Promise<void>> {
	const keys = sealedKeysOf(state.entity);
	const { copiesInClear } = provider as { readonly copiesInClear?: unknown };
	const clear: CopiesInClear | undefined =
		keys.size === 0 || typeof copiesInClear !== "function"
			? undefined
			: await copiesInClear.call(provider, context, { keys: [...keys.keys()] });
	return async (items, copies) => {
		if (clear === undefined) return;
		// A row that cannot be read keeps what may be all that is left.
		const rows = items.flatMap((item) =>
			"current" in item
				? [
						{
							id: item.row.id,
							values: Object.fromEntries(
								[...keys].map(([name, key]) => [name, item.current[key]]),
							),
						},
					]
				: [],
		);
		if (rows.length === 0) return;
		const { cleared, left, notes } = await clear(rows, options);
		for (const id of cleared) copies.cleared.add(String(id));
		for (const id of left) copies.left.add(String(id));
		for (const note of notes) copies.notes.add(note);
	};
}

/** What a provider of tables names the columns they lack by. */
const MISSING_COLUMNS = Symbol.for("afora.missingColumns");

interface ProviderWithColumns {
	readonly [MISSING_COLUMNS]?: (context: RepositoryContext) => Promise<{
		readonly table: string;
		readonly columns: readonly string[];
	}>;
}

/**
 * Brings the stored rows of the repository of `state` up to the current
 * shape of its entity (see `app.migrate`): in `apply`, first gives
 * `options.plan` to `provider.migrate`, then rewrites the rows below the
 * current version or with a `renamedFrom` or `fill` pending, and moves the
 * rows of each previous name. Keys no longer declared, and the rows of the
 * previous names, are only removed when `destructive`. Idempotent: a second
 * run finds every valid row up to date. The rows of a scoped repository are
 * walked for every tenant (`context.scope` has no `value`), each keeping its own.
 */
export async function migrateRepository(
	state: RepositoryState,
	options: RepositoryMigration,
): Promise<EntityMigrationReport> {
	const { mode, destructive, pageSize } = options;
	const apply = mode === "apply";
	const provider = migratingProviderOf(state);
	const context = contextOf(state);
	const plan = fullUpcastPlanOf(state.entity);
	// Rewrites of an entity with optimistic concurrency expect the version read.
	const versioned =
		isVersionedEntityClass(state.entity) &&
		provider.capabilities?.versioning === true;
	const previousNames = previousNamesOf(state);
	const needs: (keyof IRepositoryProvider)[] = ["findMany"];
	if (apply) needs.push("update");
	if (apply && previousNames.length > 0) needs.push("insert");
	if (apply && destructive && previousNames.length > 0) needs.push("remove");
	for (const need of needs) {
		if (typeof provider[need] !== "function") {
			throw new InvalidRepositoryDeclaration({
				source: state.name,
				details: { reason: `The provider has no "${need}" to migrate.` },
			});
		}
	}

	const tally: Tally = {
		scanned: 0,
		upToDate: 0,
		upgraded: 0,
		removalPending: 0,
		movedFromPreviousNames: 0,
		invalid: [],
		removedKeys: new Set(),
	};
	const alreadyApplied = apply && options.alreadyApplied === true;
	// A column that is not there yet fails every read: said, not thrown.
	const missing = apply
		? undefined
		: await (state.provider as ProviderWithColumns)[MISSING_COLUMNS]?.(context);
	if (missing !== undefined && missing.columns.length > 0) {
		const names = missing.columns.map((column) => `"${column}"`).join(", ");
		return {
			...reportOf(tally),
			deferred: false,
			alreadyApplied: false,
			notes: [
				`The table "${missing.table}" has no column ${names}, so no row of ${options.plan.entity} was read. app.migrate({ mode: "apply" }) of a provider with migrations adds it (a key of your own needs the lock of the shape the table has), or add it with a migration of your own.`,
			],
		};
	}
	let notes: { readonly notes?: readonly string[] } = {};
	if (apply && !alreadyApplied) {
		const migrated = await provider.migrate?.(
			context,
			options.plan,
			options.related,
		);
		if (Array.isArray(migrated?.notes) && migrated.notes.length > 0)
			notes = { notes: migrated.notes };
		// The plan was written for later: the store does not have the new
		// shape (a column, the version key), so no row can be written in it.
		if (migrated?.deferred === true) {
			return {
				...reportOf(tally),
				deferred: true,
				alreadyApplied: false,
				...notes,
			};
		}
	}

	// Again, now that the tables are there to be read.
	if (apply && !destructive && options.refuseLeft !== undefined) {
		const previous = await grantsLeftUnder(state);
		if (previous !== undefined) options.refuseLeft(previous);
	}

	const rewrite = rewriteOf(provider, context, versioned);
	const leftNotes = new Set<string>();
	const clearCopies = await copiesInClearOf(state, provider, context, {
		apply,
		destructive,
	});
	await walk(provider, context, pageSize, async (rows) => {
		const copies: Copies = {
			cleared: new Set(),
			left: new Set(),
			notes: leftNotes,
		};
		const settled: Upcasted[] = [];
		const page = await upcastPage(state, plan, rows);
		// Before the values are encrypted: a run that fails here, or is stopped
		// between the two, leaves rows in clear, which the next one brings up.
		await clearCopies(page, copies);
		for (const item of page) {
			let current = item;
			for (let attempt = 1; ; attempt++) {
				const stored =
					apply &&
					"current" in current &&
					stateOf(plan, current, destructive) === "upgraded"
						? await rewrite(current.row, (row) =>
								writtenOf(state, plan, row, destructive),
							)
						: SETTLED;
				if (stored === SETTLED) {
					settled.push(current);
					break;
				}
				// Removed since it was read: there is nothing to bring up.
				if (stored === undefined) break;
				if (attempt >= REWRITE_ATTEMPTS) {
					throw new InvalidSchemaMigration({
						source: state.name,
						details: {
							reason: `The row "${String(stored.id)}" changed each of the ${REWRITE_ATTEMPTS} times it was about to be rewritten. The rows before it are done: run app.migrate again while fewer calls write that row.`,
						},
					});
				}
				[current] = (await upcastPage(state, plan, [stored])) as [Upcasted];
				// What wrote the row may have kept its text again.
				await clearCopies([current], copies);
			}
		}
		for (const item of settled) count(tally, plan, item, destructive, copies);
		return 0;
	});

	for (const previous of previousNames) {
		const old = previousContextOf(context, previous);
		await walk(provider, old, pageSize, async (rows) => {
			let removed = 0;
			// The rows of the page already moved, found in one query.
			const moved = new Set(
				(
					await provider.findMany(context, {
						where: { id: { in: rows.map((row) => row.id) } },
						withDeleted: true,
						...(context.expiry === undefined ? {} : { withExpired: true }),
					})
				).map((row) => String(row.id)),
			);
			for (const item of await upcastPage(state, plan, rows)) {
				tally.scanned += 1;
				if ("invalid" in item) {
					tally.invalid.push({
						id: String(item.row.id),
						issues: item.invalid,
					});
					continue;
				}
				for (const key of item.report.removed) tally.removedKeys.add(key);
				const id = String(item.row.id);
				if (!moved.has(id)) {
					tally.movedFromPreviousNames += 1;
					if (apply) {
						const row = writtenOf(state, plan, item.row, destructive);
						await provider.insert(asNumbered(context, row), row);
					}
				}
				if (apply && destructive) {
					await provider.remove(old, id);
					removed += 1;
				}
			}
			return removed;
		});
	}

	// As below: a provider that keeps the folded text of `context.text`.
	const fill = (provider as { readonly fillText?: unknown }).fillText;
	const filled =
		typeof fill === "function"
			? await fill.call(provider, context, { apply, pageSize })
			: undefined;

	// Not a member of IRepositoryProvider (whose operations a wrapper's
	// exhaustive switch lists): a provider that adopted a table may have it.
	const counting = (provider as { readonly legacyRemaining?: unknown })
		.legacyRemaining;
	const remaining =
		typeof counting === "function"
			? await counting.call(provider, context)
			: undefined;
	return {
		...reportOf(tally),
		deferred: false,
		alreadyApplied,
		...(leftNotes.size === 0
			? notes
			: { notes: [...(notes.notes ?? []), ...leftNotes] }),
		...(typeof filled === "number" ? { textFilled: filled } : {}),
		...(typeof remaining === "number" ? { legacyRemaining: remaining } : {}),
	};
}

/** The counts of `tally`. */
function reportOf(
	tally: Tally,
): Omit<EntityMigrationReport, "deferred" | "alreadyApplied"> {
	return {
		scanned: tally.scanned,
		upToDate: tally.upToDate,
		upgraded: tally.upgraded,
		removalPending: tally.removalPending,
		invalid: tally.invalid,
		movedFromPreviousNames: tally.movedFromPreviousNames,
		removedKeys: [...tally.removedKeys].sort(),
	};
}
