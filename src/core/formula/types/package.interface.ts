import type { AccessDeclaration } from "../../use-case/types/access.interface";
import type { UseCaseStoredKeys } from "../../use-case/types/plugin.interface";
import type { RouteSettings } from "../../use-case/types/route.interface";
import type {
	FormulaKeeps,
	FormulaKeyKind,
	FormulaRequirements,
} from "./formula.interface";

/** A field as an `afora.json` writes it, or `{ schema }` for a property of the package. @experimental */
export type FormulaFieldData = string | Readonly<Record<string, unknown>>;

/** An option of a formula of a package. @experimental */
export type FormulaOptionData =
	| {
			readonly type: "value";
			readonly field: FormulaFieldData;
			readonly optional?: boolean;
	  }
	| {
			readonly type: "key" | "keys";
			readonly kinds: readonly FormulaKeyKind[];
			readonly optional?: boolean;
	  };

/** A record plugin of a package: the keys it adds, and the names of its members. @experimental */
export interface FormulaRecordPluginData {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	readonly fields: Readonly<Record<string, FormulaFieldData>>;
	readonly sensitive?: readonly string[];
	readonly unique?: readonly string[];
	readonly change?: readonly string[];
	/** The path each derived key is copied from, or `true` for one a function gives. */
	readonly derive?: Readonly<Record<string, string | true>>;
	readonly members?: readonly string[];
	/** The record plugins applied with it, by name. */
	readonly requires?: readonly string[];
}

/** A use case plugin of a package: what it asks of the repository. @experimental */
export interface FormulaUseCasePluginData {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	readonly actions?: readonly string[];
	readonly plugins?: readonly string[];
	/** The keys the store reads for it, as its plugin says (`requires.reads`). */
	readonly reads?: UseCaseStoredKeys;
	/** The keys it gives or stores a copy of (`requires.copies`). */
	readonly copies?: UseCaseStoredKeys;
}

/** A use case of a formula of a package; `plugin` is the name of a standard one, or of one of `useCasePlugins`. @experimental */
export interface FormulaUseCaseData {
	readonly plugin: string;
	readonly options?: Readonly<Record<string, unknown>>;
	readonly route?: RouteSettings;
	readonly access?: AccessDeclaration;
}

/** Parts by name, as JSON: `{ "$option": name }` stands for the value of an option. */
type PartsData = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** The names of the events a formula gives, by when they are raised. @experimental */
export type FormulaEventsData = Readonly<
	Partial<
		Record<
			"onCreate" | "onUpdate" | "onDelete" | "onRestore" | "emits",
			readonly string[]
		>
	>
>;

/** What a formula of a package gives; its events and views are code, so only their names are here. @experimental */
export interface FormulaPartsData {
	readonly useCases?: Readonly<Record<string, FormulaUseCaseData>>;
	readonly operations?: PartsData;
	readonly indexes?: PartsData;
	readonly jobs?: PartsData;
	readonly subscriptions?: PartsData;
	readonly views?: readonly string[];
	readonly events?: FormulaEventsData;
}

/**
 * A formula of a package as data: an entry of `formulas` in the `"afora"`
 * field of its `package.json`, which codegen and the MCP server read without
 * running the package. Made from the code by `formulaEntriesOf`.
 *
 * @experimental
 */
export interface FormulaCatalogEntry {
	/** The name `formulas` of an entity lists. */
	readonly name: string;
	/** Where the catalog is imported from; the package itself when left out. */
	readonly module?: string;
	/** The export with the catalog, made by `formulaCatalogOf`. */
	readonly export: string;
	readonly version: string;
	readonly description?: string;
	readonly options?: Readonly<Record<string, FormulaOptionData>>;
	readonly requires?: FormulaRequirements;
	readonly sensitive?: Readonly<Record<string, string>>;
	readonly keeps?: FormulaKeeps;
	/** Whether it holds the owner of `ownable` itself. */
	readonly carriesOwner?: true;
	/** The keys of earlier versions, which rows are read without. */
	readonly drops?: readonly string[];
	/** Whether it has an `upgrade`, which is code. */
	readonly upgrade?: true;
	/** Those it applies: the name of a standard one, or one of the package. */
	readonly recordPlugins?: readonly (string | FormulaRecordPluginData)[];
	/** Those of the package that the ones it applies require, and that it does not list itself. */
	readonly requiredPlugins?: readonly FormulaRecordPluginData[];
	/** Those of the package its use cases are made with. */
	readonly useCasePlugins?: readonly FormulaUseCasePluginData[];
	readonly gives?: FormulaPartsData;
}
