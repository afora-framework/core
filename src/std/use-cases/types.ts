import type { TUnknown } from "typebox";
import type { DescribedJwtOptions } from "../../core/auth/types/jwt.interface";
import type {
	AnyBlueprint,
	AnyBlueprintList,
	AnyRecordClass,
	BlueprintField,
	BlueprintValue,
	ClearableField,
	IBlueprint,
	IBlueprintCollection,
	IBlueprintList,
	OptionalBlueprint,
	OptionalBlueprintList,
	OptionalRecord,
} from "../../core/blueprint/types/blueprint.interface";
import type {
	EntityFormulas,
	EntityIdStrategy,
} from "../../core/entity/abstract-entity";
import type {
	EntityDuration,
	EntityIdentityKey,
} from "../../core/entity/types/entity.interface";
import type { IdStrategy } from "../../core/entity/types/id.interface";
import type { EntityVersion } from "../../core/entity/version";
import type {
	FormulaHookFunction,
	FormulaOptionsOf,
	FormulaReplacing,
	FormulaUseCasesOf,
	UnknownFormulaOptions,
} from "../../core/formula/types/formula.interface";
import type { PropertyClass } from "../../core/property/property";
import type { OptionalProperty } from "../../core/property/types/optional-property.type";
import type { AnyPropertyConstructor } from "../../core/property/types/property-collection.type";
import type {
	IPropertyType,
	SequenceMark,
} from "../../core/property/types/property-type.interface";
import type {
	RecordDerivedKeys,
	RecordSensitiveKeys,
} from "../../core/record/types/plugin.interface";
import type {
	AggregateGroup,
	AggregateRow,
	AggregateValue,
} from "../../core/repository/types/aggregate.interface";
import type {
	AnyRepository,
	AnyRepositoryEntity,
	EntityInstanceOf,
	RepositoryScope,
} from "../../core/repository/types/repository.interface";
import type { AnyTeam, Team } from "../../core/team/types/team.interface";
import type { ServiceDeclaration } from "../../core/use-case/service";
import type { AccessDeclaration } from "../../core/use-case/types/access.interface";
import type { UseCaseLimit } from "../../core/use-case/types/limits.interface";
import type { LiveDeclaration } from "../../core/use-case/types/live.interface";
import type {
	EntityOfRepository,
	IUseCasePlugin,
	UseCaseTarget,
} from "../../core/use-case/types/plugin.interface";
import type { RouteSettings } from "../../core/use-case/types/route.interface";
import type {
	AnyExceptionClass,
	AnyUseCaseClass,
	DependencyFunctions,
	StepsUseCaseConstructor,
	UseCaseCollection,
} from "../../core/use-case/use-case";
import type { Email } from "../properties/contact";
import type { EnumClass } from "../properties/enum";
import type { OwnerId } from "../properties/identity";
import type { PlainPassword } from "../properties/password";
import type {
	BooleanProperty,
	Integer,
	NumberProperty,
	StringProperty,
	Text,
} from "../properties/primitives";
import type { DateTime } from "../properties/time";
import type { LocalizedDefault } from "../types/localized.interface";
import type { AuditLogMaker, AuditOfMaker } from "./audit.types";
import type { TransferStorage } from "./transfer";

type EntityOf<Repository> = Repository extends {
	readonly entity: infer Entity extends AnyRepositoryEntity;
}
	? Entity
	: never;

type PropertiesOf<Entity> = Entity extends {
	readonly blueprint: IBlueprint<infer Properties extends IBlueprintCollection>;
}
	? Properties
	: never;

type Props<Repository> = PropertiesOf<EntityOf<Repository>>;

type FieldAt<Properties, Key extends string> = Properties extends {
	readonly [Name in Key]: infer Field extends BlueprintField;
}
	? Field
	: never;

type IdField<Repository> = FieldAt<Props<Repository>, "id">;

type KeyOf<Repository> = keyof Props<Repository> & string;

/** Whether a field holds an entity, one that may be absent, or a list of them. */
type HoldsEntity<Field> = Field extends AnyRepositoryEntity
	? true
	: Field extends { readonly record: AnyRepositoryEntity }
		? true
		: Field extends IBlueprintList<infer Item>
			? Item extends AnyRepositoryEntity
				? true
				: false
			: false;

/** The field that accepts `undefined` too, as `optionalOf` gives it. */
type Optional<Field> = Field extends AnyPropertyConstructor
	? OptionalProperty<Field>
	: Field extends AnyBlueprintList
		? OptionalBlueprintList<Field>
		: Field extends AnyBlueprint
			? OptionalBlueprint<Field>
			: Field extends AnyRecordClass
				? OptionalRecord<Field>
				: never;

/** The errors a standard use case throws, in place of its defaults. */
export interface StdUseCaseErrors {
	/** For an entity that is not found, or is not the caller's. `UseCaseEntityNotFound` by default. */
	readonly notFound?: AnyExceptionClass;
	/**
	 * For an entity that already exists (`register`, `UseCaseEntityConflict` by
	 * default; `create`, `RepositoryUniqueViolation` by default).
	 */
	readonly conflict?: AnyExceptionClass;
	/** For credentials that do not match (`login`, `changePassword`). `UseCaseInvalidCredentials` by default. */
	readonly invalid?: AnyExceptionClass;
	/** For a caller that is not found, when it owns what `create` makes. `notFound` by default. */
	readonly owner?: AnyExceptionClass;
}

/** The options every standard use case takes. */
export interface StdUseCaseOptions {
	/** The `useCaseName`; the verb and the name of the entity by default, as `CreatePost`. */
	readonly name?: string;
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly deprecated?: boolean;
	readonly errors?: StdUseCaseErrors;
	/** Where the use case is served over HTTP: the `route` of `useCaseOf`. */
	readonly route?: RouteSettings;
	/** Who may call it: the `access` of `useCaseOf`. */
	readonly access?: AccessDeclaration;
	/**
	 * A call repeated with the same key is answered once: the `idempotent` of
	 * `useCaseOf`. Not for `login`, `refresh` and `logout`, which give tokens.
	 *
	 * @experimental
	 */
	readonly idempotent?: boolean;
	/**
	 * How many times it may be called in a window of time: the `limits` of
	 * `useCaseOf`. Every call counts; for failed sign-ins, see `attempts`.
	 *
	 * @experimental
	 */
	readonly limits?: readonly UseCaseLimit[];
	/**
	 * Only for `list` and `get`: the topics that change the answer, the `live`
	 * of `useCaseOf`. Without it they are those the application publishes the
	 * events of the entity to, when an output of it serves live queries.
	 *
	 * @experimental
	 */
	readonly live?: LiveDeclaration;
}

/**
 * The tokens `login` and `refresh` issue: the options of `jwtOf`, plus what
 * a token says of the entity. JSON, so it lives in an `afora.json`: the
 * secret is named by its environment variable (`{ env: "JWT_SECRET" }`).
 * Experimental: it may change in any release.
 */
export interface StdTokenOptions extends DescribedJwtOptions {
	/** Also issues a refresh token, which `refresh` exchanges; `expiresIn` is its life in seconds. */
	readonly refresh?: { readonly expiresIn: number };
	/** Scopes every token gets. */
	readonly scopes?: readonly string[];
	/** A key of the entity that holds a list of scopes, added to `scopes`. */
	readonly scopesFrom?: string;
	/** Claims of the token, each from a key of the entity: `{ tenant: "tenantId" }`. */
	readonly claims?: { readonly [claim: string]: string };
	/**
	 * A required integer key of the entity, in its `change` list and
	 * `sensitive` (never an input of `update`): its token version. Each
	 * refresh token carries the value it had when issued, and
	 * `refresh` refuses one whose version is not the stored one. `logout`
	 * and `changePassword` given it add 1 (with `increment`), so the
	 * refresh tokens issued before no longer refresh. An access token carries
	 * it too, and stays valid until it expires unless the sink checks it
	 * (`auth.check`). Needs `refresh`.
	 */
	readonly versionFrom?: string;
	/**
	 * With `versionFrom`: `refresh` adds 1 to the version (with
	 * `increment`) and issues the new refresh token with it, so a refresh
	 * token is used once, and a refresh ends the sessions of the other
	 * devices of the entity.
	 */
	readonly rotate?: boolean;
}

/**
 * The option `token` of `logout` and `changePassword`, which read only its
 * `versionFrom`: the token options of `login`, or `{ versionFrom }`.
 */
type TokenVersionOption =
	| (StdTokenOptions & { readonly versionFrom: string })
	| { readonly versionFrom: string };

/** The response keys the `token` option adds. */
type TokenResponse<Options> = Options extends {
	readonly token: infer Token;
}
	? { readonly token: typeof StringProperty } & (Token extends {
			readonly refresh: object;
		}
			? { readonly refreshToken: typeof StringProperty }
			: unknown)
	: unknown;

/**
 * What a sign-in answers: `Answer`, and with the option `factors`, each key
 * optional and a `challenge` in place of them when the second factor is on.
 */
type SignedIn<Options, Answer> = Options extends { readonly factors: object }
	? {
			readonly [Key in keyof Answer]: Answer[Key] extends BlueprintField
				? Optional<Answer[Key]>
				: never;
		} & { readonly challenge: Optional<typeof StringProperty> }
	: Answer;

/** Who owns the entities: the caller, whose id the context gives. */
export interface StdOwnerOption<Repository> {
	/**
	 * `key` holds the owner, as an id or as an entity (`ownerId` by default,
	 * the key of the `ownable` plugin), and `context` names the context key
	 * with the id of the caller: `create` fills the key from it, a use case
	 * over one entity throws `notFound` for another owner's, and `list` gives
	 * only the caller's. `key: "id"` makes the entity its own owner (a user
	 * changing itself); `create` and `register` refuse it.
	 */
	readonly owner?: {
		readonly key?: KeyOf<Repository>;
		readonly context: string;
	};
}

/** The options of a standard use case that gives one entity. */
export interface StdEntityOptions<Repository>
	extends StdUseCaseOptions,
		StdOwnerOption<Repository> {
	/**
	 * The key of the response that holds the entity.
	 *
	 * @default "item"
	 */
	readonly as?: string;
}

/** The options of `create` and `register`. */
export interface StdCreateOptions<Repository>
	extends StdEntityOptions<Repository> {
	/** Optional keys the input does not take. */
	readonly omit?: readonly KeyOf<Repository>[];
	/** Values the entity is built with, in place of taking them from the input. */
	readonly values?: { readonly [Key in KeyOf<Repository>]?: unknown };
	/**
	 * Per key that holds an entity, itself or inside an object, a list, a
	 * variant or a record: with `owner`, an entity the input names must be the
	 * caller's when it has the same owner key (else `notFound`);
	 * `shared: true` lets any owner's in.
	 */
	readonly relations?: {
		readonly [Key in KeyOf<Repository>]?: { readonly shared?: boolean };
	};
}

/** The option `computed` of `create`. */
interface StdComputedOption<Repository> {
	/**
	 * Keys the input does not take, required or optional: `before` (which
	 * `computed` requires) gives them back, and the entity validates them.
	 */
	readonly computed?: readonly KeyOf<Repository>[];
}

/** The options of `register`. */
interface StdRegisterOptions<Repository> extends StdCreateOptions<Repository> {
	/**
	 * Lets the input take the keys a token is made from (`token.scopesFrom`,
	 * `token.claims` of a `login` or `refresh`), which a public register
	 * refuses. Only with an `access` that asks for `scopes`; the key of
	 * `token.versionFrom` stays refused.
	 */
	readonly takesTokenKeys?: true;
	/**
	 * Asks a job to verify the email once the account is stored: `job` runs
	 * `emailVerifySend`, and the link lives a day unless `expiresIn` says
	 * otherwise. The entity has the `verifiable` record plugin. Experimental.
	 */
	readonly verify?: {
		readonly job: string;
		readonly expiresIn?: EntityDuration;
	};
}

/** The options of `publish`, `unpublish`, `archive` and `unarchive`. */
export interface StdLifecycleOptions<Repository>
	extends StdEntityOptions<Repository> {
	/** Change keys set before the entity is stored, e.g. `{ status: "published" }`. */
	readonly set?: { readonly [Key in KeyOf<Repository>]?: unknown };
}

/** The options of `list`. */
export interface StdListOptions<Repository>
	extends StdUseCaseOptions,
		StdOwnerOption<Repository> {
	/**
	 * Keys of the entity the page is filtered by, each matched by equality with
	 * a required key of the input of the same name (a path parameter, for a
	 * route): the children of a parent. A key must hold a scalar value; `owner`
	 * and `orderBy` work with it.
	 */
	readonly where?: readonly KeyOf<Repository>[];
	/**
	 * Keys of the entity the caller may filter the page by, each an optional
	 * input that asks nothing when it is left out: a key, matched by equality
	 * under its own name, or `{ key, range: true }`, which takes a range as
	 * `"<key>.gt"`, `"<key>.gte"`, `"<key>.lt"` and `"<key>.lte"` (the names of
	 * the query string, for a route). A key must hold a scalar value that is not
	 * sensitive, and one with a range must have an order.
	 */
	readonly filter?: readonly (
		| KeyOf<Repository>
		| { readonly key: KeyOf<Repository>; readonly range: true }
	)[];
	/**
	 * Keys of the entity a text of the caller is searched in: the optional
	 * input `q`, 1 to 200 characters, gives the entities that hold it in any of
	 * them, regardless of case and accents, and asks nothing when it is left
	 * out or blank. Each must be in the `text` of the repository.
	 */
	readonly search?: readonly KeyOf<Repository>[];
	/** The order of the page; newest first (`createdAt`, descending) by default. */
	readonly orderBy?: readonly {
		readonly key: KeyOf<Repository>;
		readonly direction?: "asc" | "desc";
	}[];
	/**
	 * The largest `limit` the input takes; a larger one is invalid input.
	 *
	 * @default 100
	 */
	readonly maxLimit?: number;
}

type None = Record<never, never>;

