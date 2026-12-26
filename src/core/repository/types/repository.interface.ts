import type {
	AnyRecordClass,
	BlueprintValue,
	IBlueprint,
} from "../../blueprint/types/blueprint.interface";
import type {
	AbstractEntity,
	EntityUniqueKeys,
} from "../../entity/abstract-entity";
import type { AnyEntityClass } from "../../entity/event";
import type { IdValue } from "../../entity/types/id.interface";
import type { CountedSequence } from "../../property/types/property-type.interface";
import type { RecordSettings } from "../../record/types/record.interface";
import type { AbstractRepository } from "../repository";
import type {
	AggregateGroup,
	AggregateOptions,
	AggregateRow,
	AggregateValue,
	ProviderAggregate,
	ProviderAggregation,
} from "./aggregate.interface";
import type {
	ReadWithIncludes,
	RepositoryIncludeOptions,
	RepositoryIncludes,
} from "./include.interface";
import type {
	ProviderManyResult,
	ProviderManyWrite,
	RepositoryDeleteMany,
	RepositoryIncrementMany,
	RepositoryPatchMany,
} from "./many.interface";
import type {
	ProviderCapabilities,
	ProviderQuery,
	RepositoryEquality,
	RepositoryExists,
	RepositoryExplain,
	RepositoryFindCursor,
	RepositoryFindMany,
	RepositoryFindPage,
	RepositoryForEachPage,
	RepositoryIndex,
	RepositoryQuery,
} from "./query.interface";
import type { MigrationJournal, SchemaPlan } from "./schema.interface";
import type { RepositorySearch } from "./search.interface";

/** Any class made by `entityOf`, or extending one, that a repository holds. */
export type AnyRepositoryEntity = AnyRecordClass &
	AnyEntityClass & {
		readonly [EntityUniqueKeys]: readonly string[];
		// biome-ignore lint/suspicious/noExplicitAny: any entity, whatever its blueprint
		readonly options: RecordSettings<any>;
	};

/** The entities of `Entity`. */
export type EntityInstanceOf<Entity> = Entity extends abstract new (
	// biome-ignore lint/suspicious/noExplicitAny: any constructor arguments
	...args: any
) => infer Instance
	? Instance
	: never;

type EntityPropertiesOf<Entity> = Entity extends {
	readonly blueprint: IBlueprint<infer Properties>;
}
	? Properties
	: never;

/** The type of the ids of the entities of `Entity`: a string, unless its `id` option says otherwise. */
export type EntityIdOf<Entity> =
	EntityInstanceOf<Entity> extends { readonly id: infer Id } ? Id : string;

/** The value of the entities of `Entity`, by key. */
export type EntityValueOf<Entity> = BlueprintValue<EntityPropertiesOf<Entity>>;

/** The keys of the entities of `Entity`, its identity included. */
export type EntityKeyOf<Entity> = keyof EntityPropertiesOf<Entity> & string;

/** The unique keys of `Entity`: `id`, `options.unique` and every `unique` property. */
export type EntityUniqueKeyOf<Entity> = Entity extends {
	readonly [EntityUniqueKeys]: readonly (infer Key)[];
}
	? Key & string
	: never;

type ValueAt<
	Entity,
	Key extends string,
> = Key extends keyof EntityValueOf<Entity>
	? EntityValueOf<Entity>[Key]
	: never;

/**
 * What a query takes for a value of type `Value`: an entity, or a list of
 * them, can be given by id, as repositories store entities by their ids.
 */
export type QueryValueOf<Value> = Value extends readonly (infer Item)[]
	? // biome-ignore lint/suspicious/noExplicitAny: any entity, whatever its blueprint
		Item extends AbstractEntity<any>
		? readonly (Item | InstanceIdOf<Item>)[]
		: Value
	: // biome-ignore lint/suspicious/noExplicitAny: any entity, whatever its blueprint
		Value extends AbstractEntity<any>
		? Value | InstanceIdOf<Value>
		: Value;

/** The type of the id of the entity `Instance`. */
type InstanceIdOf<Instance> = Instance extends { readonly id: infer Id }
	? Id
	: string;

