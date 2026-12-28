import { fieldOf } from "../blueprint/callable";
import { clearedFieldOf } from "../blueprint/cleared";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { localizedInfoOf } from "../blueprint/localized-info";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import type { LocalizedInfo } from "../blueprint/types/localized.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import {
	EntityIdStrategy,
	EntitySettings,
	identityKeysOf,
	isVersionedEntityClass,
} from "../entity/abstract-entity";
import { isEntityClass } from "../entity/entity";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import type { IdStrategy } from "../entity/types/id.interface";
import { isExportedException } from "../exception/exported";
import type { JsonValue } from "../json";
import { declaredPresentationOf } from "../presentation/presentation";
import { isProperty } from "../property/is-property";
import { propertyLineageOf } from "../property/lineage";
import { derivedSourcesOf } from "../record/derived-keys";
import { recordNameOf } from "../record/name";
import { rawTypeOf } from "../schema/schema";
import type { ISchema } from "../schema/types/schema.interface";
import { InvalidOutputStage } from "./exceptions";
import { visibleFlagsOf } from "./flag-client";
import { type OperationRoute, operationRoutes } from "./openapi-sink";
import type { HttpOptions } from "./types/http.interface";
import type { OperationDescriptor } from "./types/output.interface";

type Json = { [key: string]: JsonValue };

/** The path the contracts are served at when `contracts.path` is not given. */
export const DEFAULT_CONTRACTS_PATH = "/.afora/contracts";

/**
 * The standard properties a spec names by their name (`"email"`): those of
 * the `std` blueprint context, but `schema`, which JSON cannot carry. Any
 * other root property is described by the type of its JSON Schema.
 */
const STANDARD = new Set([
	"id",
	"slug",
	"email",
	"phone",
	"url",
	"ip",
	"password",
	"string",
	"text",
	"number",
	"integer",
	"boolean",
	"date",
	"dateTime",
	"createdAt",
	"updatedAt",
	"deletedAt",
	"json",
	"file",
]);

/** The use case of the document that reads the visible flags. */
const FLAGS_USE_CASE = "Flags";

/** The id strategies a spec can name, by the name of the property of the strategy. */
const ID_SPECS: Readonly<Record<string, string>> = {
	uuid: "uuid",
	key: "key",
	serial: "serial",
};

/**
 * The PascalCase names `@afora/core` exports, the types the generated code
 * imports, `App` and `Providers`: a spec declares none of them
 * (`reservedDeclarationNames` of the codegen catalog, kept equal by a test).
 */
export const RESERVED_NAMES: ReadonlySet<string> = new Set(
	"Access App ApplicationAlreadyStarted ApplicationConflict ApplicationNotStarted Archivable Authenticatable BooleanProperty CallAborted CommandEventFailed ContractCallFailed CreatedAt DateProperty DateTime DeletedAt DeletedEntity DuplicateApplicationDeclaration DuplicateOperation Email EntityHoldsFile EntityIdStrategy EntitySettings EntityUniqueKeys EntityVersion EventDefinition Exception ExceptionLayers ExpiresAt FileProperty Forbidden Id ImmutableEntityKey IncompatibleRecordPlugin IncompatibleUseCasePlugin Integer InvalidApplicationDeclaration InvalidApplicationEnvironment InvalidBlueprintValue InvalidBlueprintVariant InvalidClientDeclaration InvalidCommandContext InvalidCommandDeclaration InvalidCommandEnvironment InvalidContractDeclaration InvalidEntityExpiry InvalidEntitySchemaVersion InvalidEnvironment InvalidEventPayload InvalidEventPolicy InvalidFile InvalidFileOptions InvalidIdStrategy InvalidJsonData InvalidJsonSchema InvalidLogDeclaration InvalidMoneyAmount InvalidMoneyOptions InvalidOpenAPIModel InvalidOutputStage InvalidPropertyValue InvalidRecordDeclaration InvalidRecordJson InvalidRecordPlugin InvalidRecordValue InvalidRepositoryCursor InvalidRepositoryData InvalidRepositoryDeclaration InvalidRepositoryEntity InvalidRepositoryIncrement InvalidRepositoryPatch InvalidRepositoryQuery InvalidSchemaMigration InvalidSequence InvalidStoredSchemaVersion InvalidTraceDeclaration InvalidUrlOptions InvalidUseCaseDeclaration InvalidUseCaseDependencies InvalidUseCasePlugin InvalidUseCaseStep InvalidViewDeclaration InvalidViewValue InvalidWebhookSignature Ip JsonProperty Key LogLevels Logger MASK Meta NumberProperty Ownable OwnerId Password PasswordHasherRequired Phone PlainPassword PropertyInput PropertyRequired ProviderNotBound Providers Publishable PublisherNotBound RandomSourceRequired RecordPluginConflict RepositoryConcurrencyConflict RepositoryDeadlock RepositoryDeleteRestricted RepositoryEntityNotFound RepositoryIsFrozen RepositoryLimitExceeded RepositoryOf RepositoryScopeRequired RepositoryUniqueViolation RepositoryUsedOutsideApplication RepositoryWrittenOutsideApplication ReservedBlueprintKey ReservedEntityKey ReservedRecordKey Route SchemaLockMismatch SchemaProperty Serial SerialKey ServiceNotBound ServiceOf ServiceOutsideExecution Slug State Std StdEventPolicies StdRecordPlugins StdStages StdUseCases StringProperty SyncVerifyUnsupported Taggable TenantMismatch Text TextKey Unauthenticated UndeclaredBlueprintProperty UndeclaredRecordProperty UndeclaredStatus UnknownCommandOperation UnknownRecordPlugin UnknownUseCasePlugin UnregisteredApplicationReference UnregisteredRepositoryDependency UnregisteredUseCaseDependency UnstoredEntity UnsupportedIdentity UnsupportedSequence UnusedUseCaseReplacement UpdatedAt Url UseCaseAlreadyExecuted UseCaseEntityConflict UseCaseEntityNotFound UseCaseInvalidCredentials UseCaseLimitReached UseCaseUnavailable Uuid UuidKey WebhookSecretMissing".split(
		" ",
	),
);

