import * as core from "@afora/core";
import {
	type AnyRecordPlugin,
	Std,
	StdRecordPlugins,
	type UseCasePluginRequires,
} from "@afora/core";
import {
	ENTITY_IDENTITY_KEYS,
	RESERVED_ENTITY_KEYS,
	RESERVED_RECORD_KEYS,
	stageKindOf,
} from "@afora/core/adapters";
import {
	type AnyFormula,
	type FormulaCatalogEntry,
	type FormulaRequirements,
	StdFormulas,
} from "@afora/core/experimental";
import { ENSURE_KINDS, type EnsureKindInfo } from "./ensure-kinds";
import { shortened } from "./formula-data";
import { installedFormulas } from "./formula-installed";

/** The key a versioned entity adds to its identity. */
const VERSION_KEY = "version";

/**
 * The types of `@afora/core` the generated code imports (`import { type X }`):
 * not in `Object.keys(core)`, which lists its values only, and as taken.
 */
const CORE_TYPE_IMPORTS = ["EventDefinition", "ServiceOf"] as const;

/**
 * The identity keys of an entity declaration: those of every entity, and
 * `version` when it is `versioned`.
 */
export function identityKeysOf(spec: {
	readonly versioned?: unknown;
}): readonly string[] {
	const keys = catalog().identityKeys;
	return spec.versioned === true ? [...keys, VERSION_KEY] : keys;
}

/** The type an id has on the wire, in JSON and in the schemas `toOpenAPI` and `jsonSchemaOf` give. */
export type IdWireType = "string" | "integer";

/** One value of `id` in an entity declaration, and what an id of it is. */
export interface IdStrategyInfo {
	/** The value of `entities.<Name>.id`. */
	readonly name: "uuid7" | "uuid" | "key" | "serial";
	/** The type of the id on the wire: what a client types it as (`string`, or `integer` for a `number`). */
	readonly wire: IdWireType;
	/** The export of `@afora/core` the generated entity passes as `id`; none for the default. */
	readonly export?: "Uuid" | "Key" | "Serial";
}

/** The id strategies, in the order the schema lists them. */
const ID_STRATEGIES: readonly IdStrategyInfo[] = [
	{ name: "uuid7", wire: "string" },
	{ name: "uuid", wire: "string", export: "Uuid" },
	{ name: "key", wire: "string", export: "Key" },
	{ name: "serial", wire: "integer", export: "Serial" },
];

/**
 * The wire type of the id of an entity declaration: `"integer"` for a
 * `serial`, `"string"` for the others (a left out `id` is `uuid7`).
 */
export function idWireTypeOf(spec: { readonly id?: unknown }): IdWireType {
	return (
		ID_STRATEGIES.find((strategy) => strategy.name === spec.id)?.wire ??
		"string"
	);
}

/** The kind of JSON Schema a Std property validates; it tells which `with` options apply. */
export type SchemaKind = "string" | "number" | "integer" | "boolean" | "other";

export interface StdPropertyInfo {
	/** The name to use in a spec: `"email"`. */
	readonly name: string;
	/** The class exported by `@afora/core`: `Email`. */
	readonly export: string;
	readonly schemaType: SchemaKind;
	/** Always masked by `toJSON()`. */
	readonly sensitive: boolean;
	/** Makes the key unique (repositories get `findBy<Key>`). */
	readonly unique: boolean;
	/** Absent by default. */
	readonly optional: boolean;
	/** The keys `with` accepts for this property. */
	readonly options: readonly string[];
	/** Whether a spec can use it (the `schema` property needs a TypeBox schema, which JSON cannot carry). */
	readonly usable: boolean;
}

export interface RecordPluginInfo {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	readonly keys: readonly string[];
	readonly sensitive: readonly string[];
	readonly unique: readonly string[];
	readonly change: readonly string[];
	readonly members: readonly string[];
	/** The package that brings it with a formula; a standard one has none. @experimental */
	readonly package?: string;
}

/** A formula: what it gives an entity. @experimental */
export interface FormulaInfo {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	/** The record plugins it applies. */
	readonly plugins: readonly string[];
	/** The options it takes. */
	readonly options: readonly string[];
	/** What the entity must have; present only when it asks for something. */
	readonly requires?: FormulaRequirements;
	/** Why it uses each sensitive key it does; present only when it uses some. */
	readonly sensitive?: Readonly<Record<string, string>>;
	/** Those options with the type, the kinds of key or the field of each, and whether it can be left out; only of one of a package. */
	readonly takes?: FormulaCatalogEntry["options"];
	/** The package that exports it; a standard one has none. */
	readonly package?: string;
}

