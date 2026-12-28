import {
	catalog,
	derivedPluginKeys,
	pluginKeyTypesOf,
	recordPlugin,
} from "./catalog";
import { fieldsOfDecl, rootOf } from "./graph";
import { localizedFields } from "./languages";
import { type Field, parseField } from "./model";
import { deriveOf } from "./record-derive";
import type { Decl, Scope } from "./scope";
import type { EnumValue } from "./spec/types";
import { isImportedClass } from "./use-case-files";
import { instanceFieldsOf } from "./views";

/**
 * The type of a value of the steps: the field that would hold it. `optional`
 * says that it may be missing, `clearable` that it may be `null` too, and
 * `UNKNOWN` that the spec does not tell, about which nothing is reported.
 */
export type StepType = Field & {
	/** Known to be there, whatever its declaration says. */
	readonly found?: true;
	/** What `UNKNOWN` is, and a `json` the spec declares is not. */
	readonly untold?: true;
	/** A list whose items may be `null`. */
	readonly nullItems?: true;
};

type Fields = Readonly<Record<string, Field>>;

// Functions, not constants: modules that import each other call them as they load.
export function typeOfName(type: string, optional = false): StepType {
	return { kind: "type", type, optional };
}
const UNKNOWN_NAME = "json";
export const UNKNOWN: StepType = { ...typeOfName(UNKNOWN_NAME), untold: true };
/** What the keys of a plugin that hold the id of another entity are: a text or a number, by its strategy. */
const OWNER_ID = "ownerId";
export function listOfType(type: StepType): StepType {
	return {
		...presentType(type),
		list: {},
		...(type.clearable ? { nullItems: true } : {}),
	};
}
export function objectOfTypes(fields: Fields, optional = false): StepType {
	return { kind: "inline", fields, optional };
}
const enumOfValues = (values: readonly EnumValue[]): StepType => ({
	kind: "enum",
	values,
	optional: false,
});

/** `type`, of a value that is there. */
export function presentType(type: StepType): StepType {
	const { clearable: _, ...rest } = type;
	return { ...rest, optional: false, found: true } as StepType;
}

export function maybeType(type: StepType): StepType {
	return { ...type, optional: true };
}

/** Whether a value of `type` may be missing. */
export function mayLack(type: StepType, scope: Scope): boolean {
	if (type.optional) return true;
	if (type.found) return false;
	if (type.kind === "sequence") return true;
	if (type.kind !== "type" || type.list) return false;
	let name = type.type;
	for (const seen = new Set<string>(); !seen.has(name); ) {
		seen.add(name);
		const decl = scope.decls.get(name);
		if (decl?.kind !== "property") break;
		if (decl.spec.optional === true) return true;
		name = String(decl.spec.base);
	}
	const root = rootOf(name, scope);
	return root?.kind === "std" && root.info.optional;
}

// --------------------------------------------------------------------- shapes

/** `id`: a text or a number, which only its value tells. */
type Scalar = "string" | "number" | "boolean" | "id";

/** What the values of a type are, as far as the spec tells. */
export type Shape =
	| { readonly kind: "list"; readonly item: StepType }
	| { readonly kind: "object"; readonly fields: Fields; readonly decl?: Decl }
	| {
			readonly kind: "scalar";
			readonly type: Scalar;
			/** The only values it takes, for an enum. */
			readonly values?: readonly EnumValue[];
	  };

const scalar = (type: Scalar): Shape => ({ kind: "scalar", type });

function shapeOfEnum(values: readonly EnumValue[]): Shape | undefined {
	const types = new Set(values.map((value) => typeof value));
	const [type] = types;
	return types.size === 1 && (type === "string" || type === "number")
		? { kind: "scalar", type, values }
		: undefined;
}

/** The type of an item of the list `type`. */
export function itemOf(type: StepType): StepType {
	const { list: _, nullItems, ...item } = type;
	return {
		...presentType(item as StepType),
		...(nullItems ? { clearable: true } : {}),
	} as StepType;
}

