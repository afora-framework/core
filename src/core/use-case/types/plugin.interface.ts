import type {
	AnyBlueprint,
	BlueprintField,
} from "../../blueprint/types/blueprint.interface";
import type { FormulaOrigin } from "../../formula/types/formula.interface";
import type {
	AnyRepository,
	AnyRepositoryEntity,
	EntityInstanceOf,
	RepositoryScope,
} from "../../repository/types/repository.interface";
import type { Kind } from "../../symbols/kind";
import type {
	AnyUseCaseClass,
	UseCaseSettings,
	UseCaseStepsSettings,
} from "../use-case";

/** What a use case plugin needs of the repository it is made for. */
export interface UseCasePluginRequirements {
	/** The actions the repository must declare, e.g. `["findById", "update"]`. */
	readonly actions?: readonly string[];
	/** The record plugins the entity must have, by name. */
	readonly plugins?: readonly string[];
	/**
	 * The keys the store matches, orders or adds to for the use case, by where
	 * they are: it is not made when one of them is encrypted. @experimental
	 */
	readonly reads?: UseCaseStoredKeys;
	/**
	 * The keys whose value the use case gives or stores as another key, by where
	 * they are: it is not made when one of them is sensitive or encrypted.
	 * @experimental
	 */
	readonly copies?: UseCaseStoredKeys;
}

/**
 * A key: by its name, or the one an option names, by its path
 * (`"owner.key"`, `"orderBy.key"` for each of a list). `or` is the key when
 * the option is given without it.
 *
 * @experimental
 */
export type UseCaseKeyRead =
	| string
	| { readonly option: string; readonly or?: string };

/**
 * Keys by where they are: `"repository"`, or the option that takes another
 * one, then the keys that hold an entity: `"repository.product"`.
 *
 * @experimental
 */
export type UseCaseStoredKeys = Readonly<
	Record<string, readonly UseCaseKeyRead[]>
>;

/** What a use case plugin requires, as it tells it. */
export type UseCasePluginRequires = Required<
	Pick<UseCasePluginRequirements, "actions" | "plugins">
> &
	Pick<UseCasePluginRequirements, "reads" | "copies">;

/** What a key of the entity is, for a use case that reads or writes it. */
export interface UseCaseFieldPlan {
	readonly key: string;
	readonly field: BlueprintField;
	/** One of the identity keys: `id`, `createdAt`, `updatedAt`, `deletedAt`. */
	readonly identity: boolean;
	/** The record plugin that adds the key, by name. */
	readonly plugin: string | undefined;
	readonly sensitive: boolean;
	readonly unique: boolean;
	readonly optional: boolean;
	/** Whether the entity has `change.<key>`. */
	readonly change: boolean;
	readonly kind:
		| "property"
		| "blueprint"
		| "list"
		| "record"
		| "entity"
		| "entity-list";
	/** The entity class the key holds, for `entity` and `entity-list`. */
	readonly related: AnyRepositoryEntity | undefined;
	/**
	 * What an input takes for the key: `<key>Id` and the `id` field of the
	 * entity it holds, for an entity; the property a `PropertyInput`
	 * accepts, for a property that declares one; else the key and the field.
	 */
	readonly input: { readonly key: string; readonly field: BlueprintField };
	/**
	 * Turns what the input gave into what the entity stores, for a property
	 * that declares a `PropertyInput` (a plain password into its hash); gives
	 * `undefined` for `undefined`.
	 */
	readonly convert: ((value: unknown) => unknown) | undefined;
}

/** What `compile` gets of the repository a use case is made for. */
export interface UseCaseTargetInfo {
	readonly repository: AnyRepository;
	/** The name `repositoryOf` gave it. */
	readonly repositoryName: string;
	readonly entity: AnyRepositoryEntity;
	/** The declared name of the entity, else the name of its class. */
	readonly entityName: string;
	readonly actions: readonly string[];
	readonly deletion: "hard" | "soft";
	/**
	 * The key that keeps its tenants apart and the context key that gives it,
	 * when the repository declares a `scope`: the repository fills and checks
	 * the key, so an input must not take it. The context of the use case gets
	 * the context key without `compile` declaring it.
	 */
	readonly scope?: RepositoryScope | undefined;
	/** Every key of the entity, in the order of its blueprint. */
	readonly fields: readonly UseCaseFieldPlan[];
	readonly changeKeys: readonly string[];
	readonly uniqueKeys: readonly string[];
	/** The field plan of `key`; throws `UseCaseUnavailable` when the entity has no such key. */
	field(key: string): UseCaseFieldPlan;
	/**
	 * The repository of the entity the key holds, with the `actions` it must
	 * declare; throws `UseCaseUnavailable` when the repository has no such
	 * relation or the related one lacks an action.
	 */
	relation(key: string, actions?: readonly string[]): AnyRepository;
	/** Throws `UseCaseUnavailable` for this target, with `reason`. */
	unavailable(reason: string): never;
}

