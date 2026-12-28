import type { SubscriptionSettings } from "../../application/types/application.interface";
import type { JobSettings } from "../../application/types/jobs.interface";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintField,
	BlueprintInput,
	IBlueprintCollection,
} from "../../blueprint/types/blueprint.interface";
import type { EntityFormulas } from "../../entity/abstract-entity";
import type { AnyEntityClass, EntityEvents } from "../../entity/event";
import type { AnyRecordPlugin } from "../../record/types/plugin.interface";
import type { RepositoryIndex } from "../../repository/types/query.interface";
import type { Kind } from "../../symbols/kind";
import type { AccessDeclaration } from "../../use-case/types/access.interface";
import type { AnyUseCasePlugin } from "../../use-case/types/plugin.interface";
import type { RouteSettings } from "../../use-case/types/route.interface";
import type { AnyUseCaseClass } from "../../use-case/use-case";

/** The class of the entity, as a formula makes events and views of it. @experimental */
export type FormulaEntity = AnyEntityClass & AnyRecordClass;

/** An operation `resourceOf` serves, whose options a formula may add to. */
export type FormulaOperation = "create" | "get" | "list" | "update" | "delete";

/** A standard use case, other than those, that changes an entity: a formula may add options to it. @experimental */
export type FormulaChange =
	| "restore"
	| "publish"
	| "unpublish"
	| "archive"
	| "unarchive"
	| "tag"
	| "untag"
	| "register"
	| "apiKeyCreate"
	| "apiKeyRevoke"
	/** Reads rather than changes: the search of `searchable`. */
	| "search";

/** A use case a formula gives: a use case plugin, made for the repository of the entity. @experimental */
export interface FormulaUseCase {
	/**
	 * What makes it: a plugin of `useCasePluginOf`, or the name of one of the
	 * command that serves it, as `"publish"` for a standard one. The name brings
	 * no use case into a bundle that only has the entity.
	 */
	readonly plugin: AnyUseCasePlugin | string;
	/** The options of the plugin; its route and access are given apart. */
	readonly options?: Readonly<Record<string, unknown>>;
	/** Where it is served: its `path` comes after that of the resource, as `"/{id}/publish"`. */
	readonly route?: RouteSettings;
	/** Who may call it, unless the resource says it for the operation. */
	readonly access?: AccessDeclaration;
}

/**
 * What a formula gives besides its record plugins. Every name is given once in
 * a formula, whatever its part, so that `without` can tell it. @experimental
 */
export interface FormulaParts {
	/** The use cases `resourceOf` serves with those of the resource, by operation name. */
	readonly useCases?: Readonly<Record<string, FormulaUseCase>>;
	/**
	 * Options added to the standard operations of `resourceOf`, and to the
	 * standard use cases of other formulas, by the name of what makes them:
	 * `publish: { owner }` reaches the one of `publishable`.
	 */
	readonly operations?: {
		readonly [Operation in FormulaOperation | FormulaChange]?: Readonly<
			Record<string, unknown>
		>;
	};
	/** The indexes of the repositories of the entity, by name. */
	readonly indexes?: Readonly<Record<string, RepositoryIndex>>;
	/** The events of the entity, given its class; called when they are first read. */
	readonly events?: (entity: FormulaEntity) => EntityEvents;
	/** The jobs of the applications that hold the entity; `run` names a use case of the formula. */
	readonly jobs?: Readonly<
		Record<string, Omit<JobSettings, "run"> & { readonly run: string }>
	>;
	/**
	 * The subscriptions of those applications; `on` names an event of the
	 * entity, `run` a use case of the formula. With `tenant`, the context of
	 * the run is given the tenant of the row, for a repository with a `scope`.
	 */
	readonly subscriptions?: Readonly<
		Record<string, SubscriptionSettings & { readonly tenant?: true }>
	>;
	/** The views of those applications, given the entity, by name. */
	readonly views?: Readonly<
		Record<string, (entity: FormulaEntity) => AnyBlueprint>
	>;
}