/** A standard use case: what its repository and its entity must have. */
export interface GenericUseCaseInfo {
	readonly name: string;
	readonly version: string;
	readonly description?: string;
	/** The actions the repository must declare. */
	readonly actions: readonly string[];
	/** The record plugins the entity must have. */
	readonly plugins: readonly string[];
	/** The options it takes, beside name, description, tags and deprecated. */
	readonly options: readonly string[];
	/**
	 * The paths of its input and response that hold the id of its entity
	 * (dotted, `[]` for the item of a list), the response key as `as` leaves
	 * it by default (`item`). A path is typed by the `id` of the entity (see
	 * `idWireTypeOf`); `useCaseIdsOf` resolves them for a spec, with the ids
	 * of the keys of the entity.
	 */
	readonly ids?: {
		readonly input: readonly string[];
		readonly response: readonly string[];
	};
	/** The package that brings it with a formula, whose options are not known here; a standard one has none. @experimental */
	readonly package?: string;
}

export interface FactoryInfo {
	readonly name: string;
	/** How to write it in a spec. */
	readonly spec: string;
}

/** A stage `@afora/core` ships in `StdStages`. */
interface StageInfo {
	/** The name `transform` or `sink` refers to in a pipe. */
	readonly name: string;
	readonly kind: "transform" | "sink";
	readonly builtin: true;
}

export interface Catalog {
	readonly properties: readonly StdPropertyInfo[];
	readonly factories: readonly FactoryInfo[];
	readonly recordPlugins: readonly RecordPluginInfo[];
	/** What an entity lists in `formulas`. @experimental */
	readonly formulas: readonly FormulaInfo[];
	/** Keys no record or entity may declare. */
	readonly reservedRecordKeys: readonly string[];
	/** Keys no entity may declare, besides the reserved record keys. */
	readonly reservedEntityKeys: readonly string[];
	/** The keys an entity gets by itself. */
	readonly identityKeys: readonly string[];
	/** The values of an entity's `id` and the wire type of each. */
	readonly idStrategies: readonly IdStrategyInfo[];
	/** The actions a repository can list, and the rule of each. */
	readonly repositoryActions: readonly { action: string; rule: string }[];
	/** The kinds of an `ensure` step: whether each takes `other`, and its rule. */
	readonly ensureKinds: readonly EnsureKindInfo[];
	/** The values of `ExceptionLayers`: what an exception's `layer` may be. */
	readonly exceptionLayers: readonly string[];
	/** Exceptions `@afora/core` exports: a use case may list them in `errors` and `ensure` them without declaring them. */
	readonly coreExceptions: readonly string[];
	/** The built-in stages (`StdStages`) a pipe may name; others come from the `stages` option. */
	readonly stages: readonly StageInfo[];
	/** The built-in event policies (`StdEventPolicies`) a command may name; others come from the `policies` option. */
	readonly policies: readonly {
		readonly name: string;
		readonly builtin: true;
	}[];
	/** Everything `@afora/core` exports, its types the generated code imports included; a declaration cannot take one of these names. */
	readonly reservedDeclarationNames: readonly string[];
	/** The standard use cases a use case declaration can name in `generic`. */
	readonly useCases: readonly GenericUseCaseInfo[];
}

/** The metadata options every property takes. */
const METADATA_OPTIONS = [
	"title",
	"description",
	"examples",
	"deprecated",
	"readOnly",
	"writeOnly",
	"default",
] as const;
const STRING_OPTIONS = ["min", "max", "pattern"] as const;
const NUMBER_OPTIONS = [
	"min",
	"max",
	"exclusiveMin",
	"exclusiveMax",
	"multipleOf",
] as const;

/** The options `Url` takes beside those of a string. */
const URL_OPTIONS = ["protocols", "hosts"] as const;

/** Properties whose class cannot be used from JSON. */
const UNUSABLE = new Set(["schema"]);

interface RuntimeProperty {
	readonly type: {
		readonly name: string;
		readonly sensitive?: boolean;
		readonly unique?: boolean;
		readonly optional?: boolean;
		readonly schema: { readonly type: { Type(): unknown } };
	};
}

/** The JSON types a schema, or each side of a union of them, validates. */
function schemaTypesOf(schema: unknown): Set<unknown> {
	const { type, anyOf } = schema as {
		type?: unknown;
		anyOf?: readonly { type?: unknown }[];
	};
	return new Set(
		typeof type === "string" ? [type] : (anyOf ?? []).map((s) => s.type),
	);
}