/**
 * The declaration a plugin compiles: what `useCaseOf` takes, with `steps`.
 * The steps are data here, checked by `useCaseOf` when the class is made.
 */
export interface UseCaseCompilation
	extends Omit<
		// biome-ignore lint/suspicious/noExplicitAny: the blueprints and dependencies of any use case
		UseCaseStepsSettings<any, any, any, any>,
		"steps"
	> {
	readonly steps: readonly Readonly<Record<string, unknown>>[];
	/**
	 * The declared index of the repository that serves what the use case
	 * reads, for `describe()` to say; it is no setting of `useCaseOf`.
	 */
	readonly index?: string;
	/**
	 * The input has an optional `version`, which the stored entity must have:
	 * an HTTP sink reads it from `If-Match` too. It is no setting of `useCaseOf`.
	 */
	readonly versioned?: boolean;
	/**
	 * It is served over HTTP only by a `post`, with its input in the body: the
	 * route of an output cannot say otherwise. It is no setting of `useCaseOf`.
	 */
	readonly postOnly?: boolean;
}

/**
 * The declaration of a plugin that answers in parts: what `useCaseOf` takes,
 * with `parts`, and the `stream` that is its `execute` in place of `steps`.
 *
 * @experimental
 */
export interface UseCasePartsCompilation
	extends Omit<
		// biome-ignore lint/suspicious/noExplicitAny: the blueprints and dependencies of any use case
		UseCaseSettings<any, any, any, any, any>,
		"parts"
	> {
	/** What each part `stream` yields must be. */
	readonly parts: AnyBlueprint;
	/** Yields the parts and returns the response. */
	stream(
		// biome-ignore lint/suspicious/noExplicitAny: the input of any use case
		input: any,
		call: {
			// biome-ignore lint/suspicious/noExplicitAny: the dependencies of any use case
			readonly dependencies: any;
			// biome-ignore lint/suspicious/noExplicitAny: the context of any use case
			readonly context: any;
			readonly signal: AbortSignal;
		},
	): AsyncGenerator<unknown, unknown, unknown>;
	readonly steps?: never;
	/** As in {@link UseCaseCompilation}. */
	readonly index?: string;
	/** As in {@link UseCaseCompilation}. */
	readonly versioned?: boolean;
	/** As in {@link UseCaseCompilation}. */
	readonly postOnly?: boolean;
}

/**
 * The call signature of a plugin without one of its own: any repository,
 * any options.
 */
export type UseCaseMaker = (
	// biome-ignore lint/suspicious/noExplicitAny: any repository
	repository: any,
	// biome-ignore lint/suspicious/noExplicitAny: the options of any plugin
	options?: any,
) => AnyUseCaseClass;

/** What `useCasePluginOf` takes, after the name. */
export interface UseCasePluginSettings {
	/** A semantic version, e.g. `1.2.0`; `1.0.0` when left out. */
	readonly version?: string;
	/** What the use case does, for catalogs and tools. */
	readonly description?: string;
	readonly requires?: UseCasePluginRequirements;
	/**
	 * The use case for `target` and `options`, as the settings of
	 * `useCaseOf` with `steps`, or, for one that answers in parts, with `parts`
	 * and `stream`. The options are the plain object the caller gave, `{}`
	 * when none.
	 */
	compile(
		target: UseCaseTargetInfo,
		options: Readonly<Record<string, unknown>>,
	): UseCaseCompilation | UseCasePartsCompilation;
}

/** The plain, JSON form of a use case plugin, as `plugin.toJSON()` gives it. */
export interface UseCasePluginDescriptor {
	readonly kind: "use-case-plugin";
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	readonly requires: UseCasePluginRequires;
}

/**
 * A use case that is made for a repository: its blueprints, dependencies and
 * what it runs follow the entity, the actions and the plugins. Made by
 * `useCasePluginOf`.
 */
export interface IUseCasePlugin<
	Name extends string = string,
	Make extends UseCaseMaker = UseCaseMaker,
