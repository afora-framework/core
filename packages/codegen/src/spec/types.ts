import type {
	BlueprintPresentation,
	EntityPresentation,
	FormulaCatalogEntry,
	UseCasePresentation,
} from "@afora/core/experimental";
/** A value an enum property accepts. */
export type EnumValue = string | number;

/** The options of `Property.with` / `ctx.<property>(options)`, as JSON. */
export type WithOptions = Readonly<Record<string, unknown>>;

/** Bounds of a list field. */
export interface ListBounds {
	readonly minItems?: number;
	readonly maxItems?: number;
}

interface FieldModifiers {
	/** The key may be absent. */
	readonly optional?: boolean;
	/** A list of the type; `true` is an unbounded list. */
	readonly list?: boolean | ListBounds;
	/** The key also takes `null`, which clears it: only in the input of a use case, or a blueprint. */
	readonly clearable?: boolean;
}

/** A field naming a type: a Std property (`email`) or a declaration (`Age`, `Address`, `User`). */
/** What a stored row lacking the key gets, and the key that held it before (not for lists). */
interface FieldEvolution {
	/** The value a repository gives the key when a stored row lacks it. */
	readonly fill?: unknown;
	/** The key that held the value in rows stored before the rename. */
	readonly renamedFrom?: string;
}

export interface TypeField extends FieldModifiers, FieldEvolution {
	readonly type: string;
	readonly with?: WithOptions;
}

/** A field holding one of some values. */
export interface EnumField extends FieldModifiers, FieldEvolution {
	readonly enum: readonly EnumValue[];
	readonly name?: string;
	readonly default?: EnumValue;
}

/** What a file accepts (`fileOf`): its media types (`"image/*"` takes any image) and its largest size. */
export interface FileOptionsSpec {
	readonly types?: readonly string[];
	readonly maxBytes?: number;
	readonly name?: string;
}

/** A field holding a file, sent in a `multipart/form-data` body (`fileOf`). */
export interface FileField extends FieldModifiers {
	readonly file: FileOptionsSpec;
}

/**
 * What an amount of money accepts (`moneyOf`): one ISO 4217 code, a list of
 * them, or none (any code), and bounds in minor units.
 */
export interface MoneyOptionsSpec {
	readonly currency?: string | readonly string[];
	readonly min?: number;
	readonly max?: number;
	readonly nonNegative?: boolean;
	readonly name?: string;
}

/**
 * A field holding an amount of money (`ctx.money`): the integer of minor
 * units for one currency, `{ amount, currency }` otherwise.
 */
export interface MoneyField extends FieldModifiers {
	readonly money: MoneyOptionsSpec;
}

/** What a sequence is counted by (`sequenceOf`): a key of the entity, or nothing. */
export interface SequenceOptionsSpec {
	/**
	 * The key whose values each have their own numbers, as `projectId`.
	 * Without it, the whole repository counts, or each tenant of one with a
	 * `scope`.
	 */
	readonly per?: string;
}

/**
 * A key of an entity holding a number `create` assigns, counted from 1
 * (`ctx.sequence`): no input takes it, and it never changes.
 */
export interface SequenceField {
	readonly sequence: SequenceOptionsSpec;
}

/**
 * A field with one value per language of the spec (`localizedOf`).
 *
 * @experimental
 */
export interface LocalizedField {
	/** What each language holds: a type name, or a type, enum or money field. */
	readonly localized:
		| string
		| Omit<TypeField, "optional" | "list" | "clearable">
		| Omit<EnumField, "optional" | "list" | "clearable">
		| Omit<MoneyField, "optional" | "list" | "clearable">;
	readonly optional?: boolean;
	readonly list?: boolean | ListBounds;
}

/** A nested object, declared in place. */
export interface InlineField extends FieldModifiers {
	readonly fields: Readonly<Record<string, FieldSpec>>;
}

/**
 * A variant of a variant field: the name of a declared blueprint, record or
 * entity, or a blueprint declared in place.
 */
export type VariantSpec = string | { readonly fields: FieldsSpec };

/** A field holding one of several objects, told apart by the value of `key` (`variantOf`). */
export interface VariantField extends FieldModifiers {
	readonly variant: {
		/** The key whose value names the variant; no variant declares it. */
		readonly key: string;
		/** The variants, by the value the key has for each. */
		readonly of: Readonly<Record<string, VariantSpec>>;
	};
}

/**
 * A field: `"email"`, `"Age?"`, `"string[]"`, `"User[]?"`, or the object form.
 */
export type FieldSpec =
	| string
	| TypeField
	| EnumField
	| FileField
	| MoneyField
	| SequenceField
	| InlineField
	| VariantField
	| LocalizedField;

export type FieldsSpec = Readonly<Record<string, FieldSpec>>;

/** A custom property: a Std/declared property with options, an enum, a file, an amount of money, or an import. */
export type PropertySpec =
	| {
			readonly base: string;
			readonly with?: WithOptions;
			readonly optional?: boolean;
	  }
	| {
			readonly enum: readonly EnumValue[];
			readonly name?: string;
			readonly default?: EnumValue;
			readonly optional?: boolean;
	  }
	| {
			readonly file: FileOptionsSpec;
			readonly optional?: boolean;
	  }
	| {
			readonly money: MoneyOptionsSpec;
			readonly optional?: boolean;
	  }
	| {
			/** A property that cannot be recreated from JSON, imported as it is. */
			readonly opaque: true;
			/** The name it is exported under; the declared name by default. */
			readonly ref?: string;
			/** Where it is imported from, relative to the output directory. */
			readonly import: string;
	  };

/** What runs before or after a use case of a formula: a declared use case, or an imported function or class. @experimental */
export type FormulaHookSpec =
	| string
	| {
			readonly use?: string;
			readonly import?: string;
			/** The sensitive keys it is given, each with why. */
			readonly sensitive?: Readonly<Record<string, string>>;
	  };

/** One of the `formulas` of an entity: its name, or with the parts it leaves out and its options. @experimental */
export type FormulaEntrySpec =
	| string
	| {
			readonly use: string;
			/** The names of the parts to leave out. */
			readonly without?: readonly string[];
			/** The classes in the place of its use cases, by name. */
			readonly replace?: Readonly<
				Record<
					string,
					{
						readonly import: string;
						/** Who may call it, when that is not who may call the part. */
						readonly access?: object;
						/** What else is not as in the part. */
						readonly differs?: readonly (
							| "errors"
							| "idempotent"
							| "limits"
							| "owner"
							| "scope"
							| "options"
						)[];
					}
				>
			>;
			/** What runs before its use cases, by name. */
			readonly before?: Readonly<Record<string, FormulaHookSpec>>;
			/** What runs after its use cases, by name, in the transaction of the command. */
			readonly after?: Readonly<Record<string, FormulaHookSpec>>;
			readonly [option: string]: unknown;
	  };

/** A resource of a command: `resourceOf` over a repository. @experimental */
export interface ResourceSpec {
	/** The path of the collection: `"/posts"`. */
	readonly path: string;
	/** The standard operations to give; all five by default. */
	readonly actions?: readonly (
		| "create"
		| "get"
		| "list"
		| "update"
		| "delete"
	)[];
	/** Who may call them: one declaration for every operation, or one by operation. */
	readonly access?: AccessSpec | Readonly<Record<string, AccessSpec>>;
	/** What the command calls an operation, by operation: `{ publish: "publishPage" }`. */
	readonly names?: Readonly<Record<string, string>>;
}

