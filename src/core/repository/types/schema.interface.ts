import type { IdValue } from "../../entity/types/id.interface";
import type { Issue } from "../../parse/types/parse.interface";
import type { RepositoryContext } from "./repository.interface";

/**
 * Schema evolution: the lock of the stored shapes, the changes between two of
 * them, and the plan a provider applies (`IRepositoryProvider.migrate`).
 */

/** What a change between two shapes is. */
export type SchemaChangeKind =
	| "added-required"
	| "added-optional"
	| "removed"
	| "renamed"
	| "type-changed"
	| "tightened"
	| "loosened"
	| "made-optional"
	| "made-required"
	| "metadata"
	| "unique-added"
	| "unique-removed"
	| "entity-added"
	| "entity-removed"
	| "entity-renamed";

/**
 * Whether afora handles a change alone (`automatic`), needs it declared
 * (`fill`, `renamedFrom`, `previousNames`, an `upgrade` step: `declared`), or
 * needs the stored rows checked before it holds (`check`).
 */
export type SchemaChangeClass = "automatic" | "declared" | "check";

/** One change of an entity between the lock and the code. */
export interface SchemaChange {
	/** The entity, by its current name (its previous one when removed). */
	readonly entity: string;
	/** The path of the key, dot separated for nested blueprints; absent for the entity itself. */
	readonly key?: string;
	readonly change: SchemaChangeKind;
	readonly class: SchemaChangeClass;
	/** Whether the code declares what the change needs (always true when `automatic`). */
	readonly satisfied: boolean;
	/** Whether applying it deletes stored data (a removed key, the rows of an old name). */
	readonly destructive: boolean;
	/** For `renamed` and `entity-renamed`, the old name. */
	readonly from?: string;
	/** What is missing or what to check, for messages and stubs. */
	readonly detail?: string;
}

/** A key of an entity in the lock. */
export interface SchemaLockField {
	/** The JSON Schema of the value. */
	readonly schema: Readonly<Record<string, unknown>>;
	readonly optional: boolean;
	readonly unique?: boolean;
	readonly fill?: unknown;
	readonly renamedFrom?: string;
	/** The keys of a nested blueprint or record. */
	readonly fields?: Readonly<Record<string, SchemaLockField>>;
}

/** An entity in the lock. */
export interface SchemaLockEntity {
	readonly schemaVersion: number;
	readonly previousNames: readonly string[];
	readonly unique: readonly string[];
	readonly fields: Readonly<Record<string, SchemaLockField>>;
	/**
	 * The versions its `upgrade` has a step to, ascending; absent when none.
	 * `diffSchemas` reads it from the current side to tell whether a change
	 * that needs a step has one.
	 */
	readonly upgrade?: readonly number[];
}

/** `afora.lock.json`: the stored shapes, by entity name, normalized. */
export interface SchemaLock {
	readonly lockVersion: 1;
	readonly entities: Readonly<Record<string, SchemaLockEntity>>;
	/**
	 * What each formula the application applies gave when its version was
	 * accepted, by name: written by `afora add` and `afora upgrade-formula`, and
	 * read by `afora check`. `app.migrate` and `app.start` do not read it.
	 * @experimental
	 */
	readonly formulas?: Readonly<Record<string, unknown>>;
}

/** What `IRepositoryProvider.migrate` gets: the changes of one entity. */
export interface SchemaPlan {
	/** The entity, by its current name. */
	readonly entity: string;
	readonly changes: readonly SchemaChange[];
	/** Whether destructive changes may be applied (`app.migrate({ destructive })`). */
	readonly destructive: boolean;
}

/** What `app.migrate` takes. */
export interface SchemaMigrationOptions {
	/** The entities to walk, by name; every entity with a repository by default. */
	readonly entities?: readonly string[];
	/** `check` only reads and reports; `apply` rewrites the rows. */
	readonly mode: "check" | "apply";
	/**
	 * Remove the keys the blueprints no longer declare from the stored rows,
	 * and the rows under `previousNames` once moved.
	 *
	 * @default false
	 */
	readonly destructive?: boolean;
	/**
	 * Rows read per page.
	 *
	 * @default 100
	 */
	readonly pageSize?: number;
	/**
	 * The committed lock (`afora.lock.json`): in `apply`, the changes of each
	 * entity from it to the code are the plan given to
	 * `IRepositoryProvider.migrate`. Without it the plan has no changes.
	 */
	readonly lock?: SchemaLock;
}