/** The name of a declaration in a spec: PascalCase. */
const DECLARATION_NAME = /^[A-Z][A-Za-z0-9]*$/;
/** A key a spec can write unquoted. */
const KEY = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
/** An end of a range in the input of a `list` with `filter`: `"total.gte"`. */
const RANGE_END = /\.(?:gte?|lte?)$/;

/** `value` as JSON: a `RegExp` as its source, what JSON cannot hold left out. */
function jsonOf(value: unknown): JsonValue {
	return JSON.parse(
		JSON.stringify(value, (_key, item) =>
			item instanceof RegExp ? item.source : item,
		) ?? "null",
	);
}

interface PropertyType {
	readonly name: string;
	readonly optional?: boolean;
	readonly sensitive?: boolean;
	readonly schema: ISchema<never>;
}

const typeOf = (Property: unknown): PropertyType =>
	(Property as { readonly type: PropertyType }).type;

/** The name a spec gives a root property: its own when standard, else the type of its schema. */
function rootNameOf(Property: unknown): string {
	const type = typeOf(Property);
	if (STANDARD.has(type.name)) return type.name;
	const schema = rawTypeOf(type.schema) as { readonly type?: unknown };
	return typeof schema.type === "string" &&
		["string", "number", "integer", "boolean"].includes(schema.type)
		? schema.type
		: "json";
}

/** The options of `with` a spec carries, by the type of the schema of the root property. */
const WITH_OPTIONS: Readonly<Record<string, readonly string[]>> = {
	any: [
		"title",
		"description",
		"examples",
		"deprecated",
		"readOnly",
		"writeOnly",
		"default",
	],
	string: ["min", "max", "pattern"],
	number: ["min", "max", "exclusiveMin", "exclusiveMax", "multipleOf"],
	integer: ["min", "max", "exclusiveMin", "exclusiveMax", "multipleOf"],
};

/** The options of `with` that `with` reads for `Root`: what else it was given changes nothing. */
function withOptionsOf(
	Root: unknown,
	options: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const schema = rawTypeOf(typeOf(Root).schema) as { readonly type?: unknown };
	const known = [
		...(WITH_OPTIONS.any as string[]),
		...(WITH_OPTIONS[String(schema.type)] ?? []),
	];
	return Object.fromEntries(
		Object.entries(options).filter(([key]) => known.includes(key)),
	);
}

/** The root property a chain of `with` and `optionalOf` starts from. */
function rootOf(Property: unknown): unknown {
	let current = Property;
	for (;;) {
		const lineage = propertyLineageOf(current);
		if (lineage?.kind !== "refined" && lineage?.kind !== "optional") {
			return current;
		}
		current = lineage.base;
	}
}

