import type { TString } from "typebox";
import type {
	BlueprintField,
	BlueprintInput,
	BlueprintValue,
	IBlueprint,
	IBlueprintCollection,
	JoinedProperties,
} from "../../blueprint/types/blueprint.interface";
import type {
	EntityFormulaContext,
	FormulaEntry,
	FormulasOption,
	IFormulaCatalog,
	WithFormulaPlugins,
	WithFormulas,
} from "../../formula/types/formula.interface";
import type { ParseResult } from "../../parse/types/parse.interface";
import type { EntityPresentation } from "../../presentation/types/presentation.interface";
import type { PropertyClass } from "../../property/property";
import type {
	AnyRecordPlugin,
	ContextPluginKey,
	IRecordPluginCatalog,
	PluginDerivedKey,
	PluginMembers,
	PluginSensitiveKey,
	PluginUniqueKey,
	RecordDerivedKeys,
	WithPluginProperties,
} from "../../record/types/plugin.interface";
import type {
	DerivedInput,
	MarkedUniqueKey,
	RecordChanges,
	RecordDeriveOption,
	RecordKey,
	RecordOptions,
	RecordSettings,
} from "../../record/types/record.interface";
import type { StandardSchemaV1 } from "../../standard/standard-schema";
import type { Kind } from "../../symbols/kind";
import type {
	AbstractEntity,
	EntityIdStrategy,
	EntityUniqueKeys,
} from "../abstract-entity";
import type { EntityClassBrand, EntityEvents } from "../event";
import type { EntityVersion } from "../version";
import type {
	IdentityWithId,
	IdStrategy,
	RequiredIdInput,
} from "./id.interface";

/** The keys every entity has, which its blueprint cannot declare. */
export type EntityIdentityKey = "id" | "createdAt" | "updatedAt" | "deletedAt";

/**
 * The fields of the identity of an entity: `id` and `createdAt` always hold a
 * value, `updatedAt` and `deletedAt` are optional.
 */
export type IEntityIdentity = {
	readonly [Key in EntityIdentityKey]: BlueprintField;
};

/** The identity key a versioned entity adds: `version`, a positive integer. */
export type IEntityVersion = { readonly version: typeof EntityVersion };

/** `Identity`, with `version` when `Versioned` is `true`. */
export type VersionedIdentity<
	Identity extends IEntityIdentity,
	Versioned extends boolean,
> = Versioned extends true ? Identity & IEntityVersion : Identity;

/** What an entity builder needs: the identity fields, and how to make an id and a timestamp. */
export interface EntityBuilderSettings<
	Identity extends IEntityIdentity,
	Catalogs extends readonly IRecordPluginCatalog[] = [],
	Formulas = Record<never, never>,
> {
	/** The blueprint of `id`, `createdAt`, `updatedAt` and `deletedAt`. */
	readonly identity: IBlueprint<Identity>;
	/**
	 * A new id, as `id` accepts it; the `id` option of an entity (an
	 * `IdStrategy`) replaces both.
	 */
	readonly generateId: () => string;
	/** The current date and time, as the timestamps accept it. */
	readonly now: () => string;
	/**
	 * The field of `expiresAt`, a date and time, which entities declared with
	 * `expires: { after }` get; without it such a declaration throws.
	 */
	readonly expiresAt?: ExpiresAtField;
	/**
	 * Catalogs of plugins, made by `recordPluginCatalogOf`, that
	 * `options.plugins` picks from, as `(ctx) => [ctx.publishable]`.
	 */
	readonly plugins?: Catalogs;
	/**
	 * The catalog of formulas, made by `formulaCatalogOf`, that
	 * `options.formulas` picks from, as `(ctx) => [ctx.publishable]`.
	 *
	 * @experimental
	 */
	readonly formulas?: IFormulaCatalog<Formulas>;
}

/** The fields of an entity: those of its identity, then those of its blueprint. */
export type EntityProperties<
	Identity extends IEntityIdentity,
	Properties extends IBlueprintCollection,
> = JoinedProperties<
	readonly [
		{ readonly properties: Identity },
		{ readonly properties: Properties },
	]