export interface BlueprintSpec {
	readonly fields: FieldsSpec;
	/** How it is shown: for interfaces only. @experimental */
	readonly presentation?: BlueprintPresentation;
}

export interface RecordSpec {
	readonly fields: FieldsSpec;
	readonly sensitive?: readonly string[];
	/**
	 * Entities only: the keys stored encrypted, by the cipher of the runtime
	 * (AFORA_ENCRYPTION_KEYS by default). They are masked too, and the store
	 * cannot match, order or index them.
	 *
	 * @experimental
	 */
	readonly encrypted?: readonly string[];
	/**
	 * Entities only: those of `encrypted` that may still be stored in clear,
	 * until `app.migrate` has rewritten the rows.
	 *
	 * @experimental
	 */
	readonly acceptPlain?: readonly string[];
	readonly unique?: readonly string[];
	readonly change?: readonly string[];
	/**
	 * Keys filled when a new value leaves them out, each with the key it is
	 * copied from, or a path inside an object: `{ slug: "title" }`.
	 */
	readonly derive?: Readonly<Record<string, string>>;
	/** Names of the Std record plugins (`authenticatable`...). */
	readonly plugins?: readonly string[];
	/**
	 * Entities only: the formulas it has, each a name or
	 * `{ use, without?, ...options }`. Their record plugins are not listed in
	 * `plugins`.
	 *
	 * @experimental
	 */
	readonly formulas?: readonly FormulaEntrySpec[];
	/** Entities only: the events each lifecycle cycle raises, and those its methods raise (`emits`). */
	readonly events?: EntityEventsSpec;
	/**
	 * Entities only: how its ids are made. `uuid7` (the default) generates and
	 * accepts UUID v7; `uuid` accepts any UUID version and generates v7; `key`
	 * is a natural key (1 to 256 characters) the input must hold; `serial` is
	 * a positive integer the database assigns on create.
	 */
	readonly id?: EntityIdSpec;
	/** Entities only: a `version` identity key checked by `update`. */
	readonly versioned?: boolean;
	/** Entities only: when their records expire, which reads then leave out. */
	readonly expires?: EntityExpiresSpec;
	/**
	 * Entities only: how it is shown, for interfaces alone. It opens no access
	 * and changes nothing stored or served.
	 *
	 * @experimental
	 */
	readonly presentation?: EntityPresentation;
	/** Entities only: the version of the stored shape, 1 when absent. */
	readonly schemaVersion?: number;
	/** Entities only: the hand-written step reaching each version, by version. */
	readonly upgrade?: Readonly<Record<string, ImportRef>>;
	/** Entities only: the names the entity had before. */
	readonly previousNames?: readonly string[];
	/**
	 * The class written by hand that extends the generated `<Name>Base`
	 * (methods; on an entity, methods that change state and raise events).
	 * Everything that names the entity or the record uses it.
	 */
	readonly implementation?: ImportRef;
}

/** The id strategies a spec can name; `uuid7` is the default. */
export type EntityIdSpec = "uuid7" | "uuid" | "key" | "serial";

/**
 * When the records of an entity expire: `after` a duration from `createdAt`
 * (kept in an `expiresAt` identity key), or `at` the date of one of its fields.
 */
export type EntityExpiresSpec =
	| {
			readonly after: {
				readonly days?: number;
				readonly hours?: number;
				readonly minutes?: number;
				readonly seconds?: number;
			};
	  }
	| { readonly at: string };

/** An event of an entity: its name, with the handler written by hand and the payload when it has them. */
export type EntityEventSpec =
	| string
	| {
			readonly name: string;
			readonly handler?: ImportRef;
			/** What the event carries in place of the entity whole: a blueprint, by name or in place. */
			readonly payload?: BlueprintRefSpec;
			/**
			 * The key of the entity each key of the payload is copied from, or a
			 * path inside an object: `{ postId: "id" }`. A key left out takes the
			 * one of its own name.
			 */
			readonly from?: Readonly<Record<string, string>>;
	  };

/**
 * The events of an entity: those of each lifecycle cycle and, in `emits`,
 * those its methods raise; each one event or a list of them.
 */
export interface EntityEventsSpec {
	readonly onCreate?: EntityEventSpec | readonly EntityEventSpec[];
	readonly onUpdate?: EntityEventSpec | readonly EntityEventSpec[];
	readonly onDelete?: EntityEventSpec | readonly EntityEventSpec[];
	readonly onRestore?: EntityEventSpec | readonly EntityEventSpec[];
	readonly emits?: EntityEventSpec | readonly EntityEventSpec[];
}

export interface EnvironmentSpec {
	readonly fields: FieldsSpec;
}

/** A reference to a hand-written export: `"./db.ts#provider"`, relative to the output directory. */
export interface ImportRef {
	readonly import: string;
}

/** An option of a provider: any JSON value, with `{ "import": ... }` references in place of values. */
export type ProviderOptionSpec =
	| string
	| number
	| boolean
	| null
	| ImportRef
	| readonly ProviderOptionSpec[]
	| { readonly [key: string]: ProviderOptionSpec };

/**
 * A repository provider: the built-in `"inMemory"`, a catalog provider with
 * options (`{ "use": "drizzle", "options": { "db": { "import": "./db.ts#db" } } }`)
 * or an import of a provider created by hand (`{ "import": "./db.ts#provider" }`).
 */
export type ProviderSpec =
	| "inMemory"
	| {
			readonly use: string;
			readonly options?: { readonly [key: string]: ProviderOptionSpec };
	  }
	| ImportRef;

/**
 * A key of the top-level `providers` (camelCase), naming one of its
 * providers, e.g. `"audit"`.
 */
export type ProviderKeySpec = string;

/** A log provider: the built-in `"console"` or `"json"`, or an import of one made by hand. */
export type LogProviderSpec = "console" | "json" | ImportRef;

/**
 * How the application logs (`applicationOf({ log })`): the lowest level kept
 * and the providers, or an import of a whole `log` made by hand (a `logFrom`).
 */
export type LogSpec =
	| {
			readonly level?: "debug" | "info" | "warn" | "error";
			readonly providers: readonly LogProviderSpec[];
	  }
	| ImportRef;

/** A provider of the catalog supplied to codegen: where the factory comes from. */
export interface ProviderCatalogEntry {
	/** The name `use` refers to. */
	readonly name: string;
	/** A package or a path relative to the output directory. */
	readonly module: string;
	/** The factory, called with the options object. */
	readonly export: string;
	/**
	 * The tables the provider reads, which codegen generates from the
	 * entities stored through it (`@afora/drizzle`'s `drizzleTableOf`).
	 * Without it, the tables are written by hand.
	 */
	readonly tables?: ProviderTablesEntry;
	/**
	 * `true` when its transactions never interleave, so that what a use case
	 * read still holds when it writes, whatever options it is given.
	 * `deriveSpec` asks for a transaction only then (and for `inMemory`).
	 */
	readonly isolatesTransactions?: boolean;
}

