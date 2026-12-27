import type { RepositoryQuery } from "./query.interface";
import type {
	RepositoryData,
	RepositoryIncrementDeltas,
	RepositoryPatchSet,
} from "./repository.interface";

/**
 * Which entities a write over many rows reaches, and the most it may.
 *
 * @experimental
 */
export interface RepositoryManyOptions<Entity = unknown> {
	/** The conditions `findMany` takes, at least one: a write never reaches every row by leaving them out. */
	readonly where: NonNullable<RepositoryQuery<Entity>["where"]>;
	/** The most rows it may write, from 1 to 10,000. When more match, it throws `RepositoryLimitExceeded` and none is written. */
	readonly limit: number;
}

/**
 * What `patchMany` takes.
 *
 * @experimental
 */
export interface RepositoryPatchManyOptions<Entity = unknown>
	extends RepositoryManyOptions<Entity> {
	/** The value to store of each key of the `change` list; `null` clears an optional one. */
	readonly set: RepositoryPatchSet<Entity>;
}

/**
 * What `incrementMany` takes.
 *
 * @experimental
 */
export interface RepositoryIncrementManyOptions<Entity = unknown>
	extends RepositoryManyOptions<Entity> {
	/** What to add to each number key of the `change` list. */
	readonly by: RepositoryIncrementDeltas<Entity>;
}

/**
 * What a write over many rows gives.
 *
 * @experimental
 */
export interface RepositoryManyResult {
	/** How many entities it wrote. */
	readonly count: number;
}

/**
 * `patchMany`: stores the same values in every entity that matches, in one
 * atomic write and with no read into the application.
 *
 * @throws {@link RepositoryLimitExceeded} when more than `limit` match: none is written
 * @throws {@link InvalidRepositoryPatch} for a key it cannot store, or a value its property refuses
 * @experimental
 */
export interface RepositoryPatchMany<Entity = unknown> {
	patchMany(
		options: RepositoryPatchManyOptions<Entity>,
	): Promise<RepositoryManyResult>;
}

/**
 * `incrementMany`: adds to number keys of every entity that matches, in one
 * atomic write.
 *
 * @throws {@link RepositoryLimitExceeded} when more than `limit` match: none is written
 * @throws {@link InvalidRepositoryIncrement} for a key it cannot add to, or when an entity would leave the `min` or `max` of one: none is written
 * @experimental
 */
export interface RepositoryIncrementMany<Entity = unknown> {
	incrementMany(
		options: RepositoryIncrementManyOptions<Entity>,
	): Promise<RepositoryManyResult>;
}

/**
 * `deleteMany`: deletes every entity that matches, in one atomic write:
 * softly, for a repository with `deletion: "soft"`.
 *
 * @throws {@link RepositoryLimitExceeded} when more than `limit` match: none is deleted
 * @experimental
 */
export interface RepositoryDeleteMany<Entity = unknown> {
	deleteMany(
		options: RepositoryManyOptions<Entity>,
	): Promise<RepositoryManyResult>;
}

/**
 * What a number may be once `IRepositoryProvider.writeMany` added to it, by
 * the names of JSON Schema.
 */
export interface ProviderNumberBounds {
	readonly minimum: number;
	readonly maximum: number;
	readonly exclusiveMinimum?: number;
	readonly exclusiveMaximum?: number;
}

/**
 * What `IRepositoryProvider.writeMany` gives: how many rows it wrote, or, with
 * `outside`, that it wrote none since one would leave the `bounds` of those
 * keys.
 */
export interface ProviderManyResult {
	readonly count: number;
	readonly outside?: readonly string[];
}

/** What `IRepositoryProvider.writeMany` does to each row that matches, checked. */
export interface ProviderManyWrite {
	/** The most rows it may write. */
	readonly limit: number;
	/** Removes the rows; nothing else is given then. */
	readonly remove?: boolean;
	/** The values to store. */
	readonly set?: RepositoryData;
	/** The keys to clear. */
	readonly clear?: readonly string[];
	/** What to add to each number key; a missing value counts as 0. */
	readonly deltas?: Readonly<Record<string, number>>;
	/** What each key of `deltas` may hold after the write. */
	readonly bounds?: Readonly<Record<string, ProviderNumberBounds>>;
	/** Whether the entity is versioned: each row gets the next `version`, where a missing one counts as 1. */
	readonly versioned?: boolean;
}
