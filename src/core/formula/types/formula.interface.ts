import type { SubscriptionSettings } from "../../application/types/application.interface";
import type { JobSettings } from "../../application/types/jobs.interface";
import type {
	AnyBlueprint,
	AnyRecordClass,
	BlueprintField,
	BlueprintInput,
} from "../../blueprint/types/blueprint.interface";
import type { EntityFormulas } from "../../entity/abstract-entity";
import type { AnyEntityClass, EntityEvents } from "../../entity/event";
import type { AnyRecordPlugin } from "../../record/types/plugin.interface";
import type { RepositoryIndex } from "../../repository/types/query.interface";
import type { Kind } from "../../symbols/kind";
import type { AccessDeclaration } from "../../use-case/types/access.interface";
import type { AnyUseCasePlugin } from "../../use-case/types/plugin.interface";
import type { RouteSettings } from "../../use-case/types/route.interface";

/** The class of the entity, as a formula makes events and views of it. @experimental */
export type FormulaEntity = AnyEntityClass & AnyRecordClass;

/** An operation `resourceOf` serves, whose options a formula may add to. */
export type FormulaOperation = "create" | "get" | "list" | "update" | "delete";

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
	/** Options added to the standard operations of `resourceOf`. */
	readonly operations?: {
		readonly [Operation in FormulaOperation]?: Readonly<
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
	/** The subscriptions of those applications; `on` names an event of the entity, `run` a use case of the formula. */
	readonly subscriptions?: Readonly<Record<string, SubscriptionSettings>>;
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

/** An option of a formula: a value of `field`. @experimental */
export interface FormulaOptionSpec {
	readonly type: "value";
	readonly field: BlueprintField;
	readonly optional?: boolean;
}

/** The options of a formula, by name. @experimental */
export type FormulaOptionSpecs = Readonly<Record<string, FormulaOptionSpec>>;

type OptionValue<Spec> = Spec extends {
	readonly field: infer Field extends BlueprintField;
}
	? BlueprintInput<{ readonly value: Field }> extends {
			readonly value: infer Value;
		}
		? Value
		: never
	: never;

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
	/** The names of its parts that `without` may not drop. */
	readonly keeps?: readonly string[];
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
	readonly keeps: readonly string[];
}

/** Any formula. @experimental */
export type AnyFormula = IFormula;

/** A formula with its options, as `ctx.searchable({ ... })` gives it. @experimental */
export interface IFormulaUse<Formula extends AnyFormula = AnyFormula> {
	readonly [Kind]: "formula-use";
	readonly formula: Formula;
	readonly options: Readonly<Record<string, unknown>>;
}

/** What `formulas` of an entity lists: a formula, or one with parts left out. @experimental */
export type FormulaEntry =
	| AnyFormula
	| IFormulaUse
	| {
			readonly use: AnyFormula | IFormulaUse;
			/** The names of the parts to leave out. */
			readonly without?: readonly string[];
	  };

/** What `formulas` picks from: a formula, or the function that takes its options. @internal */
export type FormulaContext<Formulas> = {
	readonly [Name in keyof Formulas]: Formulas[Name] extends IFormula<
		string,
		readonly AnyRecordPlugin[],
		infer Options
	>
		? [keyof Options] extends [never]
			? Formulas[Name]
			: (
					options: FormulaOptionValues<Options>,
				) => IFormulaUse<Extract<Formulas[Name], AnyFormula>>
		: never;
};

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
}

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

/** The options the formulas of an entity class add to a standard operation; `never` for none. @internal */
export type FormulaOptionsOf<Entity, Operation> = Entity extends {
	readonly [EntityFormulas]: infer Applied extends readonly FormulaEntry[];
}
	? [AddedArgument<Applied[number], Operation>] extends [never]
		? never
		: AddedArgument<Applied[number], Operation> extends (
					added: infer Options,
				) => void
			? Options
			: never
	: never;

/** The formula a part of an application comes from, in `describe()`. @experimental */
export interface FormulaOrigin {
	/** The formula, by name. */
	readonly formula: string;
	readonly version: string;
}

/** One of the `formulas` of an entity, as `formulasOf` lists it. @experimental */
export interface FormulaDescriptor {
	readonly name: string;
	readonly version: string;
	/** The options it was given; present only when it takes some. */
	readonly options?: Readonly<Record<string, unknown>>;
	/** The parts left out; present only when some are. */
	readonly without?: readonly string[];
	/** What it adds to the standard operations of `resourceOf`; present only when it adds some. */
	readonly operations?: FormulaParts["operations"];
}

/** The kinds of parts of a formula, but for its record plugins. @experimental */
export interface FormulaPartValues {
	readonly useCase: FormulaUseCase;
	readonly operation: Readonly<Record<string, unknown>>;
	readonly index: RepositoryIndex;
	readonly events: NonNullable<FormulaParts["events"]>;
	readonly job: Omit<JobSettings, "run"> & { readonly run: string };
	readonly subscription: SubscriptionSettings;
	readonly view: (entity: FormulaEntity) => AnyBlueprint;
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
	};
}[keyof FormulaPartValues];

/** What the formulas of an entity give it, in the order it lists them. @experimental */
export interface FormulaPlan {
	readonly formulas: readonly FormulaDescriptor[];
	readonly parts: readonly FormulaPart[];
	/** The formula of each record plugin one of them applies, by the name of the plugin. */
	readonly plugins: Readonly<Record<string, FormulaOrigin>>;
}