/** `undefined` when the spec does not tell what the values of `type` are. */
function shapeOf(type: StepType, scope: Scope): Shape | undefined {
	if (type.list) return { kind: "list", item: itemOf(type) };
	switch (type.kind) {
		case "inline":
			return { kind: "object", fields: type.fields };
		case "localized":
			return scope.languages === undefined
				? undefined
				: {
						kind: "object",
						fields: localizedFields(type.of, scope.languages),
					};
		case "enum":
			return shapeOfEnum(type.values);
		case "sequence":
			return scalar("number");
		case "money":
			return typeof type.currency === "string"
				? scalar("number")
				: {
						kind: "object",
						fields: { amount: typeOfName("integer"), currency: UNKNOWN },
					};
		case "type": {
			const decl = scope.decls.get(type.type);
			if (decl !== undefined && decl.kind !== "property") {
				const fields = fieldsOfValue(decl);
				return fields && { kind: "object", fields, decl };
			}
			if (type.type === OWNER_ID) return scalar("id");
			const root = rootOf(type.type, scope);
			if (root?.kind === "enum") return shapeOfEnum(root.values);
			const schema = root?.kind === "std" ? root.info.schemaType : "other";
			return schema === "other"
				? undefined
				: scalar(schema === "integer" ? "number" : schema);
		}
		// A file, or which variant a value is: known when it runs.
		default:
			return undefined;
	}
}

const pluginsOf = (decl: Decl): readonly string[] =>
	(Array.isArray(decl.spec.plugins) ? decl.spec.plugins : []).map(String);

/** The keys the plugins of `decl` add that hold the id of another entity. */
const ownerIdsOf = (decl: Decl): Fields =>
	Object.fromEntries(
		pluginsOf(decl).flatMap((name) =>
			Object.entries(pluginKeyTypesOf(name))
				.filter(([, type]) => type === OWNER_ID)
				.map(([key]) => [key, typeOfName(OWNER_ID)]),
		),
	);

/** The fields of each declaration, parsed once. */
const valueFields = new WeakMap<Decl, Fields>();

/** The fields of a value of `decl`: those of an instance, for a record or an entity. */
function fieldsOfValue(decl: Decl): Fields | undefined {
	const known = valueFields.get(decl);
	if (known !== undefined) return known;
	const own = decl.viewFields ?? fieldsOfDecl(decl);
	if (own === undefined) return undefined;
	const fields =
		decl.kind === "record" || decl.kind === "entity"
			? { ...instanceFieldsOf(decl), ...ownerIdsOf(decl), ...own }
			: own;
	valueFields.set(decl, fields);
	return fields;
}

/** The field `key` of a value of `decl`. */
export function fieldOf(decl: Decl, key: string): StepType {
	const fields = fieldsOfValue(decl) ?? {};
	return (Object.hasOwn(fields, key) ? fields[key] : undefined) ?? UNKNOWN;
}

/**
 * The fields of what makes a value of `decl`: it derives some when they are
 * left out, and an entity makes its identity, but for an id of its own.
 */
export function fieldsOfInput(decl: Decl): Fields {
	const fields = fieldsOfValue(decl) ?? {};
	const derived = deriveOf(decl.spec);
	const own = fieldsOfDecl(decl) ?? {};
	const plugins = new Set(
		pluginsOf(decl).flatMap((name) => Object.keys(pluginKeyTypesOf(name))),
	);
	const filled = new Set(pluginsOf(decl).flatMap(derivedPluginKeys));
	return Object.fromEntries(
		Object.entries(fields).map(([key, field]) => [
			key,
			!Object.hasOwn(derived, key) &&
			!filled.has(key) &&
			(decl.kind !== "entity" ||
				Object.hasOwn(own, key) ||
				plugins.has(key) ||
				(key === "id" && decl.spec.id === "key"))
				? field
				: maybeType(field),
		]),
	);
}