/** What kind of value a key of the entity holds, for a formula. @experimental */
export type FormulaKeyKind =
	| "text"
	| "email"
	| "integer"
	| "number"
	| "money"
	| "boolean"
	| "date"
	| "dateTime"
	| "object"
	| "list"
	| "record"
	| "entity"
	| "other";

/** What a formula reads of a key of the entity it is applied to: never its values. @experimental */
export interface FormulaModelKey {
	readonly kind: FormulaKeyKind;
	readonly optional: boolean;
	readonly sensitive: boolean;
	readonly unique: boolean;
	/** Whether the entity has `change.<key>`. */
	readonly change: boolean;
	/** The record plugin that adds the key, by name. */
	readonly plugin?: string;
}

/** The entity a formula is applied to, as `give` reads it. @experimental */
export interface FormulaModel {
	/** The declared name of the entity, `"entity"` without one. */
	readonly name: string;
	/** Every key but those of its identity, those of its plugins included. */
	readonly keys: Readonly<Record<string, FormulaModelKey>>;
	/** Its record plugins, by name. */
	readonly plugins: readonly string[];
	/** Whether it has the record plugin of that name. */
	has(plugin: string): boolean;
}

/**
 * An option of a formula: a value of `field`, or the name of a key of the
 * entity (`"key"`), or of several (`"keys"`), of one of `kinds`. The keys are
 * those of the entity itself, not those its plugins add. @experimental
 */
export type FormulaOptionSpec =
	| {
			readonly type: "value";
			readonly field: BlueprintField;
			readonly optional?: boolean;
	  }
	| {
			readonly type: "key" | "keys";
			/** The kinds it takes: `"number"` takes an integer too, and `"text"` an email. */
			readonly kinds: readonly FormulaKeyKind[];
			readonly optional?: boolean;
	  };

/** Brings a row stored under an earlier version of a formula to the shape of now. @experimental */
export type FormulaUpgrade = (
	row: Readonly<Record<string, unknown>>,
) => Readonly<Record<string, unknown>>;

/** What an entity must have for a formula to be applied to it. @experimental */
export interface FormulaRequirements {
	/** Its keys, those of its plugins included, each with the kind it must be. */
	readonly keys?: Readonly<Record<string, FormulaKeyKind>>;
	/** The record plugins it must apply, by name, whoever lists them. */
	readonly plugins?: readonly string[];
	/** The keys that must be unique. */
	readonly unique?: readonly string[];
	/** Its repositories must have a `scope`. */
	readonly tenant?: true;
	/** Its repositories must keep what they delete. */
	readonly deletion?: "soft";
}

/** What an entity lacks of what a formula requires. @experimental */
export type FormulaRequirement =
	| {
			readonly kind: "key";
			readonly name: string;
			readonly takes: FormulaKeyKind;
			/** The kind it is; absent for a key the entity does not have. */
			readonly found?: FormulaKeyKind;
	  }
	| { readonly kind: "plugin" | "unique"; readonly name: string }
	| { readonly kind: "tenant" | "deletion" };

/** The options of a formula, by name. @experimental */
export type FormulaOptionSpecs = Readonly<Record<string, FormulaOptionSpec>>;

type OptionValue<Spec> = Spec extends {
	readonly field: infer Field extends BlueprintField;
}
	? BlueprintInput<{ readonly value: Field }> extends {
			readonly value: infer Value;
		}
		? // A sensitive one may be read from a variable of the environment.
			Field extends { readonly type: { readonly sensitive: true } }
			? Value | { readonly env: string }
			: Value
		: never
	: Spec extends { readonly type: "keys" }
		? readonly string[]
		: string;

type OptionalOption<Options> = {
	[Name in keyof Options]: Options[Name] extends { readonly optional: true }
		? Name
		: never;
}[keyof Options];