/**
 * How the tables of a catalog provider are made: one call of `export` per
 * entity stored through the provider, `<export>(Entity, { dialect, indexes })`
 * with the `indexes` of its repositories, in `schema.ts` for one dialect or
 * `schema.<dialect>.ts` for each of several (`postgres`: `schema.pg.ts`).
 * Each file exports the tables by entity name as `tables`; with one dialect,
 * a provider without a `tables` option is given it.
 */
export interface ProviderTablesEntry {
	/** The factory of a table. */
	readonly export: string;
	/** Where it comes from; the `module` of the provider by default. */
	readonly module?: string;
	/** The SQL dialect of the tables, or several (`["sqlite", "postgres"]`). */
	readonly dialect: string | readonly string[];
	/**
	 * The factory of the table that counts the sequences,
	 * `<sequences>("sqlite")`, which the provider takes among its tables as
	 * `afora_sequences`: generated when an entity stored through the provider
	 * has a `sequence`.
	 */
	readonly sequences?: string;
}

/** A stage factory of the catalog supplied to codegen: where it comes from. */
export interface StageCatalogEntry {
	/** The name `transform` or `sink` refers to. */
	readonly name: string;
	/** A package or a path relative to the output directory. */
	readonly module: string;
	/** The factory, called with the options object. */
	readonly export: string;
	/** When known, what it builds, so that `transform`/`sink` is checked. */
	readonly kind?: "transform" | "sink";
}

/** An event policy factory of the catalog supplied to codegen: where it comes from. */
export interface EventPolicyCatalogEntry {
	/** The name `{ "policy": name }` refers to. */
	readonly name: string;
	/** A package or a path relative to the output directory. */
	readonly module: string;
	/** The factory (made by `eventPolicyOf`), called with the options object. */
	readonly export: string;
}

/**
 * A service builder of the catalog supplied to codegen (`--services`):
 * `services.<name> = { "use": name, "options": {...} }` generates
 * `<export>(options)` in the application's `services`. The builder gives the
 * factory of the service; made with `serviceFactoryOf` (in
 * `@afora/core/adapters`) under the same `name`, it is described by the
 * application, so extraction gives the spec back.
 */
export interface ServiceCatalogEntry {
	/** The name `use` refers to (and the `name` given to `serviceFactoryOf`). */
	readonly name: string;
	/** A package or a path relative to the output directory. */
	readonly module: string;
	/** The builder, called with the options object. */
	readonly export: string;
	/** What the service does, for an agent choosing one. */
	readonly description?: string;
	/**
	 * The JSON Schema of its options, which codegen checks the options of a
	 * spec against. Without it, any JSON object is taken.
	 */
	readonly options?: Readonly<Record<string, unknown>>;
	/**
	 * The methods of its value a `service` step may call, each with how many
	 * arguments it takes, or the fewest and the most: `{ "put": [2, 3] }`.
	 * Without it, `check` does not know them. Experimental.
	 */
	readonly methods?: Readonly<
		Record<string, number | readonly [fewest: number, most: number]>
	>;
}

/**
 * A queue backend of the catalog, from the `queues` of the `"afora"` field of
 * a package: `queues.<name>.backend = { "use": name, "options": {...} }`
 * generates `<export>(options)`. The function gives the backend; made with
 * `queueBackendOf` under the same `name`, it is described by the application,
 * so extraction gives the spec back. Experimental.
 */
export interface QueueCatalogEntry {
	/** The name `use` refers to (and the `name` given to `queueBackendOf`). */
	readonly name: string;
	/** A package or a path relative to the output directory. */
	readonly module: string;
	/** The function that makes the backend, called with the options object. */
	readonly export: string;
	readonly description?: string;
	/** The JSON Schema of its options. Without it, any JSON object is taken. */
	readonly options?: Readonly<Record<string, unknown>>;
	/**
	 * What it can do, as `queueBackendOf` is given it, whatever its options:
	 * `check` refuses what a spec asks beyond it. What is left out is checked
	 * when the application is declared.
	 */
	readonly capabilities?: {
		/** The longest delay of a job, in milliseconds. */
		readonly maxDelay?: number;
		readonly uniqueKeys?: boolean;
		readonly ordering?: boolean;
	};
}

/** What codegen needs besides the spec. */
export interface CodegenOptions {
	/** External providers `use` may name; `inMemory` is built in. */
	readonly providers?: readonly ProviderCatalogEntry[];
	/** External stages a pipe may name; `StdStages` (`select`, `openapi`) are built in. */
	readonly stages?: readonly StageCatalogEntry[];
	/** External event policies a command may name; `StdEventPolicies` (`publishEvents`, `outboxEvents`) are built in. */
	readonly policies?: readonly EventPolicyCatalogEntry[];
	/** The service builders `services.<name>.use` may name; none is built in. */
	readonly services?: readonly ServiceCatalogEntry[];
	/** The formulas of packages an entity may list, as `formulaEntriesOf` gives them; those of `StdFormulas` are built in. @experimental */
	readonly formulas?: readonly FormulaCatalogEntry[];
	/** The backends `queues.<name>.backend.use` may name, as the packages declare them; none is built in. */
	readonly queues?: readonly QueueCatalogEntry[];
	/**
	 * The contracts documents of the `remotes` of the spec, by remote name,
	 * as the pin holds them (`afora.remotes.lock.json`): `generate` writes
	 * the service of each from them. Never fetched by `generate` itself.
	 */
	readonly remotes?: Readonly<Record<string, unknown>>;
}

export interface RepositorySpec {
	readonly entity: string;
	/** The methods it has; when omitted, what the standard use cases, the steps and the repositories related to it use. */
	readonly actions?: readonly string[];
	/** Its own provider, or a key of `providers`; it uses the application's when omitted. */
	readonly provider?: ProviderSpec | ProviderKeySpec;
	/** Physical removal (default), or retained rows hidden by deletedAt. */
	readonly deletion?: "hard" | "soft";
	/** The repositories of the entities the entity holds; when omitted, the one repository of each. */
	readonly relations?: readonly string[];
	/** The environments it depends on. */
	readonly environments?: readonly string[];
	/** The keys a text is searched in regardless of case and accents, e.g. `["name"]`. */
	readonly text?: readonly string[];
	/** Its access patterns by name, e.g. `{ "byOwner": { "where": ["owner"] } }`. */
	readonly indexes?: Readonly<Record<string, RepositoryIndexSpec>>;
	/** What a query only a scan serves does (default `"allow"`). */
	readonly scans?: "allow" | "warn" | "reject";
	/**
	 * The parents of its entities, by the key of the entity that holds the id
	 * of the parent: the parent repository, and what its delete does to them,
	 * e.g. `{ "moduleId": { "repository": "Modules", "onDelete": "cascade" } }`.
	 */
	readonly parents?: Readonly<Record<string, RepositoryParentSpec>>;
	/**
	 * The key that scopes its rows (a tenant) and the context value that fills
	 * it, e.g. `{ "key": "projectId", "context": "projectId" }`.
	 */
	readonly scope?: RepositoryScopeSpec;
	/** Each of its writes leaves an entry in the audit log. Needs the top-level `audit`. */
	readonly audit?: boolean;
}

/** What scopes the rows of a repository: a key of the entity, filled from a key of the context. */
export interface RepositoryScopeSpec {
	readonly key: string;
	readonly context: string;
}