/** What `create` takes: an entity, or the input that builds one. */
export type RepositoryCreateInput<Entity> =
	| EntityInstanceOf<Entity>
	| (Entity extends new (value: infer Input) => unknown ? Input : never);

/**
 * `create`: stores the entity, or a new one built from the input, and gives it.
 *
 * @throws {@link RepositoryUniqueViolation} when another entity holds the same value of a unique key (`id` included).
 */
export interface RepositoryCreate<Entity> {
	create(
		entity: RepositoryCreateInput<Entity>,
	): Promise<EntityInstanceOf<Entity>>;
}

/**
 * `update`: stores the current value of an entity it holds, and gives it.
 *
 * @throws {@link RepositoryUniqueViolation} when another entity holds the same value of a unique key.
 * @throws {@link RepositoryEntityNotFound} when the repository holds no entity with its id.
 */
export interface RepositoryUpdate<Entity> {
	update(entity: EntityInstanceOf<Entity>): Promise<EntityInstanceOf<Entity>>;
}

type ChangeKeyOf<Entity> =
	EntityInstanceOf<Entity> extends {
		readonly change: infer Change;
	}
		? keyof Change & string
		: never;

/**
 * The keys `increment` takes for `Entity`: those of its `change` list that
 * hold a number.
 */
export type EntityIncrementKeyOf<Entity> = {
	[Key in ChangeKeyOf<Entity>]: NonNullable<ValueAt<Entity, Key>> extends number
		? Key
		: never;
}[ChangeKeyOf<Entity>];

/** What `increment` adds to each key, e.g. `{ views: 1 }`. */
export type RepositoryIncrementDeltas<Entity> = {
	readonly [Key in EntityIncrementKeyOf<Entity>]?: number;
};

/** The options of `increment`. */
export interface RepositoryIncrementOptions<Entity> {
	/**
	 * The input of the entity to create when the id holds none, without its
	 * `id` (the one given) and with the keys of the deltas optional (0 when
	 * left out); the deltas are added to it.
	 */
	readonly create?: Omit<
		Entity extends new (value: infer Input) => unknown ? Input : never,
		"id" | EntityIncrementKeyOf<Entity>
	> & {
		readonly [Key in EntityIncrementKeyOf<Entity>]?: number;
	};
}

/**
 * `increment`: adds the deltas to the numeric keys of the entity of the id
 * (or the one given) in one atomic write, and gives the entity as stored.
 */
export interface RepositoryIncrement<Entity> {
	increment(
		entity: EntityInstanceOf<Entity> | EntityIdOf<Entity>,
		deltas: RepositoryIncrementDeltas<Entity>,
		options?: RepositoryIncrementOptions<Entity>,
	): Promise<EntityInstanceOf<Entity>>;
}

/**
 * What `patch` stores, by key of the `change` list of `Entity`: a key left
 * out keeps its value, and `null` clears an optional one.
 */
export type RepositoryPatchSet<Entity> = {
	readonly [Key in ChangeKeyOf<Entity>]?: undefined extends ValueAt<Entity, Key>
		? ValueAt<Entity, Key> | null
		: ValueAt<Entity, Key> | undefined;
};

/** The options of `patch`. */
export interface RepositoryPatchOptions<Entity> {
	/**
	 * What the stored entity must hold for the write to happen: equality or
	 * `{ in }`, as in `findMany`, and `undefined` or `null` for a key that must
	 * have no value.
	 */
	readonly where?: {
		readonly [Key in keyof RepositoryEquality<Entity>]?:
			| RepositoryEquality<Entity>[Key]
			| null
			| undefined;
	};
}

/**
 * `patch`: stores `set` in the entity of the id (or the one given) in one
 * atomic write that does not read it first, and gives the entity as stored;
 * `undefined`, with nothing written, when none has the id or it does not
 * match `where`. Deleted and expired entities, and those of another tenant,
 * never match.
 *
 * @throws {@link InvalidRepositoryPatch} when a key of `set` is not a change key, or its property refuses the value.
 */
export interface RepositoryPatch<Entity> {
	patch(
		entity: EntityInstanceOf<Entity> | EntityIdOf<Entity>,
		set: RepositoryPatchSet<Entity>,
		options?: RepositoryPatchOptions<Entity>,
	): Promise<EntityInstanceOf<Entity> | undefined>;
}