/** What a formula with `Options` is called with, and what its `give` reads. @experimental */
export type FormulaOptionValues<Options> = {
	readonly [Name in Exclude<
		keyof Options,
		OptionalOption<Options>
	>]: OptionValue<Options[Name]>;
} & {
	readonly [Name in OptionalOption<Options>]?: OptionValue<Options[Name]>;
};

/** The type of the values of a key of each kind; those that share one are told apart when the entity is declared. */
interface KindValues {
	readonly text: string;
	readonly email: string;
	readonly date: string;
	readonly dateTime: string;
	readonly integer: number;
	readonly number: number;
	readonly money: number | { readonly amount: number };
	readonly boolean: boolean;
	readonly list: readonly unknown[];
	readonly object: object;
	readonly record: object;
	readonly entity: object;
	readonly other: unknown;
}

/** The keys of `Properties` whose values are of one of `Kinds`. */
type KeyOfKind<
	Properties,
	Kinds extends FormulaKeyKind,
> = Properties extends IBlueprintCollection
	? string extends keyof Properties
		? string
		: BlueprintInput<Properties> extends infer Input
			? {
					[Key in keyof Input & string]-?: NonNullable<
						Input[Key]
					> extends KindValues[Kinds]
						? Key
						: never;
				}[keyof Input & string]
			: never
	: string;

type OptionInput<Spec, Properties> = Spec extends {
	readonly type: infer Type extends "key" | "keys";
	readonly kinds: readonly (infer Kinds extends FormulaKeyKind)[];
}
	? Type extends "keys"
		? readonly KeyOfKind<Properties, Kinds>[]
		: KeyOfKind<Properties, Kinds>
	: OptionValue<Spec>;

/** What a formula with `Options` is called with for an entity of `Properties`. @internal */
export type FormulaOptionInput<Options, Properties> = {
	readonly [Name in Exclude<
		keyof Options,
		OptionalOption<Options>
	>]: OptionInput<Options[Name], Properties>;
} & {
	readonly [Name in OptionalOption<Options>]?: OptionInput<
		Options[Name],
		Properties
	>;
};

/** What `formulaOf` takes after the name. @experimental */
export interface FormulaSettings<
	Plugins extends readonly AnyRecordPlugin[],
	Options extends FormulaOptionSpecs,
	Given extends FormulaParts,
> extends FormulaParts {
	/**
	 * A semantic version.
	 *
	 * @default "1.0.0"
	 */
	readonly version?: string;
	/** What it gives the entity, for tools. */
	readonly description?: string;
	/** The record plugins it applies to the entity; `without` never drops one. */
	readonly plugins?: Plugins;
	/** The options it takes. One that has some is always called: `ctx.searchable({ ... })`. */
	readonly options?: Options;
	/**
	 * Says that the formula holds the owner itself, on an entity with the
	 * formula `ownable`: each use case, job, subscription and view it gives
	 * changes and reads a row only as its owner may, or is one the owner is not
	 * asked of, as an index kept by the application. Without it, `ownable`
	 * refuses them. afora does not check it: a formula that says so wrongly
	 * gives others the rows.
	 *
	 * @experimental
	 */
	readonly carriesOwner?: true;
	/**
	 * Its parts that its guarantees rest on: a list of those that `without` may
	 * not drop nor `replace` change, or why for each, which who tries is told.
	 */
	readonly keeps?: FormulaKeeps;
	/** What the entity must have: one that lacks it is refused when it is declared. */
	readonly requires?: FormulaRequirements;
	/**
	 * Why it uses each sensitive key it does, by key: one it reads, indexes or
	 * returns without saying so is refused. `describe()` shows it.
	 */
	readonly sensitive?: Readonly<Record<string, string>>;
	/**
	 * The keys an earlier version gave and this one does not: rows stored with
	 * them are read without them. A key that was renamed says it itself, with
	 * `renamedFrom`, and one that is new and required has a `fill`.
	 */
	readonly drops?: readonly string[];
	/**
	 * Brings a row stored under an earlier version to the shape of this one,
	 * where `renamedFrom` and `fill` cannot. A row does not say under which
	 * version it was stored, so it is called for every row that is read, and
	 * must give one that is already in shape as it is.
	 */
	readonly upgrade?: FormulaUpgrade;
	/** More parts, that depend on the entity or on the options. Called once for each entity. */
	readonly give?: (
		model: FormulaModel,
		options: FormulaOptionValues<Options>,
	) => Given;
}