/**
 * The spec field of a property, in its object form: its type and the
 * options of `with`, an enum, a file or an amount of money. The options a
 * repository reads (`fill`, `renamedFrom`) are left out, and a sensitive
 * property is only its type: never a value.
 */
function propertyField(Property: unknown): Json {
	const type = typeOf(Property);
	const optional: Json = type.optional === true ? { optional: true } : {};
	if (type.sensitive === true) {
		return { type: rootNameOf(rootOf(Property)), ...optional };
	}
	const lineage = propertyLineageOf(Property);
	if (lineage === undefined) return { type: rootNameOf(Property), ...optional };
	switch (lineage.kind) {
		case "optional":
			return { ...propertyField(lineage.base), optional: true };
		case "refined": {
			const inner = propertyField(lineage.base);
			const {
				fill: _fill,
				renamedFrom: _renamedFrom,
				...options
			} = lineage.options;
			const given = jsonOf(withOptionsOf(rootOf(Property), options)) as Json;
			if (typeof inner.type !== "string" || Object.keys(given).length === 0) {
				return { ...inner, ...optional };
			}
			return {
				...inner,
				with: { ...((inner.with as Json | undefined) ?? {}), ...given },
				...optional,
			};
		}
		case "factory": {
			const args = jsonOf(lineage.args) as Json;
			const pick = (keys: readonly string[]): Json =>
				Object.fromEntries(
					keys
						.filter((key) => args[key] !== undefined)
						.map((key) => [key, args[key] as JsonValue]),
				);
			switch (lineage.factory) {
				case "enumOf":
					return {
						enum: args.values as JsonValue,
						...pick(["name", "default"]),
						...optional,
					};
				case "fileOf":
					return { file: pick(["types", "maxBytes", "name"]), ...optional };
				case "moneyOf":
					return {
						money: pick(["currency", "min", "max", "nonNegative", "name"]),
						...optional,
					};
				case "sequenceOf":
					return { sequence: pick(["per"]) };
				default:
					return { type: rootNameOf(Property), ...optional };
			}
		}
	}
}

/** The shorthand of a field when it says the same (`"text"`, `"Address[]?"`). */
function compact(field: Json): JsonValue {
	const keys = Object.keys(field).filter(
		(key) => !(key === "optional" && field.optional !== true),
	);
	const simple =
		typeof field.type === "string" &&
		keys.every(
			(key) =>
				key === "type" ||
				key === "optional" ||
				(key === "list" && field.list === true),
		);
	if (!simple) return field;
	return `${field.type}${field.list === true ? "[]" : ""}${field.optional === true ? "?" : ""}`;
}

/** What a declaration of the document is, for the reasons of a clash. */
type Kind = "use case" | "record" | "entity" | "exception";
const KINDS: Readonly<
	Record<Kind, { readonly a: string; readonly many: string }>
> = {
	"use case": { a: "a use case", many: "use cases" },
	record: { a: "a record", many: "records" },
	entity: { a: "an entity", many: "entities" },
	exception: { a: "an exception", many: "exceptions" },
};

/** The parts of the document the walk of the operations fills. */
class ContractsWriter {
	readonly records: Json = {};
	readonly entities: Json = {};
	readonly exceptions: Json = {};
	/** Why the document cannot be a valid spec, each reason once. */
	readonly problems = new Set<string>();
	/** What holds each name of the document, all kinds sharing one namespace. */
	private readonly owners = new Map<
		string,
		{ readonly kind: Kind; readonly owner: unknown }
	>();
	private readonly described = new Set<AnyRecordClass>();
	/** Those described while writing an operation anyone may call. */
	private readonly opened = new Set<AnyRecordClass>();
	/** Whether the operation being written is one anyone may call. */
	open = true;
	/** The entities such an operation names, whose presentation is served. */
	readonly shown = new Map<string, AnyRecordClass>();