/**
 * `delete`: destroys the entity (or the one of the id), removes it and gives
 * it. With `version`, for a versioned entity, only the one stored at that
 * version: any other is a `RepositoryConcurrencyConflict`.
 */
export interface RepositoryDelete<Entity> {
	delete(
		entity: EntityInstanceOf<Entity> | EntityIdOf<Entity>,
		options?: { readonly version?: number | undefined },
	): Promise<EntityInstanceOf<Entity>>;
}

/**
 * `restore`: brings back a soft-deleted entity (or the one of the id) and
 * gives it, alive; only for a repository with `deletion: "soft"`. With
 * `version`, for a versioned entity, only the one stored at that version:
 * any other is a `RepositoryConcurrencyConflict`.
 */
export interface RepositoryRestore<Entity> {
	restore(
		entity: EntityInstanceOf<Entity> | EntityIdOf<Entity>,
		options?: { readonly version?: number | undefined },
	): Promise<EntityInstanceOf<Entity>>;
}

/** `count`: how many entities it holds. */
export interface RepositoryCount<Entity = unknown> {
	count(query?: RepositoryQuery<Entity>): Promise<number>;
}

/**
 * `aggregate`: counts and adds up the entities that match, by group, as plain
 * values and not entities. It reads what `findMany` would: the tenant, soft
 * deletion and expiry apply. Sums are exact: one larger than a number holds
 * exactly is refused, and so is a sum of amounts in two currencies.
 *
 * @throws {@link InvalidRepositoryQuery} for a key it cannot group by or add up, for more groups than `maxGroups`, and for amounts in two currencies
 * @experimental
 */
export interface RepositoryAggregate<Entity = unknown> {
	aggregate<
		const Give extends Readonly<Record<string, AggregateValue<Entity>>>,
		const By extends readonly AggregateGroup<Entity>[] = readonly [],
	>(
		options: AggregateOptions<Entity, By, Give>,
	): Promise<AggregateRow<Entity, By, Give>[]>;
}

/** The options of `findBy<Key>`. */
export interface RepositoryFindByOptions {
	/**
	 * Holds the row until the transaction of the call ends, so that no other
	 * call that locks or writes it goes on meanwhile; the entity is read once
	 * the row is held. Only in a command with `transaction: true`, over a
	 * provider with `capabilities.locks`.
	 */
	readonly lock?: boolean;
}

/** The `findBy<Key>` of `Actions`, one for each unique key: the entity, or `undefined`. */
export type RepositoryFindBy<Entity, Actions extends string = string> = {
	readonly [Key in EntityUniqueKeyOf<Entity> as `findBy${Capitalize<Key>}` extends Actions
		? `findBy${Capitalize<Key>}`
		: never]: {
		<const Includes extends RepositoryIncludes>(
			value: QueryValueOf<NonNullable<ValueAt<Entity, Key>>>,
			options: RepositoryIncludeOptions<Includes> & RepositoryFindByOptions,
		): Promise<ReadWithIncludes<Entity, Includes> | undefined>;
		(
			value: QueryValueOf<NonNullable<ValueAt<Entity, Key>>>,
			options?: RepositoryFindByOptions,
		): Promise<EntityInstanceOf<Entity> | undefined>;
	};
};

/**
 * The keys of `Entity` that are not unique. When its unique keys are not
 * known (`string`), every key.
 */
export type EntityNonUniqueKeyOf<Entity> =
	string extends EntityUniqueKeyOf<Entity>
		? EntityKeyOf<Entity>
		: Exclude<EntityKeyOf<Entity>, EntityUniqueKeyOf<Entity>>;

/**
 * The `findManyBy<Key>` of `Actions`, one for each key that is not unique
 * (a unique key has `findBy<Key>`): every entity holding the value.
 */
