import type { AggregateRow, AggregateValue } from "./aggregate.interface";
import type { RepositoryOrder, RepositoryWhere } from "./query.interface";
import type {
	AnyRepository,
	EntityInstanceOf,
	EntityKeyOf,
} from "./repository.interface";

/** The entity class of the repository `Repository`. */
type EntityOfRepository<Repository> = Repository extends {
	readonly entity: infer Entity;
}
	? Entity
	: never;

/**
 * An include of a read: the children of each entity it gives, held by
 * `repository`, whose `parents` name the repository read. With `count`, their
 * number; with `give`, values added up over them.
 */
export interface RepositoryInclude<
	Repository extends AnyRepository = AnyRepository,
> {
	/** The repository of the children. */
	readonly repository: Repository;
	/** Only the children that match. */
	readonly where?: RepositoryWhere<EntityOfRepository<Repository>>;
	readonly orderBy?: readonly RepositoryOrder<
		EntityKeyOf<EntityOfRepository<Repository>>
	>[];
	/** At most this many children of each entity. */
	readonly limit?: number;
	/** The number of children in place of them; not with `orderBy` nor `limit`. */
	readonly count?: true;
	/**
	 * What to give of the children of each entity in place of them, as `give`
	 * of `aggregate`, with one query: not with `count`, `orderBy` nor `limit`.
	 * A sum, an average, a minimum or a maximum is absent for no child. Needs
	 * a provider with `capabilities.aggregates`.
	 *
	 * @experimental
	 */
	readonly give?: Readonly<Record<string, AggregateValue>>;
	/** The key of the children that holds the id, when their `parents` name the repository read by more than one. */
	readonly by?: string;
}

/** The includes of a read, by the name each one has in what it gives; `entity` is taken. */
export type RepositoryIncludes = Readonly<Record<string, RepositoryInclude>>;

/** `Includes`, each one checked against the entity of its repository. */
type CheckedIncludes<Includes> = {
	readonly [Name in keyof Includes]: Includes[Name] extends {
		readonly repository: infer Repository extends AnyRepository;
	}
		? RepositoryInclude<Repository> &
				UnknownKeys<Includes[Name], Repository> &
				CheckedGive<Includes[Name], Repository>
		: Includes[Name];
};

/** What refuses a value of `give` of a key the entity of `Repository` lacks. */
type CheckedGive<Include, Repository> = Include extends {
	readonly give: infer Give;
}
	? {
			readonly give: {
				readonly [Name in keyof Give]: AggregateValue<
					EntityOfRepository<Repository>
				>;
			};
		}
	: unknown;

/** What refuses the keys of `where` that the entity of `Repository` lacks. */
type UnknownKeys<Include, Repository> = Include extends {
	readonly where: infer Where;
}
	? {
			readonly where: {
				readonly [Key in Exclude<
					keyof Where,
					EntityKeyOf<EntityOfRepository<Repository>> | "or"
				>]: never;
			};
		}
	: unknown;

/** An entity read with `Includes`: `{ entity, <include>: children, their number or what `give` asks of them }`. */
export type WithIncludes<Entity, Includes> = {
	readonly entity: Entity;
} & {
	readonly [Name in keyof Includes]: Includes[Name] extends {
		readonly count: true;
	}
		? number
		: Includes[Name] extends {
					readonly repository: infer Repository;
					readonly give: infer Give;
				}
			? AggregateRow<EntityOfRepository<Repository>, readonly [], Give>
			: Includes[Name] extends { readonly repository: infer Repository }
				? EntityInstanceOf<EntityOfRepository<Repository>>[]
				: never;
};

/**
 * What a read of `Entity` gives with `Includes`. For `any`, as a method that
 * takes its place is compared, `any`: one that ignores `include` still does.
 */
export type ReadWithIncludes<Entity, Includes> = 0 extends 1 & Includes
	? // biome-ignore lint/suspicious/noExplicitAny: compared with a method that takes its place
		any
	: WithIncludes<EntityInstanceOf<Entity>, Includes>;

/** The options of a read with `include`. */
export interface RepositoryIncludeOptions<Includes> {
	/**
	 * What to load with each entity, by name: the read then gives
	 * `{ entity, <include> }` in place of the entity, with one query for each
	 * include. Needs a provider with `capabilities.groups`.
	 */
	readonly include: Includes & CheckedIncludes<Includes>;
}

/** The page `Page` of `Entity` read with `Includes`. */
export type PageWithIncludes<Page, Entity, Includes> = 0 extends 1 & Includes
	? // biome-ignore lint/suspicious/noExplicitAny: compared with a method that takes its place
		any
	: Omit<Page, "items"> & {
			readonly items: readonly WithIncludes<
				EntityInstanceOf<Entity>,
				Includes
			>[];
		};

/** The methods of a repository that take `include`. */
type IncludingMethod =
	| `findBy${string}`
	| `findManyBy${string}`
	| "findMany"
	| "findPage"
	| "findCursor";

/**
 * Some of the methods of `Repository`, as an object of them takes its place:
 * those that take `include` by their call without it, so that a function
 * written in place gets the types of its parameters.
 */
export type RepositoryFakeOf<Repository> = {
	readonly [Key in keyof Repository]?: Key extends IncludingMethod
		? Repository[Key] extends (...args: infer Args) => infer Result
			? (...args: Args) => Result
			: Repository[Key]
		: Repository[Key];
};
