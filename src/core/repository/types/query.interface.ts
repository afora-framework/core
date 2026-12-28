import type { IBlueprint } from "../../blueprint/types/blueprint.interface";
import type { LocalizedDefault } from "../../blueprint/types/localized.interface";
import type {
	PageWithIncludes,
	ReadWithIncludes,
	RepositoryIncludeOptions,
	RepositoryIncludes,
} from "./include.interface";
import type {
	EntityInstanceOf,
	EntityKeyOf,
	EntityValueOf,
	IRepositoryProvider,
	QueryValueOf,
} from "./repository.interface";
import type { ProviderSearch, SearchLanguage } from "./search.interface";

type QueryKey<Entity> = unknown extends Entity
	? string
	: EntityKeyOf<Entity> | LocalizedPathOf<Entity>;
type QueryValue<Entity, Key extends string> = unknown extends Entity
	? unknown
	: Key extends keyof EntityValueOf<Entity>
		? QueryValueOf<EntityValueOf<Entity>[Key]>
		: Key extends `${infer Base}.${infer Language}`
			? Base extends keyof EntityValueOf<Entity>
				? Language extends keyof NonNullable<EntityValueOf<Entity>[Base]>
					? NonNullable<EntityValueOf<Entity>[Base]>[Language]
					: unknown
				: unknown
			: unknown;

/** The languages of `Field`, when it is a localized field. */
type LanguagesOf<Field> =
	Field extends IBlueprint<infer Properties, boolean>
		? [Extract<Properties[keyof Properties], LocalizedDefault>] extends [never]
			? never
			: keyof Properties & string
		: never;

/**
 * The keys that read one language of a localized field of `Entity`, as
 * `"title.pt"`, for `where`, `orderBy` and the indexes.
 *
 * @experimental
 */
export type LocalizedPathOf<Entity> = Entity extends {
	readonly blueprint: IBlueprint<infer Properties>;
}
	? {
			[Key in keyof Properties &
				string]: `${Key}.${LanguagesOf<Properties[Key]>}`;
		}[keyof Properties & string]
	: never;

/** Equality, or membership in a list, by key: what every provider serves. */
export type RepositoryEquality<Entity = unknown> = {
	readonly [Key in QueryKey<Entity>]?:
		| QueryValue<Entity, Key>
		| { readonly in: readonly QueryValue<Entity, Key>[] };
};

/**
 * A range of the values of a key: at most one lower end (`gt` or `gte`) and
 * one upper end (`lt` or `lte`). An end given as `undefined` matches nothing.
 */
export interface RepositoryRange<Value> {
	/** After the value. */
	readonly gt?: Value;
	/** The value, or after it. */
	readonly gte?: Value;
	/** Before the value. */
	readonly lt?: Value;
	/** The value, or before it. */
	readonly lte?: Value;
}

/** Any value of a key but the one given, or those of the list; never a missing one. */
export interface RepositoryNot<Value> {
	readonly not: Value | { readonly in: readonly Value[] };
}

/**
 * A text the value starts with, or holds anywhere, regardless of case and
 * accents, for a key in the option `text` of the repository. With `exact` it is
 * compared as it is stored, on any key.
 *
 * @experimental
 */
export type RepositoryText =
	| { readonly startsWith: string; readonly exact?: boolean }
	| { readonly contains: string; readonly exact?: boolean };

/**
 * The operators a key of type `Value` takes: `not` for a scalar, a range for a
 * number or a text of no fixed values, and a search for such a text.
 */
type OperatorsOf<Value> = [Value] extends [string | number | bigint | boolean]
	? [Value] extends [number | bigint]
		?
				| RepositoryNot<Value>
				| (number extends Value ? RepositoryRange<Value> : never)
		: string extends Value
			? // A date with a time is a text to the types, and may be compared with a `Date`.
					| RepositoryNot<Value | Date>
					| RepositoryRange<Value | Date>
					| RepositoryText
			: RepositoryNot<Value>
	: never;