function schemaKindOf(schema: unknown): SchemaKind {
	const types = schemaTypesOf(schema);
	if (types.size !== 1) return "other";
	const [only] = [...types];
	return only === "string" ||
		only === "number" ||
		only === "integer" ||
		only === "boolean"
		? only
		: "other";
}

function optionsOf(kind: SchemaKind): readonly string[] {
	if (kind === "string") return [...METADATA_OPTIONS, ...STRING_OPTIONS];
	if (kind === "number" || kind === "integer") {
		return [...METADATA_OPTIONS, ...NUMBER_OPTIONS];
	}
	return [...METADATA_OPTIONS];
}

function recordPluginInfo(plugin: AnyRecordPlugin): RecordPluginInfo {
	const { description, ...rest } = plugin.toJSON();
	return {
		name: rest.name,
		version: rest.version,
		...(description === undefined ? {} : { description }),
		keys: rest.keys,
		sensitive: rest.sensitive,
		unique: rest.unique,
		change: rest.change,
		members: rest.members,
	};
}

const formulaInfo = (formula: AnyFormula): FormulaInfo => ({
	name: formula.name,
	version: formula.version,
	...(formula.description === undefined
		? {}
		: { description: formula.description }),
	plugins: formula.plugins.map((plugin) => plugin.name),
	options: Object.keys(formula.options),
	...(formula.requires === undefined ? {} : { requires: formula.requires }),
	...(formula.sensitive === undefined ? {} : { sensitive: formula.sensitive }),
});

function build(): Catalog {
	const exportsOf: [string, unknown][] = Object.entries(
		core as Record<string, unknown>,
	);
	const properties = Object.entries(
		Std.properties as Readonly<Record<string, RuntimeProperty>>,
	).map(([name, Property]): StdPropertyInfo => {
		const schemaType = schemaKindOf(Property.type.schema.type.Type());
		const exported = exportsOf.find(([, value]) => value === Property)?.[0];
		return {
			name,
			export: exported ?? name,
			schemaType,
			sensitive: Property.type.sensitive === true,
			unique: Property.type.unique === true,
			optional: Property.type.optional === true,
			options:
				name === "url"
					? [...optionsOf(schemaType), ...URL_OPTIONS]
					: optionsOf(schemaType),
			usable: exported !== undefined && !UNUSABLE.has(name),
		};
	});
	return {
		properties,
		factories: Object.keys(Std.factories).map((name) => ({
			name,
			spec:
				name === "enumOf"
					? '{ "enum": ["draft", "published"] } (a field or a property declaration)'
					: name === "jsonOf"
						? '"json" for any JSON value; a property made by jsonOf({ schema }) is imported ({ "import": "./file.ts#Property" })'
						: name === "fileOf"
							? '{ "file": { "types": ["image/png", "image/*"], "maxBytes": 5000000 } } (a field or a property declaration), read from a multipart/form-data body; "file" for any file'
							: name === "money"
								? '{ "money": { "currency": "BRL", "min": 0 } } (a field or a property declaration): an integer of minor units for one currency; with a list of currencies, or none, { amount, currency }'
								: name === "sequence"
									? '{ "sequence": { "per": "projectId" } }, only in an entity: a number create assigns, from 1 for each value of "per"'
									: name,
		})),
		recordPlugins: StdRecordPlugins.list.map(recordPluginInfo),
		formulas: StdFormulas.list.map(formulaInfo),
		reservedRecordKeys: [...RESERVED_RECORD_KEYS],
		reservedEntityKeys: [...RESERVED_ENTITY_KEYS],
		identityKeys: [...ENTITY_IDENTITY_KEYS],
		idStrategies: ID_STRATEGIES,
		repositoryActions: REPOSITORY_ACTIONS,
		ensureKinds: ENSURE_KINDS,
		exceptionLayers: Object.values(core.ExceptionLayers),
		coreExceptions: exportsOf
			.filter(
				([name, value]) =>
					name !== "Exception" &&
					typeof value === "function" &&
					value.prototype instanceof core.Exception,
			)
			.map(([name]) => name)
			.sort(),
		stages: Object.entries(core.StdStages.stages)
			.map(([name, factory]) => ({
				name,
				kind: stageKindOf(factory) as "transform" | "sink",
				builtin: true as const,
			}))
			.sort((a, b) => (a.name < b.name ? -1 : 1)),
		policies: Object.keys(core.StdEventPolicies.policies)
			.sort()
			.map((name) => ({ name, builtin: true as const })),
		reservedDeclarationNames: [
			...Object.keys(core),
			...CORE_TYPE_IMPORTS,
			"App",
			"Providers",
		].sort(),
		useCases: core.StdUseCases.list.map((plugin) => {
			const { name, version, description, requires } = plugin.toJSON();
			return {
				name,
				version,
				...(description === undefined ? {} : { description }),
				actions: requires.actions,
				plugins: requires.plugins,
				options: [...(GENERIC_OPTIONS[name] ?? []), "errors"],
				...(GENERIC_IDS[name] === undefined ? {} : { ids: GENERIC_IDS[name] }),
			};
		}),
	};
}