/** Whether a record or entity has a member `key` besides its fields, which its class writes. */
export function mayHaveMember(decl: Decl, key: string): boolean {
	const { reservedRecordKeys, reservedEntityKeys } = catalog();
	return (
		isImportedClass(decl) ||
		key === "change" ||
		reservedRecordKeys.includes(key) ||
		(decl.kind === "entity" && reservedEntityKeys.includes(key)) ||
		(Array.isArray(decl.spec.plugins) ? decl.spec.plugins : []).some(
			(name) => recordPlugin(String(name))?.members.includes(key) === true,
		)
	);
}

/** The record or entity a value of `type` is, if it is one. */
export function recordOf(type: StepType | undefined, scope: Scope) {
	if (type?.kind !== "type" || type.list) return undefined;
	const decl = scope.decls.get(type.type);
	return decl?.kind === "record" || decl?.kind === "entity" ? decl : undefined;
}

// ---------------------------------------------------------------------- paths

const INDEX = /^(?:0|[1-9][0-9]*)$/;

/** The keys a value has, where a reference names none of them. */
interface NoMember {
	readonly among: readonly string[];
}

/** A path that names nothing: its first segment that does not, and where it is. */
export interface Missing extends NoMember {
	readonly missing: string;
	readonly depth: number;
}

/** The type of `key` of a value of `type`, or the keys it has. */
function memberOf(
	type: StepType,
	key: string,
	scope: Scope,
): StepType | NoMember {
	if (type.list) {
		if (key === "length") return typeOfName("integer");
		return INDEX.test(key) ? itemOf(type) : { among: ["length"] };
	}
	if (type.kind === "variant") {
		// The key, or a key of any of its variants: which one a value is, is
		// only known when it runs.
		if (key === type.key) return enumOfValues(Object.keys(type.variants));
		const found = Object.values(type.variants).map((target) =>
			memberOf(
				"type" in target
					? typeOfName(target.type)
					: objectOfTypes(target.fields),
				key,
				scope,
			),
		);
		const types = found.filter((one): one is StepType => "kind" in one);
		return types.length > 0
			? joinedTypes(types, scope)
			: {
					among: [
						type.key,
						...found.flatMap((one) => ("among" in one ? one.among : [])),
					],
				};
	}
	if (type.kind === "file") return { among: [] };
	const shape = shapeOf(type, scope);
	if (shape === undefined) return UNKNOWN;
	if (shape.kind !== "object") return { among: [] };
	const field = Object.hasOwn(shape.fields, key)
		? shape.fields[key]
		: undefined;
	if (field !== undefined) return field;
	const { decl } = shape;
	return (decl?.kind === "record" || decl?.kind === "entity") &&
		mayHaveMember(decl, key)
		? UNKNOWN
		: { among: Object.keys(shape.fields) };
}

/**
 * The type `path` leads to from a value of `type`, or the first segment that
 * names nothing. Through what may be missing it may be missing too, unless
 * `isPresent` says that the value `depth` segments in is there.
 */
export function typeAt(
	type: StepType,
	path: readonly string[],
	scope: Scope,
	isPresent: (depth: number) => boolean = () => false,
): StepType | Missing {
	let current = type;
	let lacks = false;
	for (const [depth, segment] of [...path, undefined].entries()) {
		if (isPresent(depth)) {
			lacks = false;
			current = presentType(current);
		} else lacks ||= mayLack(current, scope);
		if (segment === undefined) break;
		const next = memberOf(current, segment, scope);
		if ("among" in next) return { missing: segment, depth, among: next.among };
		current = next;
	}
	return { ...current, optional: lacks } as StepType;
}

// ---------------------------------------------------------------------- joins

const sameAs = (type: StepType): string =>
	JSON.stringify({
		...type,
		optional: false,
		clearable: undefined,
		found: undefined,
		untold: undefined,
	});

