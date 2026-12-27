import * as core from "@afora/core";
import { Kind } from "@afora/core/adapters";
import { Format } from "typebox/format";
import type { SpecIssue } from "../spec/types";
import type { FactorySteps } from "./build";
import type { Fields, Node, Schema, Step, Union } from "./runtime";

/** A plan and the TypeScript type of the value it gives. */
export interface Planned {
	readonly node: Node;
	readonly type: string;
}

/** What `plan` needs besides the field: the steps of factories and the opaque placeholders. */
export interface PlanContext {
	readonly steps: FactorySteps;
	readonly opaque: WeakMap<object, string>;
	/** What each clearable field takes besides `null`. */
	readonly clearable: WeakMap<object, unknown>;
}

type Path = readonly (string | number)[];

/** Why a field cannot be planned: a problem of generation, at `path`. */
export class Unplannable extends Error {
	constructor(readonly issue: SpecIssue) {
		super(issue.message);
	}
}

const fail = (path: Path, code: string, message: string): never => {
	throw new Unplannable({ path, code, message });
};

// ------------------------------------------------------------- properties

interface Definition {
	parse: unknown;
	handle: unknown;
	preHandle: unknown;
	afterHandle: unknown;
}

interface PropertyClass {
	readonly prototype: object;
	readonly safeParse: unknown;
	readonly type: {
		readonly name: string;
		readonly optional?: boolean;
		readonly schema: { readonly type: { Type(): unknown } };
	};
}

const coreExports = core as unknown as Record<string, unknown>;

/** The definition a property class parses with. */
const definitionOf = (Property: object): Definition =>
	(
		Object.create((Property as PropertyClass).prototype) as {
			createDefinition(): Definition;
		}
	).createDefinition();

let known:
	| {
			readonly plain: Definition;
			readonly safeParse: unknown;
			readonly steps: ReadonlyMap<unknown, Step>;
			readonly schema: unknown;
			readonly publicHosts: unknown;
	  }
	| undefined;

/** The `afterHandle` of a property that takes only public hosts, of this @afora/core. */
function publicHostsStep(plain: Definition): unknown {
	const Url = coreExports.Url as { with(options: object): object };
	const step = definitionOf(Url.with({ hosts: "public" })).afterHandle;
	return step === plain.afterHandle ? undefined : step;
}

/**
 * What the Std properties do before their schema, by the function that does
 * it: a property made from one of them (`Email.with(...)`, `optionalOf`)
 * runs the same function.
 */
function knownSteps(): NonNullable<typeof known> {
	if (known) return known;
	const plain = definitionOf(coreExports.StringProperty as object);
	const steps = new Map<unknown, Step>();
	const table: readonly (readonly [string, Step])[] = [
		["Email", "email"],
		["Phone", "phone"],
		["Url", "trim"],
		["Ip", "trim"],
		["Text", "trim"],
		["Id", "lower"],
		["UuidKey", "lower"],
		["Slug", "slug"],
		["OwnerId", "ownerId"],
		["JsonProperty", "json"],
		["FileProperty", { step: "file" }],
	];
	for (const [name, step] of table) {
		const Property = coreExports[name];
		if (typeof Property !== "function") continue;
		steps.set(definitionOf(Property).preHandle, step);
	}
	known = {
		plain,
		safeParse: (coreExports.StringProperty as PropertyClass).safeParse,
		steps,
		schema: definitionOf(coreExports.SchemaProperty as object).preHandle,
		publicHosts: publicHostsStep(plain),
	};
	return known;
}

const isPropertyClass = (value: unknown): value is PropertyClass =>
	typeof value === "function" &&
	typeof (value as { type?: unknown }).type === "object" &&
	typeof (value as { prototype?: { createDefinition?: unknown } }).prototype
		?.createDefinition === "function";