/** What `before` and `after` get of the call. */
export interface StdHookArgs<Input, Dependencies, Context> {
	/** The input of the call, parsed; for `after`, the one `before` gave back. */
	readonly input: Input;
	/**
	 * The dependencies of the call, as `execute` resolved them (overrides
	 * included): `repository`, those the use case makes to load what the
	 * input names, and those of the option `dependencies`.
	 */
	readonly dependencies: Dependencies;
	/** The context of the call: the id of the caller with `owner`, else `undefined`. */
	readonly context: Context;
}

/** What `before` gives back: the input, or nothing when no key is left for it to give. */
type HookResult<Input, Computed> = [Computed] extends [never]
	? // biome-ignore lint/suspicious/noConfusingVoidType: a function that gives nothing back keeps the input
		Input | void | Promise<Input | void>
	: // biome-ignore lint/complexity/noBannedTypes: any object holds a type with no required key
		{} extends Computed
		? // biome-ignore lint/suspicious/noConfusingVoidType: a function that gives nothing back keeps the input
			Input | void | Promise<Input | void>
		: (Input & Computed) | Promise<Input & Computed>;

/**
 * The options of a standard use case that writes: `before` runs before the
 * write and may give back the input to write in place of the one given;
 * `after` runs after it, within the transaction of the command; both get the
 * dependencies of the use case and those of `dependencies`, and `throws` adds
 * the exceptions they may throw to its errors (for `describe()` and statuses).
 */
export interface StdHookOptions<
	Input,
	Entity,
	Dependencies extends UseCaseCollection,
	Bound,
	Context,
	Loaded extends boolean,
	Computed = never,
> {
	/** Repositories, use cases or environments the hooks use, by name, beside those the use case makes. */
	readonly dependencies?: Dependencies;
	/**
	 * Runs before the write (after the entity is loaded and its owner
	 * checked, for a use case over one entity, which gets it as `entity`);
	 * what it gives back, if anything, is the input the use case goes on with.
	 * It must give back the keys of `computed` (required ones of `omit`) too.
	 */
	readonly before?: (
		args: StdHookArgs<Input, Bound, Context> &
			(Loaded extends true ? { readonly entity: Entity } : unknown),
	) => HookResult<Input, Computed>;
	/** Runs after the write, with the entity written, before the response is given. */
	readonly after?: (
		args: StdHookArgs<Input, Bound, Context> & { readonly entity: Entity },
	) => unknown;
	/** Exceptions (made by `exceptionOf`) `before` or `after` may throw: added to the errors of the use case. */
	readonly throws?: readonly AnyExceptionClass[];
}

/** What `get`, `list` and `login` take in place of the hooks: none. */
export interface StdNoHookOptions {
	readonly before?: never;
	readonly after?: never;
	readonly dependencies?: never;
	readonly throws?: never;
}

type ContextValue<Repository, Options> =
	OwnerContext<Repository, Options> extends infer Context extends
		IBlueprintCollection
		? Readonly<BlueprintValue<Context>>
		: undefined;

/** `Options` as `Hookable` infers them. */
type Shape<Omitted, Values, Owner> = {
	readonly omit: readonly Omitted[];
	readonly values: Values;
} & ([Owner] extends [undefined] ? unknown : { readonly owner: Owner });

/**
 * What `before` gives back besides the input: the keys of `omit` and
 * `computed` the entity holds, which the input does not take (optional ones
 * stay optional).
 */
type Given<Repository, Omitted> = [Omitted] extends [never]
	? never
	: BlueprintValue<{
			readonly [Key in Omitted & KeyOf<Repository>]: Props<Repository>[Key];
		}>;

/** `StdHookOptions` for a use case over `Repository` that takes `Input` and has `Computed` given back by `before`. */
type HookOptionsOf<
	Repository extends AnyRepository,
	Options,
	Input extends IBlueprintCollection,
	Dependencies extends UseCaseCollection,
	Loaded extends boolean,
	Computed = never,
> = StdHookOptions<
	BlueprintValue<Input>,
	EntityInstanceOf<EntityOf<Repository>>,
	Dependencies,
	DependencyFunctions<{ readonly repository: Repository } & Dependencies>,
	ContextValue<Repository, Options>,
	Loaded,
	Computed
>;

/**
 * The options of a use case that writes, as its maker reads them: those that
 * type its input and context, inferred one by one (`Options` is inferred from
 * the whole object only once the hooks are typed), and the hooks, typed by
 * them and not inferred from. The types of `before` and `after` are only
 * worked out for a call that gives them.
 */
interface Hookable<
	Repository extends AnyRepository,
	Input extends IBlueprintCollection,
	Omitted,
	Values,
	Owner,
	Dependencies extends UseCaseCollection,
	Loaded extends boolean,
	Computes extends boolean = false,
> {
	readonly omit?: readonly Omitted[];
	/** `create`: keys the input does not take, which `before` gives back. */
	readonly computed?: Computes extends true ? readonly Omitted[] : never;
	readonly values?: Values;
	readonly owner?: Owner;
	readonly dependencies?: Dependencies;
	readonly throws?: readonly AnyExceptionClass[];
	readonly before?: NoInfer<
		HookOptionsOf<
			Repository,
			Shape<Omitted, Values, Owner>,
			Input,
			Dependencies,
			Loaded,
			Given<Repository, Omitted>
		>["before"]
	>;
	readonly after?: NoInfer<
		HookOptionsOf<
			Repository,
			Shape<Omitted, Values, Owner>,
			Input,
			Dependencies,
			Loaded,
			Given<Repository, Omitted>
		>["after"]
	>;
}

type AsOf<Options> = Options extends {
	readonly as: infer Key extends string;
}
	? Key
	: "item";

type EntityResponse<Repository, Options> = {
	readonly [Key in AsOf<Options>]: EntityOf<Repository>;
};

/** The key of the entity a `scope` fills, which no input takes. */
type ScopeKeyOf<Repository> = Repository extends {
	readonly scope: { readonly key: infer Key extends string };
}
	? Key
	: never;
/** The context key of the `scope` of a repository. */
type ScopeNameOf<Repository> = Repository extends {
	readonly scope: RepositoryScope;
}
	? Repository["scope"]["context"]
	: never;
/**
 * The context a use case needs: the key of its `owner`, and that of the
 * `scope` of its repository, as the field of the entity each one holds.
 * Written out, not from a helper: that costs the editor less.
 */
type OwnerContext<Repository, Options> = Options extends {
	readonly owner: { readonly context: infer Key extends string };
}
	? {
			readonly [Name in Key | ScopeNameOf<Repository>]: Name extends Key
				? IdField<Repository>
				: FieldAt<Props<Repository>, ScopeKeyOf<Repository>>;
		}
	: Repository extends {
				readonly scope: {
					readonly context: infer Name extends string;
					readonly key: infer Held extends string;
				};
			}
		? { readonly [Context in Name]: FieldAt<Props<Repository>, Held> }
		: undefined;

/** The keys the option `where` of `list` names. */
type WhereKeys<Options> = Options extends {
	readonly where: readonly (infer Key)[];
}
	? Key
	: never;

/** What the option `filter` of `list` holds. */
type FilterItem<Options> = Options extends {
	readonly filter: readonly (infer Item)[];
}
	? Item
	: never;

/** The keys `filter` gives a range. */
type RangeKey<Options> =
	FilterItem<Options> extends infer Item
		? Item extends { readonly key: infer Key extends string }
			? Key
			: never
		: never;

type RangeEnd = "gt" | "gte" | "lt" | "lte";

/** What the input of `list` takes for an end of a range of `Key`. */
type RangeEndField<Repository, Key extends string> =
	EntityInstanceOf<EntityOf<Repository>> extends {
		readonly [Name in Key]?: infer Value;
	}
		? [NonNullable<Value>] extends [number]
			? OptionalProperty<typeof NumberProperty>
			: OptionalProperty<typeof StringProperty>
		: never;

/** The optional keys the option `filter` adds to the input of `list`. */
type FilterInput<Repository, Options> = [FilterItem<Options>] extends [never]
	? unknown
	: {
			readonly [Key in Extract<FilterItem<Options>, string>]: Optional<
				FieldAt<Props<Repository>, Key>
			>;
		} & {
			readonly [Key in `${RangeKey<Options>}.${RangeEnd}`]: Key extends `${infer Name}.${RangeEnd}`
				? RangeEndField<Repository, Name>
				: never;
		};

/** The `q` the option `search` adds to the input of `list`. */
type SearchInput<Options> = Options extends {
	readonly search: readonly unknown[];
}
	? { readonly q: OptionalProperty<typeof StringProperty> }
	: unknown;

type OwnerKey<Options> = Options extends { readonly owner: infer Owner }
	? Owner extends { readonly key: infer Key }
		? Key
		: "ownerId"
	: never;

type LeftOut<Options> =
	| EntityIdentityKey
	| OwnerKey<Options>
	| (Options extends { readonly omit: readonly (infer Key)[] } ? Key : never)
	| (Options extends { readonly computed: readonly (infer Key)[] }
			? Key
			: never)
	| (Options extends { readonly values: infer Values } ? keyof Values : never);

/**
 * `"id"` when the entity does not make its id (a natural key, an `idOf`
 * with no `generate`), so that `create` takes it.
 */
type NaturalIdKey<Repository> =
	EntityOf<Repository> extends {
		// biome-ignore lint/suspicious/noExplicitAny: any property
		readonly [EntityIdStrategy]: IdStrategy<any, false>;
	}
		? "id"
		: never;

/** `"version"` for a versioned entity, whose `version` is part of its identity, and the key of its `scope`: neither is an input. */
type VersionKey<Repository> =
	EntityOf<Repository> extends {
		readonly blueprint: {
			readonly properties: { readonly version: typeof EntityVersion };
		};
	}
		? "version" | ScopeKeyOf<Repository>
		: ScopeKeyOf<Repository>;

/** An enum declared with `default`: optional in the input of `create`. */
type Defaulted = {
	readonly type: { readonly inputDefault: string | number };
};

/** The keys the entity derives (`options.derive`), optional in the input of `create`. */
type DerivedKey<Repository> =
	EntityOf<Repository> extends {
		readonly [RecordDerivedKeys]?: infer Key;
	}
		? Extract<Key, string>
		: never;

/** The input of `create`: the keys of the entity, an entity it holds by `<key>Id`, an enum with a default or a derived key optional. The hooks see it filled, with `Filled` as `never`. */
type CreateInput<Repository, Options, Filled = Defaulted> = {
	readonly [Key in KeyOf<Repository> as Key extends "id"
		? NaturalIdKey<Repository>
		: Key extends LeftOut<Options> | VersionKey<Repository>
			? never
			: Props<Repository>[Key] extends AnyRepositoryEntity
				? `${Key}Id`
				: HoldsEntity<Props<Repository>[Key]> extends true
					? never
					: Props<Repository>[Key] extends SequenceMark
						? never
						: Key]: Props<Repository>[Key] extends AnyRepositoryEntity
		? FieldAt<PropertiesOf<Props<Repository>[Key]>, "id">
		: Props<Repository>[Key] extends Filled
			? // A parameter of the path of the route is always given.
				Options extends {
					readonly route: {
						readonly path: `${string}{${Key}}${string}`;
					};
				}
				? Props<Repository>[Key]
				: Optional<Props<Repository>[Key]>
			: Key extends DerivedKey<Repository>
				? Options extends {
						readonly route: {
							readonly path: `${string}{${Key}}${string}`;
						};
					}
					? Props<Repository>[Key]
					: Optional<Props<Repository>[Key]>
				: Props<Repository>[Key];
};

type ChangeKey<Repository> =
	EntityInstanceOf<EntityOf<Repository>> extends {
		readonly change: infer Changes;
	}
		? keyof Changes & KeyOf<Repository>
		: never;

/** The keys `update` does not take: those the entity declares `sensitive`, as its record options or properties do, and that of its `scope`. */
type SensitiveKey<Repository> =
	| ScopeKeyOf<Repository>
	| (EntityOf<Repository> extends {
			readonly [RecordSensitiveKeys]?: infer Key;
	  }
			? Extract<Key, string>
			: never)
	| {
			[Key in KeyOf<Repository>]: Props<Repository>[Key] extends {
				readonly type: { readonly sensitive: true };
			}
				? Key
				: Props<Repository>[Key] extends {
							readonly properties: infer Properties;
						}
					? // A localized field of a sensitive property.
						Extract<
							Properties[keyof Properties],
							LocalizedDefault & { readonly type: { readonly sensitive: true } }
						> extends never
						? never
						: Key
					: never;
	  }[KeyOf<Repository>];

/** Whether an entity may have no value for `Field`. */
type MayBeAbsent<Field> = Field extends { readonly optional: true }
	? true
	: Field extends {
				// biome-ignore lint/suspicious/noExplicitAny: only the schema is read
				readonly type: IPropertyType<infer Schema, any>;
			}
		? Schema extends { readonly "~optional": true }
			? true
			: false
		: false;

/** A localized field as `update` takes it: any of its languages, `null` removing one. */
type SomeLanguages<Field> = Field extends {
	readonly properties: infer Properties extends IBlueprintCollection;
}
	? {
			[Language in keyof Properties]: Properties[Language] extends LocalizedDefault &
				AnyPropertyConstructor
				? OptionalProperty<Properties[Language]>
				: ClearableField<Properties[Language]>;
		}
	: never;

/** `Field` as `update` takes it: absent to stay as it is, and `null` to clear an optional one. */
type Changed<Field extends BlueprintField> =
	// Only an object field can be localized: a property costs this one test.
	Field extends { readonly properties: infer Properties }
		? Extract<Properties[keyof Properties], LocalizedDefault> extends never
			? ChangedWhole<Field>
			: MayBeAbsent<Field> extends true
				? ClearableField<IBlueprint<SomeLanguages<Field>>>
				: IBlueprint<SomeLanguages<Field>, true>
		: ChangedWhole<Field>;

type ChangedWhole<Field extends BlueprintField> =
	MayBeAbsent<Field> extends true ? ClearableField<Field> : Optional<Field>;

/** The input of `update`: the id, and each change key that is not sensitive, optional; `null` clears one the entity may lack. */
type UpdateInput<Repository, Omitted = never> = {
	readonly [Key in
		| "id"
		| Exclude<
				ChangeKey<Repository>,
				SensitiveKey<Repository> | Omitted
		  > as Key extends "id"
		? Key
		: HoldsEntity<Props<Repository>[Key]> extends true
			? never
			: Key]: Key extends "id"
		? IdField<Repository>
		: Changed<Props<Repository>[Key]>;
};