export type RepositoryFindManyBy<Entity, Actions extends string = string> = {
	readonly [Key in EntityNonUniqueKeyOf<Entity> as `findManyBy${Capitalize<Key>}` extends Actions
		? `findManyBy${Capitalize<Key>}`
		: never]: {
		<const Includes extends RepositoryIncludes>(
			value: QueryValueOf<ValueAt<Entity, Key>>,
			options: RepositoryIncludeOptions<Includes>,
		): Promise<ReadWithIncludes<Entity, Includes>[]>;
		(
			value: QueryValueOf<ValueAt<Entity, Key>>,
		): Promise<EntityInstanceOf<Entity>[]>;
	};
};

/**
 * The methods of `Actions` for `Entity`. Declared as methods, not properties,
 * so that a class extending a repository can override them.
 * @internal
 */
export type RepositoryMethods<
	Entity,
	Actions extends string = string,
> = RepositoryFindBy<Entity, Actions> &
	RepositoryFindManyBy<Entity, Actions> &
	("create" extends Actions ? RepositoryCreate<Entity> : unknown) &
	("update" extends Actions ? RepositoryUpdate<Entity> : unknown) &
	("delete" extends Actions ? RepositoryDelete<Entity> : unknown) &
	("restore" extends Actions ? RepositoryRestore<Entity> : unknown) &
	("increment" extends Actions ? RepositoryIncrement<Entity> : unknown) &
	("patch" extends Actions ? RepositoryPatch<Entity> : unknown) &
	("count" extends Actions ? RepositoryCount<Entity> : unknown) &
	("patchMany" extends Actions ? RepositoryPatchMany<Entity> : unknown) &
	("incrementMany" extends Actions
		? RepositoryIncrementMany<Entity>
		: unknown) &
	("deleteMany" extends Actions ? RepositoryDeleteMany<Entity> : unknown) &
	("aggregate" extends Actions ? RepositoryAggregate<Entity> : unknown) &
	("search" extends Actions ? RepositorySearch<Entity> : unknown) &
	("findMany" extends Actions ? RepositoryFindMany<Entity> : unknown) &
	("exists" extends Actions ? RepositoryExists<Entity> : unknown) &
	("findPage" extends Actions ? RepositoryFindPage<Entity> : unknown) &
	("findCursor" extends Actions ? RepositoryFindCursor<Entity> : unknown) &
	("explain" extends Actions ? RepositoryExplain<Entity> : unknown) &
	("forEachPage" extends Actions ? RepositoryForEachPage<Entity> : unknown);

/** A method a repository of `Entity` can have, e.g. `"findByEmail"`. */
export type RepositoryAction<Entity> =
	| keyof RepositoryFindBy<Entity>
	| keyof RepositoryFindManyBy<Entity>
	| "create"
	| "update"
	| "delete"
	| "restore"
	| "increment"
	| "patch"
	| "patchMany"
	| "incrementMany"
	| "deleteMany"
	| "count"
	| "aggregate"
	| "search"
	| "findMany"
	| "exists"
	| "findPage"
	| "findCursor"
	| "explain"
	| "forEachPage";

/**
 * Whether a repository given `Provider` keeps `findCursor`: `false` when the
 * type of its `capabilities.keyset` cannot be `true` (left out of the
 * capabilities, or `false`), `true` for `true`, for a wide `boolean`, and
 * with no provider (the default in-memory one reads by cursor). `repositoryOf`
 * infers only the `capabilities` of a provider: one without them keeps
 * `findCursor` in the type and is rejected at declaration.
 */
export type ProviderKeyset<Provider> = undefined extends Provider
	? true
	: Provider extends { readonly capabilities?: infer Capabilities }
		? [NonNullable<Capabilities>] extends [{ readonly keyset?: infer Keyset }]
			? true extends Keyset
				? true
				: false
			: false
		: false;

/**
 * A repository of `Entity` with the methods of `Actions`, whose provider gets
 * `Environment` as `context.env`, e.g.
 * `RepositoryOf<typeof User, ["findById", "create"]>`.
 */
export type RepositoryOf<
	Entity extends AnyRepositoryEntity,
	Actions extends readonly RepositoryAction<Entity>[],
	Environment = Readonly<Record<never, never>>,
	Keyset extends boolean = true,
> = AbstractRepository<Entity, Actions, Environment> &
	RepositoryMethods<
		Entity,
		Keyset extends true
			? Actions[number]
			: Exclude<Actions[number], "findCursor">
	>;