>;

/**
 * What an entity is built from: the input of its blueprint, and, optionally,
 * its identity, e.g. when loaded from a database. A missing `id` is
 * generated, and a missing `createdAt` is now.
 */
export type EntityInput<
	Identity extends IEntityIdentity,
	Properties extends IBlueprintCollection,
> = BlueprintInput<Properties> & Partial<BlueprintInput<Identity>>;

/** What `entityOf` takes, after the blueprint, to describe its keys. */
export type EntityOptions<
	Properties extends IBlueprintCollection,
	Change extends
		readonly RecordKey<Properties>[] = readonly RecordKey<Properties>[],
	Unique extends
		readonly RecordKey<Properties>[] = readonly RecordKey<Properties>[],
	Plugins extends readonly AnyRecordPlugin[] = readonly AnyRecordPlugin[],
	Context = unknown,
	Sensitive extends
		readonly RecordKey<Properties>[] = readonly RecordKey<Properties>[],
	Expires extends EntityExpires<RecordKey<Properties>> | undefined =
		| EntityExpires<RecordKey<Properties>>
		| undefined,
> = RecordOptions<Properties, Change, Unique, Plugins, Context, Sensitive> &
	EntityEvents &
	EntityStorageOptions<RecordKey<Properties>, Expires> &
	EntityEncryptionOptions &
	EntityIdOptions;

/** The formulas of an entity. */
export interface EntityFormulasOption<
	Applied extends readonly FormulaEntry[],
	Context,
> {
	/**
	 * Formulas made by `formulaOf`, or a function picking them from those of
	 * the builder's catalog, as `(ctx) => [ctx.publishable]`: each gives the
	 * entity its record plugins, and `resourceOf`, the repositories and the
	 * application the rest of what the behavior needs. `{ use, without }`
	 * leaves parts out.
	 *
	 * @experimental
	 */
	readonly formulas?: FormulasOption<Applied, Context>;
}

/** How an entity gets its id. */
export interface EntityIdOptions<
	Id extends IdStrategy | undefined = IdStrategy,
> {
	/**
	 * The id of the entity, made by `idOf` (or `Uuid`, `Key` of `std`): its
	 * property replaces the `id` of the identity, and its `generate` the
	 * generator of the builder; without one, the input must hold the id.
	 */
	readonly id?: Id;
}

/** How an entity is stored: optimistic concurrency and expiry. */
export interface EntityStorageOptions<
	Key extends string = string,
	Expires extends EntityExpires<Key> | undefined =
		| EntityExpires<Key>
		| undefined,
> {
	/**
	 * How it is shown: data for interfaces only, checked against its keys. It
	 * opens no access and hides nothing; `presentationOf` gives it with its
	 * defaults.
	 *
	 * @experimental
	 */
	readonly presentation?: EntityPresentation;
	/**
	 * Adds a `version` identity key (1 when created) that the `update` of its
	 * repository checks and increments, throwing `RepositoryConcurrencyConflict`
	 * when the stored one differs: optimistic concurrency.
	 */
	readonly versioned?: boolean;
	/**
	 * When records of the entity expire, which reads then leave out:
	 * `{ after: { days: 400 } }` from `createdAt`, kept in an `expiresAt`
	 * identity key, or `{ at: "until" }`, the date held by a key of the
	 * blueprint. A record with no date never expires.
	 */
	readonly expires?: Expires;
	/**
	 * The version of the stored shape of the entity, 1 when absent. When set,
	 * every write stores it in each row under `SCHEMA_VERSION_KEY`, and reads
	 * bring older rows up to it with `upgrade` before parsing them.
	 */
	readonly schemaVersion?: number;
	/**
	 * The steps that bring a stored row from the version before each key up
	 * to that key: `{ 2: (data) => ({ ...data, slug: data.path }) }`. Each
	 * gets the raw stored data, without the version key.
	 */
	readonly upgrade?: EntityUpgrades;
	/**
	 * The names the entity had before (its `name` option), so a backfill
	 * (`app.migrate`) moves their rows to the current name, and `start()`
	 * accepts the rename.
	 */
	readonly previousNames?: readonly string[];
}