/** A parent of the entities of a repository: its repository, and what its delete does to them. */
export interface RepositoryParentSpec {
	readonly repository: string;
	readonly onDelete: "cascade" | "restrict";
}

/** An index of a repository: the keys matched by equality, and the order. */
export interface RepositoryIndexSpec {
	/** The keys matched by equality; `[]` when it only takes a range of `orderBy`. */
	readonly where: readonly string[];
	readonly orderBy?: string;
	/** In the place of `orderBy`: the key of `text` whose start it finds. */
	readonly startsWith?: string;
	/** Alone, with `where: []`: the keys whose words `search` looks for. */
	readonly search?: readonly string[];
	/** The language of the keys of `search`, for Postgres. */
	readonly language?: string;
}

/** A declared exception (`exceptionOf`). */
export interface ExceptionSpec {
	/** One of the `ExceptionLayers` values: `use-case`, `repository`, `command`, ... */
	readonly layer: string;
	/** `"<Name>."` when omitted. */
	readonly message?: string;
	/** Its status (400 to 599) in every output whose `statuses` does not name it. */
	readonly status?: number;
}

/** A blueprint by name, or declared in place. */
export type BlueprintRefSpec = string | { readonly fields: FieldsSpec };

/**
 * A value of a step: a `$reference` (`$now` is the time of the call), a JSON
 * literal (`{ "literal": x }` escapes a `$`), a mapping, or one computed from
 * others, `{ "expr": <expression> }` (experimental).
 */
export type StepValueSpec = unknown;

/** A core exception named in a step: `{ "core": "RepositoryUniqueViolation" }`. */
export interface CoreExceptionRef {
	readonly core: string;
}

/**
 * What an operator of an expression takes: a `$reference`, a JSON literal
 * (`{ "literal": x }` for an object), a list of operands or an expression.
 */
export type StepOperandSpec = unknown;

/**
 * A condition or a value computed from others, one operator per object:
 * `{ "and": [{ "eq": ["$entry.status", "published"] }, { "not": "$canPublish" }] }`.
 *
 * @experimental
 */
export type StepExpressionSpec =
	| { readonly eq: readonly [StepOperandSpec, StepOperandSpec] }
	| { readonly ne: readonly [StepOperandSpec, StepOperandSpec] }
	| { readonly lt: readonly [StepOperandSpec, StepOperandSpec] }
	| { readonly lte: readonly [StepOperandSpec, StepOperandSpec] }
	| { readonly gt: readonly [StepOperandSpec, StepOperandSpec] }
	| { readonly gte: readonly [StepOperandSpec, StepOperandSpec] }
	| { readonly in: readonly [StepOperandSpec, StepOperandSpec] }
	| { readonly and: readonly StepOperandSpec[] }
	| { readonly or: readonly StepOperandSpec[] }
	| { readonly not: StepOperandSpec }
	| { readonly exists: StepOperandSpec }
	| { readonly coalesce: readonly StepOperandSpec[] }
	| { readonly concat: readonly StepOperandSpec[] };

/**
 * What the errors of a step become: the name of an exception, to one the use
 * case lists in `errors`. The original is its `cause`.
 *
 * @experimental
 */
export type StepCatchSpec = Readonly<Record<string, string | CoreExceptionRef>>;

/**
 * Runs a step again, `times` more at most (1 to 10) and `delay` milliseconds
 * apart (0 to 10,000), for the exceptions named in `when`.
 *
 * @experimental
 */
export interface StepRetrySpec {
	readonly times: number;
	readonly delay?: number;
	readonly when: readonly string[];
}

/**
 * What follows an error of the list of a `try`: the first entry whose `on`
 * and `when` match runs its `steps`, with `{ name }` of the error in `as`.
 *
 * @experimental
 */
export interface StepHandlerSpec {
	readonly on?: readonly string[];
	readonly when?: StepExpressionSpec;
	readonly as?: string;
	readonly steps: readonly StepSpec[];
}

/**
 * What a `find` loads with each entity: the children of a repository
 * dependency whose `parents` name the repository read, or their number.
 *
 * @experimental
 */
export interface StepIncludeSpec {
	readonly where?: StepValueSpec;
	readonly orderBy?: StepValueSpec;
	/** At most this many of each entity. */
	readonly limit?: StepValueSpec;
	readonly count?: true;
	/** The key that holds the parent, when several do. */
	readonly by?: string;
	/** What to aggregate of them in place of the entities, as `aggregate` gives it. */
	readonly give?: Readonly<
		Record<string, "count" | Readonly<Record<string, string>>>
	>;
}

