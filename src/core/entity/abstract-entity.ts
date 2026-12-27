import type {
	BlueprintInput,
	BlueprintValue,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import type { Complete } from "../parse/parse";
import {
	AbstractRecord,
	putRecordState,
	recordStateOf,
	runRecordEffects,
	storeRecordValue,
	vouchFor,
} from "../record/abstract-record";
import { noteChange } from "../record/changes";
import { recordNameOf } from "../record/name";
import { Meta } from "../symbols/meta";
import {
	type EntityEvent,
	type EventDefinition,
	enqueueEvent,
	enqueueLifecycle,
	pullEntityEvents,
} from "./event";
import { DeletedEntity, ImmutableEntityKey } from "./exceptions";
import { setEntityBase } from "./is-entity";
import { isCountedKey, sequencesOf } from "./sequence";
import type { ValidMakers } from "./trust";
import type {
	EntityIdentityKey,
	EntityStorageSettings,
} from "./types/entity.interface";
import type { IdValue } from "./types/id.interface";

/** The keys every entity has, which only the entity itself changes. */
export const ENTITY_IDENTITY_KEYS: readonly EntityIdentityKey[] = Object.freeze(
	["id", "createdAt", "updatedAt", "deletedAt"] as const,
);

/** The members an entity adds to a record, which no key of its blueprint can take. */
export const ENTITY_MEMBERS: readonly string[] = Object.freeze([
	"destroy",
	"isDeleted",
	"equals",
	"onDestroy",
	"emit",
	"pullEvents",
]);

/** The names no key of the blueprint of an entity can take: its identity and its members. */
export const RESERVED_ENTITY_KEYS: readonly string[] = Object.freeze([
	...ENTITY_IDENTITY_KEYS,
	...ENTITY_MEMBERS,
]);

/** How the entities of a class make their id and timestamps, set by `entityOf`. */
export const EntityClock = Symbol("entityClock");

/**
 * The id strategy of a class made by `entityOf` with an `id` option (made by
 * `idOf`); a class without one has none.
 */
export const EntityIdStrategy = Symbol("entityIdStrategy");

/** The unique keys of a class made by `entityOf`, as `options.unique` lists them. */
export const EntityUniqueKeys = Symbol("entityUniqueKeys");
/** What a class made by `entityOf` lists in `formulas`; one without any has none. */
export const EntityFormulas = Symbol("entityFormulas");
/** What the formulas of a class give it, resolved: the plan every builder reads. @internal */
export const EntityFormulaPlan = Symbol("entityFormulaPlan");
/** The storage options of an entity class (`versioned`, `expires`). */
export const EntitySettings = Symbol("entitySettings");

/** The names `entity` had before (`previousNames`). @internal */
export const previousNamesOf = (entity: unknown): readonly string[] =>
	(entity as { readonly [EntitySettings]?: EntityStorageSettings })[
		EntitySettings
	]?.previousNames ?? [];

/**
 * The milliseconds after `createdAt` at which the entities of a class
 * declared with `expires: { after }` expire, kept in `expiresAt`.
 *
 * @internal
 */
export const EntityLifetime = Symbol("entityLifetime");

/** The key the entities of a class declared with `expires: { after }` keep their expiry in. */
export const EXPIRES_AT = "expiresAt";

/** The key a versioned entity adds to its identity. */
export const ENTITY_VERSION_KEY = "version";

/**
 * The key of each stored row holding its schema version, for entities
 * declared with `schemaVersion`; it is never a key of the entity.
 */
export const SCHEMA_VERSION_KEY = "$v";

/** Whether `entityClass` was declared with `versioned: true`. */
export function isVersionedEntityClass(entityClass: unknown): boolean {
	if (typeof entityClass !== "function") return false;
	return (
		(entityClass as { readonly [EntitySettings]?: EntityStorageSettings })[
			EntitySettings
		]?.versioned === true
	);
}

/**
 * The identity keys of the entities of `entityClass`, which only the entity
 * changes: `ENTITY_IDENTITY_KEYS`, `version` when it is versioned, and
 * `expiresAt` when it expires `after` a duration.
 */
export function identityKeysOf(entityClass: unknown): readonly string[] {
	const keys: string[] = [...ENTITY_IDENTITY_KEYS];
	if (isVersionedEntityClass(entityClass)) keys.push(ENTITY_VERSION_KEY);
	if (
		typeof entityClass === "function" &&
		(entityClass as { readonly [EntityLifetime]?: number })[EntityLifetime] !==
			undefined
	) {
		keys.push(EXPIRES_AT);
	}
	return keys;
}

/**
 * The keys of the entities of `entityClass` no input gives: `identityKeysOf`,
 * and its sequences (`sequenceOf`), which `repository.create` assigns.
 */
export function assignedKeysOf(entityClass: unknown): readonly string[] {
	const sequences = sequencesOf(entityClass);
	const identity = identityKeysOf(entityClass);
	return sequences === undefined
		? identity
		: [...identity, ...Object.keys(sequences)];
}

/**
 * Whether `key` of the entities of `Entity` is not changed by `set`: an
 * identity key, a sequence, or the key a sequence is counted by.
 */
export function isFixedKey(Entity: unknown, key: string): boolean {
	return identityKeysOf(Entity).includes(key) || isCountedKey(Entity, key);
}

/**
 * Stores `version` as the version of `entity`, as its repository does once
 * a write succeeded. @internal
 */
export function storeEntityVersion(entity: object, version: number): void {
	storeRecordValue(
		entity as AbstractEntity<IBlueprintCollection>,
		ENTITY_VERSION_KEY,
		version,
	);
}

/**
 * Sets `value`, the number its repository assigned as it created `entity`,
 * under `key`, a sequence. @internal
 */
export function assignEntitySequence(
	entity: object,
	key: string,
	value: unknown,
): void {
	storeRecordValue(entity as AbstractEntity<IBlueprintCollection>, key, value);
}

/**
 * What the statics of a class made by `entityOf` hold under `EntityClock`;
 * an entity whose id is a natural key has no `generateId`.
 */
export interface EntityClockSettings {
	readonly generateId: (() => unknown) | undefined;
	/**
	 * Whether the database assigns the id as it stores the entity (`Serial`):
	 * an entity built without one has none until `repository.create`.
	 */
	readonly assignedIds?: boolean;
	readonly now: () => string;
	/** When what the two above make is known to be valid (see `MakesValid`). */
	readonly makesValid?: ValidMakers;
}

/** The keys an entity may vouch for, in each combination. */
const ID_MADE: readonly string[] = Object.freeze(["id"]);
const CREATED_AT_MADE: readonly string[] = Object.freeze(["createdAt"]);
const BOTH_MADE: readonly string[] = Object.freeze(["id", "createdAt"]);
const CREATED_AT_EXPIRES: readonly string[] = Object.freeze([
	"createdAt",
	EXPIRES_AT,
]);
const BOTH_EXPIRES: readonly string[] = Object.freeze([
	"id",
	"createdAt",
	EXPIRES_AT,
]);

/**
 * Under this key, a class made by `entityOf` holds what makes its id, its
 * `createdAt` and its `expiresAt` once its value is known to be valid.
 *
 * @internal
 */
export const EntityComplete = Symbol("entityComplete");

/**
 * What an entity class does with the values its builder vouched for and left
 * out, after the rest of its value is known to be valid: `createdAt` first,
 * then `id`, as they were made before; and, for a class that expires, an
 * `expiresAt` `lifetime` milliseconds after `createdAt`, which is still
 * checked.
 */
export function completeOf(
	clock: EntityClockSettings,
	lifetime: number | undefined,
): Complete {
	const idNow = clock.makesValid?.idNow;
	return (handled) => {
		let stamped = false;
		if (handled.createdAt === undefined) {
			handled.createdAt = clock.now();
			stamped = true;
		}
		if (handled.id === undefined) {
			handled.id =
				stamped && idNow !== undefined ? idNow() : clock.generateId?.();
		}
		if (lifetime !== undefined && handled[EXPIRES_AT] === undefined) {
			const created = handled.createdAt;
			const start = typeof created === "string" ? Date.parse(created) : NaN;
			if (!Number.isNaN(start)) {
				handled[EXPIRES_AT] = new Date(start + lifetime).toISOString();
				return [EXPIRES_AT];
			}
		}
		return undefined;
	};
}

/** The identity of `entity`, as its members expose it. */
function identityOf(entity: object): {
	readonly id: IdValue;
	readonly deletedAt?: string;
} {
	return entity as { readonly id: IdValue; readonly deletedAt?: string };
}

/**
 * Whether the entities of `entityClass` are built without an id: they make
 * their own, or the database assigns it (`Serial`); not those whose id is a
 * natural key (an `idOf` with no `generate`).
 */
export function generatesIds(entityClass: unknown): boolean {
	if (typeof entityClass !== "function") return false;
	const clock = (entityClass as unknown as Partial<Clocked>)[EntityClock];
	return typeof clock?.generateId === "function" || clock?.assignedIds === true;
}

/**
 * Whether the database assigns the ids of the entities of `entityClass` as
 * it stores them (`Serial`), which only a provider with
 * `capabilities.generatedIds` does.
 */
export function assignsIdsOnInsert(entityClass: unknown): boolean {
	return (
		typeof entityClass === "function" &&
		(entityClass as unknown as Partial<Clocked>)[EntityClock]?.assignedIds ===
			true
	);
}

/** The entities built with an id and no `createdAt`, which was made for them. */
const undated = new WeakSet<object>();

/**
 * Whether the `createdAt` of `entity` was made as it was built with an id: one
 * read from a store has none there, and gets another at each read. @internal
 */
export const isUndated = (entity: object): boolean => undated.has(entity);

/** The new entities whose id or sequences `create` is still to assign, and whose `onCreate` waits for them. */
const awaitingStore = new WeakSet<object>();

/**
 * Sets `id`, the one the database assigned as it stored `entity`, as its id,
 * then queues its `onCreate`, which waited for it, before any event queued
 * since it was built. @internal
 */
export function assignEntityId(entity: object, id: IdValue): void {
	storeRecordValue(entity as AbstractEntity<IBlueprintCollection>, "id", id);
	queueAwaited(entity);
}

/**
 * Queues the `onCreate` of `entity` when it waited for what `create`
 * assigns, before any event queued since it was built. @internal
 */
export function queueAwaited(entity: object): void {
	if (!awaitingStore.has(entity)) return;
	noteChange(entity);
	awaitingStore.delete(entity);
	enqueueLifecycle(entity, "onCreate", true);
}

/** Whether `entity` waits for what `create` assigns. @internal */
export function awaitsCreate(entity: object): boolean {
	return awaitingStore.has(entity);
}

/** Puts back what `awaitsCreate` gave for `entity`. @internal */
export function putAwaitsCreate(entity: object, awaits: boolean): void {
	if (awaits) awaitingStore.add(entity);
	else awaitingStore.delete(entity);
}

/**
 * Queues the `cycle` events of a change just made to `entity`. One whose
 * payload is invalid throws, and undoes the change: `entity` is `before` again.
 */
function enqueueChange(
	entity: object,
	cycle: "onUpdate" | "onDelete",
	before: ReturnType<typeof recordStateOf>,
): void {
	try {
		enqueueLifecycle(entity, cycle);
	} catch (error) {
		if (before !== undefined) putRecordState(entity, before);
		throw error;
	}
}

/** Whether `entity`, a new one, has an id or a number that only `create` gives it. */
function awaitsStore(entity: object): boolean {
	const entityClass = entity.constructor;
	if (identityOf(entity).id === undefined && assignsIdsOnInsert(entityClass)) {
		return true;
	}
	const sequences = sequencesOf(entityClass);
	return (
		sequences !== undefined &&
		Object.keys(sequences).some(
			(key) => (entity as Record<string, unknown>)[key] === undefined,
		)
	);
}

/** How the class of `entity` makes its id and timestamps. */
function clockOf(entity: object): EntityClockSettings {
	return (entity.constructor as unknown as Clocked)[EntityClock];
}

type Clocked = { readonly [EntityClock]: EntityClockSettings };

/** Throws `DeletedEntity` when `entity` was destroyed. */
function assertAlive(entity: { readonly isDeleted: boolean }): void {
	if (entity.isDeleted) {
		throw new DeletedEntity({
			source: recordNameOf(entity.constructor),
			details: { id: identityOf(entity).id },
		});
	}
}

/**
 * `value` with an `id` and a `createdAt` made by `clock` when it has none,
 * and, when the class expires `lifetime` milliseconds after `createdAt`, an
 * `expiresAt` when it has none; any other value as is, for the record to
 * reject. What `clock` vouches for is not made here but by `complete`, once
 * the record finds the rest of the value valid: invalid input pays for none
 * of it.
 */
function withIdentity(
	value: unknown,
	clock: EntityClockSettings,
	lifetime: number | undefined,
	versioned: boolean,
	complete: Complete,
): unknown {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return value;
	}
	const { id, createdAt, expiresAt, version } = value as {
		id?: unknown;
		createdAt?: unknown;
		expiresAt?: unknown;
		version?: unknown;
	};
	const expiring = lifetime !== undefined && expiresAt === undefined;
	const unversioned = versioned && version === undefined;
	if (id !== undefined && createdAt !== undefined && !expiring && !unversioned)
		return value;
	// What this entity makes with makers known to make it valid is not checked
	// by its record, and made only after the rest of the value is.
	const { makesValid } = clock;
	const idLater = id === undefined && makesValid?.id() === true;
	const createdAtLater =
		createdAt === undefined && makesValid?.createdAt() === true;
	// The expiry follows `createdAt`: with that one left for later, so is it.
	const expiresLater = expiring && createdAtLater;
	const vouched =
		idLater && createdAtLater
			? expiresLater
				? BOTH_EXPIRES
				: BOTH_MADE
			: createdAtLater
				? expiresLater
					? CREATED_AT_EXPIRES
					: CREATED_AT_MADE
				: idLater
					? ID_MADE
					: undefined;

	if (
		!unversioned &&
		!(expiring && !expiresLater) &&
		(id !== undefined || idLater) &&
		(createdAt !== undefined || createdAtLater)
	) {
		if (vouched !== undefined) vouchFor(vouched, complete);
		return value;
	}
	const stamped = createdAt === undefined && !createdAtLater;
	const created = stamped ? clock.now() : createdAt;
	// `id` and `createdAt` come first, as in the blueprint of an entity, whose
	// keys the record then finds in their places; the spread may bring either
	// one as `undefined`, so both are set after it.
	const identity: Record<string, unknown> = {
		id: undefined,
		createdAt: undefined,
		...value,
	};
	// Without a generator, a missing id stays missing, for the record to report.
	// Right after `now`, an id for that same moment, without a second read of the clock.
	const idNow = stamped ? clock.makesValid?.idNow : undefined;
	identity.id =
		id === undefined && !idLater
			? idNow !== undefined
				? idNow()
				: clock.generateId?.()
			: id;
	identity.createdAt = created;
	if (unversioned) identity[ENTITY_VERSION_KEY] = 1;
	if (expiring && !expiresLater) {
		const start = typeof created === "string" ? Date.parse(created) : NaN;
		if (!Number.isNaN(start)) {
			identity[EXPIRES_AT] = new Date(start + lifetime).toISOString();
		}
	}
	// Vouched for last, once nothing above can throw: a maker or a date that
	// throws must not leave the vouch to the next record built.
	if (vouched !== undefined) vouchFor(vouched, complete);
	return identity;
}