/** Any repository, whatever its entity, actions and environment. */
// biome-ignore lint/suspicious/noExplicitAny: any repository
export type AnyRepository = AbstractRepository<any, any, any>;

/**
 * A parent of the entities of a repository, under the key of its entity that
 * holds the id of the parent: the repository of the parent, and what its
 * `delete` does to them, once an application registers both: delete them
 * with it (`"cascade"`, hard or soft as their repository deletes), or
 * refuse with `RepositoryDeleteRestricted` while any is left (`"restrict"`).
 */
export interface RepositoryParent {
	readonly repository: AnyRepository;
	readonly onDelete: "cascade" | "restrict";
}

/**
 * What keeps the tenants of a repository apart: `key`, the key of its
 * entity that holds the tenant, and `context`, the key of the context of the
 * call that gives it.
 */
export interface RepositoryScope<Key extends string = string> {
	readonly key: Key;
	readonly context: string;
}

/** What `create` of a scoped repository takes: the key of its scope may be left out. */
export type ScopedRepositoryCreateInput<Entity, Key extends string> =
	| EntityInstanceOf<Entity>
	| (Entity extends new (
			value: infer Input,
	  ) => unknown
			? Omit<Input, Key> & {
					readonly [Name in Key & keyof Input]?: Input[Name];
				}
			: never);

/** `create` of a scoped repository: fills the key of its scope from the context of the call. */
interface ScopedRepositoryCreate<Entity, Key extends string> {
	create(
		entity: ScopedRepositoryCreateInput<Entity, Key>,
	): Promise<EntityInstanceOf<Entity>>;
}

/** `increment` of a scoped repository: its `create` may leave out the key of the scope. */
interface ScopedRepositoryIncrement<Entity, Key extends string> {
	increment(
		entity: EntityInstanceOf<Entity> | EntityIdOf<Entity>,
		deltas: RepositoryIncrementDeltas<Entity>,
		options?: {
			readonly create?: Omit<
				NonNullable<RepositoryIncrementOptions<Entity>["create"]>,
				Key
			>;
		},
	): Promise<EntityInstanceOf<Entity>>;
}

/**
 * A repository declared with `scope`: `RepositoryOf`, with its `scope` and
 * the key of the scope optional in what `create` takes.
 */
export type ScopedRepositoryOf<
	Entity extends AnyRepositoryEntity,
	Actions extends readonly RepositoryAction<Entity>[],
	Environment,
	Keyset extends boolean,
	Scope extends RepositoryScope,
> = AbstractRepository<Entity, Actions, Environment> &
	RepositoryMethods<
		Entity,
		Exclude<
			Actions[number],
			"create" | "increment" | (Keyset extends true ? never : "findCursor")
		>
	> &
	("create" extends Actions[number]
		? ScopedRepositoryCreate<Entity, Scope["key"]>
		: unknown) &
	("increment" extends Actions[number]
		? ScopedRepositoryIncrement<Entity, Scope["key"]>
		: unknown) & { readonly scope: Scope };

/** A value of an entity as a provider stores it: plain, unmasked. */
export type RepositoryData = Readonly<Record<string, unknown>>;

/** What `update` of a provider gets after the data. */
export interface ProviderUpdateOptions {
	/** The `version` the stored row must hold for the write to happen. */
	readonly expectedVersion?: number;
}

/** What `remove` of a provider gets after the id. */
export interface ProviderRemoveOptions {
	/** The `version` the stored row must hold for it to be removed. */
	readonly expectedVersion?: number;
}

/** What `patch` of a provider gets after the values to store. */
export interface ProviderPatchOptions {
	/** What the stored row must hold: equality or `{ in }`, as in a query. */
	readonly where?: ProviderQuery["where"];
	/** The keys the stored row must have no value for (missing, or null). */
	readonly absent?: readonly string[];
	/** The keys the write leaves with no value. */
	readonly clear?: readonly string[];
	/** Adds 1 to the stored `version`; a row with none counts as 1. */
	readonly versioned?: boolean;
	/** As the `now` of `increment`: a row that expired by then does not match. */
	readonly now?: string;
}