/** The type of a value that has one of `types`: `UNKNOWN` when they differ in more than what they hold. */
export function joinedTypes(
	types: readonly StepType[],
	scope: Scope,
): StepType {
	const [first] = types;
	if (first === undefined) return UNKNOWN;
	const optional = types.some((type) => mayLack(type, scope));
	const clearable = types.some((type) => type.clearable);
	const modifiers = { optional, ...(clearable ? { clearable } : {}) };
	if (types.every((type) => sameAs(type) === sameAs(first))) {
		return { ...first, ...modifiers } as StepType;
	}
	const shapes = types.map((type) => shapeOf(type, scope));
	const scalars = shapes.filter((shape) => shape?.kind === "scalar");
	const [one] = scalars;
	if (
		one === undefined ||
		scalars.length < shapes.length ||
		scalars.some((shape) => shape.type !== one.type)
	) {
		return UNKNOWN;
	}
	const joined = scalars.every((shape) => shape.values !== undefined)
		? enumOfValues([...new Set(scalars.flatMap((shape) => shape.values ?? []))])
		: typeOfName(one.type);
	return { ...joined, ...modifiers } as StepType;
}

/** The type of a JSON literal that is not an object nor a list. */
export const typeOfLiteral = (value: string | number | boolean): StepType =>
	typeof value === "boolean" ? typeOfName("boolean") : enumOfValues([value]);

// ----------------------------------------------------------------- blueprints

/** The type of what `spec` declares: a blueprint by name or in place, a property or a list. */
export const typeOfSpec = (spec: unknown): StepType =>
	(spec === undefined ? undefined : parseField(spec, [], [])) ?? UNKNOWN;

// ----------------------------------------------------------------------- fits

/** How `type` is called in a message. */
export function nameOfType(type: StepType): string {
	const name =
		type.kind === "inline"
			? "an object"
			: type.kind === "enum"
				? type.values.map((value) => JSON.stringify(value)).join(" | ")
				: type.kind === "type"
					? type.type
					: type.kind === "sequence"
						? "integer"
						: type.kind;
	if (name === UNKNOWN_NAME) return type.list ? "a list" : "any value";
	if (name === OWNER_ID) return "an id, text or number";
	return type.list ? `a list of ${name}` : name;
}

/** What a place takes: a value of any of `types`; of any type when there is none. */
export interface Expected {
	readonly types: readonly StepType[];
	readonly optional?: boolean;
	readonly nullable?: boolean;
	/**
	 * Checked again when the step runs, so only what could never pass is
	 * wrong: a text may be one of an enum, and a value that may be missing be
	 * there.
	 */
	readonly parsed?: boolean;
	/** The step may take `null` with a `clear`, which it does not have. */
	readonly clears?: boolean;
	/**
	 * A reference, which the step parses or looks up: the id of another entity
	 * is taken where a text or a number is, as `strictSteps` does.
	 */
	readonly reference?: boolean;
	/** An entity that exists: what would build one is not taken. */
	readonly instance?: boolean;
}

/** What a place declared as `type` takes; an enum with a default is filled when it is left out. */
export const expectedOf = (type: StepType, scope: Scope): Expected => ({
	types: [type],
	optional:
		mayLack(type, scope) ||
		(type.kind === "enum" && type.default !== undefined),
	nullable: type.clearable === true,
});

/** The fields of `shape`, as what makes a value of it takes them. */
export const inputFieldsOf = (shape: Extract<Shape, { kind: "object" }>) =>
	shape.decl === undefined ? shape.fields : fieldsOfInput(shape.decl);

/** The shapes `expected` takes; `undefined` when the spec does not tell them all. */
export function shapesOf(
	expected: Expected,
	scope: Scope,
): readonly Shape[] | undefined {
	const shapes = expected.types.map((type) => shapeOf(type, scope));
	return shapes.length > 0 &&
		shapes.every((shape): shape is Shape => shape !== undefined)
		? shapes
		: undefined;
}

type ObjectShape = Extract<Shape, { kind: "object" }>;

/**
 * What was found of two declarations in one comparison, so that each two are
 * compared once: `undefined` for those that fit, or are being compared.
 */
type Pairs = Map<string, string | undefined>;