/**
 * `Input`, with the version the stored entity must have, optional, for what
 * changes a versioned entity. One conditional over the whole input: an
 * intersection with a conditional that gives `unknown` cost about 1,800
 * instantiations per edit of a command of standard use cases.
 */
type Expected<Repository, Input> =
	EntityOf<Repository> extends {
		readonly blueprint: {
			readonly properties: { readonly version: typeof EntityVersion };
		};
	}
		? Input & { readonly version: OptionalProperty<typeof Integer> }
		: Input;

type EntityUseCase<
	Repository extends AnyRepository,
	Options,
	Input extends IBlueprintCollection,
	Dependencies extends UseCaseCollection = None,
> = StepsUseCaseConstructor<
	Input,
	EntityResponse<Repository, Options>,
	{ readonly repository: Repository } & Dependencies,
	OwnerContext<Repository, Options>
>;

type ById<Repository> = { readonly id: IdField<Repository> };

/** `create`: for a repository with the `create` action. */
export type CreateMaker = <
	Repository extends AnyRepository,
	const Options extends StdCreateOptions<Repository> &
		StdComputedOption<Repository> = None,
	const Omitted extends KeyOf<Repository> = never,
	const Values = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "create">,
	options?: Options &
		Hookable<
			Repository,
			CreateInput<Repository, Shape<Omitted, Values, Owner>, never>,
			Omitted,
			Values,
			Owner,
			Dependencies,
			false,
			true
		>,
) => EntityUseCase<
	Repository,
	Options,
	CreateInput<Repository, Options>,
	Dependencies
>;

/** `get`: for a repository with `findById`. */
export type GetMaker = <
	Repository extends AnyRepository,
	const Options extends StdEntityOptions<Repository> & StdNoHookOptions = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options?: Options,
) => EntityUseCase<Repository, Options, ById<Repository>>;

/** The input of `list`: the page, a required key per key of `where`, and the optional ones of `filter` and `search`. */
type ListInput<Repository, Options> = PageInput<Repository, Options> &
	FilterInput<Repository, Options> &
	SearchInput<Options>;

type PageInput<Repository, Options> = [WhereKeys<Options>] extends [never]
	? {
			readonly limit: OptionalProperty<typeof Integer>;
			readonly offset: OptionalProperty<typeof Integer>;
		}
	: {
			readonly [Key in WhereKeys<Options> & KeyOf<Repository>]: FieldAt<
				Props<Repository>,
				Key
			>;
		} & {
			readonly limit: OptionalProperty<typeof Integer>;
			readonly offset: OptionalProperty<typeof Integer>;
		};

/** `list`: for a repository with `findPage`. */
export type ListMaker = <
	Repository extends AnyRepository,
	const Options extends StdListOptions<Repository> & StdNoHookOptions = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findPage">,
	options?: Options,
) => StepsUseCaseConstructor<
	ListInput<Repository, Options>,
	{
		readonly items: IBlueprintList<EntityOf<Repository>>;
		readonly total: typeof Integer;
		readonly limit: typeof Integer;
		readonly offset: typeof Integer;
	},
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** The options of `search`. @experimental */
export interface StdSearchOptions<Repository>
	extends StdUseCaseOptions,
		StdOwnerOption<Repository> {
	/** The largest `limit` the input takes. Defaults to 100. */
	readonly maxLimit?: number;
	/** Gives `excerpts`: the part of each text that holds a word, with where it is. Defaults to `false`. */
	readonly excerpts?: boolean;
}

interface SearchInputFields extends IBlueprintCollection {
	readonly q: typeof StringProperty;
	readonly limit: OptionalProperty<typeof Integer>;
	readonly offset: OptionalProperty<typeof Integer>;
}

interface ExcerptFields<Repository> extends IBlueprintCollection {
	readonly id: IdField<Repository>;
	readonly key: typeof StringProperty;
	readonly text: typeof StringProperty;
	readonly marks: IBlueprintList<
		IBlueprint<{ readonly start: typeof Integer; readonly end: typeof Integer }>
	>;
}

type SearchResponse<Repository, Options> = {
	readonly items: IBlueprintList<EntityOf<Repository>>;
	readonly total: typeof Integer;
	readonly limit: typeof Integer;
	readonly offset: typeof Integer;
} & (Options extends { readonly excerpts: true }
	? {
			readonly excerpts: IBlueprintList<IBlueprint<ExcerptFields<Repository>>>;
		}
	: unknown);

/** `search`: for a repository with `search`. @experimental */
export type SearchMaker = <
	Repository extends AnyRepository,
	const Options extends StdSearchOptions<Repository> & StdNoHookOptions = None,
>(
	repository: Repository & UseCaseTarget<Repository, "search">,
	options?: Options,
) => StepsUseCaseConstructor<
	SearchInputFields,
	SearchResponse<Repository, Options>,
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** The options of `report`. @experimental */
export interface StdReportOptions<Repository>
	extends StdUseCaseOptions,
		StdOwnerOption<Repository> {
	/** Keys the groups are filtered by, each a required key of the input, matched by equality: as that of `list`. */
	readonly where?: readonly KeyOf<Repository>[];
	/** The optional keys of the input that filter: as that of `list`. */
	readonly filter?: StdListOptions<Repository>["filter"];
	/** The groups, fixed here and never taken from the input. Left out, there is one. */
	readonly by?: readonly AggregateGroup<EntityOf<Repository>>[];
	/** What to give of each group, by the name it is given under, fixed here. */
	readonly give: Readonly<Record<string, AggregateValue<EntityOf<Repository>>>>;
	/** The most groups there may be, up to 10,000 (1,000 by default): with more, the call is refused. */
	readonly maxGroups?: number;
}

type ReportInput<Repository, Options> = ([WhereKeys<Options>] extends [never]
	? unknown
	: {
			readonly [Key in WhereKeys<Options> & KeyOf<Repository>]: FieldAt<
				Props<Repository>,
				Key
			>;
		}) &
	FilterInput<Repository, Options> &
	IBlueprintCollection;

/** A group of the response of `report`: the row `aggregate` gives. */
type ReportRow<Repository, Options> = AggregateRow<
	EntityOf<Repository>,
	Options extends { readonly by: infer By extends readonly unknown[] }
		? By
		: readonly [],
	Options extends { readonly give: infer Give } ? Give : never
>;

/** `report`: for a repository with `aggregate`. @experimental */
export type ReportMaker = <
	Repository extends AnyRepository,
	const Options extends StdReportOptions<Repository> & StdNoHookOptions,
>(
	repository: Repository & UseCaseTarget<Repository, "aggregate">,
	options: Options,
) => StepsUseCaseConstructor<
	ReportInput<Repository, Options>,
	{
		readonly items: IBlueprintList<
			PropertyClass<TUnknown, ReportRow<Repository, Options>>
		>;
	},
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** The option `clear` of `update`. */
interface StdClearOption {
	/**
	 * What clears an optional key: `null`, or with `"empty"` an empty text
	 * too, as a form sends an emptied field.
	 *
	 * @default "null"
	 * @experimental
	 */
	readonly clear?: "null" | "empty";
}

/** `update`: for a repository with `findById` and `update`. */
export type UpdateMaker = <
	Repository extends AnyRepository,
	const Options extends StdEntityOptions<Repository> &
		Pick<StdCreateOptions<Repository>, "relations"> &
		StdClearOption = None,
	const Omitted extends KeyOf<Repository> = never,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById" | "update">,
	options?: Options &
		Hookable<
			Repository,
			Expected<Repository, UpdateInput<Repository, Omitted>>,
			Omitted,
			None,
			Owner,
			Dependencies,
			true
		>,
) => EntityUseCase<
	Repository,
	Options,
	Expected<Repository, UpdateInput<Repository, Omitted>>,
	Dependencies
>;

/** `delete`: for a repository with `findById` and `delete`. */
export type DeleteMaker = <
	Repository extends AnyRepository,
	const Options extends StdEntityOptions<Repository> = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById" | "delete">,
	options?: Options &
		Hookable<
			Repository,
			Expected<Repository, ById<Repository>>,
			never,
			None,
			Owner,
			Dependencies,
			true
		>,
) => EntityUseCase<
	Repository,
	Options,
	Expected<Repository, ById<Repository>>,
	Dependencies
>;

/**
 * `restore`: for a repository with soft deletion and the `restore` action;
 * with `owner`, also `exists` (but for `owner.key: "id"`).
 */
export type RestoreMaker = <
	Repository extends AnyRepository,
	const Options extends StdEntityOptions<Repository> = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "restore">,
	options?: Options &
		Hookable<
			Repository,
			Expected<Repository, ById<Repository>>,
			never,
			None,
			Owner,
			Dependencies,
			false
		>,
) => EntityUseCase<
	Repository,
	Options,
	Expected<Repository, ById<Repository>>,
	Dependencies
>;

/** `publish` and `unpublish`: for a publishable entity. */
export type PublishMaker = <
	Repository extends AnyRepository,
	const Options extends StdLifecycleOptions<Repository> = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findById" | "update",
			{ publish(at?: string): unknown; unpublish(): unknown },
			"publishable"
		>,
	options?: Options &
		Hookable<
			Repository,
			ById<Repository>,
			never,
			None,
			Owner,
			Dependencies,
			true
		>,
) => EntityUseCase<Repository, Options, ById<Repository>, Dependencies>;

/** `archive` and `unarchive`: for an archivable entity. */
export type ArchiveMaker = <
	Repository extends AnyRepository,
	const Options extends StdLifecycleOptions<Repository> = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findById" | "update",
			{ archive(at?: string): unknown; readonly isArchived: boolean },
			"archivable"
		>,
	options?: Options &
		Hookable<
			Repository,
			ById<Repository>,
			never,
			None,
			Owner,
			Dependencies,
			true
		>,
) => EntityUseCase<Repository, Options, ById<Repository>, Dependencies>;

/** `tag` and `untag`: for a taggable entity. */
export type TagMaker = <
	Repository extends AnyRepository,
	const Options extends StdEntityOptions<Repository> = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findById" | "update",
			{ tag(...tags: string[]): unknown; untag(...tags: string[]): unknown },
			"taggable"
		>,
	options?: Options &
		Hookable<
			Repository,
			TagInput<Repository>,
			never,
			None,
			Owner,
			Dependencies,
			true
		>,
) => EntityUseCase<Repository, Options, TagInput<Repository>, Dependencies>;

type TagInput<Repository> = ById<Repository> & {
	readonly tags: IBlueprintList<typeof StringProperty>;
};

type Authenticatable = { verifyPassword(plain: string): Promise<boolean> };

/** The input of `changePassword`: the id, the current password and the new one. */
type ChangePasswordInput<Repository> = ById<Repository> & {
	readonly currentPassword: typeof StringProperty;
	readonly password: typeof PlainPassword;
};

/** `changePassword`: for an authenticatable entity, with `findById` and `update`. */
export type ChangePasswordMaker = <
	Repository extends AnyRepository,
	const Options extends StdEntityOptions<Repository> & {
		/** With `versionFrom`, adds 1 to the token version: the refresh tokens issued before no longer refresh. Needs `increment`. */
		readonly token?: TokenVersionOption;
		/** The `sessions` of `login`, with `findMany` and `delete`: ends every session of the account. Experimental. */
		readonly sessions?: AnyRepository;
		/** The `identities` of `oauthLink`, with `findMany` and `delete`: removes the providers of the account, which are kept without it. Experimental. */
		readonly identities?: AnyRepository;
		/** Refuses with a 429 the wrong passwords of an account past `max` in `window`, whoever gives them. Needs `owner`. Experimental. */
		readonly attempts?: Pick<StdAttemptOptions, "max" | "window">;
	} = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findById" | "update",
			Authenticatable,
			"authenticatable"
		>,
	options?: Options &
		Hookable<
			Repository,
			ChangePasswordInput<Repository>,
			never,
			None,
			Owner,
			Dependencies,
			true
		>,
) => EntityUseCase<
	Repository,
	Options,
	ChangePasswordInput<Repository>,
	Dependencies
>;

/** `register`: for an authenticatable entity, with `findByEmail` and `create`. */
export type RegisterMaker = <
	Repository extends AnyRepository,
	const Options extends StdRegisterOptions<Repository> = None,
	const Omitted extends KeyOf<Repository> = never,
	const Values = None,
	const Owner = undefined,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findByEmail" | "create",
			Authenticatable,
			"authenticatable"
		>,
	options?: Options &
		Hookable<
			Repository,
			CreateInput<Repository, Shape<Omitted, Values, Owner>, never>,
			Omitted,
			Values,
			Owner,
			Dependencies,
			false
		>,
) => EntityUseCase<
	Repository,
	Options,
	CreateInput<Repository, Options>,
	Dependencies
>;

/**
 * The option `attempts` of `login`, `emailLinkStart` and `passwordResetStart`: how many a caller
 * may make in a window of time, before a 429 (`UseCaseLimitReached`).
 * Experimental: it may change in any release.
 */
export interface StdAttemptOptions {
	/** How many are answered in a window: failed sign-ins, or requests for a link. */
	readonly max: number;
	/** How long the window lasts, from the first attempt: `{ minutes: 15 }`. */
	readonly window: EntityDuration;
	/**
	 * What is counted: `"email"`, `"context.<key>"` (a context key that holds
	 * the address of the caller, which the sink fills), or both. By `"email"`
	 * alone, anyone can block the email of another person for a window.
	 */
	readonly by:
		| "email"
		| `context.${string}`
		| readonly ("email" | `context.${string}`)[];
}

/** The context keys `By` names. */
type AttemptKey<By> = By extends `context.${infer Key}` ? Key : never;

/** The context of `login` with `attempts`: the keys it counts by, and that of the `scope` of the repository. */
type LoginContext<Repository, Options> = Options extends {
	readonly attempts: { readonly by: infer By };
}
	? AttemptContext<
			Repository,
			AttemptKey<By extends readonly unknown[] ? By[number] : By>
		>
	: OwnerContext<Repository, None>;