/** The repository actions, with the rule of each: what `afora_catalog` serves and the validator checks against. */
const REPOSITORY_ACTIONS: readonly { action: string; rule: string }[] = [
	{ action: "findById", rule: "Always available: `id` is unique." },
	{
		action: "findBy<Key>",
		rule: "Only for a unique key: `id`, a key in the entity's `unique`, a field of a unique property (`slug`) or a unique key of a plugin (`email` of `authenticatable`). Gives the entity or undefined.",
	},
	{
		action: "findManyBy<Key>",
		rule: "Only for a key that is not unique. Gives a list. For a key holding an entity, takes the entity or its id.",
	},
	{
		action: "create",
		rule: "Takes an entity or the input that builds one.",
	},
	{
		action: "update",
		rule: 'Saves a changed entity. For a "versioned" entity, only when the stored version is still the one it read (else RepositoryConcurrencyConflict, 409), and the version goes up by one.',
	},
	{ action: "delete", rule: "Destroys an entity (soft delete)." },
	{
		action: "restore",
		rule: 'Brings back a soft-deleted entity, by entity or id. Needs deletion "soft".',
	},
	{
		action: "increment",
		rule: 'Adds numbers to keys of the entity in one atomic write: increment(id, { views: 1 }, { create? }). Only number keys in its "change"; create gives the input of the entity to create when the id holds none. Bumps the version of a versioned entity. Needs a provider with atomic increment (inMemory and drizzle).',
	},
	{
		action: "patch",
		rule: 'Stores keys of its "change" in one atomic write, with no read: patch(id, { usedAt }, { where? }) gives the entity as stored, or undefined when none matched. null clears an optional key; where takes equality, { in }, or null for no value. Not for an entity with onSet or a constructor.',
	},
	{
		action: "patchMany",
		rule: "Patches every row that matches, all or none: patchMany({ where, set, limit }) gives { count }. Past limit none is written. Not with onUpdate events, nor on dynamodb.",
	},
	{
		action: "incrementMany",
		rule: "The same, with by in place of set.",
	},
	{
		action: "deleteMany",
		rule: "The same, with no set. Not with onDelete events, nor for a parent.",
	},
	{
		action: "count",
		rule: "Counts the entities; takes an optional query to count only the matching ones.",
	},
	{
		action: "aggregate",
		rule: 'Counts and adds up by group: aggregate({ where?, by?: ["status", { key: "paidAt", every: "day", zone? }, { currency: "total" }], give: { n: "count", revenue: { sum: "total" } } }) gives a row per group (also avg, min, max, countDistinct). Not on dynamodb.',
	},
	{
		action: "search",
		rule: 'Finds by words, best first: search(text, { where?, limit?, offset?, excerpts? }) gives { items, total, limit, offset, excerpts }. Needs an index { where: [], search: [keys], language? }, as "searchable" gives. Not on dynamodb.',
	},
	{
		action: "findMany",
		rule: "Queries with { where?, orderBy?, limit?, offset? }. Needs no key.",
	},
	{
		action: "exists",
		rule: "Tells whether some entity matches a query (true or false). Needs no key.",
	},
	{
		action: "findPage",
		rule: "Gives { items, total, limit, offset } for a query (limit 20 by default). Needs no key.",
	},
	{
		action: "findCursor",
		rule: "Gives { items, limit, next } for { where?, orderBy?, limit?, after? }: pages by position, `after` being the `next` of the page before. No offset and no total. Needs no key, and a provider that reads by cursor (inMemory and drizzle do).",
	},
	{
		action: "explain",
		rule: 'Gives how a query would be read, { access: "id" | "unique" | "index" | "scan", index? }, without reading. Needs no key.',
	},
	{
		action: "forEachPage",
		rule: "forEachPage(query, fn, { until? }) runs fn on each page of a findCursor query and gives { done, next?, pages, items }; until (a Date, epoch ms or a function) is checked between pages, and next is the after to resume from. Called from TypeScript, not a step. Needs no key, and a provider that reads by cursor.",
	},
];