/** What of an entity is stored encrypted. */
interface EntityEncryptionOptions<
	Encrypted extends readonly string[] = readonly string[],
> {
	/**
	 * The keys whose values are encrypted before they reach the store, by the
	 * `cipher` of the runtime, and opened when read; those of its plugins too.
	 * They are `sensitive` as well. The store cannot read them, so they take
	 * no `where`, order, index or increment. Needs `name`, which the values are
	 * bound to.
	 *
	 * @experimental
	 */
	readonly encrypted?: Encrypted;
	/**
	 * Those of `encrypted` that may still be stored in clear, while a table is
	 * moved: they are read as they are, and written encrypted. Without it a
	 * value in clear is refused. Take it out once
	 * `app.migrate({ mode: "apply" })` has rewritten the rows.
	 *
	 * @experimental
	 */
	readonly acceptPlain?: readonly NoInfer<Encrypted[number]>[];
}

/** A step of `upgrade`: the stored data of a version, as the next one. */
export type EntityUpgrade = (
	data: Readonly<Record<string, unknown>>,
) => Record<string, unknown>;

/** The `upgrade` steps of an entity, keyed by the version each one reaches. */
export interface EntityUpgrades {
	readonly [version: number]: EntityUpgrade;
}

/** A duration, e.g. `{ days: 400 }`. */
export interface EntityDuration {
	readonly days?: number;
	readonly hours?: number;
	readonly minutes?: number;
	readonly seconds?: number;
}

/**
 * `after` a duration from `createdAt` (stored as `expiresAt`), or `at` the
 * date held by a key of the blueprint, `Key`.
 */
export type EntityExpires<Key extends string = string> =
	| { readonly after: EntityDuration }
	| { readonly at: Key };

/**
 * The field `expiresAt` of the entities that expire `after` a duration: a
 * required date and time, as `createdAt`.
 */
export type ExpiresAtField = PropertyClass<TString, string>;

/** `Identity`, with `expiresAt` when `Expires` is `{ after }`. */
export type ExpiringIdentity<
	Identity extends IEntityIdentity,
	Expires,
> = Expires extends { readonly after: EntityDuration }
	? Identity & { readonly expiresAt: ExpiresAtField }
	: Identity;

/** What `entityOf` stores under `EntitySettings`. */
export interface EntityStorageSettings {
	readonly versioned: boolean;
	readonly expires?: EntityExpires;
	/** Whether `schemaVersion` was declared, so rows carry the version key. */
	readonly schemaVersioned: boolean;
	/** `schemaVersion`, 1 when absent. */
	readonly schemaVersion: number;
	readonly upgrade: EntityUpgrades;
	readonly previousNames: readonly string[];
	/** Whether a formula of the entity dropped keys that stored rows may have. */
	readonly drops?: true;
	/** The `upgrade` of each of its formulas that has one, in the order it lists them. */
	readonly formulaUpgrades?: readonly ((
		row: Readonly<Record<string, unknown>>,
	) => Readonly<Record<string, unknown>>)[];
	/** The keys stored encrypted, absent when there are none. @experimental */
	readonly encryption?: {
		readonly keys: ReadonlySet<string>;
		readonly acceptPlain: ReadonlySet<string>;
	};
}

/**
 * The unique keys of an entity: `id`, those listed in `options.unique`, and
 * those holding a property declared `unique`, as `Slug`.
 */
export type EntityUniqueKey<
	Identity extends IEntityIdentity,
	Properties extends IBlueprintCollection,
	Unique extends readonly string[],
> =
	| "id"
	| Unique[number]
	| MarkedUniqueKey<EntityProperties<Identity, Properties>>;

/** The entities of the class `entityOf` returns, with what its plugins add, `Members`. */
export type DeclaredEntityInstance<
	Identity extends IEntityIdentity,
	Properties extends IBlueprintCollection,
	Change extends readonly string[],
	Members = unknown,
	Sensitive extends string = never,
> = AbstractEntity<EntityProperties<Identity, Properties>, Sensitive> &
	Readonly<BlueprintValue<EntityProperties<Identity, Properties>>> &
	RecordChanges<Properties, Change> &
	Members;