/**
 * What an entity must hold, by key: a value (equality), `{ in: [...] }`,
 * `{ not }` for a key that holds a scalar, or a range (`{ gte, lt }`) for one
 * that has an order (a number, a date, an amount of one currency, a text).
 * Conditions on different keys are ANDed.
 */
type RepositoryConditions<Entity = unknown> = {
	readonly [Key in QueryKey<Entity>]?:
		| QueryValue<Entity, Key>
		| { readonly in: readonly QueryValue<Entity, Key>[] }
		| OperatorsOf<NonNullable<QueryValue<Entity, Key>>>;
};

/**
 * The conditions an entity must all hold and, in `or`, a list of others of
 * which it must hold one. An entity with a key named `or` has no such operator:
 * there `or` is the key.
 */
export type RepositoryWhere<Entity = unknown> = RepositoryConditions<Entity> &
	("or" extends QueryKey<Entity>
		? unknown
		: { readonly or?: readonly RepositoryConditions<Entity>[] });

/** Ordered lexicographically; ties retain provider order. Missing values sort first. */
export interface RepositoryOrder<Key extends string = string> {
	readonly key: Key;
	readonly direction?: "asc" | "desc";
}

/** The v2 query shared by providers and typed repository reads. */
export interface RepositoryQuery<Entity = unknown> {
	readonly where?: RepositoryWhere<Entity>;
	readonly orderBy?: readonly RepositoryOrder<QueryKey<Entity>>[];
	/** Nonnegative integer; zero returns an empty result. */
	readonly limit?: number;
	/** Nonnegative integer, applied before limit. */
	readonly offset?: number;
	/** Include destroyed rows; repository defaults depend on its deletion policy. */
	readonly withDeleted?: boolean;
	/**
	 * Include expired rows, of an entity declared with `expires`; `false` by
	 * default.
	 */
	readonly withExpired?: boolean;
}

/** A page and the unpaginated number of matching live (or explicitly included) rows. */
export interface RepositoryPage<Entity> {
	readonly items: readonly EntityInstanceOf<Entity>[];
	readonly total: number;
	readonly limit: number;
	readonly offset: number;
}

/**
 * The query of `findCursor`: as `RepositoryQuery`, with the `next` of the
 * previous page as `after` in place of `offset`. `where`, `orderBy`,
 * `withDeleted` and `withExpired` must stay the same from one page to the next.
 */
export interface RepositoryCursorQuery<Entity = unknown>
	extends Omit<RepositoryQuery<Entity>, "offset" | "limit"> {
	/** Positive integer; 20 when left out. */
	readonly limit?: number;
	/** The `next` of the page before; the first page when left out. */
	readonly after?: string;
}

/** A page read by position: its items and, when there are more, the cursor of the next. */
export interface RepositoryCursorPage<Entity> {
	readonly items: readonly EntityInstanceOf<Entity>[];
	readonly limit: number;
	/** What to give as `after` for the next page; `undefined` on the last one. */
	readonly next: string | undefined;
}

/**
 * What a provider gets. From `findCursor` on `findMany`, `after` holds one
 * value for each order of `orderBy`, those of the last row already read, and
 * the provider gives the rows strictly after it in that order; only a
 * provider with `capabilities.keyset` is given it. For an entity that expires
 * (`context.expiry`), `now` is the current date and time as an ISO 8601
 * string, from the clock of the entity: unless `withExpired`, the provider
 * leaves out the rows whose `context.expiry.key` is at or before it.
 */