/**
 * The repository actions that name no key (`findById`, `findBy<Key>` and
 * `findManyBy<Key>` aside), in the order of the catalog.
 */
export const KEYLESS_REPOSITORY_ACTIONS: readonly string[] =
	REPOSITORY_ACTIONS.map(({ action }) => action).filter(
		(action) => action !== "findById" && !action.includes("<"),
	);

/**
 * The options of the standard use cases that write: functions run before and
 * after the write (imports), the dependencies they get, the exceptions they throw.
 */
const GENERIC_HOOKS = ["before", "after", "dependencies", "throws"];

/** The paths of a standard use case that hold the id of its entity. */
const BY_ID = { input: ["id"], response: ["item.id"] } as const;
const MAKES = { input: [], response: ["item.id"] } as const;
const NO_IDS = { input: [], response: [] } as const;

/**
 * The ids of the entity of each standard use case, which a plugin does not
 * describe: checked against `toOpenAPI` by the tests of `useCaseIdsOf`.
 */
const GENERIC_IDS: Readonly<
	Record<string, NonNullable<GenericUseCaseInfo["ids"]>>
> = {
	create: MAKES,
	get: BY_ID,
	list: { input: [], response: ["items[].id"] },
	// Its items are groups, with no id.
	report: NO_IDS,
	update: BY_ID,
	delete: BY_ID,
	restore: BY_ID,
	publish: BY_ID,
	unpublish: BY_ID,
	archive: BY_ID,
	unarchive: BY_ID,
	tag: BY_ID,
	untag: BY_ID,
	register: MAKES,
	login: MAKES,
	changePassword: BY_ID,
	refresh: NO_IDS,
	logout: NO_IDS,
	sessionList: { input: [], response: ["items[].id"] },
	sessionRevoke: { input: ["id"], response: [] },
	sessionRevokeAll: NO_IDS,
	loginVerify: MAKES,
	totpStart: { input: ["id"], response: [] },
	totpConfirm: { input: ["id"], response: [] },
	totpStop: { input: ["id"], response: [] },
	totpRecovery: { input: ["id"], response: [] },
	export: NO_IDS,
	exportRun: NO_IDS,
	import: NO_IDS,
	importRun: NO_IDS,
	transferStatus: NO_IDS,
	emailLinkStart: NO_IDS,
	emailLinkSend: NO_IDS,
	emailLinkFinish: MAKES,
	oauthStart: NO_IDS,
	oauthCallback: MAKES,
	oauthLinkStart: NO_IDS,
	oauthLink: NO_IDS,
	passwordResetStart: NO_IDS,
	passwordResetSend: NO_IDS,
	passwordResetFinish: NO_IDS,
	emailVerifyStart: NO_IDS,
	emailVerifySend: NO_IDS,
	emailVerifyFinish: NO_IDS,
	changeEmail: { input: ["id"], response: [] },
	apiKeyCreate: MAKES,
	apiKeyRevoke: BY_ID,
	teamCreate: MAKES,
	teamInvite: NO_IDS,
	teamInviteSend: NO_IDS,
	teamInvitations: NO_IDS,
	teamJoin: NO_IDS,
	teamRole: NO_IDS,
	teamRemove: NO_IDS,
	auditOf: { input: [], response: ["items[].id"] },
	auditLog: { input: [], response: ["items[].id"] },
};

/** The options of `import`, which `importRun` takes too. */
const IMPORT_OPTIONS = [
	"owner",
	"omit",
	"values",
	"relations",
	"computed",
	...GENERIC_HOOKS.filter((hook) => hook !== "after"),
	"columns",
	"mode",
	"format",
	"delimiter",
	"inlineRows",
	"maxRows",
	"maxBytes",
	"maxCellLength",
	"maxIssues",
	"job",
	"storage",
	"requester",
];

/**
 * The options of each standard use case, which a plugin does not describe:
 * checked against the plugins themselves by the tests of the catalog.
 */