/** What `increment` of a provider gets after the deltas. */
export interface ProviderIncrementOptions {
	/** Values stored as they are by the same write, e.g. `updatedAt`. */
	readonly set?: RepositoryData;
	/**
	 * The row to insert when the id holds none, or holds one that expired
	 * (which it replaces).
	 */
	readonly create?: RepositoryData;
	/**
	 * For an entity that expires (`context.expiry`), the current date and
	 * time (ISO 8601) by the clock of the entity: a row whose expiry is at or
	 * before it counts as absent. A provider called without it uses the
	 * current time.
	 */
	readonly now?: string;
}

/** `RepositoryContext.schema`. */
export interface RepositorySchema {
	readonly version: number;
	readonly key: string;
	readonly previousNames: readonly string[];
}

/** What a provider gets with every call: whose entities, and the environment. */
export interface RepositoryContext<Environment = unknown> {
	/** The entity class; name a table after `recordNameOf(entity)`, not `entity.name`. */
	readonly entity: AnyRepositoryEntity;
	/**
	 * The name of the repository, `<entity name>Repository`, for the source of
	 * its exceptions; stable under minification when the entity declares a `name`.
	 */
	readonly name: string;
	/** The keys no two entities may share, `id` first. */
	readonly unique: readonly string[];
	/**
	 * The indexes the repository declares, by name, for a provider to build
	 * (a GSI, an SQL index); a repository always gives it, empty when it
	 * declares none (optional for contexts built by hand).
	 */
	readonly indexes?: Readonly<Record<string, RepositoryIndex>>;
	/**
	 * For a repository declared with `text`, the keys a query may search by
	 * `startsWith` and `contains` regardless of case and accents. A provider
	 * that serves them by its store keeps `foldText` of each value beside it,
	 * in every write, never gives it back, and refuses a search while a row
	 * has a value and no folded one. A `fillText(context, { apply })` method of
	 * its own then writes those that differ, for `app.migrate`, and gives how
	 * many they are.
	 *
	 * @experimental
	 */
	readonly text?: readonly string[];
	/**
	 * For an entity declared with `expires`, the key holding the date at which
	 * a record expires (`expiresAt`, or the key of `at`): reads leave out the
	 * records whose date is at or before `query.now`, unless
	 * `query.withExpired`. A record without a date never expires.
	 */
	readonly expiry?: { readonly key: string };
	/**
	 * For an entity declared with `schemaVersion`: the current version, the
	 * key of each row holding it (`SCHEMA_VERSION_KEY`, which repositories
	 * write and strip, so a provider keeping it in a column of its own maps
	 * that key), and the names the entity had before.
	 */
	readonly schema?: RepositorySchema;
	/**
	 * For a repository declared with `scope`, the key of each row holding its
	 * tenant, and the tenant of the call as `value`; without `value`, the work
	 * is over every tenant (`app.migrate`). Only given to a provider with
	 * `capabilities.scopes`, which must: hold each key of `unique` other than
	 * `id` (and than `scope.key` itself) unique together with `scope.key`,
	 * with or without `value`; and, with `value`, refuse in `update`,
	 * `remove` and `increment` a stored row whose `scope.key` is another one
	 * with `TenantMismatch`, writing nothing. Reads need nothing: `query.where`
	 * holds the condition whenever the rows must be those of the tenant.
	 */
	readonly scope?: { readonly key: string; readonly value?: IdValue };
	/**
	 * For an entity with sequences (`sequenceOf`), each one by its key, with
	 * the key it is counted `per`: the numbers `insert` assigns, one counter
	 * for each value of `per` and, in a scoped repository, each tenant
	 * (`sequenceCounterOf` names it). Only a provider with
	 * `capabilities.sequences` is asked to insert such an entity.
	 */
	readonly sequences?: Readonly<Record<string, CountedSequence>>;
	/** The variables of the `environmentDependencies` of the repository. */
	readonly env: Environment;
}

/**
 * What `IRepositoryProvider.migrate` may give. With `deferred` it did not
 * apply the plan to the store (it wrote it to a file to be run later):
 * `app.migrate` skips the backfill of the entity and reports it `deferred`.
 * `notes` says what of the plan it left undone, for the report.
 */