export interface ProviderQuery extends RepositoryQuery {
	readonly after?: readonly unknown[];
	/**
	 * The name of the declared index (`context.indexes`) that serves the
	 * query, when one does; a provider without `capabilities.indexes` can
	 * ignore it, and the rows must be the same either way.
	 */
	readonly index?: string;
	/**
	 * Reads by the values of `key` the rows hold, which `where` lists: at most
	 * `limit` rows of each, or, with `count`, one row `{ group, count }` for
	 * each value that any row holds, in any order. Only given to `findMany`,
	 * without `limit`, `offset` nor `after`, of a provider with
	 * `capabilities.groups`.
	 */
	readonly group?: {
		readonly key: string;
		readonly limit?: number;
		readonly count?: true;
	};
	/** The current date and time (ISO 8601), given for entities that expire. */
	readonly now?: string;
	/**
	 * Holds the row until the transaction ends: another transaction that locks
	 * or writes it waits, and what is given is the row as it is once held. Only
	 * given to `findOne`, inside a transaction, of a provider with
	 * `capabilities.locks`.
	 */
	readonly lock?: true;
	/**
	 * The words a search looks for: only the rows that hold them, in the order
	 * of how well they answer in the place of `orderBy`. Only given to
	 * `findMany` and `count`, of a provider with `capabilities.search`.
	 *
	 * @experimental
	 */
	readonly search?: ProviderSearch;
}

/**
 * An access pattern a repository declares: queries whose `where` holds every
 * key of `where` by equality, and whose first order (if any) is `orderBy`. It
 * serves a range of `orderBy` too, and the start of `startsWith`.
 */
export interface RepositoryIndex<Key extends string = string> {
	/**
	 * The keys the query matches by equality; empty for an index that only
	 * serves ranges of its `orderBy`, or its `startsWith`.
	 */
	readonly where: readonly Key[];
	/** The scalar key the rows are read in order of. */
	readonly orderBy?: Key;
	/**
	 * A key of the option `text` of the repository: the index is in the order
	 * of its folded text, and finds the rows whose value starts with one. It
	 * does not go with `orderBy`.
	 *
	 * @experimental
	 */
	readonly startsWith?: Key;
	/**
	 * The keys `search` of the repository looks for words in, all of them
	 * texts: the index is then a full-text one, with an empty `where`, no
	 * `orderBy` and no `startsWith`, and no other query reads through it. A
	 * repository has one at most.
	 *
	 * @experimental
	 */
	readonly search?: readonly Key[];
	/** The language of the keys of `search`. Without it words are compared as they are written. @experimental */
	readonly language?: SearchLanguage;
}

/**
 * How a query reaches its rows: by `id`, by another unique key, through a
 * declared index (named by `index`), or by reading every row (`scan`).
 */
export interface RepositoryPlan {
	readonly access: "id" | "unique" | "index" | "scan";
	/** The declared index that serves the query, when `access` is `"index"`. */
	readonly index?: string;
	/**
	 * How each branch of the `or` reaches its rows, when only the branches are
	 * served: `access` is then the costliest of them. Empty for an `or` of no
	 * branch, which reads nothing.
	 */
	readonly branches?: readonly RepositoryPlan[];
}

/**
 * What a repository does with a query that only a scan serves: run it
 * (`"allow"`, the default), log `repository-scan` and run it (`"warn"`), or
 * throw `InvalidRepositoryQuery` before the provider is called (`"reject"`).
 */
export type RepositoryScans = "allow" | "warn" | "reject";

/** The `explain` method of a repository, for the actions that list it. */
export interface RepositoryExplain<Entity> {
	/**
	 * How the query would be read (`{ access, index? }`), without reading
	 * anything; takes the query of `findMany` or of `findCursor`.
	 */
	explain(
		query?: RepositoryQuery<Entity> | RepositoryCursorQuery<Entity>,
	): Promise<RepositoryPlan>;
}

/** The `findCursor` method of a repository, for the actions that list it. */
export interface RepositoryFindCursor<Entity> {
	findCursor<const Includes extends RepositoryIncludes>(
		query: RepositoryCursorQuery<Entity> | undefined,
		options: RepositoryIncludeOptions<Includes>,
	): Promise<PageWithIncludes<RepositoryCursorPage<Entity>, Entity, Includes>>;
	/**
	 * A page of `limit` items (20 by default) after the cursor `after`. Unlike
	 * `findPage` it reads one page with one query, does not count, and stays
	 * correct when rows are added or removed between pages.
	 */
	findCursor(
		query?: RepositoryCursorQuery<Entity>,
	): Promise<RepositoryCursorPage<Entity>>;
}