	/** Takes `name` for `owner`, noting why it cannot have it. */
	claim(name: string, kind: Kind, owner: unknown): void {
		if (!DECLARATION_NAME.test(name)) {
			this.problems.add(
				`the ${kind} "${name}" is not a valid name: use PascalCase (letters and digits, starting with a capital)`,
			);
			return;
		}
		if (RESERVED_NAMES.has(name)) {
			this.problems.add(
				`the ${kind} "${name}" takes a name @afora/core exports, which the generated client imports`,
			);
			return;
		}
		const taken = this.owners.get(name);
		if (taken === undefined) this.owners.set(name, { kind, owner });
		else if (taken.owner !== owner) {
			this.problems.add(
				taken.kind === kind
					? `two different ${KINDS[kind].many} are named "${name}"`
					: `"${name}" names both ${KINDS[taken.kind].a} and ${KINDS[kind].a}`,
			);
		}
	}

	/** Notes `key` when a spec cannot write it. */
	key(key: string): void {
		if (!KEY.test(key)) {
			this.problems.add(
				`the key "${key}" is not a valid key: use letters, digits, "_" or "$", not starting with a digit`,
			);
		}
	}

	/** The name of `Record` in the document, describing it the first time. */
	record(Record: AnyRecordClass): string {
		const name = recordNameOf(Record);
		const entity = isEntityClass(Record);
		this.claim(name, entity ? "entity" : "record", Record);
		if (entity && this.open) this.shown.set(name, Record);
		// Walked again when such an operation meets it first: what it holds is named too.
		if (this.described.has(Record) && (!this.open || this.opened.has(Record))) {
			return name;
		}
		this.described.add(Record);
		if (this.open) this.opened.add(Record);
		const identity = new Set(entity ? identityKeysOf(Record) : []);
		const properties = Record.blueprint.properties as IBlueprintCollection;
		const declared: readonly string[] =
			(Record as { readonly options?: { readonly sensitive?: string[] } })
				.options?.sensitive ?? [];
		// The keys the record lists itself: not those of a sensitive property.
		const sensitive = declared.filter(
			(key) =>
				Object.hasOwn(properties, key) &&
				!identity.has(key) &&
				!(isProperty(properties[key]) && typeOf(properties[key]).sensitive),
		);
		const fields: Json = {};
		for (const [key, field] of Object.entries(properties)) {
			if (identity.has(key)) continue;
			this.key(key);
			fields[key] = sensitive.includes(key)
				? this.masked(field)
				: this.field(field);
		}
		// A function cannot be written, nor a path through a key described masked.
		const derive = [...derivedSourcesOf(Record)].filter(
			([, source]) =>
				typeof source === "string" &&
				(Object.hasOwn(properties, source) ||
					!sensitive.includes(source.split(".")[0] as string)),
		);
		const description: Json = {
			fields,
			...(sensitive.length > 0 ? { sensitive: [...sensitive] } : {}),
			...(derive.length > 0
				? { derive: Object.fromEntries(derive) as Json }
				: {}),
		};
		if (entity) {
			const id = this.id(Record, name);
			if (id !== undefined) description.id = id;
			if (isVersionedEntityClass(Record)) description.versioned = true;
			const expires = (
				Record as { readonly [EntitySettings]?: EntityStorageSettings }
			)[EntitySettings]?.expires;
			if (expires !== undefined) description.expires = jsonOf(expires);
			this.entities[name] = description;
		} else this.records[name] = description;
		return name;
	}

	/**
	 * The `id` of the spec of an entity: the strategy of `std` it holds, else
	 * the type of the property of its `idOf` (`"key"` for a string,
	 * `"serial"` for an integer: what the client checks on the wire).
	 */
	private id(Entity: AnyRecordClass, name: string): string | undefined {
		const strategy = (Entity as { readonly [EntityIdStrategy]?: IdStrategy })[
			EntityIdStrategy
		];
		if (strategy === undefined) return undefined;
		const known = ID_SPECS[typeOf(strategy.property).name];
		if (known !== undefined) return known;
		const root = rootOf(strategy.property);
		if (typeOf(root).name === "id") return undefined;
		const schema = rawTypeOf(typeOf(root).schema) as {
			readonly type?: unknown;
		};
		if (schema.type === "string") return "key";
		if (schema.type === "integer") return "serial";
		this.problems.add(
			`the id of the entity "${name}" is made by an idOf whose property is neither a string nor an integer, which a spec cannot describe`,
		);
		return undefined;
	}