/**
 * What a session keeps of the request that opened it, each from the context
 * key that holds it (`"context.userAgent"`), which the sink fills: the user
 * agent, 200 characters at most, and the address, 64 at most, with no control
 * character. It is what the request said: show it as text, and decide nothing
 * on it. The entity of the sessions needs the `sessionDevice` record plugin.
 */
export interface StdSessionDevice {
	readonly label?: `context.${string}`;
	readonly address?: `context.${string}`;
}

/** `Context`, with the optional keys the option `device` names. */
type DeviceContext<Context, Options> = Options extends {
	readonly device: infer Device;
}
	? {
			readonly [Name in Exclude<
				AttemptKey<Device[keyof Device]>,
				keyof Context
			>]: Optional<typeof StringProperty>;
		} & ([Context] extends [undefined] ? unknown : Context)
	: Context;
type AttemptContext<Repository, Key extends string> = [Key] extends [never]
	? OwnerContext<Repository, None>
	: {
			readonly [Name in Key | ScopeNameOf<Repository>]: Name extends Key
				? typeof Text
				: FieldAt<Props<Repository>, ScopeKeyOf<Repository>>;
		};

/** `login`: for an authenticatable entity, with `findByEmail`. */
export type LoginMaker = <
	Repository extends AnyRepository,
	const Options extends StdUseCaseOptions & {
		readonly as?: string;
		/** Issues a token for the entity (and a refresh token, with `refresh`), in the response. */
		readonly token?: StdTokenOptions;
		/**
		 * A repository of an entity with the `session` record plugin, with
		 * `create`, `findById`, `increment` and `delete`: each login stores a
		 * session (a device), and its refresh token carries the session
		 * (`sid`), its generation (`gen`) and an id (`jti`). `refresh` given
		 * the same uses a session once and ends it when a refresh token is
		 * used again; `logout` given it ends the session of the refresh token
		 * it takes. Needs `token.refresh`; not with `token.rotate`.
		 */
		readonly sessions?: AnyRepository;
		/** What the session keeps of the request, with `sessions`. Experimental. */
		readonly device?: StdSessionDevice;
		/**
		 * Refuses with a 429 the attempts past `max` in `window`, without
		 * checking the password. A sign-in that succeeds starts the count of
		 * its email again. Experimental.
		 */
		readonly attempts?: StdAttemptOptions;
		/** Refuses with a 403 (`EmailNotVerified`) an account whose email is not proven, once the password matched. Needs the `verifiable` record plugin. Experimental. */
		readonly verified?: true;
		/**
		 * A repository of an entity with the `secondFactor` record plugin,
		 * `versioned: true`, with `findBySubject` and `update`: an account
		 * whose second factor is on gets a `challenge` alone, for
		 * `loginVerify`. Experimental.
		 */
		readonly factors?: AnyRepository;
	} & StdNoHookOptions = None,
>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findByEmail",
			Authenticatable,
			"authenticatable"
		>,
	options?: Options,
) => StepsUseCaseConstructor<
	{
		readonly email: FieldAt<Props<Repository>, "email">;
		readonly password: typeof StringProperty;
	},
	SignedIn<
		Options,
		EntityResponse<Repository, Options> & TokenResponse<Options>
	>,
	{ readonly repository: Repository },
	DeviceContext<LoginContext<Repository, Options>, Options>
>;

/** `refresh`: exchanges a refresh token of `login` for new tokens; needs `findById`. */
export type RefreshMaker = <Repository extends AnyRepository>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: StdUseCaseOptions & {
		readonly token: StdTokenOptions & {
			readonly refresh: { readonly expiresIn: number };
		};
		/**
		 * The `sessions` of `login`: the session of the refresh token is used
		 * once, adding 1 to its generation atomically; a refresh token used
		 * again (a reuse, or two refreshes at once) deletes the session, so
		 * every refresh token of it is refused.
		 */
		readonly sessions?: AnyRepository;
	} & StdNoHookOptions,
) => StepsUseCaseConstructor<
	{ readonly refreshToken: typeof StringProperty },
	{
		readonly token: typeof StringProperty;
		readonly refreshToken: typeof StringProperty;
	},
	{ readonly repository: Repository },
	OwnerContext<Repository, None>
>;

/**
 * `logout`: gives empty tokens, which a route with `setCookie` turns into
 * removed cookies. With `token.versionFrom` and `owner: { key: "id",
 * context }`, it first adds 1 to the token version of the caller; needs
 * `increment`.
 */
export type LogoutMaker = <
	Repository extends AnyRepository,
	const Options extends StdUseCaseOptions &
		StdOwnerOption<Repository> & {
			/** Ends the sessions of the caller: see `StdTokenOptions.versionFrom`. */
			readonly token?: TokenVersionOption;
			/**
			 * The `sessions` of `login`: the input takes the `refreshToken`,
			 * and the session it names is deleted; one that does not verify
			 * changes nothing.
			 */
			readonly sessions?: AnyRepository;
		} & StdNoHookOptions = None,
>(
	repository: Repository,
	options?: Options,
) => StepsUseCaseConstructor<
	Options extends { readonly sessions: object }
		? { readonly refreshToken: typeof StringProperty }
		: Record<never, never>,
	{
		readonly token: typeof StringProperty;
		readonly refreshToken: typeof StringProperty;
	},
	Options extends { readonly token: object }
		? { readonly repository: Repository }
		: Record<never, never>,
	OwnerContext<Repository, Options>
>;

/**
 * What an email link sends with: a service with this `send`, as the one of
 * `@afora/mail`. Experimental: it may change in any release.
 */
export interface EmailLinkMailer {
	send(message: {
		readonly from?: string;
		readonly to: string;
		readonly subject: string;
		readonly text: string;
	}): Promise<unknown>;
}

/** The option of the use cases of the email link that says which accounts a link opens. */
interface EmailLinkVerified<Repository> {
	/**
	 * An optional, `sensitive` key of the entity, of the `email` property,
	 * that holds the email its owner proved to have: a link signs in only to
	 * an account where it equals `email`, and `create` fills it. Needed when
	 * the entity keeps a password or its `email` may change, since someone
	 * else may then have an account in the name of the email.
	 */
	readonly verified?: KeyOf<Repository>;
}

/**
 * `emailLinkStart`: takes an email, asks the job for a link and sets the
 * cookie of the browser. The same answer for any email. Experimental.
 */
export type EmailLinkStartMaker = <
	Repository extends AnyRepository,
	const Dependencies extends UseCaseCollection = None,
	const By extends StdAttemptOptions["by"] = never,
>(
	repository: Repository & UseCaseTarget<Repository, "findByEmail">,
	options: StdUseCaseOptions & {
		/** The name of the job of the application that runs `emailLinkSend`. */
		readonly job: string;
		/**
		 * The life of the link and of the cookie, in seconds, from 60 to 3600.
		 *
		 * @default 900
		 */
		readonly expiresIn?: number;
		/** Refuses with a 429 the requests past `max` in `window`. Every request counts. */
		readonly attempts?: StdAttemptOptions & { readonly by: By };
		/** Repositories, use cases or environments `before` uses, by name. */
		readonly dependencies?: Dependencies;
		/** Runs before the link is asked for, as to limit in a way of your own; it knows no more of the account than the caller does. */
		readonly before?: (
			args: StdHookArgs<
				{ readonly email: string },
				DependencyFunctions<Dependencies>,
				unknown
			>,
		) => HookResult<{ readonly email: string }, never>;
		/** Exceptions (made by `exceptionOf`) `before` may throw. */
		readonly throws?: readonly AnyExceptionClass[];
		readonly after?: never;
	},
) => StepsUseCaseConstructor<
	{ readonly email: FieldAt<Props<Repository>, "email"> },
	{ readonly browser: typeof StringProperty },
	Dependencies,
	AttemptContext<
		Repository,
		AttemptKey<By extends readonly unknown[] ? By[number] : By>
	>
>;

/**
 * `emailLinkSend`: the run of the job of `emailLinkStart`, which makes the
 * link and sends it. Experimental.
 */
export type EmailLinkSendMaker = <Repository extends AnyRepository>(
	repository: Repository & UseCaseTarget<Repository, "findByEmail">,
	options: Omit<StdUseCaseOptions, "route"> &
		EmailLinkVerified<Repository> & {
			/** A repository of an entity with the `emailLink` record plugin, `versioned: true`, with `findByEmail`, `create` and `update`. */
			readonly links: AnyRepository;
			/** The mail service, as `Mail` of `@afora/mail`. */
			readonly mail: ServiceDeclaration<EmailLinkMailer>;
			/** The page the link opens, which gets the token after `#token=`: an absolute URL, or the variable that holds it. */
			readonly url: string | { readonly env: string };
			readonly from?: string;
			readonly subject?: string;
			/** The text of the message, with `{link}` where the link goes. */
			readonly text?: string;
			/** Also sends to an email with no account, for an `emailLinkFinish` with `create`. */
			readonly signUp?: boolean;
			readonly route?: never;
		} & StdNoHookOptions,
) => StepsUseCaseConstructor<
	{
		readonly email: typeof Email;
		readonly browser: typeof StringProperty;
		readonly requestedAt: typeof DateTime;
		readonly expiresAt: typeof DateTime;
	},
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository }
>;

/** The options of the use cases over the sessions of the caller. */
type SessionOptions = StdUseCaseOptions & {
	/** `context` names the context key with the id of the caller, whose sessions alone it reaches: the `subject` of each. */
	readonly owner: { readonly key: "subject"; readonly context: string };
} & StdNoHookOptions;

type SessionEntity = { readonly subject: string | number };
type SessionTarget<Repository, Action extends string> = Repository &
	UseCaseTarget<Repository, Action, SessionEntity, "session">;

/** What the option `device` of `login` keeps, for an entity with the `sessionDevice` plugin. */
type DeviceFields = {
	readonly label: OptionalProperty<typeof StringProperty>;
	readonly address: OptionalProperty<typeof StringProperty>;
};

/**
 * `sessionList`: gives a page of the sessions of the caller, and never a
 * token; needs an entity that `expires`. Experimental.
 */
export type SessionListMaker = <
	Repository extends AnyRepository,
	const Options extends SessionOptions,
>(
	repository: SessionTarget<Repository, "findPage" | "findById">,
	options: Options,
) => StepsUseCaseConstructor<
	{
		readonly limit: OptionalProperty<typeof Integer>;
		readonly offset: OptionalProperty<typeof Integer>;
	},
	{
		readonly items: IBlueprintList<
			IBlueprint<
				{
					readonly id: IdField<Repository>;
					readonly createdAt: typeof DateTime;
					readonly lastUsedAt: typeof DateTime;
					readonly expiresAt: OptionalProperty<typeof DateTime>;
					/** Whether the token that calls was issued for it. */
					readonly current: typeof BooleanProperty;
				} & ("label" | "address" extends KeyOf<Repository>
					? DeviceFields
					: unknown)
			>
		>;
		readonly total: typeof Integer;
		readonly limit: typeof Integer;
		readonly offset: typeof Integer;
	},
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** `sessionRevoke`: ends one session of the caller, by id; one of another account is not found. Experimental. */
export type SessionRevokeMaker = <
	Repository extends AnyRepository,
	const Options extends SessionOptions,
>(
	repository: SessionTarget<Repository, "findById" | "delete">,
	options: Options,
) => StepsUseCaseConstructor<
	ById<Repository>,
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/**
 * `sessionRevokeAll`: ends the sessions of the caller, all of them unless
 * `keepCurrent` keeps the one that calls, and gives how many. Experimental.
 */
export type SessionRevokeAllMaker = <
	Repository extends AnyRepository,
	const Options extends SessionOptions,
>(
	repository: SessionTarget<Repository, "findMany" | "findById" | "delete">,
	options: Options,
) => StepsUseCaseConstructor<
	{ readonly keepCurrent: OptionalProperty<typeof BooleanProperty> },
	{ readonly revoked: typeof Integer },
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/**
 * `emailLinkFinish`: uses a link once, given its token and the cookie of the
 * browser that asked for it, and answers as `login`. Experimental.
 */
export type EmailLinkFinishMaker = <
	Repository extends AnyRepository,
	const Options extends StdUseCaseOptions &
		EmailLinkVerified<Repository> & {
			readonly as?: string;
			/** A repository of an entity with the `emailLink` record plugin, `versioned: true`, with `findByDigest` and `update`. */
			readonly links: AnyRepository;
			/** The tokens it issues, as `login` does. */
			readonly token: StdTokenOptions;
			/** The `sessions` of `login`. */
			readonly sessions?: AnyRepository;
			/** The `device` of `login`. */
			readonly device?: StdSessionDevice;
			/** The `factors` of `login`: a link proves the mailbox alone. */
			readonly factors?: AnyRepository;
			/**
			 * Makes the entity of an email that has none, with that email and
			 * these values, and nothing from the caller. Not for an entity
			 * that keeps a password.
			 */
			readonly create?:
				| boolean
				| {
						readonly values?: {
							readonly [Key in KeyOf<Repository>]?: unknown;
						};
				  };
		} & StdNoHookOptions,
>(
	repository: Repository & UseCaseTarget<Repository, "findByEmail">,
	options: Options,
) => StepsUseCaseConstructor<
	{
		readonly token: typeof StringProperty;
		readonly browser: OptionalProperty<typeof StringProperty>;
	},
	SignedIn<
		Options,
		EntityResponse<Repository, Options> & TokenResponse<Options>
	>,
	{ readonly repository: Repository },
	DeviceContext<OwnerContext<Repository, None>, Options>
>;

/**
 * The identity provider of a sign-in, as data: secrets are named by their
 * environment variable. With OpenID Connect its addresses and its keys come
 * from the configuration of the `issuer`; without it (GitHub) they are
 * given, and the id of the account is the `subject` of its user info.
 * Experimental.
 */