export type ProviderMigrationResult = {
	readonly deferred?: true;
	readonly notes?: readonly string[];
};

/**
 * A repository of the application, as `IRepositoryProvider.migrate` is given
 * them beside the one it migrates: the table of one entity may need that of
 * another, for a foreign key.
 */
export type RelatedRepository = Pick<
	RepositoryContext,
	"entity" | "name" | "unique" | "scope"
>;

/**
 * How a repository reads and writes: plain values of its entity, by its
 * context. Implement it to store entities somewhere else; `inMemoryProvider`
 * is the default, and `providerContract` (from `@afora/core/testing`) checks
 * an implementation.
 *
 * @throws {@link RepositoryUniqueViolation} from `insert` and `update`, when they would break `context.unique`.
 * @throws {@link RepositoryEntityNotFound} from `update` and `remove`, for an unknown id.
 * @throws {@link TenantMismatch} from `update`, `remove` and `increment`, for a stored row of another tenant than `context.scope.value`.
 */
export interface IRepositoryProvider<Environment = unknown> {
	findOne(
		context: RepositoryContext<Environment>,
		query?: ProviderQuery,
	): Promise<RepositoryData | undefined>;
	/** `query.after` is only given to a provider with `capabilities.keyset`. */
	findMany(
		context: RepositoryContext<Environment>,
		query?: ProviderQuery,
	): Promise<readonly RepositoryData[]>;
	/**
	 * Stores `data`, a new entity. For an entity whose ids the database
	 * assigns (`Serial`), `data` has no `id` and the provider (one with
	 * `capabilities.generatedIds`) gives `{ id }`, the one assigned; any
	 * other insert gives nothing.
	 *
	 * With `context.sequences`, `data` has no value for their keys: a provider
	 * with `capabilities.sequences` stores the next number of each and gives
	 * `{ id, sequences }`, the numbers by key. The first number follows the
	 * highest one stored in its counter, deleted and expired rows included,
	 * and no number is given twice, even once its row is removed. A row that
	 * comes with a number (`app.migrate` moves it from a previous name) keeps
	 * it, and the numbers after it are higher.
	 */
	insert(
		context: RepositoryContext<Environment>,
		data: RepositoryData,
		// biome-ignore lint/suspicious/noConfusingVoidType: an `async insert() {}` gives Promise<void>
	): Promise<void | {
		readonly id: IdValue;
		readonly sequences?: Readonly<Record<string, number>>;
	}>;
	/**
	 * With `options.expectedVersion`, writes only when the stored `version` is
	 * that one, and throws `RepositoryConcurrencyConflict` otherwise; only a
	 * provider with `capabilities.versioning` is given it.
	 */
	update(
		context: RepositoryContext<Environment>,
		data: RepositoryData,
		options?: ProviderUpdateOptions,
	): Promise<void>;
	/**
	 * With `options.expectedVersion`, removes only when the stored `version`
	 * is that one, and throws `RepositoryConcurrencyConflict` otherwise; only
	 * a provider with `capabilities.versioning` is given it, and one that
	 * does not read it removes the row whatever its version.
	 */
	remove(
		context: RepositoryContext<Environment>,
		id: IdValue,
		options?: ProviderRemoveOptions,
	): Promise<void>;
	/**
	 * Adds each of `deltas` to the stored number of its key (a missing one
	 * counts as 0) and stores `options.set` in the same atomic write, then
	 * gives the row as stored. Only rows that are not soft-deleted, nor expired
	 * (`context.expiry`, at `options.now`), match. When the id holds none (or
	 * an expired one), inserts `options.create` as it is, replacing the expired
	 * row, and gives it, or throws `RepositoryEntityNotFound` without it; a
	 * concurrent insert of the same id still gets the deltas added. A
	 * soft-deleted row with `create` is a `RepositoryUniqueViolation` on `id`.
	 * Advertised by `capabilities.atomic`.
	 */
	increment?(
		context: RepositoryContext<Environment>,
		id: IdValue,
		deltas: Readonly<Record<string, number>>,
		options?: ProviderIncrementOptions,
	): Promise<RepositoryData>;
	/**
	 * Stores `set` in the row of the id, clearing the keys of `options.clear`,
	 * in one atomic write, and gives the row as stored. Only a row that is not
	 * soft-deleted, nor expired (`context.expiry`, at `options.now`), that is
	 * of the tenant of `context.scope`, and that matches `options.where` and
	 * `options.absent` is written; without one it writes nothing and gives
	 * `undefined`. The conditions are part of the write, so that of two calls
	 * that ask for the same value and replace it, one gets `undefined`. A
	 * value of a unique key another row holds is a `RepositoryUniqueViolation`.
	 * Advertised by `capabilities.patch`.
	 */
	patch?(
		context: RepositoryContext<Environment>,
		id: IdValue,
		set: RepositoryData,
		options?: ProviderPatchOptions,
	): Promise<RepositoryData | undefined>;
	/**
	 * Writes every row that matches `query`, in one atomic write, and gives how
	 * many they are. When more than `write.limit` match it writes none and
	 * gives `undefined`; when a row would leave `write.bounds` it writes none
	 * and gives `{ count: 0, outside: [key] }`. A call at once that changes the rows never makes it
	 * write more, nor a row that no longer matches. The rows it reaches are
	 * those `count` counts, of the tenant of `context.scope`. No unique key is
	 * ever in `write`. Advertised by `capabilities.many`.
	 */
	writeMany?(
		context: RepositoryContext<Environment>,
		query: ProviderQuery,
		write: ProviderManyWrite,
	): Promise<ProviderManyResult | undefined>;
	count(
		context: RepositoryContext<Environment>,
		query?: ProviderQuery,
	): Promise<number>;
	/**
	 * The rows that match `query`, counted and added up by group, in one read:
	 * at most `aggregation.limit` groups, in any order, and always one when it
	 * groups by nothing. A sum is given as the text of its exact decimal, so
	 * that no store rounds it; the text of a group is told apart byte by byte,
	 * and `min` and `max` compare as `orderBy` does. The rows it reads are
	 * those `count` counts. Advertised by `capabilities.aggregates`; a provider
	 * that holds its rows in memory leaves it to `aggregateRows`.
	 */
	aggregate?(
		context: RepositoryContext<Environment>,
		query: ProviderQuery,
		aggregation: ProviderAggregation,
	): Promise<readonly ProviderAggregate[]>;
	readonly capabilities?: ProviderCapabilities;
	transaction?<Result>(
		run: (provider: IRepositoryProvider<Environment>) => Promise<Result>,
	): Promise<Result>;
	/**
	 * Resolves when the store answers and rejects when it does not, with the
	 * cheapest request it takes. A readiness check (`readinessCheckOf`) calls
	 * it, with a time limit of its own; a provider without it is not asked.
	 */
	ping?(): Promise<void>;
	/** Releases what the provider holds (connections, files); `app.stop()` calls it. */
	close?(): void | Promise<void>;
	/**
	 * Applies the structural part of `plan` (columns, tables) for a provider
	 * with a schema of its own, as SQL; `app.migrate({ mode: "apply" })` calls
	 * it before the backfill. Document stores leave it out: they rely on the
	 * upgrade on read and the backfill. Only destructive changes when
	 * `plan.destructive`. Gives `{ deferred: true }` when it did not apply
	 * the plan to the store (it wrote it to a file to be run later): the
	 * backfill of the entity is then skipped, as its rows cannot be written
	 * in the new shape yet. `{ notes }` says what of the plan it left undone.
	 * `related` has the repositories of the application, one for each entity.
	 */
	migrate?(
		context: RepositoryContext<Environment>,
		plan: SchemaPlan,
		related?: readonly RelatedRepository[],
		// biome-ignore lint/suspicious/noConfusingVoidType: an `async migrate() {}` gives Promise<void>
	): Promise<void | ProviderMigrationResult>;
	/**
	 * The plans `app.migrate({ mode: "apply" })` applied through this
	 * provider. When present, a plan with changes whose checksum is the last
	 * one recorded for its entity is not given to `migrate` again, and a plan applied
	 * (not deferred) is recorded once its backfill ends. Without it every
	 * run gives the plan to `migrate`, which must then skip what is applied.
	 */
	readonly journal?: MigrationJournal;
}