/**
 * A record with identity: an `id` and a `createdAt`, made when it is built
 * and never changed after, an `updatedAt` set by each change, and a
 * `deletedAt` set by `destroy`, after which it no longer changes. A versioned
 * entity also has a `version`, 1 when built, which only its repository changes.
 */
export abstract class AbstractEntity<
	Properties extends IBlueprintCollection,
	Sensitive extends string = never,
> extends AbstractRecord<Properties, Sensitive> {
	constructor(value: BlueprintInput<Properties>) {
		super(
			withIdentity(
				value,
				(new.target as unknown as Clocked)[EntityClock],
				(new.target as unknown as { readonly [EntityLifetime]?: number })[
					EntityLifetime
				],
				isVersionedEntityClass(new.target),
				(new.target as unknown as { readonly [EntityComplete]: Complete })[
					EntityComplete
				],
			) as BlueprintInput<Properties>,
		);
		const input = value as { id?: unknown; createdAt?: unknown };
		if (input.id === undefined && input.createdAt === undefined) {
			// An id the database assigns, or a number of a sequence: `onCreate`
			// waits for it, so that no event of it is ever handled without one.
			if (awaitsStore(this)) awaitingStore.add(this);
			else enqueueLifecycle(this, "onCreate");
		} else if (input.createdAt === undefined) undated.add(this);
	}

	/** Queues an event for this entity without running its handler. */
	protected emit(event: EventDefinition): void {
		noteChange(this);
		enqueueEvent(this, event);
	}

	/** Drains the queue immediately, in emission order. */
	pullEvents(): EntityEvent<this>[] {
		return pullEntityEvents(this);
	}

	/** Whether `destroy` was called, so that `deletedAt` is set. */
	get isDeleted(): boolean {
		return identityOf(this).deletedAt !== undefined;
	}

	/**
	 * Whether `other` is an entity of the same declaration, with the same `id`;
	 * an entity whose id the database is still to assign equals only itself.
	 */
	equals(other: unknown): boolean {
		if (other === this) return true;
		const { id } = identityOf(this);
		return (
			other instanceof AbstractEntity &&
			other[Meta].blueprint === this[Meta].blueprint &&
			id !== undefined &&
			identityOf(other).id === id
		);
	}

	/**
	 * Sets `deletedAt` to now, then runs `onDestroy`; the entity no longer
	 * changes. Throws `DeletedEntity` when it was already destroyed.
	 */
	destroy(): this {
		assertAlive(this);
		const before = recordStateOf(this);
		storeRecordValue(this, "deletedAt", clockOf(this).now());
		enqueueChange(this, "onDelete", before);
		this.onDestroy();
		return this;
	}

	/**
	 * Validates `value` and stores it under `key`, sets `updatedAt` to now, then
	 * runs `onSetAll` and the effect of `key` in `onSet`. Throws
	 * `ImmutableEntityKey` for a key of the identity, a sequence or the key it
	 * is counted by, and `DeletedEntity` once
	 * the entity is destroyed.
	 */
	protected override set<Key extends keyof BlueprintValue<Properties>>(
		key: Key,
		value: BlueprintValue<Properties>[Key],
	): this {
		const name = String(key);
		if (isFixedKey(this.constructor, name)) {
			throw new ImmutableEntityKey({
				source: recordNameOf(this.constructor),
				details: { key: name },
			});
		}
		assertAlive(this);

		const before = recordStateOf(this);
		const { next, previous } = storeRecordValue(this, name, value);
		storeRecordValue(this, "updatedAt", clockOf(this).now());
		enqueueChange(this, "onUpdate", before);
		return runRecordEffects(this, key, next, previous);
	}

	/** The side effect of `destroy`: runs after `deletedAt` is set. */
	protected onDestroy(): void {}
}

setEntityBase(AbstractEntity);