/** What `entityOf` returns: a record class with identity. */
export type EntityConstructor<
	Identity extends IEntityIdentity,
	Properties extends IBlueprintCollection,
	Change extends readonly string[],
	Unique extends readonly string[] = [],
	Members = unknown,
	Sensitive extends string = never,
	Derived extends string = never,
> = {
	readonly [EntityClassBrand]: true;
	/** The keys of `options.derive`, which the input may leave out. */
	readonly [RecordDerivedKeys]?: Derived;
	/** The keys no two entities may share, as `options.unique` lists them. */
	readonly [EntityUniqueKeys]: readonly EntityUniqueKey<
		Identity,
		Properties,
		Unique
	>[];
	new (
		value: DerivedInput<EntityInput<Identity, Properties>, Derived>,
	): DeclaredEntityInstance<Identity, Properties, Change, Members, Sensitive>;
	/**
	 * The Standard Schema of the class: `validate` gives an instance of it, or
	 * the issues that reject the value. Typed with the instance of the class
	 * `entityOf` returns, not of a subclass.
	 */
	readonly "~standard": StandardSchemaV1.Props<
		DerivedInput<EntityInput<Identity, Properties>, Derived>,
		DeclaredEntityInstance<Identity, Properties, Change, Members, Sensitive>
	>;
	/**
	 * An instance of the class (a subclass included) for `value`, or every
	 * issue that rejects it; never throws for an invalid value.
	 */
	safeParse<Self extends new (value: never) => object>(
		this: Self,
		value: unknown,
	): ParseResult<InstanceType<Self>>;
	readonly [Kind]: "record";
	/**
	 * The name of the class as declared: the `name` option, which a bundler
	 * does not rename, or the name of the class without one. A subclass may
	 * give its own with `static override readonly recordName = "..."`.
	 */
	readonly recordName: string;
	readonly blueprint: IBlueprint<EntityProperties<Identity, Properties>>;
	readonly options: RecordSettings<EntityProperties<Identity, Properties>>;
	/** Its plugins, those they require included, each once. */
	readonly plugins: readonly AnyRecordPlugin[];
};

/**
 * What `entityOf` returns for an entity with an `id` option: as
 * `EntityConstructor`, built from `Input` (which holds the id when the
 * strategy makes none). Kept apart so that the default costs no more.
 */
export type EntityConstructorWithId<
	Identity extends IEntityIdentity,
	Properties extends IBlueprintCollection,
	Change extends readonly string[],
	Unique extends readonly string[],
	Members,
	Sensitive extends string,
	Id extends IdStrategy,
	Input,
	Derived extends string = never,
> = {
	readonly [EntityClassBrand]: true;
	/** The keys of `options.derive`, which the input may leave out. */
	readonly [RecordDerivedKeys]?: Derived;
	/** How its entities get their id. */
	readonly [EntityIdStrategy]: Id;
	/** The keys no two entities may share, as `options.unique` lists them. */
	readonly [EntityUniqueKeys]: readonly EntityUniqueKey<
		Identity,
		Properties,
		Unique
	>[];
	new (
		value: Input,
	): DeclaredEntityInstance<Identity, Properties, Change, Members, Sensitive>;
	/**
	 * The Standard Schema of the class: `validate` gives an instance of it, or
	 * the issues that reject the value. Typed with the instance of the class
	 * `entityOf` returns, not of a subclass.
	 */
	readonly "~standard": StandardSchemaV1.Props<
		Input,
		DeclaredEntityInstance<Identity, Properties, Change, Members, Sensitive>
	>;
	/**
	 * An instance of the class (a subclass included) for `value`, or every
	 * issue that rejects it; never throws for an invalid value.
	 */
	safeParse<Self extends new (value: never) => object>(
		this: Self,
		value: unknown,
	): ParseResult<InstanceType<Self>>;
	readonly [Kind]: "record";
	/**
	 * The name of the class as declared: the `name` option, which a bundler
	 * does not rename, or the name of the class without one. A subclass may
	 * give its own with `static override readonly recordName = "..."`.
	 */
	readonly recordName: string;
	readonly blueprint: IBlueprint<EntityProperties<Identity, Properties>>;
	readonly options: RecordSettings<EntityProperties<Identity, Properties>>;
	/** Its plugins, those they require included, each once. */
	readonly plugins: readonly AnyRecordPlugin[];
};