/** Where `forEachPage` is in its walk, given with each page. */
export interface RepositoryWalkPage {
	/** The position of the page in this call, from 0. */
	readonly index: number;
	/**
	 * The cursor after this page, `undefined` on the last: save it once the
	 * page is done to resume from the next one.
	 */
	readonly next?: string;
}

/** When `forEachPage` stops before the end. */
export interface RepositoryWalkOptions {
	/**
	 * A deadline (a `Date` or epoch milliseconds) or a function that says when
	 * to stop; checked before each page, never while one runs.
	 */
	readonly until?: Date | number | (() => boolean);
}

/** What `forEachPage` did. */
export interface RepositoryWalkResult {
	/** Whether it walked to the last page; `false` when `until` stopped it. */
	readonly done: boolean;
	/**
	 * When it stopped early, the `after` to resume from: the `next` of the
	 * last page it ran, or the `after` it was given if it ran none.
	 */
	readonly next?: string;
	/** The pages it ran `fn` on. */
	readonly pages: number;
	/** The items of those pages. */
	readonly items: number;
}

/** The `forEachPage` method of a repository, for the actions that list it. */
export interface RepositoryForEachPage<Entity> {
	/**
	 * Reads the pages of `query` by cursor, as `findCursor` does, and runs
	 * `fn` on each, one after the other, until the last or until `until`
	 * says to stop (checked between pages). Rows added or removed between
	 * pages, by `fn` too, are neither repeated nor skipped. An error of `fn`
	 * stops the walk and rejects; resume from the last `next` saved.
	 */
	forEachPage(
		query: RepositoryCursorQuery<Entity>,
		fn: (
			items: EntityInstanceOf<Entity>[],
			page: RepositoryWalkPage,
		) => unknown,
		options?: RepositoryWalkOptions,
	): Promise<RepositoryWalkResult>;
}

/**
 * The `findMany` method of a repository: the entities that match a query, all
 * of them without one.
 */
export interface RepositoryFindMany<Entity> {
	findMany<const Includes extends RepositoryIncludes>(
		query: RepositoryQuery<Entity> | undefined,
		options: RepositoryIncludeOptions<Includes>,
	): Promise<ReadWithIncludes<Entity, Includes>[]>;
	findMany(
		query?: RepositoryQuery<Entity>,
	): Promise<EntityInstanceOf<Entity>[]>;
}

/** The `exists` method of a repository: whether any entity matches a query. */
export interface RepositoryExists<Entity> {
	exists(query?: RepositoryQuery<Entity>): Promise<boolean>;
}

/**
 * The `findPage` method of a repository: one page of the entities that match a
 * query, with its total.
 */
export interface RepositoryFindPage<Entity> {
	findPage<const Includes extends RepositoryIncludes>(
		query: RepositoryQuery<Entity> | undefined,
		options: RepositoryIncludeOptions<Includes>,
	): Promise<PageWithIncludes<RepositoryPage<Entity>, Entity, Includes>>;
	/** Defaults to limit 20 and offset 0. */
	findPage(query?: RepositoryQuery<Entity>): Promise<RepositoryPage<Entity>>;
}

/** JSON values retained in provider descriptors, including explicit import references. */
export type ProviderOption =
	| null
	| boolean
	| number
	| string
	| readonly ProviderOption[]
	| { readonly [key: string]: ProviderOption };
/** The JSON options of a named provider, as its description keeps them. */
export type ProviderOptions = Readonly<Record<string, ProviderOption>>;

/** A named provider can be reconstructed; opaque providers require an import mapping. */
export type ProviderDescription =
	| {
			readonly kind: "provider";
			readonly name: string;
			readonly options: ProviderOptions;
	  }
	| { readonly kind: "opaque" };