export type StdOAuthProvider = {
	/** The id of the client, or the variable that holds it. */
	readonly clientId: string | { readonly env: string };
	/** Left out for a public client. */
	readonly clientSecret?: { readonly env: string };
	/** The page the provider sends the browser back to, which posts the code and the state: an absolute https URL, http for localhost only. */
	readonly redirectUri: string | { readonly env: string };
	/** `["openid", "email"]` by default with OpenID Connect, and none without. */
	readonly scopes?: readonly string[];
	/** Takes http addresses of this machine too: for a test. */
	readonly allowLoopback?: boolean;
} & (
	| {
			/** As its tokens say it, e.g. `"https://accounts.google.com"`. */
			readonly issuer: string;
			/** The hosts besides that of the issuer that may hold its addresses, e.g. `["oauth2.googleapis.com"]`. */
			readonly hosts?: readonly string[];
	  }
	| {
			readonly authorizationUrl: string;
			readonly tokenUrl: string;
			readonly userInfoUrl: string;
			/** The key of the user info with the id of the account, which never changes: `"id"` for GitHub. */
			readonly subject: string;
	  }
);

/** The options every use case of an identity provider takes. */
interface OAuthOptions extends StdUseCaseOptions {
	readonly provider: StdOAuthProvider;
	/** The `token` of `login`, whose secret signs the cookie of the flow too. */
	readonly token: StdTokenOptions;
}

/** The options of what links the account of a provider to that of the caller. */
type OAuthLinkOptions = OAuthOptions & {
	/** The context key that holds the id of the caller, whose account alone it links. */
	readonly owner: { readonly key: "id"; readonly context: string };
} & StdNoHookOptions;

type OAuthStartResponse = {
	/** Where the browser goes. */
	readonly url: typeof StringProperty;
	/** What the cookie of the browser holds. */
	readonly flow: typeof StringProperty;
};
type OAuthAnswer = {
	readonly code: OptionalProperty<typeof StringProperty>;
	readonly state: OptionalProperty<typeof StringProperty>;
	/** The issuer, for a provider that says it (RFC 9207). */
	readonly iss: OptionalProperty<typeof StringProperty>;
	readonly flow: OptionalProperty<typeof StringProperty>;
};
/** Always empty, which removes the cookie. */
type OAuthEnd = { readonly flow: typeof StringProperty };

/**
 * `oauthStart`: gives the address where to sign in with a provider, by the
 * code flow with PKCE, and sets the cookie of the browser. Experimental.
 */
export type OAuthStartMaker = <Repository extends AnyRepository>(
	repository: Repository,
	options: OAuthOptions & StdNoHookOptions,
) => StepsUseCaseConstructor<Record<never, never>, OAuthStartResponse, None>;

/**
 * `oauthCallback`: takes the code and the state of the provider, with the
 * cookie of the browser that asked, and answers as `login`. Experimental.
 */
export type OAuthCallbackMaker = <
	Repository extends AnyRepository,
	const Options extends OAuthOptions & {
		readonly as?: string;
		/** A repository of an entity with the `identity` record plugin, with `findByIdentity` and `create`, and without `deletion: "soft"`. */
		readonly identities: AnyRepository;
		/** The `sessions` of `login`. */
		readonly sessions?: AnyRepository;
		/** The `device` of `login`. */
		readonly device?: StdSessionDevice;
		/** The `factors` of `login`: a provider is one factor. */
		readonly factors?: AnyRepository;
		/** The `verified` of `login`. */
		readonly verified?: true;
		/**
		 * Makes the entity of an account of the provider that has none, with
		 * these values and the email, when the provider says it is verified.
		 * Never joins one that exists. Not for an entity that keeps a password.
		 */
		readonly create?:
			| boolean
			| {
					readonly values?: {
						readonly [Key in KeyOf<Repository>]?: unknown;
					};
			  };
	} & StdNoHookOptions,
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options,
) => StepsUseCaseConstructor<
	OAuthAnswer,
	SignedIn<
		Options,
		EntityResponse<Repository, Options> & TokenResponse<Options>
	> &
		OAuthEnd,
	{ readonly repository: Repository },
	DeviceContext<OwnerContext<Repository, None>, Options>
>;

/**
 * `oauthLinkStart`: gives the caller the address of a provider whose account
 * `oauthLink` links to its own, given the password when it has one.
 * Experimental.
 */
export type OAuthLinkStartMaker = <
	Repository extends AnyRepository,
	const Options extends OAuthLinkOptions & {
		/** Refuses with a 429 the wrong passwords of an account past `max` in `window`: for an `authenticatable` entity, which needs it. */
		readonly attempts?: Pick<StdAttemptOptions, "max" | "window">;
	},
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options,
) => StepsUseCaseConstructor<
	Options extends { readonly attempts: object }
		? { readonly currentPassword: typeof StringProperty }
		: Record<never, never>,
	OAuthStartResponse,
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** `oauthLink`: links the account of a provider to that of the caller, who asked for it in the same browser. Experimental. */
export type OAuthLinkMaker = <
	Repository extends AnyRepository,
	const Options extends OAuthLinkOptions & {
		/** The `identities` of `oauthCallback`, with `delete` too. */
		readonly identities: AnyRepository;
	},
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options,
) => StepsUseCaseConstructor<
	OAuthAnswer,
	{ readonly done: typeof BooleanProperty } & OAuthEnd,
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** The options every use case of a second factor takes. */
interface SecondFactorOptions extends StdUseCaseOptions {
	/** The `factors` of `login`; `totpStart` needs `create` too, and `loginVerify` `findByChallenge` in place of `findBySubject`. */
	readonly factors: AnyRepository;
	/**
	 * Refuses with a 429 the wrong codes of an account past `max` in `window`,
	 * 10 at most in 15 minutes at least. The use cases of an entity share the
	 * count, which only who gave the password reaches.
	 */
	readonly attempts: Pick<StdAttemptOptions, "max" | "window">;
}

/**
 * `loginVerify`: uses the challenge of `login` once, with a code of the second
 * factor or a recovery code, and answers as `login`. Experimental.
 */
export type LoginVerifyMaker = <
	Repository extends AnyRepository,
	const Options extends SecondFactorOptions & {
		readonly as?: string;
		/** The `token` of `login`, with the same `versionFrom`. */
		readonly token?: StdTokenOptions;
		/** The `sessions` of `login`. */
		readonly sessions?: AnyRepository;
		/** The `device` of `login`. */
		readonly device?: StdSessionDevice;
	} & StdNoHookOptions,
>(
	repository: SecondFactorTarget<Repository>,
	options: Options,
) => StepsUseCaseConstructor<
	{
		readonly challenge: typeof StringProperty;
		readonly code: typeof StringProperty;
	},
	EntityResponse<Repository, Options> & TokenResponse<Options>,
	{ readonly repository: Repository },
	DeviceContext<OwnerContext<Repository, None>, Options>
>;

type SecondFactorTarget<Repository> = Repository &
	UseCaseTarget<Repository, "findById", Authenticatable, "authenticatable">;

/** The options of the use cases the caller has over a second factor. */
type CallerFactorOptions = SecondFactorOptions & {
	/** The context key that holds the id of the caller, whose second factor alone it reaches. */
	readonly owner: { readonly key: "id"; readonly context: string };
} & StdNoHookOptions;

type WithPassword<Repository> = ById<Repository> & {
	readonly currentPassword: typeof StringProperty;
};
type WithCode<Repository> = WithPassword<Repository> & {
	readonly code: typeof StringProperty;
};
type RecoveryResponse = {
	readonly recoveryCodes: IBlueprintList<typeof StringProperty>;
};

/**
 * `totpStart`: gives a new secret and the `otpauth` address of its QR code,
 * once, given the password; with a second factor on, a code of it too. It
 * counts once `totpConfirm` takes a code of it, in 15 minutes. Experimental.
 */
export type TotpStartMaker = <
	Repository extends AnyRepository,
	const Options extends CallerFactorOptions & {
		/** The name of the application, which the app with the codes shows. */
		readonly issuer: string;
	},
>(
	repository: SecondFactorTarget<Repository>,
	options: Options,
) => StepsUseCaseConstructor<
	WithPassword<Repository> & { readonly code: Optional<typeof StringProperty> },
	{
		readonly secret: typeof StringProperty;
		readonly uri: typeof StringProperty;
	},
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** `totpConfirm`: turns the second factor on with a first code, and gives ten recovery codes, once. Experimental. */
export type TotpConfirmMaker = <
	Repository extends AnyRepository,
	const Options extends CallerFactorOptions,
>(
	repository: SecondFactorTarget<Repository>,
	options: Options,
) => StepsUseCaseConstructor<
	ById<Repository> & { readonly code: typeof StringProperty },
	RecoveryResponse,
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** `totpStop`: turns the second factor off, given the password and a code. Experimental. */
export type TotpStopMaker = <
	Repository extends AnyRepository,
	const Options extends CallerFactorOptions,
>(
	repository: SecondFactorTarget<Repository>,
	options: Options,
) => StepsUseCaseConstructor<
	WithCode<Repository>,
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** `totpRecovery`: gives ten new recovery codes in place of all the ones before, given the password and a code. Experimental. */
export type TotpRecoveryMaker = <
	Repository extends AnyRepository,
	const Options extends CallerFactorOptions,
>(
	repository: SecondFactorTarget<Repository>,
	options: Options,
) => StepsUseCaseConstructor<
	WithCode<Repository>,
	RecoveryResponse,
	{ readonly repository: Repository },
	OwnerContext<Repository, Options>
>;

/** The options of a use case that asks a job to write to an account. */
interface AccountLinkStart<
	Dependencies extends UseCaseCollection,
	By extends StdAttemptOptions["by"],
> {
	/** Refuses with a 429 the requests past `max` in `window`; `by` has `"email"`. Every request counts. */
	readonly attempts: StdAttemptOptions & { readonly by: By };
	/** Repositories, use cases or environments `before` uses, by name. */
	readonly dependencies?: Dependencies;
	/** Runs before the link is asked for; it knows no more of the account than the caller does. */
	readonly before?: (
		args: StdHookArgs<
			{ readonly email: string },
			DependencyFunctions<Dependencies>,
			unknown
		>,
	) => HookResult<{ readonly email: string }, never>;
	/** Exceptions (made by `exceptionOf`) `before` may throw. */
	readonly throws?: readonly AnyExceptionClass[];
	readonly after?: never;
}

/**
 * `passwordResetStart`: takes an email and asks the job for a link that sets
 * a new password. The same answer for any email. Experimental.
 */
export type PasswordResetStartMaker = <
	Repository extends AnyRepository,
	const Dependencies extends UseCaseCollection = None,
	const By extends StdAttemptOptions["by"] = never,
>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findByEmail",
			Authenticatable,
			"authenticatable"
		>,
	options: StdUseCaseOptions &
		AccountLinkStart<Dependencies, By> & {
			/** The name of the job of the application that runs `passwordResetSend`. */
			readonly job: string;
			/**
			 * The life of the link, from 1 minute to 1 hour.
			 *
			 * @default { minutes: 15 }
			 */
			readonly expiresIn?: EntityDuration;
		},
) => StepsUseCaseConstructor<
	{ readonly email: FieldAt<Props<Repository>, "email"> },
	{ readonly done: typeof BooleanProperty },
	Dependencies,
	AttemptContext<
		Repository,
		AttemptKey<By extends readonly unknown[] ? By[number] : By>
	>
>;

/**
 * `passwordResetSend`: the run of the job of `passwordResetStart` and
 * `passwordResetFinish`, which sends the link, and the notice once the
 * password changed. Experimental.
 */
export type PasswordResetSendMaker = <Repository extends AnyRepository>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findByEmail",
			Authenticatable,
			"authenticatable"
		>,
	options: Omit<StdUseCaseOptions, "route"> & {
		/** A repository of an entity with the `accountLink` record plugin, `versioned: true`, with `findBySlot`, `create` and `update`. */
		readonly links: AnyRepository;
		/** The mail service, as `Mail` of `@afora/mail`. */
		readonly mail: ServiceDeclaration<EmailLinkMailer>;
		/** The page the link opens, which gets the token after `#token=`: an absolute URL, or the variable that holds it. */
		readonly url: string | { readonly env: string };
		readonly from?: string;
		readonly subject?: string;
		/** The text of the message, with `{link}` where the link goes. */
		readonly text?: string;
		/** The subject of the notice that the password changed. */
		readonly noticeSubject?: string;
		/** The text of that notice, which has no link. */
		readonly noticeText?: string;
		readonly route?: never;
	} & StdNoHookOptions,
) => StepsUseCaseConstructor<
	{
		readonly email: typeof Email;
		readonly requestedAt: OptionalProperty<typeof DateTime>;
		readonly expiresAt: OptionalProperty<typeof DateTime>;
		readonly changedAt: OptionalProperty<typeof DateTime>;
	},
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository }
>;

/**
 * `passwordResetFinish`: uses a link once, stores the new password and ends
 * every session of the account. Needs a versioned entity, with `patch` or
 * `update`. Experimental.
 */
export type PasswordResetFinishMaker = <Repository extends AnyRepository>(
	repository: Repository &
		UseCaseTarget<
			Repository,
			"findByEmail",
			Authenticatable,
			"authenticatable"
		>,
	options: StdUseCaseOptions & {
		/** A repository of an entity with the `accountLink` record plugin, `versioned: true`, with `findByDigest` and `update`. */
		readonly links: AnyRepository;
		/** The token options of `login`, or `{ versionFrom }`: the token version it adds 1 to, so that no refresh token issued before refreshes. */
		readonly token: TokenVersionOption;
		/** The `sessions` of `login`, with `findMany` and `delete`: ends every session of the account, which the token version already refuses. */
		readonly sessions?: AnyRepository;
		/** The `identities` of `oauthLink`, with `findMany` and `delete`: removes the providers of the account. Required when a provider signs in to the entity. */
		readonly identities?: AnyRepository;
		/** The job of `passwordResetStart`, which also sends the notice. */
		readonly job: string;
	} & StdNoHookOptions,
) => StepsUseCaseConstructor<
	{
		readonly token: typeof StringProperty;
		readonly password: typeof PlainPassword;
	},
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository }
>;

type Verifiable = Authenticatable & { readonly isEmailVerified: boolean };

/** A repository of an entity that is `authenticatable` and `verifiable`, with `Action`. */
type VerifiableTarget<Repository, Action extends string> = Repository &
	UseCaseTarget<Repository, Action, Verifiable, "authenticatable, verifiable">;