/** The plan of the property `Property`, or why it has none. */
function propertyPlan(
	Property: PropertyClass,
	path: Path,
	context: PlanContext,
): Planned {
	const name = Property.type.name;
	const opaque = context.opaque.get(Property);
	if (opaque !== undefined) {
		fail(
			path,
			"opaque_property",
			`"${opaque}" is an opaque property: what it does is code the spec does not hold, so no validator can be written for it.`,
		);
	}
	const { plain, safeParse, steps, schema: schemaStep } = knownSteps();
	const definition = definitionOf(Property);
	if (definition.preHandle === schemaStep) {
		fail(
			path,
			"schema_property",
			`The property "${name}" holds a JSON Schema checked against the draft 2020-12 meta-schema, which a validator without TypeBox does not carry.`,
		);
	}
	const own = definition as unknown as object;
	if (
		Property.safeParse !== safeParse ||
		definition.parse !== plain.parse ||
		definition.handle !== plain.handle ||
		Object.hasOwn(own, "preHandle") ||
		Object.hasOwn(own, "afterHandle")
	) {
		fail(
			path,
			"custom_property",
			`The property "${name}" parses with code of its own, which no validator can be written for.`,
		);
	}
	const factory = context.steps.get(Property);
	let pre: Step | undefined;
	if (definition.preHandle !== plain.preHandle) {
		pre = factory?.pre ?? steps.get(definition.preHandle);
		if (pre === undefined) {
			fail(
				path,
				"custom_property",
				`The property "${name}" runs a preHandle of its own, which no validator can be written for.`,
			);
		}
	}
	let post: Step | undefined;
	const hosts = knownSteps().publicHosts;
	const publicHosts = hosts !== undefined && definition.afterHandle === hosts;
	if (!publicHosts && definition.afterHandle !== plain.afterHandle) {
		post = factory?.post;
		if (post === undefined) {
			fail(
				path,
				"custom_property",
				`The property "${name}" runs an afterHandle of its own, which no validator can be written for.`,
			);
		}
	}

	const raw = Property.type.schema.type.Type();
	const schema = cleanSchema(raw, path, name);
	const optional = Property.type.optional === true;
	const union = unionOf(schema);
	// A step that takes a value of any type (`json`) is run without a check of its shape first.
	const shape =
		pre !== undefined && pre !== "json"
			? (shapeOf(schema) as Schema)
			: undefined;
	const node: Node = {
		kind: "property",
		name,
		...(optional ? { optional: true } : {}),
		schema,
		...(shape ? { shape } : {}),
		...(pre !== undefined ? { pre } : {}),
		...(post !== undefined ? { post } : {}),
		...(publicHosts ? { publicHosts } : {}),
		...(union ? { union } : {}),
	};
	// The runtime's types, as each validator module imports them (aliased, so
	// that a declaration may take their names).
	const type =
		typeof pre === "object"
			? "FileLike_"
			: pre === "json"
				? typeOfSchema(schema, "JsonValue_")
				: typeOfSchema(schema);
	return { node, type };
}

// ------------------------------------------------------------- schemas

/** Keywords that say nothing about a value, left out of the plan. */
const INERT = new Set<string>([
	"~kind",
	"~optional",
	"~readonly",
	"~unsafe",
	"title",
	"description",
	"default",
	"examples",
	"deprecated",
	"readOnly",
	"writeOnly",
	"$comment",
	"$schema",
	"$id",
	"contentMediaType",
	"contentEncoding",
]);

const TYPES = new Set([
	"object",
	"array",
	"string",
	"number",
	"integer",
	"boolean",
	"null",
]);

const isNumber = (value: unknown) => typeof value === "number";
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether `value` is JSON a plan can hold as it is: no `undefined`, functions, bigints or classes. */
function isPlainJson(value: unknown): boolean {
	if (value === null) return true;
	switch (typeof value) {
		case "string":
		case "boolean":
			return true;
		case "number":
			return Number.isFinite(value) && !Object.is(value, -0);
		case "object":
			if (Array.isArray(value)) return value.every(isPlainJson);
			if (Object.getPrototypeOf(value) !== Object.prototype) return false;
			return Object.entries(value).every(
				([key, item]) => key !== "__proto__" && isPlainJson(item),
			);
		default:
			return false;
	}
}

/**
 * `schema` as a plan holds it: its keywords that check a value, every one of
 * those the runtime checks as TypeBox does. Throws `Unplannable` for any
 * other keyword (`$ref`, `not`, `if`, a format the runtime does not carry...).
 * @internal
 */