/** The parts of a formula, for the types of `resourceOf`. @internal */
export declare const FormulaGives: unique symbol;

/** A formula, made by `formulaOf`: what a behavior gives an entity, under one name. @experimental */
export interface IFormula<
	Name extends string = string,
	Plugins extends readonly AnyRecordPlugin[] = readonly AnyRecordPlugin[],
	Options extends FormulaOptionSpecs = FormulaOptionSpecs,
	Parts = unknown,
> {
	readonly [Kind]: "formula";
	readonly [FormulaGives]?: Parts;
	readonly name: Name;
	readonly version: string;
	readonly description?: string;
	readonly plugins: Plugins;
	readonly options: Options;
	/** Present only when it holds the owner of `ownable` itself. */
	readonly carriesOwner?: true;
	/** The parts that `without` may not drop. */
	readonly keeps: readonly string[];
	/** Why each part that cannot be replaced cannot; present only when it says so. */
	readonly protects?: Readonly<Record<string, string>>;
	/** Present only when it requires something. */
	readonly requires?: FormulaRequirements;
	/** Present only when it says why it uses a sensitive key. */
	readonly sensitive?: Readonly<Record<string, string>>;
	/** The keys of earlier versions, which rows are read without; present only when there are some. */
	readonly drops?: readonly string[];
	/** Present only when it brings up the rows of earlier versions. */
	readonly upgrade?: FormulaUpgrade;
}

/** Any formula. @experimental */
export type AnyFormula = IFormula;

/** A formula with its options, as `ctx.searchable({ ... })` gives it. @experimental */
export interface IFormulaUse<Formula extends AnyFormula = AnyFormula> {
	readonly [Kind]: "formula-use";
	readonly formula: Formula;
	readonly options: Readonly<Record<string, unknown>>;
}

/**
 * What `keeps` of a formula takes: the names of its parts, or each with why it
 * cannot be replaced. One that is `omittable` may still be left out. @experimental
 */
export type FormulaKeeps =
	| readonly string[]
	| Readonly<
			Record<
				string,
				string | { readonly reason: string; readonly omittable?: boolean }
			>
	  >;

/** What a hook that is a function is given: copies, with what is sensitive masked. @experimental */
export interface FormulaHookCall {
	/** The input of the use case, once it is valid and its caller may call it. */
	// biome-ignore lint/suspicious/noExplicitAny: that of whichever use case the hook is around
	readonly input: any;
	/** The context of the call. */
	// biome-ignore lint/suspicious/noExplicitAny: that of whichever use case the hook is around
	readonly context: any;
	/** What the use case answers; only in `after`. */
	// biome-ignore lint/suspicious/noExplicitAny: that of whichever use case the hook is around
	readonly result?: any;
}

/** A hook that is a function: what it throws stops the call, and what it returns is not read. @experimental */
export type FormulaHookFunction = (call: FormulaHookCall) => unknown;

/**
 * What `before` and `after` take for a use case of a formula: a function, a
 * use case, the name `resourceOf` has one by in `useCases`, or `{ use }` with
 * the sensitive keys it is given and why. @experimental
 */
export type FormulaHook =
	| FormulaHookFunction
	| AnyUseCaseClass
	| string
	| {
			readonly use: FormulaHookFunction | AnyUseCaseClass | string;
			/** The keys given as they are, though sensitive, each with why; `describe()` shows it. */
			readonly sensitive?: Readonly<Record<string, string>>;
	  };