/** One step of the DSL, as JSON: see `docs/plans/T15-design.md`. With `when`, it runs only if the expression is `true`. */
export type StepSpec =
	| {
			readonly find: string;
			readonly args?: readonly StepValueSpec[] | string;
			/** By repository dependency; the result is then `{ entity, <dependency> }`. */
			readonly include?: Readonly<Record<string, StepIncludeSpec>>;
			/** Holds the row until the transaction of the command ends; only for `findBy<Key>`. */
			readonly lock?: true;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly ensure: string;
			readonly value: StepValueSpec;
			readonly other?: StepValueSpec;
			readonly error: string | CoreExceptionRef;
			readonly details?: StepValueSpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** Passes when the expression is `true`. */
			readonly ensure: StepExpressionSpec;
			readonly error: string | CoreExceptionRef;
			readonly details?: StepValueSpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly build: string;
			readonly values: StepValueSpec;
			readonly as: string;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly change: string;
			readonly key: string;
			readonly value: StepValueSpec;
			readonly ifPresent?: boolean;
			readonly clear?: "null" | "empty";
			readonly trim?: boolean;
			readonly as?: string;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly change: string;
			readonly from: StepValueSpec;
			readonly keys: readonly string[];
			readonly clear?: "null" | "empty";
			readonly trim?: boolean;
			readonly as?: string;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly invoke: string;
			readonly method: string;
			readonly args?: readonly StepValueSpec[] | string;
			readonly as?: string;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly create: string;
			readonly value: StepValueSpec;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly update: string;
			readonly value: StepValueSpec;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly delete: string;
			readonly value: StepValueSpec;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly restore: string;
			readonly value: StepValueSpec;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** Adds to number keys of a stored entity in one atomic write. Experimental. */
			readonly increment: string;
			/** The id of the entity, or the entity. */
			readonly id: StepValueSpec;
			/** What to add to each key: a number, or a reference to one. */
			readonly by: { readonly [key: string]: StepValueSpec };
			/** The entity to create when the id holds none. */
			readonly create?: StepValueSpec;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** Stores keys of an entity in one atomic write that does not read it first. Experimental. */
			readonly patch: string;
			/** The id of the entity, or the entity. */
			readonly id: StepValueSpec;
			/** The value of each change key it stores; `null` clears an optional one. */
			readonly set: { readonly [key: string]: StepValueSpec };
			/** What the stored entity must hold, and `null` for a key with no value. */
			readonly where?: { readonly [key: string]: StepValueSpec };
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** Stores the same values in every entity that matches, in one atomic write. Experimental. */
			readonly patchMany: string;
			/** Which entities, as in `findMany`: a condition at least. */
			readonly where: { readonly [key: string]: StepValueSpec };
			/** The value of each change key it stores; `null` clears an optional one. */
			readonly set: { readonly [key: string]: StepValueSpec };
			/** The most rows it may write, from 1 to 10000: when more match, none is written. */
			readonly limit: number;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** Adds to number keys of every entity that matches, in one atomic write. Experimental. */
			readonly incrementMany: string;
			/** Which entities, as in `findMany`: a condition at least. */
			readonly where: { readonly [key: string]: StepValueSpec };
			/** What to add to each key: a number, or a reference to one. */
			readonly by: { readonly [key: string]: StepValueSpec };
			/** The most rows it may write, from 1 to 10000: when more match, none is written. */
			readonly limit: number;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** Deletes every entity that matches, in one atomic write. Experimental. */
			readonly deleteMany: string;
			/** Which entities, as in `findMany`: a condition at least. */
			readonly where: { readonly [key: string]: StepValueSpec };
			/** The most rows it may write, from 1 to 10000: when more match, none is written. */
			readonly limit: number;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly call: string;
			readonly input: StepValueSpec;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** `"<service>.<method>"`. Experimental. */
			readonly service: string;
			readonly args?: readonly StepValueSpec[] | string;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** A key of `jobs`. */
			readonly enqueue: string;
			readonly input: StepValueSpec;
			/** A duration, `{ "minutes": 5 }`. Not with `at`. */
			readonly delay?: StepValueSpec;
			/** A date with its offset. Not with `delay`. */
			readonly at?: StepValueSpec;
			/** Not stored again while a job of the same key is. */
			readonly key?: StepValueSpec;
			readonly as?: string;
			readonly when?: StepExpressionSpec;
	  }
	| {
			readonly run: string;
			/** The function, imported as it is. */
			readonly fn: ImportRef;
			readonly args?: readonly StepValueSpec[] | string;
			/** Checks the `args` when the step runs: each against the field at its position. */
			readonly params?: BlueprintRefSpec;
			/** The field the result is, checked when the step runs; without it, nothing is known of the result. */
			readonly returns?: FieldSpec;
			readonly as?: string;
			readonly catch?: StepCatchSpec;
			readonly retry?: StepRetrySpec;
			readonly when?: StepExpressionSpec;
	  }
	| { readonly return: StepValueSpec; readonly when?: StepExpressionSpec }
	| {
			/** A `$reference` to a list: `steps` run once per item, in order. */
			readonly each: string;
			/** The name of the item, in `steps` only. */
			readonly item: string;
			readonly steps: readonly StepSpec[];
			/** A `$reference`: what each run gives to the list of `as`. */
			readonly collect?: string;
			/** The most items: with more, the step throws before it runs any. */
			readonly limit?: number;
			readonly as?: string;
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** Steps that may fail; in a transaction, what they did is undone when they do. */
			readonly try: readonly StepSpec[];
			readonly catch: readonly StepHandlerSpec[];
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** A `$reference`: `present` runs when it is neither missing nor `null`, else `absent`. */
			readonly cases: string;
			readonly present?: readonly StepSpec[];
			readonly absent?: readonly StepSpec[];
			readonly when?: StepExpressionSpec;
	  }
	| {
			/** A `$reference`: the list of `of` with the name of its value runs, else `default`. */
			readonly cases: string;
			readonly of: Readonly<Record<string, readonly StepSpec[]>>;
			readonly default?: readonly StepSpec[];
			readonly when?: StepExpressionSpec;
	  };

/** How a use case is implemented: the steps DSL, or a hand-written class. */
export type UseCaseImplementationSpec =
	| { readonly steps: readonly StepSpec[] }
	| ImportRef;

/** Where a use case is served over HTTP: the `route` of `useCaseOf`. */
export interface RouteSpec {
	readonly method: string;
	readonly path?: string;
	readonly status?: 200 | 201 | 202 | 204;
	/** The other statuses `execute` may choose with `withStatus`, e.g. `[503]`. */
	readonly statuses?: readonly number[];
	readonly query?: readonly string[];
	readonly headers?: Readonly<Record<string, string>>;
	readonly cookie?: Readonly<Record<string, string>>;
	readonly setCookie?: Readonly<
		Record<string, Readonly<Record<string, unknown>>>
	>;
	/** Only on a `delete`: read the keys with no other place from a JSON body. */
	readonly body?: boolean;
}

/**
 * A flag of the application: the `flagOf` of its name.
 *
 * @experimental
 */
export interface FlagSpec {
	/** What its value is: any field. */
	readonly field: FieldSpec;
	/** Its value when no rule gives one. */
	readonly default?: unknown;
	/** Whether a client may be told of it. */
	readonly visible?: boolean;
}

/** Who may call a use case: the `access` of `useCaseOf`. */
export type AccessSpec =
	| {
			readonly public: true;
			/** A boolean flag of `flags` that must be on for the caller. Experimental. */
			readonly flag?: string;
	  }
	| {
			readonly public?: false;
			/** A boolean flag of `flags` that must be on for the caller. Experimental. */
			readonly flag?: string;
			readonly scopes?: readonly string[];
			readonly owner?: { readonly input: string; readonly claim?: string };
			readonly context?: Readonly<Record<string, string>>;
			/** The scopes are those the caller holds in the tenant this context key names, or everywhere. */
			readonly tenant?: { readonly context: string };
			/** The caller has a verified email. Experimental. */
			readonly verified?: true;
			/** The caller signed in with a second factor. Experimental. */
			readonly secondFactor?: true;
	  };

/** One of the `limits` of a use case, as the core declares it. */
interface LimitSpec {
	readonly max: number;
	/**
	 * `"subject"`, `"claims.<name>"`, `"context.<key>"` or `"input.<key>"`; a
	 * list is one count for the values together.
	 */
	readonly per: string | readonly string[];
	/** `{ "minutes": 15 }`: 1 second to 366 days. */
	readonly window: DurationSpec;
}

export interface UseCaseSpec {
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly deprecated?: boolean;
	readonly route?: RouteSpec;
	readonly access?: AccessSpec;
	/** A repeated call with the same key is answered once. Needs the top-level `idempotency`. */
	readonly idempotent?: boolean;
	/** How many times it may be called in a window of time, before a 429. Experimental. */
	readonly limits?: readonly LimitSpec[];
	/** The topics after whose events a client that follows it reads again. Experimental. */
	readonly live?: { readonly topics: readonly string[] };
	/** How its input is shown: for interfaces only. @experimental */
	readonly presentation?: UseCasePresentation;
	readonly input: BlueprintRefSpec;
	/**
	 * A blueprint, or a list written as a field: `"Article[]"`,
	 * `{ "type": "Article", "list": { "maxItems": 50 } }` or
	 * `{ "fields": {...}, "list": true }`.
	 */
	readonly response: BlueprintRefSpec | FieldSpec;
	readonly context?: BlueprintRefSpec;
	/**
	 * What each part of an answer given in parts must be, for a hand-written
	 * `async *execute()`. Experimental.
	 */
	readonly parts?: BlueprintRefSpec;
	/** Key -> name of a use case, repository or environment, of a service (a key of `services`), `"Logger"` or `"CurrentDelivery"`. */
	readonly dependencies?: Readonly<Record<string, string>>;
	/** The flags it reads, in `this.flags` or `$flags.<name>`. Experimental. */
	readonly flags?: readonly string[];
	/** Declared exceptions or core exceptions (by class name) a caller should expect. */
	readonly errors?: readonly string[];
	/**
	 * How it runs. Without it, the use case is a contract (`contractOf`):
	 * what a client calls, as `afora-codegen client` writes it, with no
	 * `context` or `dependencies`, which no command runs.
	 */
	readonly implementation?: UseCaseImplementationSpec;
	/** Only a standard use case has them (`GenericUseCaseSpec`). */
	readonly generic?: undefined;
	readonly repository?: undefined;
	readonly options?: undefined;
}