/** What of a place holds for what is inside its value too. */
type Modes = Pick<Expected, "parsed" | "clears" | "reference">;

/** Why a value of `given` is not taken where `expected` is; `undefined` when it is, or when that is not known. */
export function misfitOf(
	given: StepType,
	expected: Expected,
	scope: Scope,
	seen: Pairs = new Map(),
): string | undefined {
	const shape = shapeOf(given, scope);
	const shapes = shapesOf(expected, scope);
	if (shape === undefined || shapes === undefined) return undefined;
	if (expected.parsed !== true) {
		if (given.clearable && expected.nullable !== true) {
			return expected.clears
				? 'it may be null: add "clear": "null" for it to clear the key'
				: "it may be null: ensure it exists first";
		}
		if (mayLack(given, scope) && expected.optional !== true) {
			return "it may be missing: ensure it exists first";
		}
	}
	const built = shape.kind !== "object" || shape.decl?.kind === "entity";
	const reasons = shapes.map((wanted) =>
		expected.instance === true && !built
			? ""
			: shapeMisfit(shape, wanted, expected, scope, seen),
	);
	if (reasons.includes(undefined)) return undefined;
	const inside = reasons.find((reason) => reason !== "");
	return `it is ${nameOfType(given)}, and ${expected.types.map(nameOfType).join(" or ")} is taken${inside ? ` (${inside})` : ""}`;
}

/** Why a value of `given` is none of `wanted`, `""` when they are not alike at all; `undefined` when it may be. */
function shapeMisfit(
	given: Shape,
	wanted: Shape,
	{ parsed, clears, reference }: Modes,
	scope: Scope,
	seen: Pairs,
): string | undefined {
	if (given.kind === "list" && wanted.kind === "list") {
		const reason = misfitOf(
			given.item,
			{ ...expectedOf(wanted.item, scope), parsed, clears },
			scope,
			seen,
		);
		return reason && `of an item, ${reason}`;
	}
	if (given.kind === "scalar" && wanted.kind === "scalar") {
		if (wanted.type === "id") return given.type === "boolean" ? "" : undefined;
		if (given.type === "id") {
			return (parsed || reference) &&
				wanted.type !== "boolean" &&
				(parsed || wanted.values === undefined)
				? undefined
				: "";
		}
		if (given.type !== wanted.type) return "";
		if (wanted.values === undefined) return undefined;
		const taken = (value: EnumValue) => wanted.values?.includes(value) === true;
		if (given.values === undefined) return parsed ? undefined : "";
		return (parsed ? given.values.some(taken) : given.values.every(taken))
			? undefined
			: "";
	}
	if (given.kind !== "object" || wanted.kind !== "object") return "";
	if (given.decl !== undefined && given.decl === wanted.decl) return undefined;
	// Two declarations that hold each other are compared once.
	const compared = () =>
		fieldsMisfit(given, wanted, { parsed, clears }, scope, seen);
	if (given.decl === undefined || wanted.decl === undefined) return compared();
	const pair = `${given.decl.name}:${wanted.decl.name}`;
	if (!seen.has(pair)) {
		seen.set(pair, undefined);
		seen.set(pair, compared());
	}
	return seen.get(pair);
}

/** Why the object `given` is not what makes a `wanted`, key by key. */
function fieldsMisfit(
	given: ObjectShape,
	wanted: ObjectShape,
	{ parsed, clears }: Modes,
	scope: Scope,
	seen: Pairs,
): string | undefined {
	for (const [key, field] of Object.entries(inputFieldsOf(wanted))) {
		const expected = { ...expectedOf(field, scope), parsed, clears };
		const held = Object.hasOwn(given.fields, key)
			? given.fields[key]
			: undefined;
		if (held === undefined) {
			if (expected.optional) continue;
			return `it has no "${key}"`;
		}
		const reason = misfitOf(held, expected, scope, seen);
		if (reason !== undefined) return `of "${key}", ${reason}`;
	}
	return undefined;
}