/** Makes the use case that replaces a part, given the one of the formula. @experimental */
export type FormulaReplacing = (
	// biome-ignore lint/suspicious/noExplicitAny: the use case of whichever part it replaces
	part: any,
) => unknown;

/**
 * What `replace` takes for a use case of a formula: another one, a function
 * that makes it of the one of the formula, the name `resourceOf` has it by in
 * `useCases`, or `{ use }` with what is not as in the part. @experimental
 */
export type FormulaReplacement =
	| AnyUseCaseClass
	| FormulaReplacing
	| string
	| {
			readonly use: AnyUseCaseClass | FormulaReplacing | string;
			/** Who may call it, when that is not who may call the part. */
			readonly access?: AccessDeclaration;
			/** What else is not as in the part: `"input"`, `"response"`, `"route"`, `"owner"`... */
			readonly differs?: readonly string[];
	  };

/** What `formulas` of an entity lists: a formula, or one with parts left out, replaced or with something around them. @experimental */
export type FormulaEntry =
	| AnyFormula
	| IFormulaUse
	| {
			readonly use: AnyFormula | IFormulaUse;
			/** The names of the parts to leave out. */
			readonly without?: readonly string[];
			/** The use cases that take the place of those of the formula, by name. */
			readonly replace?: Readonly<Record<string, FormulaReplacement>>;
			/** What runs before each, once its caller and its input were checked: throwing stops the call. */
			readonly before?: Readonly<Record<string, FormulaHook>>;
			/** What runs after each, in the transaction of the command: throwing takes the call back. */
			readonly after?: Readonly<Record<string, FormulaHook>>;
	  };

/** What `formulas` of an entity of `Properties` picks from: a formula, or the function that takes its options. @internal */
export type FormulaContext<Formulas, Properties = unknown> = {
	readonly [Name in keyof Formulas]: Formulas[Name] extends {
		readonly options: infer Options;
	}
		? [keyof Options] extends [never]
			? Formulas[Name]
			: (
					options: FormulaOptionInput<Options, Properties>,
				) => IFormulaUse<Extract<Formulas[Name], AnyFormula>>
		: never;
};

/**
 * Says of a catalog, in its written interface, that no option of its formulas
 * names keys: an entity built with it then costs no check of its keys, and
 * no walk through the catalog to know it. `NamingKeys` of it has to be
 * `never`. For the types alone. @internal
 */
export declare const NamesNoKeys: unique symbol;

/** The names of the formulas with an option that names keys. @internal */
export type NamingKeys<Formulas> = {
	[Name in keyof Formulas]: Formulas[Name] extends {
		readonly options: infer Options;
	}
		? {
				[Option in keyof Options]: Options[Option] extends {
					readonly type: "key" | "keys";
				}
					? Name
					: never;
			}[keyof Options]
		: never;
}[keyof Formulas];

/**
 * `FormulaContext` for an entity of `Properties`, which only the options that
 * name keys depend on. @internal
 */
export type EntityFormulaContext<Formulas, Properties> =
	typeof NamesNoKeys extends keyof Formulas
		? FormulaContext<Formulas>
		: [NamingKeys<Formulas>] extends [never]
			? FormulaContext<Formulas>
			: FormulaContext<Formulas, Properties>;

/** @internal The formulas by name. */
export type FormulasByName<Formulas extends readonly AnyFormula[]> = {
	readonly [Formula in Formulas[number] as Formula["name"]]: Formula;
};

/** The formulas an entity builder picks from, made by `formulaCatalogOf`. @experimental */
export interface IFormulaCatalog<
	Formulas = Readonly<Record<string, AnyFormula>>,
> {
	readonly [Kind]: "formula-catalog";
	readonly formulas: Formulas;
	readonly list: readonly AnyFormula[];
	/** What `formulas` of an entity is given. */
	readonly context: FormulaContext<Formulas>;
	/** The record plugins its formulas apply, by name: what an entity lists in `plugins` to have one without the formula. */
	readonly recordPlugins: FormulaRecordPlugins<Formulas>;
	/** The plugins its formulas make use cases with, by name, but for those they only name. */
	readonly useCasePlugins: FormulaUseCasePlugins<Formulas>;
}