const GENERIC_OPTIONS: Readonly<Record<string, readonly string[]>> = {
	create: [
		"as",
		"owner",
		"omit",
		"computed",
		"values",
		"relations",
		...GENERIC_HOOKS,
	],
	get: ["as", "owner"],
	list: ["owner", "where", "filter", "search", "orderBy", "maxLimit"],
	search: ["owner", "maxLimit", "excerpts"],
	report: ["owner", "where", "filter", "by", "give", "maxGroups"],
	export: [
		"owner",
		"where",
		"filter",
		"search",
		"orderBy",
		"columns",
		"format",
		"delimiter",
		"inlineRows",
		"job",
		"storage",
		"requester",
	],
	exportRun: [
		"storage",
		"format",
		"delimiter",
		"orderBy",
		"maxRows",
		"maxBytes",
		"expiresIn",
	],
	import: IMPORT_OPTIONS,
	importRun: IMPORT_OPTIONS,
	transferStatus: ["owner", "requester", "storage"],
	update: ["as", "owner", "omit", "relations", "clear", ...GENERIC_HOOKS],
	delete: ["as", "owner", ...GENERIC_HOOKS],
	restore: ["as", "owner", ...GENERIC_HOOKS],
	publish: ["as", "owner", "set", ...GENERIC_HOOKS],
	unpublish: ["as", "owner", "set", ...GENERIC_HOOKS],
	archive: ["as", "owner", "set", ...GENERIC_HOOKS],
	unarchive: ["as", "owner", "set", ...GENERIC_HOOKS],
	tag: ["as", "owner", ...GENERIC_HOOKS],
	untag: ["as", "owner", ...GENERIC_HOOKS],
	register: [
		"as",
		"owner",
		"omit",
		"values",
		"relations",
		"takesTokenKeys",
		"verify",
		...GENERIC_HOOKS,
	],
	login: [
		"as",
		"token",
		"sessions",
		"device",
		"attempts",
		"verified",
		"factors",
	],
	changePassword: [
		"as",
		"owner",
		"token",
		"sessions",
		"identities",
		"attempts",
		...GENERIC_HOOKS,
	],
	refresh: ["token", "sessions"],
	logout: ["owner", "token", "sessions"],
	sessionList: ["owner"],
	sessionRevoke: ["owner"],
	sessionRevokeAll: ["owner"],
	loginVerify: ["as", "token", "sessions", "device", "factors", "attempts"],
	totpStart: ["factors", "attempts", "owner", "issuer"],
	totpConfirm: ["factors", "attempts", "owner"],
	totpStop: ["factors", "attempts", "owner"],
	totpRecovery: ["factors", "attempts", "owner"],
	emailLinkStart: [
		"job",
		"expiresIn",
		"attempts",
		"before",
		"dependencies",
		"throws",
	],
	emailLinkSend: [
		"links",
		"mail",
		"url",
		"from",
		"subject",
		"text",
		"signUp",
		"verified",
	],
	emailLinkFinish: [
		"as",
		"links",
		"token",
		"sessions",
		"device",
		"create",
		"verified",
		"factors",
	],
	oauthStart: ["provider", "token"],
	oauthCallback: [
		"as",
		"provider",
		"identities",
		"token",
		"sessions",
		"device",
		"create",
		"verified",
		"factors",
	],
	oauthLinkStart: ["provider", "token", "owner", "attempts"],
	oauthLink: ["provider", "identities", "token", "owner"],
	passwordResetStart: [
		"job",
		"expiresIn",
		"attempts",
		"before",
		"dependencies",
		"throws",
	],
	passwordResetSend: [
		"links",
		"mail",
		"url",
		"from",
		"subject",
		"text",
		"noticeSubject",
		"noticeText",
	],
	passwordResetFinish: ["links", "token", "sessions", "identities", "job"],
	emailVerifyStart: [
		"job",
		"expiresIn",
		"attempts",
		"before",
		"dependencies",
		"throws",
	],
	emailVerifySend: [
		"links",
		"mail",
		"url",
		"code",
		"from",
		"subject",
		"text",
		"noticeSubject",
		"noticeText",
	],
	emailVerifyFinish: ["links", "code", "attempts"],
	changeEmail: ["job", "expiresIn", "attempts", "owner"],
	apiKeyCreate: [
		"as",
		"owner",
		"omit",
		"values",
		"relations",
		"scopes",
		"prefix",
		"maxLife",
		"team",
	],
	apiKeyRevoke: ["as", "owner"],
	teamCreate: [
		"team",
		"as",
		"omit",
		"computed",
		"values",
		"relations",
		...GENERIC_HOOKS,
	],
	teamInvite: ["team", "as", "job", "expiresIn", ...GENERIC_HOOKS],
	teamInviteSend: ["team", "mail", "url", "from", "subject", "text"],
	teamInvitations: ["team", "show"],
	teamJoin: ["team", "as", ...GENERIC_HOOKS],
	teamRole: ["team", "as", ...GENERIC_HOOKS],
	teamRemove: ["team", "as", ...GENERIC_HOOKS],
	auditOf: ["entity", "maxLimit"],
	auditLog: ["maxLimit"],
};

