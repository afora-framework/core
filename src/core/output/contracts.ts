import { fieldOf } from "../blueprint/callable";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	AnyRecordClass,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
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
import { isProperty } from "../property/is-property";
import { propertyLineageOf } from "../property/lineage";
import { recordNameOf } from "../record/name";
import { rawTypeOf } from "../schema/schema";
import type { ISchema } from "../schema/types/schema.interface";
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

/** The id strategies a spec can name, by the name of the property of the strategy. */
const ID_SPECS: Readonly<Record<string, string>> = {
	uuid: "uuid",
	key: "key",
	serial: "serial",
};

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

/** The parts of the document the walk of the operations fills. */
class ContractsWriter {
	readonly records: Json = {};
	readonly entities: Json = {};
	readonly exceptions: Json = {};
	/** The name each record class has in the document. */
	private readonly names = new Map<AnyRecordClass, string>();
	private readonly taken = new Set<string>();

	/** The name of `Record` in the document, describing it the first time. */
	record(Record: AnyRecordClass): string {
		const known = this.names.get(Record);
		if (known !== undefined) return known;
		const base = recordNameOf(Record).replace(/[^A-Za-z0-9]/g, "") || "Record";
		let name = /^[A-Z]/.test(base) ? base : `Record${base}`;
		for (let n = 2; this.taken.has(name); n++) name = `${base}${n}`;
		this.taken.add(name);
		this.names.set(Record, name);
		const entity = isEntityClass(Record);
		const identity = new Set(entity ? identityKeysOf(Record) : []);
		const properties = Record.blueprint.properties as IBlueprintCollection;
		const fields: Json = {};
		for (const [key, field] of Object.entries(properties)) {
			if (!identity.has(key)) fields[key] = this.field(field);
		}
		const declared: readonly string[] =
			(Record as { readonly options?: { readonly sensitive?: string[] } })
				.options?.sensitive ?? [];
		// The keys the record lists itself: not those of a sensitive property.
		const sensitive = declared.filter(
			(key) =>
				Object.hasOwn(fields, key) &&
				!(isProperty(properties[key]) && typeOf(properties[key]).sensitive),
		);
		for (const key of sensitive) fields[key] = this.masked(properties[key]);
		const description: Json = {
			fields,
			...(sensitive.length > 0 ? { sensitive: [...sensitive] } : {}),
		};
		if (entity) {
			const strategy = (Record as { readonly [EntityIdStrategy]?: IdStrategy })[
				EntityIdStrategy
			];
			const id =
				strategy === undefined
					? undefined
					: ID_SPECS[typeOf(strategy.property).name];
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

	/** A key a record declares sensitive: its type, nothing of what it holds. */
	masked(field: unknown): JsonValue {
		const described = this.field(field);
		if (typeof described !== "object" || described === null) return described;
		const { with: _with, default: _default, ...rest } = described as Json;
		return compact(rest);
	}

	fields(properties: IBlueprintCollection): Json {
		return Object.fromEntries(
			Object.entries(properties).map(([key, field]) => [
				key,
				this.field(field),
			]),
		);
	}

	/** A field of a blueprint, a record or a list, as the spec writes it. */
	field(field: unknown): JsonValue {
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
			return {
				fields: this.fields(field.properties as IBlueprintCollection),
				...(field.optional ? { optional: true } : {}),
			};
		}
		if (isBlueprintVariant(field)) {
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
		if (
			!isExportedException(Thrown) &&
			!Object.hasOwn(this.exceptions, Thrown.name)
		) {
			this.exceptions[Thrown.name] = { layer: String(Thrown.layer) };
		}
		return Thrown.name;
	}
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

/** Whether `operation` is listed with the `contracts` options. */
function listed(
	operation: OperationDescriptor,
	contracts: NonNullable<HttpOptions["contracts"]>,
): boolean {
	const guarded =
		operation.access !== undefined && operation.access.public !== true;
	if (guarded && contracts.access !== "all") return false;
	const { include } = contracts;
	return (
		include === undefined ||
		include.includes(operation.id) ||
		include.includes(operation.useCase)
	);
}

/** The document of `contractsDocumentOf`, with the routes already computed. */
export function contractsDocumentFrom(
	operations: readonly OperationDescriptor[],
	routes: ReadonlyMap<string, OperationRoute>,
	contracts: NonNullable<HttpOptions["contracts"]>,
): Json {
	const writer = new ContractsWriter();
	const useCases: Json = {};
	for (const operation of operations) {
		if (!listed(operation, contracts)) continue;
		if (Object.hasOwn(useCases, operation.useCase)) continue;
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
			route: routeOf(route),
			...(operation.access === undefined
				? {}
				: { access: jsonOf(operation.access) }),
			input: {
				fields: writer.fields(
					operation.input.properties as IBlueprintCollection,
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
	const sections = {
		records: writer.records,
		entities: writer.entities,
		exceptions: writer.exceptions,
	};
	return {
		version: 1,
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
 * provider, environment, step, `import`, command, output or exception
 * message. A sensitive key or property is described by its type, never
 * with a value; the other properties keep the options of `with` they were
 * given (`examples` and `default` included).
 *
 * Without `options.contracts.access: "all"`, an operation with an `access`
 * other than `{ public: true }` is left out; with it, the operation is
 * listed with its `access`. `options.contracts.include` lists only the
 * operations it names (by id or use case name). A use case held by two
 * commands is listed once.
 *
 * @throws `InvalidOutputStage` as `operationRoutes` does.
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
	) as { readonly version: 1; readonly [section: string]: JsonValue };
}