	/**
	 * A key a record declares sensitive: its type, nothing of what it holds.
	 * An object or a list is `json` (`json[]`), an enum a `string`.
	 */
	masked(field: unknown): JsonValue {
		const optional = (value: boolean | undefined): Json =>
			value === true ? { optional: true } : {};
		if (isProperty(field)) {
			const described = propertyField(fieldOf(field));
			const type =
				typeof described.type === "string"
					? described.type
					: described.enum !== undefined
						? "string"
						: "json";
			return compact({ type, ...optional(described.optional === true) });
		}
		if (isBlueprintList(field)) {
			return compact({ type: "json", list: true, ...optional(field.optional) });
		}
		const record = recordFieldOf(field);
		return compact({
			type: "json",
			...optional(
				record
					? record.optional
					: (field as { readonly optional?: boolean }).optional,
			),
		});
	}

	fields(properties: IBlueprintCollection, input = false): Json {
		return Object.fromEntries(
			Object.entries(properties).map(([key, field]) => {
				this.key(input ? key.replace(RANGE_END, "") : key);
				return [key, this.field(field)];
			}),
		);
	}

	/** The `languages` of the document, those of the localized fields met. */
	languages: Json | undefined;

	/** A localized field: what each language holds, and the languages kept. */
	private localized(field: AnyBlueprint, info: LocalizedInfo): JsonValue {
		const languages: Json = {
			default: info.default,
			others: [...info.others],
			...(Object.keys(info.fallback).length > 0
				? { fallback: jsonOf(info.fallback) as Json }
				: {}),
		};
		if (
			this.languages !== undefined &&
			JSON.stringify(this.languages) !== JSON.stringify(languages)
		) {
			this.problems.add(
				'the localized fields have two sets of languages, and a spec has one "languages"',
			);
		}
		this.languages = languages;
		const one = this.field(field.properties[info.default]) as JsonValue;
		return {
			localized: one,
			...(field.optional ? { optional: true } : {}),
		};
	}

	/** A field of a blueprint, a record or a list, as the spec writes it. */
	field(field: unknown): JsonValue {
		const cleared = clearedFieldOf(field);
		if (cleared !== undefined) {
			const described = this.field(cleared);
			return {
				...(typeof described === "string"
					? expanded(described)
					: (described as Json)),
				clearable: true,
			};
		}
		if (isProperty(field)) return compact(propertyField(fieldOf(field)));
		if (isBlueprintList(field)) {
			const bounds = {
				...(field.minItems === undefined ? {} : { minItems: field.minItems }),
				...(field.maxItems === undefined ? {} : { maxItems: field.maxItems }),
			};
			const item = this.field(field.item);
			const object: Json =
				typeof item === "string"
					? { type: item.replace(/\?$/, "") }
					: { ...(item as Json) };
			if (object.list !== undefined) {
				// A list of lists has no spec form: any JSON.
				return compact({
					type: "json",
					...(field.optional ? { optional: true } : {}),
				});
			}
			delete object.optional;
			return compact({
				...object,
				list: Object.keys(bounds).length > 0 ? bounds : true,
				...(field.optional ? { optional: true } : {}),
			});
		}
		if (isBlueprint(field)) {
			const localized = localizedInfoOf(field);
			if (localized !== undefined) return this.localized(field, localized);
			return {
				fields: this.fields(field.properties as IBlueprintCollection),
				...(field.optional ? { optional: true } : {}),
			};
		}
		if (isBlueprintVariant(field)) {
			this.key(field.key);
			const of: Json = {};
			for (const [tag, variant] of Object.entries(
				field.variants as Readonly<Record<string, unknown>>,
			)) {
				const record = recordFieldOf(variant);
				of[tag] = record
					? this.record(record.record)
					: {
							fields: this.fields(
								(variant as AnyBlueprint).properties as IBlueprintCollection,
							),
						};
			}
			return {
				variant: { key: field.key, of },
				...(field.optional ? { optional: true } : {}),
			};
		}
		const record = recordFieldOf(field);
		if (record) {
			return compact({
				type: this.record(record.record),
				...(record.optional ? { optional: true } : {}),
			});
		}
		return "json";
	}

	/** The name of an exception a use case declares, describing it by its layer only. */
	exception(Thrown: {
		readonly name: string;
		readonly layer?: unknown;
	}): string {
		if (isExportedException(Thrown)) return Thrown.name;
		this.claim(Thrown.name, "exception", Thrown);
		if (!Object.hasOwn(this.exceptions, Thrown.name)) {
			this.exceptions[Thrown.name] = { layer: String(Thrown.layer) };
		}
		return Thrown.name;
	}
}