/** The record plugins of `Formulas`, by name. @internal */
export type FormulaRecordPlugins<Formulas> = {
	readonly [Plugin in PluginOfEntry<
		Formulas[keyof Formulas]
	> as Plugin["name"]]: Plugin;
};

/** The plugin objects the use cases of a formula are made with. */
type UseCasePluginOf<Formula> = Formula extends {
	readonly [FormulaGives]?: infer Parts;
}
	? Parts extends { readonly useCases: infer UseCases }
		? {
				[Name in keyof UseCases]: UseCases[Name] extends {
					readonly plugin: infer Plugin extends AnyUseCasePlugin;
				}
					? Plugin
					: never;
			}[keyof UseCases]
		: never
	: never;

/** The use case plugins of `Formulas`, by name. @internal */
export type FormulaUseCasePlugins<Formulas> = {
	readonly [Plugin in UseCasePluginOf<
		Formulas[keyof Formulas]
	> as Plugin["name"]]: Plugin;
};

/** The `formulas` of an entity: a list, or a function picking them from the context. @experimental */
export type FormulasOption<Applied extends readonly FormulaEntry[], Context> =
	| Applied
	| ((ctx: Context) => Applied);

/** The formula of an entry. */
type FormulaOfEntry<Entry> = Entry extends { readonly use: infer Use }
	? FormulaOfEntry<Use>
	: Entry extends { readonly formula: infer Formula }
		? Formula
		: Entry;

/** The record plugins an entry applies. */
type PluginOfEntry<Entry> =
	FormulaOfEntry<Entry> extends {
		readonly plugins: readonly (infer Plugin extends AnyRecordPlugin)[];
	}
		? Plugin
		: never;

/** The plugins of an entity, with those of its formulas. @internal */
export type WithFormulaPlugins<
	Plugins extends readonly AnyRecordPlugin[],
	Applied extends readonly FormulaEntry[],
> = [Applied[number]] extends [never]
	? Plugins
	: readonly (Plugins[number] | PluginOfEntry<Applied[number]>)[];

/** What the class of an entity with formulas has, for the types of `resourceOf`. @internal */
export type WithFormulas<Applied extends readonly FormulaEntry[]> = [
	Applied[number],
] extends [never]
	? unknown
	: { readonly [EntityFormulas]: Applied };

/** The names `without` leaves out of an entry. */
type LeftOut<Entry> = Entry extends {
	readonly without: readonly (infer Name)[];
}
	? Name
	: never;

/** The use cases an entry gives, each with its plugin, by operation name. */
type UseCasesOfEntry<Entry> =
	FormulaOfEntry<Entry> extends {
		readonly [FormulaGives]?: infer Parts;
	}
		? Parts extends { readonly useCases: infer UseCases }
			? {
					readonly [Name in Exclude<
						keyof UseCases,
						LeftOut<Entry>
					>]: UseCases[Name] extends { readonly plugin: infer Plugin }
						? Plugin
						: never;
				}
			: never
		: never;

/** The names of the use cases the formulas of an entity class give, each with its plugin: a union. @internal */
export type FormulaUseCasesOf<Entity> = Entity extends {
	readonly [EntityFormulas]: infer Applied extends readonly FormulaEntry[];
}
	? Applied[number] extends infer Entry
		? Entry extends unknown
			? UseCasesOfEntry<Entry>
			: never
		: never
	: never;

/** The options a formula adds to an operation, when its type does not tell them. @internal */
export interface UnknownFormulaOptions {
	readonly "~unknownFormulaOptions": true;
}
/** Nothing added to an operation. */
interface NoOptions {
	readonly "~noFormulaOptions": true;
}