/**
 * A standard use case a platform calls, made for no repository:
 * `"health"` says the process is up (`GET /health`) and `"ready"` asks the
 * providers of the application (`GET /ready`, 503 when one does not answer).
 * Both are public unless `access` says otherwise.
 */
export interface ProbeUseCaseSpec {
	readonly generic: "health" | "ready";
	/** Of `"ready"` only: how long each provider gets to answer, 2000 by default. */
	readonly options?: { readonly timeoutMs?: number };
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly deprecated?: boolean;
	readonly route?: RouteSpec;
	readonly access?: AccessSpec;
	/** Its `label` alone. @experimental */
	readonly presentation?: Pick<UseCasePresentation, "label">;
	readonly repository?: undefined;
	readonly idempotent?: undefined;
	readonly limits?: undefined;
	readonly live?: undefined;
	readonly input?: undefined;
	readonly response?: undefined;
	readonly context?: undefined;
	readonly parts?: undefined;
	readonly dependencies?: undefined;
	readonly errors?: undefined;
	readonly implementation?: undefined;
}

/**
 * A standard use case made for a repository (`StdUseCases`): what it takes,
 * returns and does follows the repository and its entity.
 */
export interface GenericUseCaseSpec {
	/** The standard use case: `create`, `list`, `publish`, `changePassword`... */
	readonly generic: string;
	/** The name of a declared repository. */
	readonly repository: string;
	/**
	 * Its options, as JSON; exceptions in `errors` by name, or `{ "core": "Name" }`.
	 * Among them `owner` (`{ key?, context }`, `key: "id"` for an entity that is
	 * the caller), `relations` (`create`, `register`: `{ <key>: { shared: true } }`)
	 * `filter` (`list`: optional keys of the input, by equality or `{ key, range: true }`)
	 * and `maxLimit` (`list`, 100 by default).
	 */
	readonly options?: Readonly<Record<string, unknown>>;
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly deprecated?: boolean;
	/** Beside `generic`, like the metadata: not in `options`. */
	readonly route?: RouteSpec;
	readonly access?: AccessSpec;
	/** A repeated call with the same key is answered once. Needs the top-level `idempotency`. */
	readonly idempotent?: boolean;
	/** How many times it may be called in a window of time, before a 429. Experimental. */
	readonly limits?: readonly LimitSpec[];
	/** The topics after whose events a client that follows it reads again. Experimental. */
	readonly live?: { readonly topics: readonly string[] };
	/** Its `label` alone: the factory makes the input. @experimental */
	readonly presentation?: Pick<UseCasePresentation, "label">;
	/** Only a use case written in the spec has them (`UseCaseSpec`). */
	readonly input?: undefined;
	readonly response?: undefined;
	readonly context?: undefined;
	readonly parts?: undefined;
	readonly dependencies?: undefined;
	readonly errors?: undefined;
	readonly implementation?: undefined;
}

/**
 * Where the application stores its deliveries: generates the repository
 * `Deliveries`, over the entity `Delivery` of the core.
 */
export interface DeliverySpec {
	/** A key of `providers`: the one of the repositories whose commands store deliveries. That of the application by default. */
	readonly provider?: string;
	/** How long a delivery that is done is kept: one day at least, 7 days by default. */
	readonly retention?: {
		readonly days?: number;
		readonly hours?: number;
		readonly minutes?: number;
		readonly seconds?: number;
	};
	/** The settings of its queues, by name: `concurrency` is how many deliveries run at once in each process, 5 by default. */
	readonly queues?: {
		readonly [name: string]: { readonly concurrency?: number };
	};
}

/** A length of time, its units added up: `{ "minutes": 5 }`. */
export interface DurationSpec {
	readonly days?: number;
	readonly hours?: number;
	readonly minutes?: number;
	readonly seconds?: number;
}

/** A named queue: how many of its deliveries run at once in each process, and where they wait. */
export interface QueueSpec {
	/** 5 by default. */
	readonly concurrency?: number;
	/** What holds its jobs, of the catalog or written by hand; the database without one. */
	readonly backend?:
		| {
				readonly use: string;
				readonly options?: Readonly<Record<string, unknown>>;
		  }
		| { readonly import: string };
}

/** A use case, or an operation of a command, run outside the request. */
export interface JobSpec {
	/** The name of a use case, or `"<Command>.<operation>"`. */
	readonly run: string;
	/** `"default"` by default. */
	readonly queue?: string;
	readonly maxAttempts?: number;
	/** How long one attempt may take, at most. */
	readonly lease?: DurationSpec;
	readonly backoff?: {
		readonly first?: DurationSpec;
		readonly factor?: number;
		readonly max?: DurationSpec;
	};
	/** The context of the operation, which no user gives; `"$input.<key>"` takes a key of the input. */
	readonly context?: Readonly<Record<string, unknown>>;
}

/** When a job is enqueued: every so often, or by a cron expression read in UTC. */
export type ScheduleSpec = {
	/** A key of `jobs`. */
	readonly job: string;
	readonly input?: Readonly<Record<string, unknown>>;
} & (
	| { readonly every: DurationSpec; readonly cron?: undefined }
	| { readonly cron: string; readonly every?: undefined }
);

/** Who is in a tenant and with which role (`teamOf`), for the standard use cases of a team. Experimental. */
export interface TeamSpec {
	/** The repository of the tenant, without a `scope`, as the other two. */
	readonly teams: string;
	/** The repository of the members, of an entity with the plugin `teamMember`. */
	readonly members: string;
	readonly accounts: string;
	/** The context key that says the team of a call. */
	readonly context: string;
	/** The scopes of each role, by its name. */
	readonly roles: Readonly<Record<string, readonly string[]>>;
	/** The role that owns, which holds every scope of the others. */
	readonly owner: string;
	/** The scope that manages the members and invites. */
	readonly manage: string;
	/** The scoped repository of the API keys that end with who made them. */
	readonly keys?: string;
	/** The repository of the invitations, of an entity with the plugin `teamInvitation`, without a `scope`. */
	readonly invitations?: string;
	/** The key of the accounts that holds their proven email. */
	readonly verified?: string;
}

/** The operation that runs when an event is published. */
export interface SubscriptionSpec {
	/** `"<Entity>.<event>"`, split at the first dot. */
	readonly on: string;
	/** `"<Command>.<operation>"`. */
	readonly run: string;
	/** Values, with `$event.<path>` for those of the event. */
	readonly input?: Readonly<Record<string, unknown>>;
	readonly queue?: string;
	readonly context?: Readonly<Record<string, unknown>>;
}

/** Where the answers of `idempotent` operations are kept, as `DeliverySpec` for deliveries. */
export interface IdempotencySpec {
	readonly provider?: string;
	/** How long an answer is kept, and its key refuses another input. */
	readonly retention?: DurationSpec;
}