let cached: Catalog | undefined;

/**
 * What a spec can use, read from `@afora/core` at runtime: the Std
 * properties (and the `with` options each takes), the factories, the Std
 * record plugins, and the reserved keys. Nothing here is a hand-kept list of
 * names.
 */
export function catalog(): Catalog {
	cached ??= build();
	return cached;
}

/** The info of a Std property by its spec name. */
export function stdProperty(name: string): StdPropertyInfo | undefined {
	return catalog().properties.find((property) => property.name === name);
}

/** The options of a formula of a package, as it tells them. */
const takenBy = (
	entry: FormulaCatalogEntry | undefined,
): Pick<FormulaInfo, "takes"> =>
	entry?.options === undefined
		? {}
		: {
				takes: JSON.parse(JSON.stringify(entry.options), (_, value) =>
					typeof value === "string" ? shortened(value) : value,
				),
			};

/** The formulas the spec being read can list: the standard ones, then those of packages. */
export function knownFormulas(): readonly FormulaInfo[] {
	const { exports, entries, formulas } = installedFormulas();
	return [
		...catalog().formulas.filter(({ name }) => !exports.has(name)),
		...[...exports].map(([name, { module }]) => ({
			...formulaInfo(formulas[name] as AnyFormula),
			...takenBy(entries.get(name)),
			package: module,
		})),
	];
}

/** The record plugins the spec being read can list: the standard ones, then those the formulas of packages bring. */
export function knownRecordPlugins(): readonly RecordPluginInfo[] {
	const { recordPlugins } = installedFormulas();
	return [
		...catalog().recordPlugins.filter(({ name }) => !recordPlugins.has(name)),
		...[...recordPlugins.values()].map(({ plugin, module }) => ({
			...recordPluginInfo(plugin),
			package: module,
		})),
	];
}

/** The use cases `generic` can name in the spec being read: the standard ones, then those the formulas of packages bring. */
export function knownUseCases(): readonly GenericUseCaseInfo[] {
	const { useCasePlugins } = installedFormulas();
	return [
		...catalog().useCases,
		...[...useCasePlugins].map(
			([name, { version, description, actions, plugins, module }]) => ({
				name,
				version,
				...(description === undefined ? {} : { description }),
				actions,
				plugins,
				options: [],
				package: module,
			}),
		),
	];
}

/** The keys the store reads for the use case `name`, and those it copies, as its plugin says. */
export function storedKeysOf(
	name: string,
): Pick<UseCasePluginRequires, "reads" | "copies"> {
	return (
		installedFormulas().useCasePlugins.get(name) ??
		(Object.hasOwn(core.StdUseCases.plugins, name)
			? core.StdUseCases.plugins[name as keyof typeof core.StdUseCases.plugins]
					.requires
			: {})
	);
}

/** The info of a standard use case, or of one a formula of a package brings, by name. */
export function genericUseCase(name: string): GenericUseCaseInfo | undefined {
	return knownUseCases().find((useCase) => useCase.name === name);
}

/** The info of a Std record plugin, or of one a formula of a package brings, by name. */
export function recordPlugin(name: string): RecordPluginInfo | undefined {
	return knownRecordPlugins().find((plugin) => plugin.name === name);
}

/** The record plugin `name` itself, a Std one or one of a package. */
export const pluginNamed = (name: string): AnyRecordPlugin | undefined =>
	installedFormulas().recordPlugins.get(name)?.plugin ??
	(StdRecordPlugins.list as readonly AnyRecordPlugin[]).find(
		(plugin) => plugin.name === name,
	);

/**
 * The change keys of the Std record plugin `name` that hold a number (the
 * `generation` of `session`), which `increment` can add to, and whether each
 * is an integer.
 */
export function numericPluginChangeKeys(
	name: string,
): readonly { readonly key: string; readonly integer: boolean }[] {
	const plugin = pluginNamed(name);
	if (!plugin) return [];
	const properties = (
		plugin.record as unknown as {
			readonly blueprint: { readonly properties: Record<string, unknown> };
		}
	).blueprint.properties;
	return plugin.toJSON().change.flatMap((key) => {
		const property = properties[key] as RuntimeProperty | undefined;
		if (typeof property?.type?.schema?.type?.Type !== "function") return [];
		const kind = schemaKindOf(property.type.schema.type.Type());
		return kind === "integer" || kind === "number"
			? [{ key, integer: kind === "integer" }]
			: [];
	});
}