/**
 * What `entityBuilderOf` returns: `entityOf`, declaring entities with the
 * identity it was given, whose `options.plugins` picks from `Context`.
 * `PluginKey` is the keys of those plugins, for `encrypted`: written out, it
 * spares the type check of every entity from reading them all.
 */
export type EntityBuilder<
	Identity extends IEntityIdentity,
	Context = Record<never, never>,
	Formulas = Record<never, never>,
	PluginKey extends string = ContextPluginKey<Context>,
> = <
	Properties extends IBlueprintCollection &
		Partial<Record<EntityIdentityKey, never>>,
	const Change extends readonly RecordKey<Properties>[] = [],
	const Unique extends readonly RecordKey<Properties>[] = [],
	const Plugins extends readonly AnyRecordPlugin[] = [],
	const Sensitive extends readonly RecordKey<Properties>[] = [],
	const Versioned extends boolean = false,
	const Expires extends
		| EntityExpires<RecordKey<Properties>>
		| undefined = undefined,
	const Id extends IdStrategy | undefined = undefined,
	Derived extends RecordKey<Properties> = never,
	const Applied extends readonly FormulaEntry[] = [],
	const Encrypted extends readonly (RecordKey<Properties> | PluginKey)[] = [],
>(
	blueprint: IBlueprint<Properties, boolean>,
	options?: EntityOptions<
		NoInfer<Properties>,
		Change,
		Unique,
		Plugins,
		Context,
		Sensitive,
		Expires
	> & { readonly versioned?: Versioned; readonly id?: Id } & RecordDeriveOption<
			NoInfer<Properties>,
			Derived
		> &
		EntityFormulasOption<
			Applied,
			EntityFormulaContext<Formulas, NoInfer<Properties>>
		> &
		EntityEncryptionOptions<Encrypted>,
) => WithFormulas<Applied> &
	([Id] extends [IdStrategy]
		? EntityConstructorWithId<
				VersionedIdentity<
					ExpiringIdentity<IdentityWithId<Identity, Id>, Expires>,
					Versioned
				>,
				WithPluginProperties<Properties, WithFormulaPlugins<Plugins, Applied>>,
				Change,
				readonly (
					| Unique[number]
					| PluginUniqueKey<WithFormulaPlugins<Plugins, Applied>>
				)[],
				PluginMembers<WithFormulaPlugins<Plugins, Applied>>,
				| Sensitive[number]
				| Encrypted[number]
				| PluginSensitiveKey<WithFormulaPlugins<Plugins, Applied>>,
				Id,
				DerivedInput<
					EntityInput<
						VersionedIdentity<
							ExpiringIdentity<IdentityWithId<Identity, Id>, Expires>,
							Versioned
						>,
						WithPluginProperties<
							Properties,
							WithFormulaPlugins<Plugins, Applied>
						>
					> &
						RequiredIdInput<Id>,
					Derived | PluginDerivedKey<WithFormulaPlugins<Plugins, Applied>>
				>,
				Derived | PluginDerivedKey<WithFormulaPlugins<Plugins, Applied>>
			>
		: EntityConstructor<
				VersionedIdentity<ExpiringIdentity<Identity, Expires>, Versioned>,
				WithPluginProperties<Properties, WithFormulaPlugins<Plugins, Applied>>,
				Change,
				readonly (
					| Unique[number]
					| PluginUniqueKey<WithFormulaPlugins<Plugins, Applied>>
				)[],
				PluginMembers<WithFormulaPlugins<Plugins, Applied>>,
				| Sensitive[number]
				| Encrypted[number]
				| PluginSensitiveKey<WithFormulaPlugins<Plugins, Applied>>,
				Derived | PluginDerivedKey<WithFormulaPlugins<Plugins, Applied>>
			>);