export function cleanSchema(schema: unknown, path: Path, name: string): Schema {
	const unsupported = (detail: string): never =>
		fail(
			path,
			"unsupported_schema",
			`The schema of the property "${name}" ${detail}, which the validators do not check.`,
		);
	if (!isRecord(schema)) return unsupported("is not an object");
	const clean: Record<string, unknown> = {};
	for (const key of Reflect.ownKeys(schema)) {
		if (typeof key !== "string") return unsupported("has a symbol key");
		if (INERT.has(key)) continue;
		const value = schema[key];
		switch (key) {
			case "type": {
				const types = Array.isArray(value) ? value : [value];
				if (!types.every((type) => TYPES.has(type as string))) {
					unsupported(`has the type ${JSON.stringify(value)}`);
				}
				clean.type = Array.isArray(value) ? [...value] : value;
				break;
			}
			case "required":
				if (
					!Array.isArray(value) ||
					!value.every((item) => typeof item === "string")
				) {
					unsupported("has a required that is not a list of keys");
				}
				clean.required = [...(value as string[])];
				break;
			case "properties": {
				if (!isRecord(value))
					unsupported("has properties that are not an object");
				const properties: Record<string, Schema> = {};
				for (const [property, item] of Object.entries(
					value as Record<string, unknown>,
				)) {
					if (property === "__proto__") unsupported('declares "__proto__"');
					properties[property] = cleanSchema(item, path, name);
				}
				clean.properties = properties;
				break;
			}
			case "additionalProperties":
				if (typeof value !== "boolean") {
					unsupported("has an additionalProperties that is a schema");
				}
				if (value === false) clean.additionalProperties = false;
				break;
			case "items":
				if (!isRecord(value)) unsupported("has items that are not one schema");
				clean.items = cleanSchema(value, path, name);
				break;
			case "allOf":
			case "anyOf":
				if (!Array.isArray(value) || value.length === 0) {
					unsupported(`has an ${key} that is not a list of schemas`);
				}
				clean[key] = (value as unknown[]).map((item) =>
					cleanSchema(item, path, name),
				);
				break;
			case "minItems":
			case "maxItems":
			case "minLength":
			case "maxLength":
			case "exclusiveMinimum":
			case "exclusiveMaximum":
			case "minimum":
			case "maximum":
			case "multipleOf":
				if (!isNumber(value) || !Number.isFinite(value)) {
					unsupported(`has a ${key} that is not a finite number`);
				}
				clean[key] = value;
				break;
			case "pattern":
				if (typeof value !== "string") {
					unsupported("has a pattern that is not a string");
				}
				clean.pattern = value;
				break;
			case "format":
				if (typeof value !== "string")
					unsupported("has a format that is not a string");
				if (
					Format.Has(value as string) &&
					!SUPPORTED_FORMATS.has(value as string)
				) {
					unsupported(`has the format "${value}"`);
				}
				clean.format = value;
				break;
			case "const":
				if (!isPlainJson(value))
					unsupported("has a const that is not plain JSON");
				clean.const = value;
				break;
			case "enum":
				if (!Array.isArray(value) || !value.every(isPlainJson)) {
					unsupported("has an enum that is not a list of plain JSON values");
				}
				clean.enum = [...(value as unknown[])];
				break;
			default:
				unsupported(`has the keyword "${key}"`);
		}
	}
	return clean;
}

/** The formats the runtime checks, as TypeBox does (`runtime.ts`). */
const SUPPORTED_FORMATS = new Set([
	"email",
	"url",
	"ipv4",
	"ipv6",
	"uuid",
	"date",
	"time",
	"date-time",
]);

/** Keywords of a shape kept as they are, whose value is a schema or a list of them, or a map of them. */
const SHAPE_KEPT = new Set(["type", "required"]);
const SHAPE_SCHEMAS = new Set([
	"additionalProperties",
	"items",
	"anyOf",
	"allOf",
]);

const JSON_TYPES = new Set([
	"null",
	"array",
	"string",
	"number",
	"boolean",
	"object",
]);

/**
 * `schema` without its constraints, as @afora/core checks a value before a
 * step of its property runs (`shapeOf` in `src/core/schema/schema.ts`).
 * @internal
 */