/** What `Operations` adds to `Operation`, for each of its forms when it is a union. */
type AddedOptions<Operations, Operation> = Operations extends undefined
	? NoOptions
	: Operation extends keyof Operations
		? Operations[Operation] extends infer Options
			? Options extends undefined
				? NoOptions
				: Options
			: never
		: NoOptions;

/** What the parts `Parts` add to `Operation`. */
type AddedByParts<Parts, Operation> = unknown extends Parts
	? UnknownFormulaOptions
	: Parts extends unknown
		? "operations" extends keyof Parts
			? AddedOptions<Parts["operations"], Operation>
			: NoOptions
		: never;

type IsUnion<Value, Each = Value> = Value extends unknown
	? [Each] extends [Value]
		? false
		: true
	: never;

/** What an entry of `formulas` adds to `Operation`: `never` for nothing, and unknown when it may or may not. */
type AddedByEntry<Entry, Operation> =
	string extends LeftOut<Entry>
		? UnknownFormulaOptions
		: Operation extends LeftOut<Entry>
			? never
			: FormulaOfEntry<Entry> extends {
						readonly [FormulaGives]?: infer Parts;
					}
				? AddedByParts<Parts, Operation> extends infer Added
					? [Added] extends [NoOptions]
						? never
						: true extends IsUnion<Added>
							? UnknownFormulaOptions
							: Added
					: never
				: never;

/** A function of what each entry adds, for the intersection of them. */
type AddedArgument<Entry, Operation> = Entry extends unknown
	? [AddedByEntry<Entry, Operation>] extends [never]
		? never
		: (added: AddedByEntry<Entry, Operation>) => void
	: never;

/** The keys the entries `Entry` leave out of the input of `Operation`. */
type LeftOutOfInput<Entry, Operation> = Entry extends unknown
	? AddedByEntry<Entry, Operation> extends infer Added
		? // Distributes, so an entry that adds nothing leaves nothing out.
			Added extends { readonly omit: readonly (infer Key)[] }
			? Key
			: never
		: never
	: never;

/** `Options` with `Keys`, those of every formula, for its own `omit`. */
type WithLeftOut<Options, Keys> = [Keys] extends [never]
	? Options
	: Omit<Options, "omit"> & { readonly omit: readonly Keys[] };

/** The options the formulas of an entity class add to a standard operation; `never` for none. @internal */
export type FormulaOptionsOf<Entity, Operation> = Entity extends {
	readonly [EntityFormulas]: infer Applied extends readonly FormulaEntry[];
}
	? [AddedArgument<Applied[number], Operation>] extends [never]
		? never
		: AddedArgument<Applied[number], Operation> extends (
					added: infer Options,
				) => void
			? WithLeftOut<Options, LeftOutOfInput<Applied[number], Operation>>
			: never
	: never;

/** The formula a part of an application comes from, in `describe()`. @experimental */
export interface FormulaOrigin {
	/** The formula, by name. */
	readonly formula: string;
	readonly version: string;
	/** The option of the formula whose value the part holds; present only when one does. */
	readonly option?: string;
}

/** A replacement as an entity describes it. @experimental */
export interface FormulaReplacementDescriptor {
	/** The name of the use case, or the one `resourceOf` has it by. */
	readonly use: string;
	/** Present when it was given as a class or a function, which a spec cannot name. */
	readonly code?: true;
	/** Who may call it, when it is said to be other than for the part. */
	readonly access?: AccessDeclaration;
	readonly differs?: readonly string[];
}

/** A hook as an entity describes it. @experimental */
export interface FormulaHookDescriptor {
	/** The name of the use case or of the function, or the one `resourceOf` has it by. */
	readonly use: string;
	/** Present when it is a function, which a spec cannot name. */
	readonly code?: true;
	/** The sensitive keys it is given, each with why. */
	readonly sensitive?: Readonly<Record<string, string>>;
}