/** Where the entries of the repositories with `"audit": true` are kept, as `DeliverySpec` for deliveries. */
export interface AuditSpec {
	readonly provider?: string;
	/** How long an entry is kept; for good without it. */
	readonly retention?: DurationSpec;
	/** The key of the context that holds the tenant of a call: a call reads the entries of its own. */
	readonly tenant?: string;
}

/** An event policy of the catalog with its JSON options: `{ "policy": "publishEvents", "options": {...} }`. */
export interface EventPolicySpec {
	readonly policy: string;
	readonly options?: Readonly<Record<string, unknown>>;
}

/** A command (`commandOf`). */
export interface CommandSpec {
	readonly description?: string;
	readonly tags?: readonly string[];
	readonly context?: BlueprintRefSpec;
	/** Operation name -> name of a use case; required without `resources`. */
	readonly useCases?: Readonly<Record<string, string>>;
	/**
	 * The resources it serves, by repository: the standard operations over
	 * each, with the use cases of the formulas of its entity.
	 *
	 * @experimental
	 */
	readonly resources?: Readonly<Record<string, ResourceSpec>>;
	/** `false` by default. */
	readonly transaction?: boolean;
	/** The environments it depends on, given to its use cases and event handlers. */
	readonly environments?: readonly string[];
	/** `"after-commit"` by default; a policy of the catalog (`publishEvents`, `outboxEvents`) or a handler written by hand. */
	readonly events?: "after-commit" | "manual" | EventPolicySpec | ImportRef;
	readonly onEventError?: ImportRef;
}

/** One stage of an output pipe: a catalog transform or sink with JSON options, or a hand-written stage. */
export type PipeEntrySpec =
	| {
			readonly transform: string;
			readonly options?: Readonly<Record<string, unknown>>;
	  }
	| {
			readonly sink: string;
			readonly options?: Readonly<Record<string, unknown>>;
	  }
	| ImportRef;

/** An output (`outputOf`). */
export interface OutputSpec {
	/** The commands it serves; when omitted, only those derived from the use cases no command holds. */
	readonly commands?: readonly string[];
	/** Status (400 to 599) by exception name. */
	readonly statuses?: Readonly<Record<string, number>>;
	/** With `required: true`, an operation that declares no `access` is refused. */
	readonly access?: { readonly required?: boolean };
	readonly pipe: readonly PipeEntrySpec[];
}

/** A service built by a builder of the catalog (`--services`), with its JSON options. */
export interface ServiceUseSpec {
	readonly use: string;
	readonly options?: Readonly<Record<string, unknown>>;
}

/** A service whose factory is written by hand. */
export interface ServiceImportSpec extends ImportRef {
	/**
	 * Experimental. The methods of its value and how many arguments each
	 * takes, a count or `[fewest, most]`, which `check` verifies the `service`
	 * steps against.
	 */
	readonly methods?: Readonly<
		Record<string, number | readonly [number, number]>
	>;
}

/** A service: its factory written by hand, or a builder of the catalog. */
export type ServiceSpec = ServiceImportSpec | ServiceUseSpec;

/** An environment variable the generated code reads at each call: credentials never sit in a spec. */
export interface EnvRef {
	readonly env: string;
}

/** A header sent with each call of a remote: the value of an environment variable, after `prefix`. */
export interface RemoteHeaderSpec extends EnvRef {
	/** Written before the value: `"Bearer "`. */
	readonly prefix?: string;
}

/**
 * A deployed afora application, as a service (`remoteServiceOf`): where its
 * contracts document is read (an `https:` URL, or a JSON file of the
 * project), where it is called, and the headers its calls send, each read
 * from the environment of the caller.
 */
export interface RemoteSpec {
	readonly spec: string;
	readonly baseUrl: string | EnvRef;
	readonly headers?: Readonly<Record<string, RemoteHeaderSpec>>;
	readonly description?: string;
}

/**
 * A field of a view: a path of its source (`"$.author.name"`), another view
 * of a value there or of each item of a list, or what a function gives.
 */
type ViewFieldSpec =
	| string
	| { readonly view: string; readonly of: string }
	| {
			/** The name of the function, unique in the view. */
			readonly run: string;
			readonly fn: ImportRef;
			/** Paths of the source, or JSON values. */
			readonly args?: readonly unknown[];
			/** The blueprint of the arguments, one field each, in order. */
			readonly params?: string | { readonly fields: FieldsSpec };
			readonly returns: FieldSpec;
	  };

/** What a response shows of an entity, a record or a blueprint (`viewOf`). */
export interface ViewSpec {
	readonly of: string;
	/** For a source that is what a read with `include` gives: the entity of the children, or `{ count: true }`, by name. */
	readonly include?: Readonly<
		Record<string, string | { readonly count: true }>
	>;
	readonly fields: Readonly<Record<string, ViewFieldSpec>>;
}

/** The afora.json document. */
export interface Spec {
	readonly $schema?: string;
	readonly version: 1;
	/** The name of the generated application. */
	readonly name?: string;
	/**
	 * The languages of the localized fields.
	 *
	 * @experimental
	 */
	readonly languages?: {
		readonly default: string;
		readonly others: readonly string[];
		readonly fallback?: Readonly<Record<string, readonly string[]>>;
	};
	/** Other specs whose declarations this one uses: a relative path or a package. */
	readonly extends?: readonly string[];
	readonly output?: { readonly dir: string };
	/**
	 * The experimental parts (`"jobs"`) and package entries
	 * (`"@afora/mail/smtp"`) the project accepts, so that `check` does not warn
	 * about them. Generates nothing.
	 */
	readonly experimental?: readonly string[];
	/** The provider the repositories use unless they declare their own, or a key of `providers`. */
	readonly provider?: ProviderSpec | ProviderKeySpec;
	/** Named providers (generated as `Providers`, made by `providersOf`), by camelCase key. */
	readonly providers?: Readonly<Record<string, ProviderSpec>>;
	/** How the application logs. */
	readonly log?: LogSpec;
	/** What traces the application (`applicationOf({ trace })`): a tracer written by hand, e.g. `otelTracer()`. */
	readonly trace?: ImportRef;
	/** Where event policies publish (`applicationOf({ publishers })`), by camelCase key: a publisher written by hand. */
	readonly publishers?: Readonly<Record<string, ImportRef>>;
	/** Where deliveries are stored (`applicationOf({ delivery })`): what `outboxEvents` needs. */
	readonly delivery?: DeliverySpec;
	/** Named queues. */
	readonly queues?: Readonly<Record<string, QueueSpec>>;
	readonly jobs?: Readonly<Record<string, JobSpec>>;
	readonly schedules?: Readonly<Record<string, ScheduleSpec>>;
	/** The flags of the application (`applicationOf({ flags })`), by camelCase name. Experimental. */
	readonly flags?: Readonly<Record<string, FlagSpec>>;
	/** Notices of `@afora/notifications`, by camelCase name. Experimental. */
	readonly notifications?: Readonly<Record<string, NotificationSpec>>;
	/** What delivers each channel of `notifications`. Experimental. */
	readonly notificationChannels?: NotificationChannelsSpec;
	/** Where `notifications` reach a receiver: a service with `addressOf`. Experimental. */
	readonly recipients?: ImportRef;
	/** The teams that the standard use cases `team*` name, by PascalCase name. */
	readonly teams?: Readonly<Record<string, TeamSpec>>;
	/** The operations that run when an event is raised (`applicationOf({ subscriptions })`), by name; they need `delivery`. */
	readonly subscriptions?: Readonly<Record<string, SubscriptionSpec>>;
	readonly idempotency?: IdempotencySpec;
	readonly audit?: AuditSpec;
	/**
	 * The services of the use cases (`applicationOf({ services })`), by name:
	 * the factory of each, written by hand, that makes its value per call, or
	 * a builder of the service catalog given to codegen. A use case names one
	 * in its `dependencies`.
	 */
	readonly services?: Readonly<Record<string, ServiceSpec>>;
	/**
	 * Deployed afora applications the use cases call, by name, each a service
	 * of the application made from its contracts (read as data, pinned, never
	 * loaded as code).
	 */
	readonly remotes?: Readonly<Record<string, RemoteSpec>>;
	readonly properties?: Readonly<Record<string, PropertySpec>>;
	readonly blueprints?: Readonly<Record<string, BlueprintSpec>>;
	readonly records?: Readonly<Record<string, RecordSpec>>;
	readonly entities?: Readonly<Record<string, RecordSpec>>;
	/** What a response shows of an entity, a record or a blueprint (`viewOf`), by name: a blueprint wherever one is named. */
	readonly views?: Readonly<Record<string, ViewSpec>>;
	readonly environments?: Readonly<Record<string, EnvironmentSpec>>;
	readonly repositories?: Readonly<Record<string, RepositorySpec>>;
	readonly exceptions?: Readonly<Record<string, ExceptionSpec>>;
	readonly useCases?: Readonly<
		Record<string, UseCaseSpec | GenericUseCaseSpec | ProbeUseCaseSpec>
	>;
	readonly commands?: Readonly<Record<string, CommandSpec>>;
	readonly outputs?: Readonly<Record<string, OutputSpec>>;
}