/** A row `app.migrate` cannot bring up to the current shape. */
export interface SchemaMigrationInvalidRow {
	readonly id: IdValue;
	/** Why: the issues of the parse, or one for an error of the upgrade. */
	readonly issues: readonly Issue[];
}

/** What `app.migrate` found and did for one entity. */
export interface EntityMigrationReport {
	/** Rows read, under the current name and the previous ones. */
	readonly scanned: number;
	/** Rows that needed nothing. */
	readonly upToDate: number;
	/** Rows rewritten in the current shape (in `check`, that would be). */
	readonly upgraded: number;
	/**
	 * Rows whose only pending change is removing keys, or a text that may be
	 * a copy in clear of an encrypted value (`notes` names its column), left
	 * as they are without `destructive`.
	 */
	readonly removalPending: number;
	/** Rows the entity rejects once brought up, left as they are. */
	readonly invalid: readonly SchemaMigrationInvalidRow[];
	/** Rows moved from a previous name (in `check`, that would be). */
	readonly movedFromPreviousNames: number;
	/** Paths of the stored keys the blueprint no longer declares, sorted. */
	readonly removedKeys: readonly string[];
	/**
	 * Whether `provider.migrate` deferred the plan (`{ deferred: true }`, it
	 * wrote it to be run later): the rows were then not walked, and every
	 * count is 0. Run `app.migrate` again once the plan is applied.
	 */
	readonly deferred: boolean;
	/**
	 * Whether the journal of the provider (`IRepositoryProvider.journal`)
	 * had this plan as applied already: `provider.migrate` was not called
	 * for it, and the backfill ran as usual. Always false for a provider
	 * without a journal, in `check` and for a plan without changes.
	 */
	readonly alreadyApplied: boolean;
	/**
	 * What of the plan the provider left undone, one sentence each (a removed
	 * key whose column it did not find, for instance), what to do about a
	 * column that may hold an encrypted value in clear, and in `check` why
	 * `apply` would refuse. Absent when nothing was.
	 */
	readonly notes?: readonly string[];
	/**
	 * The rows whose folded text, which the provider keeps for the option
	 * `text` of the repository, was missing or was not that of their value: in
	 * `check`, those `apply` would write; in `apply`, those it wrote. Absent
	 * for a provider that keeps none for the entity.
	 *
	 * @experimental
	 */
	readonly textFilled?: number;
	/**
	 * The rows the provider still holds in a layout it adopted and has not
	 * moved yet (a `legacyRemaining(context)` method
	 * of the provider, e.g. `@afora/dynamodb` with its `legacy` option): in `check`, those `apply` would move; in
	 * `apply`, those left after it. Absent for a provider without one.
	 */
	readonly legacyRemaining?: number;
}

/**
 * A plan `app.migrate` applied, as the journal of a provider keeps it
 * (`IRepositoryProvider.journal`).
 */
export interface MigrationJournalEntry {
	/** The entity, by its current name (`plan.entity`). */
	readonly entity: string;
	readonly plan: SchemaPlan;
	/**
	 * The SHA-256, in lowercase hex, of `{ from, plan }` as canonical JSON
	 * (keys sorted), `from` being the entry of the lock the plan was diffed
	 * from: the same plan from the same shape gives the same checksum on
	 * every runtime.
	 */
	readonly checksum: string;
	/** When it was applied, as an ISO 8601 string. */
	readonly appliedAt: string;
}

/**
 * The record a provider keeps of the plans `app.migrate` applied through
 * it (`IRepositoryProvider.journal`), in order, so a plan is not applied
 * twice in a row.
 */
export interface MigrationJournal {
	/**
	 * Whether `checksum` is the last plan recorded for `entity`: the store is
	 * already at it. A plan recorded before another one is not: applying it
	 * again (a key dropped, then added back) is a change. `context` is that of
	 * the repository migrated: with `false` for a plan it recorded, a provider
	 * is given it again, to restore what the store lost (a missing table).
	 */
	applied(
		entity: string,
		checksum: string,
		context?: RepositoryContext,
	): Promise<boolean>;
	/**
	 * Records an applied plan as the last one of its entity. Recording the
	 * last one again changes nothing; recording one recorded before another
	 * makes it the last again.
	 */
	record(entry: MigrationJournalEntry): Promise<void>;
}

/** What `app.migrate` gives. */
export interface SchemaMigrationReport {
	readonly mode: "check" | "apply";
	readonly destructive: boolean;
	/** By entity name. */
	readonly entities: Readonly<Record<string, EntityMigrationReport>>;
}