/** The object form of the shorthand `compact` gives. */
function expanded(field: string): Json {
	const [, type, list, optional] = /^(.*?)(\[\])?(\?)?$/.exec(field) ?? [];
	return {
		type: type as string,
		...(list ? { list: true } : {}),
		...(optional ? { optional: true } : {}),
	};
}

/** `field` without `optional`: a response is never absent. */
function required(field: JsonValue): JsonValue {
	if (typeof field === "string") return field.replace(/\?$/, "");
	const { optional: _optional, ...rest } = field as Json;
	return rest;
}

/** The `route` of the spec of an operation, as it is served. */
function routeOf(route: OperationRoute): Json {
	return {
		method: route.method,
		path: route.path,
		...(route.status === 200 ? {} : { status: route.status }),
		...(route.statuses.length > 0 ? { statuses: [...route.statuses] } : {}),
		...(route.query.length > 0 ? { query: [...route.query] } : {}),
		...(Object.keys(route.requestHeaders).length > 0
			? { headers: { ...route.requestHeaders } }
			: {}),
		...(Object.keys(route.cookies).length > 0
			? { cookie: { ...route.cookies } }
			: {}),
		...(Object.keys(route.setCookies).length > 0
			? { setCookie: jsonOf(route.setCookies) }
			: {}),
		...(route.method === "delete" && route.body ? { body: true } : {}),
	};
}

/** Whether `operation` asks for an `access` other than `{ public: true }`. */
const isGuarded = (operation: OperationDescriptor): boolean =>
	operation.access !== undefined && operation.access.public !== true;

/** Whether `operation` is named by `name` of `contracts.include`. */
const isNamed = (operation: OperationDescriptor, name: string): boolean =>
	operation.id === name || operation.useCase === name;

/**
 * The document of `contractsDocumentOf`, with the routes already computed.
 * Throws `InvalidOutputStage` for a name of `include` that lists nothing, and
 * for what would make the document an invalid spec, each reason named.
 */
export function contractsDocumentFrom(
	operations: readonly OperationDescriptor[],
	routes: ReadonlyMap<string, OperationRoute>,
	contracts: NonNullable<HttpOptions["contracts"]>,
	source: string,
): Json {
	const fail = (reason: string) =>
		new InvalidOutputStage({ source, details: { reason } });
	const all = contracts.access === "all";
	const { include } = contracts;
	for (const name of include ?? []) {
		const named = operations.filter((operation) => isNamed(operation, name));
		if (named.length === 0) {
			throw fail(
				`${source}.contracts.include names "${name}", which is no operation id nor use case of the output.`,
			);
		}
		if (!all && named.every(isGuarded)) {
			throw fail(
				`${source}.contracts.include names "${name}", whose access is not public, so contracts.access "public" leaves it out: set access: "all" to list it.`,
			);
		}
	}
	const writer = new ContractsWriter();
	const useCases: Json = {};
	for (const operation of operations) {
		if (isGuarded(operation) && !all) continue;
		if (
			include !== undefined &&
			!include.some((name) => isNamed(operation, name))
		) {
			continue;
		}
		if (Object.hasOwn(useCases, operation.useCase)) continue;
		writer.open = !isGuarded(operation);
		writer.claim(operation.useCase, "use case", operation.useCase);
		const route = routes.get(operation.id) as OperationRoute;
		const { response } = operation;
		const errors = operation.errors.map((Thrown) =>
			writer.exception(Thrown as never),
		);
		useCases[operation.useCase] = {
			...(operation.description === undefined
				? {}
				: { description: operation.description }),
			...(operation.tags.length > 0 ? { tags: [...operation.tags] } : {}),
			...(operation.deprecated ? { deprecated: true } : {}),
			...(writer.open && operation.presentation !== undefined
				? { presentation: jsonOf(operation.presentation) }
				: {}),
			...(operation.idempotent ? { idempotent: true } : {}),
			...(operation.versioned ? { versioned: true } : {}),
			...(operation.live === undefined
				? {}
				: { live: { topics: [...operation.live.topics] } }),
			...(operation.parts === undefined
				? {}
				: {
						parts: {
							fields: writer.fields(
								operation.parts.properties as IBlueprintCollection,
							),
						},
					}),
			route: routeOf(route),
			input: {
				fields: writer.fields(
					operation.input.properties as IBlueprintCollection,
					true,
				),
			},
			response: isBlueprintList(response)
				? required(writer.field(response))
				: {
						fields: writer.fields(
							(response as AnyBlueprint).properties as IBlueprintCollection,
						),
					},
			...(errors.length > 0 ? { errors } : {}),
		};
	}
	// The visible flags, as the operation that reads them: the name of any other
	// is told nowhere.
	const flags = visibleFlagsOf(operations).flatMap((among) => among.flags);
	if (flags.length > 0) {
		writer.open = true;
		if (Object.hasOwn(useCases, FLAGS_USE_CASE)) {
			throw fail(
				`${source}.contracts cannot serve both the use case "${FLAGS_USE_CASE}" and the one of that name that reads the visible flags: rename your use case, or declare no flag visible.`,
			);
		}
		writer.claim(FLAGS_USE_CASE, "use case", FLAGS_USE_CASE);
		useCases[FLAGS_USE_CASE] = {
			route: {
				method: "get",
				path: `${(contracts.path ?? DEFAULT_CONTRACTS_PATH).replace(/\/$/, "")}/flags`,
			},
			input: { fields: {} },
			response: {
				fields: Object.fromEntries(
					flags.map(({ name, field }) => {
						writer.key(name);
						return [name, writer.field(field)];
					}),
				),
			},
		};
	}
	for (const [name, Entity] of writer.shown) {
		const presentation = declaredPresentationOf(Entity);
		if (presentation === undefined) continue;
		(writer.entities[name] as Json).presentation = jsonOf(presentation);
	}
	if (writer.problems.size > 0) {
		throw fail(
			`${source}.contracts cannot describe the output as a valid afora.json: ${[...writer.problems].join("; ")}.`,
		);
	}
	const sections = {
		records: writer.records,
		entities: writer.entities,
		exceptions: writer.exceptions,
	};
	return {
		version: 1,
		...(writer.languages === undefined ? {} : { languages: writer.languages }),
		...Object.fromEntries(
			Object.entries(sections).filter(
				([, section]) => Object.keys(section).length > 0,
			),
		),
		useCases,
	};
}