/** A spec with the specs it extends, already loaded, by the reference it uses. */
export interface ResolvedSpec {
	readonly spec: Spec;
	readonly extends?: Readonly<Record<string, ResolvedSpec>>;
}

/** One problem found in a spec. */
export interface SpecIssue {
	/** Where, in the JSON: `["entities", "User", "fields", "age"]`. */
	readonly path: readonly (string | number)[];
	/** A stable, machine-readable code. */
	readonly code: string;
	/** What is wrong and how to fix it. */
	readonly message: string;
	/**
	 * The fix, when it is one name: the declared name, key, action, step,
	 * ensure kind or catalog entry that the name given was most likely meant
	 * to be (`"email"` for `"emial"`). Absent when no single name is close.
	 */
	readonly suggestion?: string;
	/** A change to the spec that fixes the issue, when one is known. */
	readonly fix?: SpecFix;
}

/** One operation of a JSON Patch (RFC 6902) on the spec. */
export type SpecPatchOperation =
	| {
			readonly op: "add" | "replace" | "test";
			readonly path: string;
			readonly value: unknown;
	  }
	| { readonly op: "remove"; readonly path: string }
	| {
			readonly op: "move" | "copy";
			readonly from: string;
			readonly path: string;
	  };

/** A change that fixes an issue. */
export interface SpecFix {
	/**
	 * `"safe"`: the only candidate, and it changes no meaning, so a tool may
	 * apply it on its own; `"review"`: someone has to decide.
	 */
	readonly safety: "safe" | "review";
	readonly ops: readonly SpecPatchOperation[];
}

/** A value `deriveSpec` filled in because the spec leaves it out. */
export interface DerivedValue {
	/** Where, in the JSON: `["repositories", "Posts", "actions"]`. */
	readonly path: readonly (string | number)[];
	readonly value: unknown;
	/** The paths of the declarations it was derived from. */
	readonly from: readonly (readonly (string | number)[])[];
	/** The formula it comes from, when one gives it. */
	readonly origin?: {
		readonly formula: string;
		readonly version: string;
		readonly option?: string;
	};
}

/** A spec with what it leaves out filled in, and what was filled in. */
export interface DerivedSpec {
	readonly spec: Spec;
	readonly derived: readonly DerivedValue[];
	/**
	 * What the author should know of the commands derived, in the shape of the
	 * issues: what is left out of them, and what they serve with no `access`.
	 */
	readonly notes: readonly SpecIssue[];
}

export const COLLECTIONS = [
	"properties",
	"blueprints",
	"records",
	"entities",
	"views",
	"environments",
	"repositories",
	"exceptions",
	"useCases",
	"commands",
	"outputs",
] as const;

export type CollectionKey = (typeof COLLECTIONS)[number];

export type DeclKind =
	| "property"
	| "blueprint"
	| "record"
	| "entity"
	| "environment"
	| "repository"
	| "exception"
	| "useCase"
	| "command"
	| "output";

export const KIND_OF: Readonly<Record<CollectionKey, DeclKind>> = {
	properties: "property",
	blueprints: "blueprint",
	records: "record",
	entities: "entity",
	// A view is the blueprint of what it gives.
	views: "blueprint",
	environments: "environment",
	repositories: "repository",
	exceptions: "exception",
	useCases: "useCase",
	commands: "command",
	outputs: "output",
};

export const DEFAULT_OUTPUT_DIR = "src/domain";

/**
 * A notice of `@afora/notifications`: its data and, for each channel, its
 * strings with `{{key.path}}`.
 *
 * @experimental
 */
export interface NotificationSpec {
	/** A declared blueprint: the data. */
	readonly blueprint: string;
	readonly channels: {
		readonly mail?: {
			readonly subject: string;
			readonly text: string;
			readonly html?: string;
		};
		readonly inApp?: {
			readonly title: string;
			readonly text: string;
			readonly link?: string;
		};
		readonly push?: {
			readonly title: string;
			readonly body: string;
			readonly link?: string;
		};
		readonly sms?: { readonly text: string };
	};
	/** `false`: the receiver cannot turn it off. */
	readonly mutable?: boolean;
	/** Whether each channel is on for who chose nothing. */
	readonly defaults?: Readonly<Partial<Record<string, boolean>>>;
	/** A repository of `notificationPreferences`. */
	readonly preferences?: string;
	/** For `inApp`: the repository of `inbox`, and the `Command.operation` of `Box<Name>`. */
	readonly inbox?: { readonly repository: string; readonly operation: string };
	/** The context key of the tenant, when no repository says it. */
	readonly tenant?: string;
}

/** A process variable: a secret is never a literal of the spec. */
export interface VariableRef {
	readonly env: string;
}

/** What delivers each channel of `notifications`. @experimental */
export interface NotificationChannelsSpec {
	/** A mail service of `services`. */
	readonly mail?: {
		readonly service: string;
		readonly from?: string;
	};
	readonly push?: {
		readonly vapid: {
			readonly publicKey: VariableRef;
			readonly privateKey: VariableRef;
			readonly subject: string;
		};
		/** A repository of `pushSubscriptions`. */
		readonly subscriptions: string;
		readonly hosts?: readonly string[];
	};
	/** A service of `services` that is a channel of SMS. */
	readonly sms?: { readonly service: string };
}