/** What a use case that replaces one of a formula is, in `describe()`. @experimental */
export interface FormulaReplaced {
	/** The use case of the formula, by name. */
	readonly part: string;
	/** What it declares other than the part does; present only when something is. */
	readonly differs?: readonly string[];
	/** What lets more through than the part, or may; present only when something does. */
	readonly wider?: readonly string[];
}

/** One of the `formulas` of an entity, as `formulasOf` lists it. @experimental */
export interface FormulaDescriptor {
	readonly name: string;
	readonly version: string;
	/** The options it was given; present only when it takes some. */
	readonly options?: Readonly<Record<string, unknown>>;
	/** The parts left out; present only when some are. */
	readonly without?: readonly string[];
	/** The use cases that take the place of its own, by name; present only when some do. */
	readonly replace?: Readonly<Record<string, FormulaReplacementDescriptor>>;
	/** What runs before its use cases, by name; present only when something does. */
	readonly before?: Readonly<Record<string, FormulaHookDescriptor>>;
	/** What runs after its use cases, by name; present only when something does. */
	readonly after?: Readonly<Record<string, FormulaHookDescriptor>>;
	/** What it adds to the standard operations of `resourceOf`; present only when it adds some. */
	readonly operations?: FormulaParts["operations"];
	/** Why it uses each sensitive key of the entity it does; present only when it uses some. */
	readonly sensitive?: Readonly<Record<string, string>>;
}

/** The kinds of parts of a formula, but for its record plugins. @experimental */
export interface FormulaPartValues {
	readonly useCase: FormulaUseCase;
	readonly operation: Readonly<Record<string, unknown>>;
	readonly index: RepositoryIndex;
	readonly events: NonNullable<FormulaParts["events"]>;
	readonly job: Omit<JobSettings, "run"> & { readonly run: string };
	readonly subscription: SubscriptionSettings;
	/** Makes the view; `skip` takes each key it shows and that may be sensitive, which only a spec has. */
	readonly view: (
		entity: FormulaEntity,
		skip?: (key: string) => void,
	) => AnyBlueprint;
}

/** What an entity puts in the place of a use case of a formula, or around it. @experimental */
export interface FormulaPartAround {
	readonly replace?: {
		readonly use: AnyUseCaseClass | FormulaReplacing | string;
		readonly access?: AccessDeclaration;
		readonly differs: readonly string[];
	};
	readonly before?: {
		readonly use: AnyUseCaseClass | FormulaHookFunction | string;
		readonly sensitive: Readonly<Record<string, string>>;
	};
	readonly after?: {
		readonly use: AnyUseCaseClass | FormulaHookFunction | string;
		readonly sensitive: Readonly<Record<string, string>>;
	};
}

/** A part a formula gives an entity. @experimental */
export type FormulaPart = {
	readonly [PartKind in keyof FormulaPartValues]: {
		readonly kind: PartKind;
		readonly name: string;
		readonly origin: FormulaOrigin;
		/** Whether `without` may not drop it. */
		readonly kept: boolean;
		readonly value: FormulaPartValues[PartKind];
		/** What takes the place of a use case, or runs around it; present only when something does. */
		readonly around?: FormulaPartAround;
	};
}[keyof FormulaPartValues];

/** What the formulas of an entity give it, in the order it lists them. @experimental */
export interface FormulaPlan {
	readonly formulas: readonly FormulaDescriptor[];
	readonly parts: readonly FormulaPart[];
	/** The formula of each record plugin one of them applies, by the name of the plugin. */
	readonly plugins: Readonly<Record<string, FormulaOrigin>>;
	/** What they require of the repositories of the entity; present only when they do. */
	readonly repository?: readonly {
		readonly formula: string;
		readonly tenant?: true;
		readonly deletion?: "soft";
	}[];
	/** The keys a formula takes by their kind, or uses, and whose kind and sensitivity are not known; present only for some. */
	readonly unchecked?: readonly {
		readonly formula: string;
		readonly key: string;
	}[];
}