/**
 * The contracts of `operations` as an `afora.json` document (`version: 1`),
 * what an HTTP sink serves at `contracts.path`: each listed use case with
 * the route it is served at (`basePath` and `route` of `options` applied),
 * its input and response written in place, its declared `errors`, and the
 * records, entities and exceptions they name. Nothing else: no repository,
 * provider, environment, step, `import`, command, output, `access` or
 * exception message. A sensitive key or property is described by its type,
 * never with a value: an object or a list held by a sensitive key is `json`,
 * an enum a `string`. The other properties keep the options of `with` they
 * were given (`examples` and `default` included).
 *
 * Without `options.contracts.access: "all"`, an operation with an `access`
 * other than `{ public: true }` is left out; with it, the operation is
 * listed as the others are, its authorization rules never.
 * `options.contracts.include` lists only the operations it names (by id or
 * use case name). A use case held by two operations is listed once, with
 * the route of the first.
 *
 * @throws `InvalidOutputStage` as `operationRoutes` does, for a name of
 * `include` that matches no operation or only ones `access` leaves out, and
 * when the document would not be a valid spec: names that are not
 * PascalCase, taken twice (one namespace for use cases, records, entities
 * and exceptions) or exported by `@afora/core`, keys a spec cannot write,
 * an `idOf` whose property is neither a string nor an integer. Each reason
 * is named; nothing is renamed.
 *
 * @example
 * ```ts
 * import { blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
 * import { contractsDocumentOf } from "@afora/core/adapters";
 *
 * const Ping = useCaseOf({
 * 	name: "Ping",
 * 	blueprint: blueprintOf(() => ({})),
 * 	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
 * 	steps: [{ return: { ok: true } }],
 * });
 * const output = outputOf({
 * 	name: "Api",
 * 	commands: [commandOf({ name: "Api", useCases: { ping: Ping } })],
 * });
 * const document = contractsDocumentOf(output.operations, { contracts: {} });
 * document.useCases; // { Ping: { route: { method: "post", path: "/api/ping" }, input, response } }
 * ```
 */
export function contractsDocumentOf(
	operations: readonly OperationDescriptor[],
	options: HttpOptions = {},
): { readonly version: 1; readonly [section: string]: JsonValue } {
	return contractsDocumentFrom(
		operations,
		operationRoutes(operations, options, "contracts"),
		options.contracts ?? {},
		"options",
	) as { readonly version: 1; readonly [section: string]: JsonValue };
}