/** The keys the Std record plugin `name` adds that every row must have. */
export function requiredPluginKeys(name: string): readonly string[] {
	const plugin = pluginNamed(name);
	if (!plugin) return [];
	const { blueprint } = plugin.record as unknown as {
		readonly blueprint: {
			safeParse(value: unknown): {
				readonly issues?: readonly { readonly path?: readonly unknown[] }[];
			};
		};
	};
	// Of nothing at all, what is refused is what is missing.
	const { issues = [] } = blueprint.safeParse({});
	return plugin.keys.filter((key) =>
		issues.some(({ path }) => path?.[0] === key),
	);
}

/**
 * The keys the Std record plugin `name` adds that always hold one text or
 * number (the `ownerId` of `ownable`), which can scope a repository.
 */
export function scalarPluginKeys(name: string): readonly string[] {
	const plugin = pluginNamed(name);
	if (!plugin) return [];
	const { properties } = (
		plugin.record as unknown as {
			readonly blueprint: { readonly properties: Record<string, unknown> };
		}
	).blueprint;
	return Object.keys(properties).filter((key) => {
		// What a member or an invitation is told by comes from its other keys, and is no tenant.
		if (derivedPluginKeys(name).includes(key)) return false;
		const property = properties[key] as RuntimeProperty | undefined;
		if (typeof property?.type?.schema?.type?.Type !== "function") return false;
		if (property.type.optional === true) return false;
		// The id of another entity (`ownerId`) is a text or an integer.
		const types = [...schemaTypesOf(property.type.schema.type.Type())];
		return (
			types.length > 0 &&
			types.every((type) =>
				["string", "number", "integer"].includes(type as string),
			)
		);
	});
}

/** The keys each Std record plugin fills from the others when they are left out, with those they copy, as the core has it. */
const DERIVED: Readonly<
	Record<string, Readonly<Record<string, readonly string[]>>>
> = {
	accountLink: { slot: ["purpose", "subject"] },
	teamInvitation: { invitation: ["teamId", "email"] },
	identity: { identity: ["issuer", "subject"] },
	teamMember: { membership: ["teamId", "memberId"] },
};

/** The key of the Std record plugin `name` that holds a copy of its key `key`, in clear and unique. */
export const pluginCopyOf = (name: string, key: string): string | undefined =>
	Object.entries(
		Object.hasOwn(DERIVED, name) ? (DERIVED[name] ?? {}) : {},
	).find(([, from]) => from.includes(key))?.[0];

/** The keys the Std record plugin `name` derives (the `membership` of `teamMember`), which an input may leave out. */
export const derivedPluginKeys = (name: string): readonly string[] =>
	Object.hasOwn(DERIVED, name)
		? Object.keys(DERIVED[name] ?? {})
		: Object.keys(
				(
					installedFormulas().recordPlugins.get(name)?.plugin.record as
						| { readonly derive?: object }
						| undefined
				)?.derive ?? {},
			);

/** The keys the Std record plugin `name` adds that a value may lack (the `publishedAt` of `publishable`). */
export function optionalPluginKeys(name: string): readonly string[] {
	const plugin = pluginNamed(name);
	if (!plugin) return [];
	const { properties } = (
		plugin.record as unknown as {
			readonly blueprint: { readonly properties: Record<string, unknown> };
		}
	).blueprint;
	return Object.keys(properties).filter((key) => {
		const property = properties[key] as
			| (RuntimeProperty & { readonly optional?: boolean })
			| undefined;
		return property?.type?.optional === true || property?.optional === true;
	});
}

/**
 * The type of each key the Std record plugin `name` adds, as a field would
 * name it (`email`, `dateTime`, `string[]`), for a diagram; a key whose
 * property is not a Std one is named by the property itself.
 */
export function pluginKeyTypesOf(
	name: string,
): Readonly<Record<string, string>> {
	const plugin = pluginNamed(name);
	if (!plugin) return {};
	const properties = (
		plugin.record as unknown as {
			readonly blueprint: { readonly properties: Record<string, unknown> };
		}
	).blueprint.properties;
	const std = Object.entries(Std.properties as Record<string, unknown>);
	const nameOf = (property: unknown): string => {
		const found = std.find(([, value]) => value === property)?.[0];
		if (found) return found;
		const item = (property as { readonly item?: unknown } | null)?.item;
		if (item !== undefined) return `${nameOf(item)}[]`;
		return (
			(property as { readonly type?: { readonly name?: string } } | null)?.type
				?.name ?? "unknown"
		);
	};
	return Object.fromEntries(
		Object.entries(properties).map(([key, property]) => [
			key,
			nameOf(property),
		]),
	);
}