/** Equality and `in` are mandatory; additional operators are advertised here. */
export interface ProviderCapabilities {
	/**
	 * The operators of `where` the provider serves besides equality and `in`:
	 * `"gt"`, `"gte"`, `"lt"`, `"lte"`, `"not"`, `"or"`, `"startsWith"` and
	 * `"contains"`. A query with any other is refused
	 * with `InvalidRepositoryQuery` before the provider is called. A provider
	 * reads them with `parseWhere`, or leaves its rows to `rowMatcherOf`.
	 */
	readonly operators?: readonly string[];
	/**
	 * Whether it serves those operators only beside `id`, a unique key or an
	 * index that reads them, and refuses them otherwise: a query with a range
	 * is then planned on an index ordered by its key, and is a scan without
	 * one, and so is one that only the branches of an `or` would find rows for.
	 * A provider that filters any row by them leaves it out.
	 */
	readonly indexedOperators?: boolean;
	readonly transactions?: boolean;
	/** Whether `findMany` honors `after` (`ProviderQuery`), which `findCursor` needs. */
	readonly keyset?: boolean;
	/**
	 * Whether `findMany` honors `group` (`ProviderQuery`), in one query. A read
	 * with `include` needs it of the provider of the children.
	 */
	readonly groups?: boolean;
	/**
	 * Whether the provider serves the indexes a repository declares
	 * (`context.indexes`) from storage, reading `ProviderQuery.index`.
	 */
	readonly indexes?: boolean;
	/** Whether `update` honors an expected `version` (versioned entities, #44). */
	readonly versioning?: boolean;
	/** Whether the provider has an atomic `increment` (#34). */
	readonly atomic?: boolean;
	/** Whether the provider has an atomic, conditional `patch` (#608). */
	readonly patch?: boolean;
	/** Whether the provider has `aggregate`, which adds up its rows by group (#663). */
	readonly aggregates?: boolean;
	/** Whether `findMany` and `count` honor `search` (`ProviderQuery`), over the index that declares it (#662). */
	readonly search?: boolean;
	/** Whether the provider has `writeMany`, one atomic write of every row that matches (#664). */
	readonly many?: boolean;
	/** Whether reads leave out expired records (entities with `expires`, #35). */
	readonly expiry?: boolean;
	/**
	 * Whether the store assigns ids (an auto-increment, serial or identity
	 * column), which an entity with `Serial` ids needs: `insert` gets its
	 * data without `id` and gives `{ id }`, the one assigned.
	 */
	readonly generatedIds?: true;
	/**
	 * Whether the provider keeps the tenants of a scoped repository apart
	 * (`context.scope`): unique keys hold per value of `scope.key`, and
	 * `update`, `remove` and `increment` refuse a stored row of another value
	 * with `TenantMismatch`. A repository with `scope` needs it.
	 */
	readonly scopes?: boolean;
	/**
	 * Whether `insert` assigns the numbers of the sequences of an entity
	 * (`context.sequences`), atomically: two inserts never get the same one.
	 * A repository whose entity holds a `sequenceOf` needs it to `create`.
	 */
	readonly sequences?: boolean;
	/**
	 * Whether `findOne` honors `lock` (`ProviderQuery`): the row it gives is
	 * held until the transaction ends. A provider that runs its transactions
	 * one at a time says so too, and reads as usual. A read with
	 * `{ lock: true }` needs it.
	 */
	readonly locks?: boolean;
	/**
	 * Whether it serves `where`, `orderBy` and indexes over one language of a
	 * localized field, as `"title.pt"`. A query or an index with one is
	 * refused without it.
	 *
	 * @experimental
	 */
	readonly localized?: boolean;
}

/** Declaration input for a named provider, implemented by providerOf in T10. */
export interface ProviderSettings<
	Options extends ProviderOptions = ProviderOptions,
	Provider extends IRepositoryProvider = IRepositoryProvider,
> {
	readonly name: string;
	readonly options?: Options;
	readonly create: (options: Options) => Provider;
}