> {
	readonly [Kind]: "use-case-plugin";
	readonly name: Name;
	readonly version: string;
	readonly description?: string;
	readonly requires: UseCasePluginRequires;
	/**
	 * The use case class for a repository and options: the same class for
	 * the same repository and equal options. Throws `UseCaseUnavailable`
	 * when the repository or its entity lacks what the plugin requires.
	 */
	readonly make: Make;
	toJSON(): UseCasePluginDescriptor;
}

/** Any use case plugin. */
// biome-ignore lint/suspicious/noExplicitAny: heterogeneous plugins
export type AnyUseCasePlugin = IUseCasePlugin<string, any>;

/** The formula a use case class comes from, and the name it has in it. @experimental */
export interface FormulaUseCaseOrigin extends FormulaOrigin {
	readonly useCase: string;
}

/** Where a use case class made by a plugin comes from, as `useCaseOriginOf` gives it. */
export interface UseCaseOriginInfo {
	readonly plugin: AnyUseCasePlugin;
	readonly repository: AnyRepository;
	readonly options: Readonly<Record<string, unknown>>;
	/** The declared index that serves what the use case reads, when the plugin says one does. */
	readonly index?: string;
	/** Present when its optional input `version` is the one the stored entity must have. */
	readonly versioned?: true;
	/** Present when only a `post`, with the input in the body, may serve it. */
	readonly postOnly?: true;
	/** The formula of the entity that gives it; absent for one written by hand. */
	readonly formula?: FormulaUseCaseOrigin;
}

/** @internal */
export type UseCasePluginsByName<Plugins extends readonly AnyUseCasePlugin[]> =
	{
		readonly [Plugin in Plugins[number] as Plugin["name"]]: Plugin;
	};

/** @internal The `make` of each plugin, by name. */
export type UseCaseContextOf<Plugins> = {
	readonly [Name in keyof Plugins]: Plugins[Name] extends {
		readonly make: infer Make;
	}
		? Make
		: never;
};

/**
 * Use case plugins by name: what `commandBuilderOf` gives `useCases` to pick
 * from, as `(ctx) => ({ create: ctx.create(Posts) })`. Made by
 * `useCaseCatalogOf`.
 */
export interface IUseCaseCatalog<
	Plugins extends Readonly<Record<string, AnyUseCasePlugin>> = Readonly<
		Record<string, AnyUseCasePlugin>
	>,
> {
	readonly [Kind]: "use-case-catalog";
	readonly plugins: Plugins;
	readonly list: readonly AnyUseCasePlugin[];
	/** The `make` of each plugin, by name. */
	readonly context: UseCaseContextOf<Plugins>;
	/** The plugin of a name, or of a name and a version (`create@1.0.0`). */
	resolve(reference: string): AnyUseCasePlugin;
}

/**
 * @internal The context of a list of catalogs: the `make` of every plugin,
 * a later catalog winning a name.
 */
export type UseCasePluginContext<Catalogs extends readonly IUseCaseCatalog[]> =
	Catalogs extends readonly [
		infer Head extends IUseCaseCatalog,
		...infer Tail extends readonly IUseCaseCatalog[],
	]
		? Omit<Head["context"], keyof UseCasePluginContext<Tail>> &
				UseCasePluginContext<Tail>
		: Record<never, never>;

type ActionsOf<Repository> = Repository extends {
	readonly actions: readonly (infer Action)[];
}
	? Action
	: never;

/** The entity class of a repository. */
export type EntityOfRepository<Repository> = Repository extends {
	readonly entity: infer Entity;
}
	? Entity
	: never;

/** What the type of an argument shows when the repository lacks an action. */
export interface MissingRepositoryAction<Action extends string> {
	readonly "this use case needs the repository to declare the action": Action;
}

/** What the type of an argument shows when the entity lacks a record plugin. */
export interface MissingRecordPlugin<Plugin extends string> {
	readonly "this use case needs the entity to have the plugin": Plugin;
}

/**
 * The precondition of a use case plugin, in the type of its repository
 * argument, written `repository: Repository & UseCaseTarget<Repository, ...>`:
 * nothing when `Repository` declares every `Action` and its entities have
 * the `Members` of the record plugin `Plugin`; else the type that names what
 * is missing.
 */
export type UseCaseTarget<
	Repository,
	Action extends string,
	Members = unknown,
	Plugin extends string = never,
> = [Action] extends [ActionsOf<Repository>]
	? EntityInstanceOf<EntityOfRepository<Repository>> extends Members
		? unknown
		: MissingRecordPlugin<Plugin>
	: MissingRepositoryAction<Exclude<Action, ActionsOf<Repository>>>;