export function shapeOf(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(shapeOf);
	if (!isRecord(schema)) return schema;
	const shape: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(schema)) {
		if (SHAPE_KEPT.has(key)) shape[key] = value;
		else if (SHAPE_SCHEMAS.has(key)) shape[key] = shapeOf(value);
		else if (key === "properties") {
			shape[key] = Object.fromEntries(
				Object.entries(value as object).map(([name, item]) => [
					name,
					shapeOf(item),
				]),
			);
		}
	}
	if (!("type" in shape)) {
		const values =
			"const" in schema ? [schema.const] : (schema.enum as unknown[]);
		if (Array.isArray(values)) {
			const types = values.map((value) => {
				const type =
					value === null
						? "null"
						: Array.isArray(value)
							? "array"
							: typeof value;
				return JSON_TYPES.has(type) ? type : undefined;
			});
			if (types.every((type) => type !== undefined)) {
				shape.type = [...new Set(types)];
			}
		}
	}
	return shape;
}

/**
 * The discriminated union `schema` is, when it is one: nothing but an
 * `anyOf` of object schemas that each require one same key with a literal
 * (`discriminatedUnionOf` in `src/core/schema/schema.ts`).
 * @internal
 */
export function unionOf(schema: Schema): Union | undefined {
	const options = schema.anyOf;
	if (!Array.isArray(options) || Object.keys(schema).length !== 1) {
		return undefined;
	}
	const [first] = options as Schema[];
	if (options.length < 2 || !isRecord(first) || !isRecord(first.properties)) {
		return undefined;
	}
	for (const key of Object.keys(first.properties)) {
		const at: [unknown, number][] = [];
		for (const [index, option] of (options as Schema[]).entries()) {
			const literal = literalOf(option, key);
			if (!literal || at.some(([value]) => value === literal.value)) break;
			at.push([literal.value, index]);
		}
		if (at.length !== options.length) continue;
		return { key, allowed: at.map(([value]) => value), at };
	}
	return undefined;
}

function literalOf(
	variant: Schema,
	key: string,
): { value: unknown } | undefined {
	if (variant.type !== "object") return undefined;
	const { properties, required } = variant;
	if (!isRecord(properties) || !Array.isArray(required)) return undefined;
	if (!required.includes(key) || !Object.hasOwn(properties, key)) {
		return undefined;
	}
	const property = properties[key];
	if (!isRecord(property) || !Object.hasOwn(property, "const"))
		return undefined;
	const value = property.const;
	return typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
		? { value }
		: undefined;
}

// ------------------------------------------------------------- types

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** `key` as the key of an object type. */
export const keyOf = (key: string): string =>
	IDENTIFIER.test(key) ? key : JSON.stringify(key);

const union = (types: readonly string[]): string => {
	const unique = [...new Set(types)];
	return unique.length === 1 ? (unique[0] as string) : unique.join(" | ");
};

const asItem = (type: string): string =>
	/^[A-Za-z0-9_$.]+$/.test(type) || /^\{[^{}]*\}$/.test(type)
		? `${type}[]`
		: `(${type})[]`;

/** The TypeScript type of what `schema` accepts; `fallback` when it says nothing. */
function typeOfSchema(schema: Schema, fallback = "unknown"): string {
	if (Object.hasOwn(schema, "const")) return JSON.stringify(schema.const);
	if (Array.isArray(schema.enum)) {
		return union(schema.enum.map((value) => JSON.stringify(value)));
	}
	if (Array.isArray(schema.anyOf)) {
		return union((schema.anyOf as Schema[]).map((item) => typeOfSchema(item)));
	}
	const types =
		schema.type === undefined
			? []
			: Array.isArray(schema.type)
				? (schema.type as string[])
				: [schema.type as string];
	if (types.length === 0) return fallback;
	return union(
		types.map((type) => {
			switch (type) {
				case "string":
					return "string";
				case "number":
				case "integer":
					return "number";
				case "boolean":
					return "boolean";
				case "null":
					return "null";
				case "array":
					return asItem(
						isRecord(schema.items)
							? typeOfSchema(schema.items as Schema)
							: "unknown",
					);
				default: {
					const properties = isRecord(schema.properties)
						? (schema.properties as Record<string, Schema>)
						: {};
					const required = Array.isArray(schema.required)
						? (schema.required as string[])
						: [];
					const members = Object.entries(properties).map(
						([key, item]) =>
							`${keyOf(key)}${required.includes(key) ? "" : "?"}: ${typeOfSchema(item)}`,
					);
					if (schema.additionalProperties !== false) {
						members.push("[key: string]: unknown");
					}
					return `{ ${members.join("; ")} }`;
				}
			}
		}),
	);
}