/**
 * `emailVerifyStart`: takes an email and asks the job for a link, or a code,
 * that proves it. The same answer for any email. Experimental.
 */
export type EmailVerifyStartMaker = <
	Repository extends AnyRepository,
	const Dependencies extends UseCaseCollection = None,
	const By extends StdAttemptOptions["by"] = never,
>(
	repository: VerifiableTarget<Repository, "findByEmail">,
	options: StdUseCaseOptions &
		AccountLinkStart<Dependencies, By> & {
			/** The name of the job of the application that runs `emailVerifySend`. */
			readonly job: string;
			/**
			 * The life of the link, from 1 minute to 7 days. A code lives an hour
			 * at most.
			 *
			 * @default { days: 1 }
			 */
			readonly expiresIn?: EntityDuration;
		},
) => StepsUseCaseConstructor<
	{ readonly email: FieldAt<Props<Repository>, "email"> },
	{ readonly done: typeof BooleanProperty },
	Dependencies,
	AttemptContext<
		Repository,
		AttemptKey<By extends readonly unknown[] ? By[number] : By>
	>
>;

/**
 * `emailVerifySend`: the run of the job of `emailVerifyStart`, `changeEmail`
 * and the option `verify` of `register`. Sends a link to the page of `url`
 * or, with `code: true`, a code of six digits. Experimental.
 */
export type EmailVerifySendMaker = <Repository extends AnyRepository>(
	repository: VerifiableTarget<Repository, "findById" | "findByEmail">,
	options: Omit<StdUseCaseOptions, "route"> & {
		/** A repository of an entity with the `accountLink` record plugin, `versioned: true`, with `findBySlot`, `create` and `update`. */
		readonly links: AnyRepository;
		/** The mail service, as `Mail` of `@afora/mail`. */
		readonly mail: ServiceDeclaration<EmailLinkMailer>;
		readonly from?: string;
		readonly subject?: string;
		/** The text of the message, with `{link}` or `{code}` where it goes. */
		readonly text?: string;
		/** The subject of the notice `changeEmail` sends to the current email. */
		readonly noticeSubject?: string;
		/** The text of that notice, which has no link. */
		readonly noticeText?: string;
		readonly route?: never;
	} & (
			| {
					/** The page the link opens, which gets the token after `#token=`: an absolute URL, or the variable that holds it. */
					readonly url: string | { readonly env: string };
					readonly code?: never;
			  }
			| {
					/** Sends a code of six digits in place of a link, for `emailVerifyFinish` with `code: true`. */
					readonly code: true;
					readonly url?: never;
			  }
		) &
		StdNoHookOptions,
) => StepsUseCaseConstructor<
	{
		readonly email: typeof Email;
		readonly account: OptionalProperty<typeof Text>;
		readonly requestedAt: OptionalProperty<typeof DateTime>;
		readonly expiresAt: OptionalProperty<typeof DateTime>;
		readonly noticeAt: OptionalProperty<typeof DateTime>;
	},
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository }
>;

/**
 * `emailVerifyFinish`: uses a link once, or with `code: true` a code and the
 * email it was sent to, and marks the email of the account as verified; for a
 * link of `changeEmail`, gives it the new one. Needs a versioned entity,
 * with `patch` or `update`. Experimental.
 */
export type EmailVerifyFinishMaker = <
	Repository extends AnyRepository,
	const Options extends StdUseCaseOptions & {
		/** A repository of an entity with the `accountLink` record plugin, `versioned: true`, with `findByDigest` and `update`. */
		readonly links: AnyRepository;
		/** Takes the code `emailVerifySend` sent with `code: true`, and the email it was sent to. Needs `attempts`. */
		readonly code?: true;
		/** With `code`: how many may be tried, 10 at most in 15 minutes at least; `by` has `"email"`. */
		readonly attempts?: StdAttemptOptions;
	} & StdNoHookOptions,
>(
	repository: VerifiableTarget<Repository, "findById" | "findByEmail">,
	options: Options,
) => StepsUseCaseConstructor<
	Options extends { readonly code: true }
		? {
				readonly email: FieldAt<Props<Repository>, "email">;
				readonly code: typeof StringProperty;
				/** The account that moves to the email, for a code of `changeEmail`; without it, the code is one of a verification. */
				readonly id: Optional<IdField<Repository>>;
			}
		: { readonly token: typeof StringProperty },
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository },
	LoginContext<Repository, Options>
>;

/** The context of `changeEmail`: the keys `attempts` counts by, and that of the caller. */
type ChangeEmailContext<Attempt, Owner> = [Attempt] extends [undefined]
	? Owner
	: [Owner] extends [undefined]
		? Attempt
		: Attempt & Owner;

/**
 * `changeEmail`: takes the id, the current password and the new email, and
 * asks the job to prove it. The account keeps its email until then, and a
 * notice goes to it. The answer does not say whether another account has the
 * new one. Experimental.
 */
export type ChangeEmailMaker = <
	Repository extends AnyRepository,
	const Options extends StdUseCaseOptions & {
		/** The name of the job of the application that runs `emailVerifySend`. */
		readonly job: string;
		/**
		 * The life of the link, from 1 minute to 1 day. A code lives an hour at
		 * most.
		 *
		 * @default { hours: 1 }
		 */
		readonly expiresIn?: EntityDuration;
		/**
		 * Refuses with a 429 the requests past `max` in `window`, 10 at most in
		 * 15 minutes at least; `by` has `"email"`, the new one. Every request
		 * counts. The wrong passwords are counted by account too, with the same
		 * `max` and `window`.
		 */
		readonly attempts: StdAttemptOptions;
	} & Required<StdOwnerOption<Repository>> &
		StdNoHookOptions,
>(
	repository: VerifiableTarget<Repository, "findById">,
	options: Options,
) => StepsUseCaseConstructor<
	ById<Repository> & {
		readonly currentPassword: typeof StringProperty;
		readonly email: FieldAt<Props<Repository>, "email">;
	},
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository },
	ChangeEmailContext<
		LoginContext<Repository, Options>,
		OwnerContext<Repository, Options>
	>
>;

/** The keys of the entity `apiKeyCreate` gives itself. */
type ApiKeyKey =
	| "digest"
	| "prefix"
	| "scopes"
	| "createdBy"
	| "expiresAt"
	| "revokedAt";

/** What `apiKeyCreate` takes besides the options of `create`. Experimental. */
export interface StdApiKeyOptions {
	/** Who may make a key: an access that asks for a caller, whose scopes a key cannot pass. */
	readonly access: Exclude<AccessDeclaration, { readonly public: true }>;
	/** The scopes that may be asked for; the caller must hold each one asked. */
	readonly scopes: readonly string[];
	/**
	 * What every key starts with, before `_` and its secret: letters, digits
	 * and `_`, 32 characters at most, as `"acme_live"`.
	 *
	 * @default "key"
	 */
	readonly prefix?: string;
	/** The longest a key may live: one that asks for no `expiresAt` gets this one. Without it, a key may have no end. */
	readonly maxLife?: EntityDuration;
	/**
	 * The team whose members make the keys, declared by `teamOf` with this
	 * repository as `keys`: the scopes are those of the role of the caller, read
	 * while the team is held. `access.context` then says who calls.
	 */
	readonly team?: AnyTeam;
	readonly idempotent?: false;
}

/**
 * `apiKeyCreate`: makes an API key with some of the scopes of the caller, and
 * answers it once, beside its entity. Experimental.
 */
export type ApiKeyCreateMaker = <
	Repository extends AnyRepository,
	const Options extends Omit<
		StdCreateOptions<Repository>,
		"access" | "idempotent"
	> &
		StdApiKeyOptions &
		StdNoHookOptions,
>(
	repository: Repository & UseCaseTarget<Repository, "create">,
	options: Options,
) => StepsUseCaseConstructor<
	Omit<CreateInput<Repository, Options>, ApiKeyKey> & {
		readonly scopes: IBlueprintList<typeof StringProperty>;
		readonly expiresAt: OptionalProperty<typeof DateTime>;
	},
	EntityResponse<Repository, Options> & {
		readonly key: typeof StringProperty;
	},
	{ readonly repository: Repository },
	Options extends { readonly team: AnyTeam }
		? OwnerContext<Repository, Options> & {
				readonly [Key in CallerKey<Options>]: typeof OwnerId;
			}
		: OwnerContext<Repository, Options>
>;

/** `apiKeyRevoke`: ends an API key, by id; the first date stays. Experimental. */
export type ApiKeyRevokeMaker = <
	Repository extends AnyRepository,
	const Options extends StdEntityOptions<Repository> & StdNoHookOptions = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById" | "update">,
	options?: Options,
) => EntityUseCase<Repository, Options, ById<Repository>>;

/** What the option `team` and the `access` of a use case of a team must say. */
interface TeamOptions<Repository extends AnyRepository>
	extends StdUseCaseOptions {
	/** The team, declared by `teamOf` over the repository the use case is made for. */
	// biome-ignore lint/suspicious/noExplicitAny: a team of any members and roles over the repository
	readonly team: Team<Repository, any, any, any, any, any, any>;
	/** Who calls: it fills one context key with `"subject"`, whose role is then read from the store. */
	readonly access: Exclude<AccessDeclaration, { readonly public: true }> & {
		readonly context: { readonly [contextKey: string]: string };
	};
	/**
	 * The key of the response that holds the entity.
	 *
	 * @default "item"
	 */
	readonly as?: string;
}

/** The context key `access` fills with who calls. */
type CallerKey<Options> = Options extends {
	readonly access: { readonly context: infer Filled };
}
	? {
			[Key in keyof Filled]: Filled[Key] extends "subject" ? Key : never;
		}[keyof Filled] &
			string
	: never;

type TeamAt<Options> = Options extends { readonly team: infer Declared }
	? Declared
	: never;
type MembersOf<Declared> = Declared extends {
	readonly members: infer Members extends AnyRepository;
}
	? Members
	: never;
type AccountsOf<Declared> = Declared extends {
	readonly accounts: infer Accounts;
}
	? Accounts
	: never;

/** The context of a use case of a team: the team of the call, and who calls. */
type TeamContext<Repository, Options> = {
	readonly [Key in CallerKey<Options>]: typeof OwnerId;
} & (TeamAt<Options> extends { readonly context: infer Key extends string }
	? { readonly [Name in Key]: IdField<Repository> }
	: unknown);

type RoleOf<Declared> = Declared extends { readonly roles: infer Roles }
	? keyof Roles & string
	: never;

/** `before` and `after` of a use case over a member, which run while the row of the team is held. */
interface TeamHooks<Declared, Input, Dependencies extends UseCaseCollection> {
	/** Repositories, use cases or environments the hooks use, by name. */
	readonly dependencies?: Dependencies;
	/** Runs once the caller may do it, before the write, with the member as stored; what it gives back is not read. */
	readonly before?: (args: {
		readonly input: Input;
		readonly entity: EntityInstanceOf<EntityOf<MembersOf<Declared>>>;
		readonly dependencies: DependencyFunctions<Dependencies>;
		readonly context: unknown;
	}) => unknown;
	/** Runs after the write, in the same transaction, with the member written. */
	readonly after?: (args: {
		readonly input: Input;
		readonly entity: EntityInstanceOf<EntityOf<MembersOf<Declared>>>;
		readonly dependencies: DependencyFunctions<Dependencies>;
		readonly context: unknown;
	}) => unknown;
	/** Exceptions (made by `exceptionOf`) the hooks may throw. */
	readonly throws?: readonly AnyExceptionClass[];
}

type InvitationsOf<Declared> = Declared extends {
	readonly invitations?: infer Invitations;
}
	? Extract<Invitations, AnyRepository>
	: never;

/** The hooks of the use cases of an invitation, which run while the row of the team is held. */
interface InvitationHooks<
	Input,
	Before,
	After,
	Dependencies extends UseCaseCollection,
> {
	/** Repositories, use cases or environments the hooks use, by name. */
	readonly dependencies?: Dependencies;
	/** Runs once the caller may do it, before the write; what it gives back is not read. */
	readonly before?: (
		args: {
			readonly input: Input;
			readonly dependencies: DependencyFunctions<Dependencies>;
			readonly context: unknown;
		} & Before,
	) => unknown;
	/** Runs after the write, in the same transaction, with what was written. */
	readonly after?: (args: {
		readonly input: Input;
		readonly entity: After;
		readonly dependencies: DependencyFunctions<Dependencies>;
		readonly context: unknown;
	}) => unknown;
	/** Exceptions (made by `exceptionOf`) the hooks may throw. */
	readonly throws?: readonly AnyExceptionClass[];
}

/** `teamInvite`: invites an email to the team of the call, with a role. Experimental. */
export type TeamInviteMaker = <
	Repository extends AnyRepository,
	const Options extends TeamOptions<Repository> & {
		/** The name of the job of the application that runs `teamInviteSend`. */
		readonly job: string;
		/**
		 * The life of the invitation, in seconds, from an hour to 30 days.
		 *
		 * @default 604800
		 */
		readonly expiresIn?: number;
	},
	const Declared,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options & { readonly team: Declared } & NoInfer<
			InvitationHooks<
				{ readonly email: string; readonly role: RoleOf<Declared> },
				unknown,
				EntityInstanceOf<EntityOf<InvitationsOf<Declared>>>,
				Dependencies
			>
		> & { readonly dependencies?: Dependencies },
) => StepsUseCaseConstructor<
	{
		readonly email: typeof Email;
		readonly role: EnumClass<RoleOf<TeamAt<Options>>[]>;
	},
	EntityResponse<InvitationsOf<TeamAt<Options>>, Options>,
	{ readonly repository: Repository } & Dependencies,
	TeamContext<Repository, Options>
>;

/** `teamInviteSend`: the run of the job of `teamInvite`, which makes the link and sends it. Experimental. */
export type TeamInviteSendMaker = <
	Repository extends AnyRepository,
	const Declared extends TeamOptions<Repository>["team"],
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Omit<StdUseCaseOptions, "route"> & {
		/** The team, with `invitations`. */
		readonly team: Declared;
		/** The mail service, as `Mail` of `@afora/mail`. */
		readonly mail: ServiceDeclaration<EmailLinkMailer>;
		/** The page the link opens, which gets the token after `#token=`: an absolute URL, or the variable that holds it. */
		readonly url: string | { readonly env: string };
		readonly from?: string;
		/** The subject, which may have the placeholders of `text` but `{link}`. */
		readonly subject?: string;
		/**
		 * The text of the message, with `{link}` where the link goes. `{role}`,
		 * `{team.<key>}` and `{inviter.<key>}` say the role, and what a key of the
		 * tenant or of the account that invites holds, on one line and with no
		 * address that becomes a link.
		 */
		readonly text?: string;
		readonly route?: never;
	} & StdNoHookOptions,
) => StepsUseCaseConstructor<
	{ readonly invitationId: IdField<InvitationsOf<Declared>> },
	{ readonly done: typeof BooleanProperty },
	{ readonly repository: Repository }
>;

/** `teamInvitations`: a page of the open invitations of the caller, whose email is proven. Experimental. */
export type TeamInvitationsMaker = <
	Repository extends AnyRepository,
	const Options extends Omit<TeamOptions<Repository>, "as"> & StdNoHookOptions,
	const Shown extends KeyOf<Repository> = never,
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options & {
		/** The keys of the team that who is invited sees, as its name, under `team`. The repository then needs `findMany`. */
		readonly show?: readonly Shown[];
	},
) => StepsUseCaseConstructor<
	{
		readonly limit: OptionalProperty<typeof Integer>;
		readonly after: OptionalProperty<typeof StringProperty>;
	},
	{
		readonly items: IBlueprintList<
			IBlueprint<
				{
					readonly id: IdField<InvitationsOf<TeamAt<Options>>>;
					readonly teamId: IdField<Repository>;
					readonly role: typeof StringProperty;
					readonly expiresAt: typeof DateTime;
				} & ([Shown] extends [never]
					? unknown
					: {
							readonly team: IBlueprint<{
								readonly [Key in Shown]: FieldAt<Props<Repository>, Key>;
							}>;
						})
			>
		>;
		readonly next: OptionalProperty<typeof StringProperty>;
	},
	{ readonly repository: Repository },
	{ readonly [Key in CallerKey<Options>]: typeof OwnerId }
>;

/** `teamJoin`: accepts an invitation, with the token of its link or, for a proven email, its id. Experimental. */
export type TeamJoinMaker = <
	Repository extends AnyRepository,
	const Options extends TeamOptions<Repository>,
	const Declared,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options & { readonly team: Declared } & NoInfer<
			InvitationHooks<
				{ readonly token?: string; readonly id?: string | number },
				{
					/** The invitation, with its team and role. */
					readonly entity: EntityInstanceOf<EntityOf<InvitationsOf<Declared>>>;
				},
				EntityInstanceOf<EntityOf<MembersOf<Declared>>>,
				Dependencies
			>
		> & { readonly dependencies?: Dependencies },
) => StepsUseCaseConstructor<
	TeamAt<Options> extends { readonly verified?: infer Verified }
		? [Extract<Verified, string>] extends [never]
			? { readonly token: typeof StringProperty }
			: {
					readonly token: OptionalProperty<typeof StringProperty>;
					readonly id: OptionalProperty<
						IdField<InvitationsOf<TeamAt<Options>>> & AnyPropertyConstructor
					>;
				}
		: never,
	EntityResponse<MembersOf<TeamAt<Options>>, Options>,
	{ readonly repository: Repository } & Dependencies,
	{ readonly [Key in CallerKey<Options>]: typeof OwnerId }
>;

/** `teamCreate`: makes a team and its first owner, who calls. Experimental. */
export type TeamCreateMaker = <
	Repository extends AnyRepository,
	const Options extends TeamOptions<Repository> &
		Omit<StdCreateOptions<Repository>, "owner" | "access"> &
		StdComputedOption<Repository>,
	const Omitted extends KeyOf<Repository> = never,
	const Values = None,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "create" | "findById">,
	options: Options &
		Hookable<
			Repository,
			CreateInput<Repository, Shape<Omitted, Values, undefined>, never>,
			Omitted,
			Values,
			undefined,
			Dependencies,
			false,
			true
		>,
) => StepsUseCaseConstructor<
	CreateInput<Repository, Options>,
	EntityResponse<Repository, Options>,
	{ readonly repository: Repository } & Dependencies,
	{ readonly [Key in CallerKey<Options>]: typeof OwnerId }
>;

/** `teamRole`: gives a member of the team of the call another role. Experimental. */
export type TeamRoleMaker = <
	Repository extends AnyRepository,
	const Options extends TeamOptions<Repository>,
	const Declared,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options & { readonly team: Declared } & NoInfer<
			TeamHooks<
				Declared,
				{ readonly memberId: string | number; readonly role: RoleOf<Declared> },
				Dependencies
			>
		> & { readonly dependencies?: Dependencies },
) => StepsUseCaseConstructor<
	{
		readonly memberId: IdField<AccountsOf<TeamAt<Options>>>;
		readonly role: EnumClass<RoleOf<TeamAt<Options>>[]>;
	},
	EntityResponse<MembersOf<TeamAt<Options>>, Options>,
	{ readonly repository: Repository } & Dependencies,
	TeamContext<Repository, Options>
>;

/** `teamRemove`: removes a member of the team of the call, or lets the caller leave it. Experimental. */
export type TeamRemoveMaker = <
	Repository extends AnyRepository,
	const Options extends TeamOptions<Repository>,
	const Declared,
	const Dependencies extends UseCaseCollection = None,
>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options: Options & { readonly team: Declared } & NoInfer<
			TeamHooks<Declared, { readonly memberId: string | number }, Dependencies>
		> & { readonly dependencies?: Dependencies },
) => StepsUseCaseConstructor<
	{ readonly memberId: IdField<AccountsOf<TeamAt<Options>>> },
	EntityResponse<MembersOf<TeamAt<Options>>, Options>,
	{ readonly repository: Repository } & Dependencies,
	TeamContext<Repository, Options>
>;

/** The options of `export`: those of `list` that say what it matches, and the file. @experimental */
export interface StdExportOptions<Repository>
	extends Omit<StdListOptions<Repository>, "maxLimit">,
		TransferFileOptions {
	/**
	 * The columns of the file, in order: keys of the entity, or their names in
	 * an input (`authorId` for an entity held as `author`). The caller chooses
	 * none. A sensitive or encrypted key, or one that holds such a value, is
	 * refused.
	 */
	readonly columns: readonly (KeyOf<Repository> | `${string}Id`)[];
	/**
	 * The rows of a file that is answered at once; above it the file is made
	 * by the job `job`, and without one the call is refused.
	 *
	 * @default 1000
	 */
	readonly inlineRows?: number;
	/** The job of the application that runs `exportRun`. */
	readonly job?: string;
	/** A storage, as `Storage` of `@afora/storage`: needed with `job`. */
	readonly storage?: ServiceDeclaration<TransferStorage>;
	/** Who a file belongs to, when it is not the `owner`: a context key with the id of the caller. */
	readonly requester?: { readonly context: string };
}

/** The format of the file of `export` and `import`. */
interface TransferFileOptions {
	/** `"csv"` (RFC 4180, UTF-8) or `"jsonl"`, one JSON object a line. Defaults to `"csv"`. */
	readonly format?: "csv" | "jsonl";
	/** What separates the cells of a CSV. Defaults to `","`. */
	readonly delimiter?: "," | ";" | "\t" | "|";
}

type TransferContext<Repository, Options> = Options extends {
	readonly requester: { readonly context: infer Name extends string };
}
	? (OwnerContext<Repository, Options> extends infer Context extends object
			? Context
			: unknown) & { readonly [Key in Name]: typeof StringProperty }
	: OwnerContext<Repository, Options>;

type ExportInput<Repository, Options> = ([WhereKeys<Options>] extends [never]
	? unknown
	: {
			readonly [Key in WhereKeys<Options> & KeyOf<Repository>]: FieldAt<
				Props<Repository>,
				Key
			>;
		}) &
	FilterInput<Repository, Options> &
	SearchInput<Options> &
	IBlueprintCollection;

/** `export`: for a repository with `findCursor`. @experimental */
export type ExportMaker = <
	Repository extends AnyRepository,
	const Options extends StdExportOptions<Repository> & StdNoHookOptions,
>(
	repository: Repository & UseCaseTarget<Repository, "findCursor">,
	options: Options,
) => StepsUseCaseConstructor<
	ExportInput<Repository, Options>,
	{
		readonly status: typeof StringProperty;
		readonly id: OptionalProperty<typeof StringProperty>;
		readonly filename: OptionalProperty<typeof StringProperty>;
		readonly contentType: OptionalProperty<typeof StringProperty>;
		readonly content: OptionalProperty<typeof StringProperty>;
		readonly rows: OptionalProperty<typeof Integer>;
	},
	{ readonly repository: Repository },
	TransferContext<Repository, Options>
>;

type TransferRunUseCase<Repository extends AnyRepository> =
	StepsUseCaseConstructor<
		{ readonly transfer: typeof StringProperty },
		{ readonly done: typeof BooleanProperty },
		{ readonly repository: Repository }
	>;

/** `exportRun`: the run of the job of `export`. @experimental */
export type ExportRunMaker = <Repository extends AnyRepository>(
	repository: Repository & UseCaseTarget<Repository, "findCursor">,
	options: Omit<StdUseCaseOptions, "route"> &
		TransferFileOptions & {
			readonly storage: ServiceDeclaration<TransferStorage>;
			/** The order of the rows; newest first by default, as `export`. */
			readonly orderBy?: StdListOptions<Repository>["orderBy"];
			/** A file of more rows is not made. Defaults to 100 000. */
			readonly maxRows?: number;
			/** Nor one of more characters. Defaults to 50 million. */
			readonly maxBytes?: number;
			/** For how many seconds the file and its link are given. Defaults to 3600. */
			readonly expiresIn?: number;
			readonly route?: never;
		} & StdNoHookOptions,
) => TransferRunUseCase<Repository>;

/**
 * The options of `import` and of `importRun`, which takes the same ones: the
 * file, and those of `create` that each row is created by. @experimental
 */
export type StdImportOptions<Repository> = Omit<
	StdCreateOptions<Repository>,
	"as" | "after"
> &
	StdComputedOption<Repository> &
	TransferFileOptions & {
		/** The keys of the input of `create` a file may give. */
		readonly columns: readonly (KeyOf<Repository> | `${string}Id`)[];
		/** `"all"` stores nothing when a row is refused; `"valid"` stores the others. Defaults to `"all"`. */
		readonly mode?: "all" | "valid";
		/** The rows stored at once; above it they are stored by the job `job`, and without one the file is refused. Defaults to 1000. */
		readonly inlineRows?: number;
		/** The most rows of a file. Defaults to 10 000. */
		readonly maxRows?: number;
		/** The most bytes of a file. Defaults to 1 000 000. */
		readonly maxBytes?: number;
		/** The most characters of a cell. Defaults to 10 000. */
		readonly maxCellLength?: number;
		/** The most refused rows told. Defaults to 100. */
		readonly maxIssues?: number;
		/** The job of the application that runs `importRun`. */
		readonly job?: string;
		/** A storage, as `Storage` of `@afora/storage`: needed with `job`. */
		readonly storage?: ServiceDeclaration<TransferStorage>;
		/** Who an import belongs to, when it is not the `owner`. */
		readonly requester?: { readonly context: string };
	};

/** The issues of an import, one per row and column. */
type TransferIssuesField = IBlueprintList<
	IBlueprint<{
		readonly row: typeof Integer;
		readonly column: OptionalProperty<typeof StringProperty>;
		readonly code: typeof StringProperty;
		readonly message: typeof StringProperty;
	}>,
	true
>;

type TransferReportFields = {
	readonly status: typeof StringProperty;
	readonly id: OptionalProperty<typeof StringProperty>;
	readonly rows: OptionalProperty<typeof Integer>;
	readonly stored: OptionalProperty<typeof Integer>;
	readonly failed: OptionalProperty<typeof Integer>;
	readonly issues: TransferIssuesField;
	readonly truncated: OptionalProperty<typeof BooleanProperty>;
};

/** `import`: for a repository with `create`. @experimental */
export type ImportMaker = <
	Repository extends AnyRepository,
	const Options extends StdImportOptions<Repository>,
>(
	repository: Repository & UseCaseTarget<Repository, "create">,
	options: Options,
) => StepsUseCaseConstructor<
	{ readonly content: typeof StringProperty },
	TransferReportFields,
	{ readonly repository: Repository },
	TransferContext<Repository, Options>
>;

/** `importRun`: the run of the job of `import`. @experimental */
export type ImportRunMaker = <Repository extends AnyRepository>(
	repository: Repository & UseCaseTarget<Repository, "create">,
	options: StdImportOptions<Repository> & {
		readonly storage: ServiceDeclaration<TransferStorage>;
		readonly route?: never;
	},
) => TransferRunUseCase<Repository>;

/** `transferStatus`: the state of a transfer, for who asked for it. @experimental */
export type TransferStatusMaker = <
	Repository extends AnyRepository,
	const Options extends Omit<StdUseCaseOptions, "idempotent"> &
		StdOwnerOption<Repository> & {
			readonly storage: ServiceDeclaration<TransferStorage>;
			readonly requester?: { readonly context: string };
		} & StdNoHookOptions,
>(
	repository: Repository,
	options: Options,
) => StepsUseCaseConstructor<
	{ readonly id: typeof StringProperty },
	{
		readonly id: typeof StringProperty;
		readonly kind: typeof StringProperty;
		readonly status: typeof StringProperty;
		readonly rows: typeof Integer;
		readonly total: OptionalProperty<typeof Integer>;
		readonly stored: OptionalProperty<typeof Integer>;
		readonly failed: OptionalProperty<typeof Integer>;
		readonly issues: TransferIssuesField;
		readonly truncated: OptionalProperty<typeof BooleanProperty>;
		readonly error: OptionalProperty<typeof StringProperty>;
		readonly filename: OptionalProperty<typeof StringProperty>;
		readonly contentType: OptionalProperty<typeof StringProperty>;
		readonly url: OptionalProperty<typeof StringProperty>;
		readonly content: OptionalProperty<typeof StringProperty>;
		readonly expiresAt: OptionalProperty<typeof StringProperty>;
	},
	{ readonly repository: Repository },
	TransferContext<Repository, Options>