// ------------------------------------------------------------- fields

const kindOf = (value: unknown): unknown =>
	(typeof value === "object" || typeof value === "function") && value !== null
		? (value as { [Kind]?: unknown })[Kind]
		: undefined;

/** The plan of the fields of a blueprint, and the type of its value. */
function fieldsPlan(
	properties: Record<string, unknown>,
	path: Path,
	context: PlanContext,
	tag?: readonly [string, string],
): { readonly fields: Fields; readonly type: string } {
	const fields: [string, Node][] = [];
	const members: string[] = tag
		? [`${keyOf(tag[0])}: ${JSON.stringify(tag[1])}`]
		: [];
	for (const [key, field] of Object.entries(properties)) {
		const planned = plan(field, [...path, key], context);
		fields.push([key, planned.node]);
		members.push(
			`${keyOf(key)}${planned.node.optional ? "?" : ""}: ${planned.type}`,
		);
	}
	return {
		fields,
		type: members.length === 0 ? "{}" : `{ ${members.join("; ")} }`,
	};
}

/**
 * The plan of a field of a blueprint built by `@afora/core`, and the type of
 * its value; throws `Unplannable` for what cannot be planned (an opaque or
 * custom property, a record, a schema with a keyword the runtime lacks).
 */
export function plan(
	field: unknown,
	path: Path,
	context: PlanContext,
): Planned {
	const cleared = context.clearable.get(field as object);
	if (cleared !== undefined) {
		const { node, type } = plan(cleared, path, context);
		return { node: { ...node, clearable: true }, type: `null | ${type}` };
	}
	const planned = planOf(field, path, context);
	// An optional field gives `undefined` for `undefined`, alone or as an item.
	return planned.node.optional
		? { node: planned.node, type: `${planned.type} | undefined` }
		: planned;
}

function planOf(field: unknown, path: Path, context: PlanContext): Planned {
	const kind = kindOf(field);
	if (kind === "blueprint") {
		const blueprint = field as {
			readonly properties: Record<string, unknown>;
			readonly optional?: boolean;
		};
		const { fields, type } = fieldsPlan(blueprint.properties, path, context);
		return {
			node: {
				kind: "blueprint",
				fields,
				...(blueprint.optional ? { optional: true } : {}),
			},
			type,
		};
	}
	if (kind === "list") {
		const list = field as {
			readonly item: unknown;
			readonly minItems?: number;
			readonly maxItems?: number;
			readonly optional?: boolean;
		};
		const item = plan(list.item, path, context);
		return {
			node: {
				kind: "list",
				item: item.node,
				...(list.minItems !== undefined ? { minItems: list.minItems } : {}),
				...(list.maxItems !== undefined ? { maxItems: list.maxItems } : {}),
				...(list.optional ? { optional: true } : {}),
			},
			type: asItem(item.type),
		};
	}
	if (kind === "variant") {
		const variant = field as {
			readonly key: string;
			readonly variants: Record<string, unknown>;
			readonly optional?: boolean;
		};
		const variants: [string, Fields][] = [];
		const types: string[] = [];
		for (const [tag, target] of Object.entries(variant.variants)) {
			if (kindOf(target) !== "blueprint") {
				fail(
					[...path, tag],
					"record_variant",
					`The variant "${tag}" is a record or an entity: parsing it builds an instance of its class, which needs @afora/core.`,
				);
			}
			const planned = fieldsPlan(
				(target as { readonly properties: Record<string, unknown> }).properties,
				path,
				context,
				[variant.key, tag],
			);
			variants.push([tag, planned.fields]);
			types.push(planned.type);
		}
		return {
			node: {
				kind: "variant",
				key: variant.key,
				variants,
				...(variant.optional ? { optional: true } : {}),
			},
			type: union(types),
		};
	}
	if (kind === "record") {
		fail(
			path,
			"record_field",
			"The field holds a record or an entity: parsing it builds an instance of its class, which needs @afora/core. A response that holds one is validated by the JSON validator of the record (`<Name>Json`).",
		);
	}
	if (isPropertyClass(field)) return propertyPlan(field, path, context);
	return fail(
		path,
		"unknown_field",
		"The field is not a property, a blueprint, a list or a variant.",
	);
}