>;

/**
 * The standard use cases, by name: what the `useCases` of `commandOf` gets
 * to pick from, each called with a repository and its options.
 */
export interface StdUseCaseContext {
	readonly create: CreateMaker;
	readonly get: GetMaker;
	readonly list: ListMaker;
	readonly update: UpdateMaker;
	readonly delete: DeleteMaker;
	readonly restore: RestoreMaker;
	/** @experimental */
	readonly search: SearchMaker;
	/** @experimental */
	readonly report: ReportMaker;
	readonly export: ExportMaker;
	readonly exportRun: ExportRunMaker;
	readonly import: ImportMaker;
	readonly importRun: ImportRunMaker;
	readonly transferStatus: TransferStatusMaker;
	readonly publish: PublishMaker;
	readonly unpublish: PublishMaker;
	readonly archive: ArchiveMaker;
	readonly unarchive: ArchiveMaker;
	readonly tag: TagMaker;
	readonly untag: TagMaker;
	readonly register: RegisterMaker;
	readonly login: LoginMaker;
	readonly changePassword: ChangePasswordMaker;
	readonly refresh: RefreshMaker;
	readonly logout: LogoutMaker;
	readonly sessionList: SessionListMaker;
	readonly sessionRevoke: SessionRevokeMaker;
	readonly sessionRevokeAll: SessionRevokeAllMaker;
	readonly loginVerify: LoginVerifyMaker;
	readonly totpStart: TotpStartMaker;
	readonly totpConfirm: TotpConfirmMaker;
	readonly totpStop: TotpStopMaker;
	readonly totpRecovery: TotpRecoveryMaker;
	readonly emailLinkStart: EmailLinkStartMaker;
	readonly emailLinkSend: EmailLinkSendMaker;
	readonly emailLinkFinish: EmailLinkFinishMaker;
	readonly oauthStart: OAuthStartMaker;
	readonly oauthCallback: OAuthCallbackMaker;
	readonly oauthLinkStart: OAuthLinkStartMaker;
	readonly oauthLink: OAuthLinkMaker;
	readonly passwordResetStart: PasswordResetStartMaker;
	readonly passwordResetSend: PasswordResetSendMaker;
	readonly passwordResetFinish: PasswordResetFinishMaker;
	readonly emailVerifyStart: EmailVerifyStartMaker;
	readonly emailVerifySend: EmailVerifySendMaker;
	readonly emailVerifyFinish: EmailVerifyFinishMaker;
	readonly changeEmail: ChangeEmailMaker;
	readonly apiKeyCreate: ApiKeyCreateMaker;
	readonly apiKeyRevoke: ApiKeyRevokeMaker;
	readonly teamCreate: TeamCreateMaker;
	readonly teamInvite: TeamInviteMaker;
	readonly teamInviteSend: TeamInviteSendMaker;
	readonly teamInvitations: TeamInvitationsMaker;
	readonly teamJoin: TeamJoinMaker;
	readonly teamRole: TeamRoleMaker;
	readonly teamRemove: TeamRemoveMaker;
	/** @experimental */
	readonly auditOf: AuditOfMaker;
	/** @experimental */
	readonly auditLog: AuditLogMaker;
}

/** The plugins of `StdUseCases`, by name. */
export type StdUseCasePlugins = {
	readonly [Name in keyof StdUseCaseContext]: IUseCasePlugin<
		Name,
		StdUseCaseContext[Name]
	>;
};

/** The operations `resourceOf` can give. */
export type ResourceAction = "create" | "get" | "list" | "update" | "delete";

/** The use cases of `resourceOf`, by operation: the standard ones, with no option but their route and access. */
export interface ResourceUseCases<Repository extends AnyRepository> {
	readonly create: EntityUseCase<
		Repository,
		None,
		CreateInput<Repository, None>
	>;
	readonly get: EntityUseCase<Repository, None, ById<Repository>>;
	readonly list: StepsUseCaseConstructor<
		{
			readonly limit: OptionalProperty<typeof Integer>;
			readonly offset: OptionalProperty<typeof Integer>;
		},
		{
			readonly items: IBlueprintList<EntityOf<Repository>>;
			readonly total: typeof Integer;
			readonly limit: typeof Integer;
			readonly offset: typeof Integer;
		},
		{ readonly repository: Repository }
	>;
	readonly update: EntityUseCase<
		Repository,
		None,
		Expected<Repository, UpdateInput<Repository>>
	>;
	readonly delete: EntityUseCase<
		Repository,
		None,
		Expected<Repository, ById<Repository>>
	>;
}

/** The use cases a standard formula gives, by the name of their plugin, as `resourceOf` types them. */
interface FormulaPluginUseCases<Repository extends AnyRepository> {
	readonly publish: ChangedById<Repository, "publish">;
	readonly unpublish: ChangedById<Repository, "unpublish">;
	readonly archive: ChangedById<Repository, "archive">;
	readonly unarchive: ChangedById<Repository, "unarchive">;
	readonly tag: EntityUseCase<
		Repository,
		FormulaAdded<Repository, "tag">,
		TagInput<Repository>
	>;
	readonly untag: EntityUseCase<
		Repository,
		FormulaAdded<Repository, "untag">,
		TagInput<Repository>
	>;
	readonly restore: EntityUseCase<
		Repository,
		FormulaAdded<Repository, "restore">,
		Expected<Repository, ById<Repository>>
	>;
	// Whether the formula asks for `excerpts`, and for an owner, is not in its types.
	readonly search: StepsUseCaseConstructor<
		SearchInputFields,
		SearchResponse<Repository, None> & {
			readonly excerpts: OptionalBlueprintList<
				IBlueprintList<IBlueprint<ExcerptFields<Repository>>>
			>;
		},
		{ readonly repository: Repository },
		// biome-ignore lint/suspicious/noExplicitAny: loose on purpose
		any
	>;
	// What `values` of the formula fills is not in its types.
	readonly register: StepsUseCaseConstructor<
		// biome-ignore lint/suspicious/noExplicitAny: loose on purpose
		any,
		EntityResponse<Repository, None>,
		{ readonly repository: Repository },
		OwnerContext<Repository, FormulaAdded<Repository, "register">>
	>;
	readonly login: StepsUseCaseConstructor<
		{
			readonly email: FieldAt<Props<Repository>, "email">;
			readonly password: typeof StringProperty;
		},
		EntityResponse<Repository, None> & TokensResponse,
		{ readonly repository: Repository },
		OwnerContext<Repository, None>
	>;
	readonly refresh: StepsUseCaseConstructor<
		{ readonly refreshToken: typeof StringProperty },
		TokensResponse,
		{ readonly repository: Repository },
		OwnerContext<Repository, None>
	>;
	readonly logout: StepsUseCaseConstructor<
		None,
		TokensResponse,
		None,
		OwnerContext<Repository, None>
	>;
	readonly changePassword: EntityUseCase<
		Repository,
		{ readonly owner: { readonly key: "id"; readonly context: "userId" } },
		ChangePasswordInput<Repository>
	>;
}

interface TokensResponse extends IBlueprintCollection {
	readonly token: typeof StringProperty;
	readonly refreshToken: typeof StringProperty;
}

/** The options the formulas of the entity add to the use case `Name` of one of them. */
type FormulaAdded<Repository extends AnyRepository, Name> =
	FormulaOptionsOf<EntityOfRepository<Repository>, Name> extends infer Options
		? [Options] extends [never]
			? None
			: Options
		: never;

/** A use case of a formula that takes the id of the entity it changes. */
type ChangedById<Repository extends AnyRepository, Name> = EntityUseCase<
	Repository,
	FormulaAdded<Repository, Name>,
	ById<Repository>
>;

/** The name of a use case plugin, given itself or by name. */
type PluginNameOf<Plugin> = Plugin extends string
	? Plugin
	: Plugin extends { readonly name: infer Name }
		? Name
		: never;

type FormulasOfRepository<Repository> = FormulaUseCasesOf<
	EntityOfRepository<Repository>
>;

/** A function of each use case given, for the intersection of what the formulas give. */
type ServedByFormula<
	Repository extends AnyRepository,
	UseCases,
> = UseCases extends unknown
	? (
			served: {
				readonly [Operation in keyof UseCases]: PluginNameOf<
					UseCases[Operation]
				> extends infer Name extends keyof FormulaPluginUseCases<Repository>
					? FormulaPluginUseCases<Repository>[Name]
					: AnyUseCaseClass;
			},
		) => void
	: never;

/**
 * The use cases `resourceOf` gives for the formulas of the entity, by
 * operation: nothing for an entity without any.
 */
type FormulaOperations<Repository extends AnyRepository> = [
	FormulasOfRepository<Repository>,
] extends [never]
	? unknown
	: ServedByFormula<Repository, FormulasOfRepository<Repository>> extends (
				served: infer Served,
			) => void
		? Served
		: never;

/** The names of those use cases. @experimental */
export type FormulaOperationName<Repository> =
	FormulasOfRepository<Repository> extends infer UseCases
		? UseCases extends unknown
			? Extract<keyof UseCases, string>
			: never
		: never;

/** A resource of a standard operation with `Options`, those the formulas of its entity add. */
type OperationWith<
	Repository extends AnyRepository,
	Action,
	Options,
> = Action extends "create"
	? EntityUseCase<Repository, Options, CreateInput<Repository, Options>>
	: Action extends "get"
		? EntityUseCase<Repository, Options, ById<Repository>>
		: Action extends "update"
			? EntityUseCase<
					Repository,
					Options,
					Expected<Repository, UpdateInput<Repository>>
				>
			: Action extends "delete"
				? EntityUseCase<
						Repository,
						Options,
						Expected<Repository, ById<Repository>>
					>
				: StepsUseCaseConstructor<
						ListInput<Repository, Options>,
						{
							readonly items: IBlueprintList<EntityOf<Repository>>;
							readonly total: typeof Integer;
							readonly limit: typeof Integer;
							readonly offset: typeof Integer;
						},
						{ readonly repository: Repository },
						OwnerContext<Repository, Options>
					>;

/** Whether the keys `Options` name are known: `owner: { key: string }` could be any. */
type NamesItsKeys<Options> = string extends
	| LeftOut<Options>
	| WhereKeys<Options>
	? false
	: true;

/** An operation whose input and response are not known; `Context` is what it reads of the caller. */
type LooseUseCase<
	Repository extends AnyRepository,
	Context extends IBlueprintCollection | undefined,
> = StepsUseCaseConstructor<
	// biome-ignore lint/suspicious/noExplicitAny: loose on purpose
	any,
	// biome-ignore lint/suspicious/noExplicitAny: loose on purpose
	any,
	{ readonly repository: Repository },
	Context
>;

/**
 * The standard operations of a resource over an entity with formulas: with the
 * options they add, and any use case where the types cannot tell them, since a
 * loose input is better than a wrong one.
 */
type OperationsWithFormulas<
	Repository extends AnyRepository,
	Actions extends ResourceAction,
> = {
	readonly [Action in Actions]: FormulaOptionsOf<
		EntityOfRepository<Repository>,
		Action
	> extends infer Options
		? [Options] extends [never]
			? ResourceUseCases<Repository>[Action]
			: [Options] extends [UnknownFormulaOptions]
				? LooseUseCase<Repository, IBlueprintCollection>
				: NamesItsKeys<Options> extends true
					? OperationWith<Repository, Action, Options>
					: LooseUseCase<Repository, OwnerContext<Repository, Options>>
		: never;
};

/** The use cases `resourceOf` gives, those of the formulas of the entity included, by operation. @experimental */
export type ResourceOperations<
	Repository extends AnyRepository,
	Actions extends ResourceAction,
> =
	EntityOfRepository<Repository> extends {
		readonly [EntityFormulas]: readonly unknown[];
	}
		? OperationsWithFormulas<Repository, Actions> &
				FormulaOperations<Repository>
		: Pick<ResourceUseCases<Repository>, Actions>;

/** What `names` of `resourceOf` takes: an operation, and its name in the command. @experimental */
export type ResourceNames<Operation extends string> = {
	readonly [Name in Operation]?: string;
};

/** `Operations` by the names a command has them as. @experimental */
export type NamedOperations<Operations, Names> = [keyof Names] extends [never]
	? Operations
	: {
			readonly [Operation in keyof Operations as Operation extends keyof Names
				? Names[Operation] extends string
					? Names[Operation]
					: Operation
				: Operation]: Operations[Operation];
		};

/** The options of `resourceOf`. */
export interface ResourceOptions<
	Actions extends readonly ResourceAction[] = readonly ResourceAction[],
	Given extends string = never,
> {
	/** The path of the collection, e.g. `"/posts"`; one entity is at `{path}/{id}`. */
	readonly path: string;
	/** The operations to give; all five by default. Each needs its repository action. */
	readonly actions?: Actions;
	/**
	 * Who may call: one declaration for every operation, or one per operation
	 * (`{ create: { scopes: ["posts:write"] }, get: { public: true } }`; an
	 * operation left out declares none). The use cases of the formulas of the
	 * entity are operations too: an entry wins over the access of the formula,
	 * and one is required where the formula has none.
	 */
	readonly access?:
		| AccessDeclaration
		| { readonly [Action in ResourceAction | Given]?: AccessDeclaration };
	/**
	 * What the command calls an operation, by operation: `{ publish: "publishPage" }`
	 * for a command with two resources that have it. `access` names it as the
	 * resource does.
	 *
	 * @experimental
	 */
	readonly names?: ResourceNames<ResourceAction | Given>;
	/**
	 * The use cases and the functions that `replace`, `before` and `after` of
	 * the formulas of the entity name, by that name. An entity names one here
	 * when the use case needs the repository of the entity itself.
	 *
	 * @experimental
	 */
	readonly useCases?: Readonly<
		Record<string, AnyUseCaseClass | FormulaHookFunction | FormulaReplacing>
	>;
}
