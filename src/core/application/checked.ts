import { fieldOf } from "../blueprint/callable";
import { clearedFieldOf } from "../blueprint/cleared";
import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { windowMsOf } from "../limits/limit";
import { parsingDefinitionOf } from "../property/abstract-property";
import { checkOnlyOf } from "../property/define-property";
import { isProperty } from "../property/is-property";
import { propertyLineageOf } from "../property/lineage";
import type { AnyPropertyConstructor } from "../property/types/property-collection.type";
import { isMarked } from "../record/marks";
import { sensitiveKeysOf } from "../record/mask";
import { rawTypeOf } from "../schema/schema";
import { limitPathsOf, useCaseLimitsOf } from "../use-case/limits";
import { useCaseLiveOf } from "../use-case/live";
import type { AccessDeclaration } from "../use-case/types/access.interface";
import type { RouteDeclaration } from "../use-case/types/route.interface";
import { type AnyUseCaseClass, isUseCaseClass } from "../use-case/use-case";
import { InvalidApplicationDeclaration } from "./exceptions";

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Numbers given to the functions a schema holds, to tell two apart. */
const identities = new WeakMap<object, number>();
let nextIdentity = 0;

/** A text equal for equal data: keys in order, what is `undefined` left out, functions by identity. */
function textOf(value: unknown): string {
	if (typeof value === "function") {
		const identity = identities.get(value) ?? nextIdentity++;
		identities.set(value, identity);
		return `#${identity}`;
	}
	if (typeof value === "bigint") return `${value}n`;
	if (value instanceof RegExp) return `#${value}`;
	if (value instanceof Date) return `#${value.getTime()}`;
	if (Array.isArray(value)) return `[${value.map(textOf).join()}]`;
	if (!isObject(value)) return JSON.stringify(value) ?? "undefined";
	return `{${Object.keys(value)
		.filter((key) => value[key] !== undefined)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${textOf(value[key])}`)
		.join()}}`;
}

/** The items of a list whose order says nothing; an empty one is as none. */
const setOf = (list: readonly unknown[] | undefined) =>
	list?.length ? list.map(textOf).sort() : undefined;

/** An object; one without keys is as none. */
const someOf = <Value extends object>(value: Value | undefined) =>
	value !== undefined && Object.keys(value).length > 0 ? value : undefined;

/** `route` with its defaults written, so that two that serve the same are equal. */
function routeTextOf(route: RouteDeclaration | undefined): string {
	if (!isObject(route)) return textOf(route);
	const { method, status, statuses, query, headers, body } =
		route as RouteDeclaration;
	const { cookie, setCookie } = route as RouteDeclaration;
	return textOf({
		...route,
		method: String(method).toLowerCase(),
		status: status ?? 200,
		statuses: setOf(statuses),
		query: setOf(query),
		body: body === true ? true : undefined,
		headers: someOf(
			headers &&
				Object.fromEntries(
					Object.entries(headers).map(([key, name]) => [
						key,
						String(name).toLowerCase(),
					]),
				),
		),
		cookie: someOf(cookie),
		setCookie: someOf(
			setCookie &&
				Object.fromEntries(
					Object.entries(setCookie).map(([key, settings]) => [
						key,
						{
							httpOnly: true,
							secure: true,
							sameSite: "lax",
							path: "/",
							...settings,
						},
					]),
				),
		),
	});
}

/** `access` without what asks for nothing; none at all is not `{}`, which needs a caller. */
function accessTextOf(access: AccessDeclaration | undefined): string {
	if (!isObject(access)) return textOf(access);
	const declared = access as AccessDeclaration;
	if (declared.public === true) {
		return textOf({ public: true, flag: declared.flag });
	}
	return textOf({
		...declared,
		public: undefined,
		scopes: setOf(declared.scopes),
		context: someOf(declared.context),
	});
}

/** The keywords of a JSON Schema that document a value and check nothing. */
const ANNOTATIONS = new Set([
	"title",
	"description",
	"examples",
	"default",
	"deprecated",
	"readOnly",
	"writeOnly",
]);

/** The keywords of a JSON Schema that hold a schema per name. */
const NAMED = new Set(["properties", "patternProperties", "$defs"]);

/** The keys of TypeBox that say how a schema was written; the others, as `~refine`, check. */
const TYPEBOX = new Set([
	"~kind",
	"~optional",
	"~readonly",
	"~immutable",
	"~unsafe",
]);

/** What `schema` checks: no annotation, and sets in order. */
function checksOf(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(checksOf);
	if (!isObject(schema)) return schema;
	// Their keys say nothing of what they hold: `textOf` reads them.
	if (schema instanceof RegExp || schema instanceof Date) return schema;
	const checks: Record<string, unknown> = {};
	// The keys of TypeBox are not enumerable.
	for (const key of Object.getOwnPropertyNames(schema)) {
		if (TYPEBOX.has(key) || ANNOTATIONS.has(key)) continue;
		const value = schema[key];
		if (key === "const") checks[key] = value;
		else if ((key === "enum" || key === "required") && Array.isArray(value)) {
			checks[key] = setOf(value);
		} else if (NAMED.has(key) && isObject(value)) {
			checks[key] = Object.fromEntries(
				Object.entries(value).map(([name, item]) => [name, checksOf(item)]),
			);
		} else checks[key] = checksOf(value);
	}
	return checks;
}

/**
 * The options of `with` that `sameHandling` leaves out: those the schema
 * shows, which are compared there, those that document a value, and those a
 * repository reads. Any other, as the `hosts` of `Url`, is code of the
 * property, so one that is added later is compared until it is listed here.
 */
const SHOWN: ReadonlySet<string> = new Set([
	...ANNOTATIONS,
	"min",
	"max",
	"exclusiveMin",
	"exclusiveMax",
	"multipleOf",
	"pattern",
	"fill",
	"renamedFrom",
]);

/** The keys every class with nothing in its body has. */
const OF_ANY_CLASS: ReadonlySet<PropertyKey> = new Set([
	"length",
	"name",
	"prototype",
]);

/** The class a declared one extends, when it adds nothing: `class Site extends Url.with(...) {}`. */
function extendedBy(
	Property: AnyPropertyConstructor,
): AnyPropertyConstructor | undefined {
	const Extended = Object.getPrototypeOf(Property);
	return isProperty(Extended) &&
		Reflect.ownKeys(Property).every((key) => OF_ANY_CLASS.has(key)) &&
		Reflect.ownKeys(Property.prototype).length === 1 &&
		// A constructor or a field is told only by the text of the class.
		/^class\b[\s\S]*\{\s*\}$/.test(Function.prototype.toString.call(Property))
		? Extended
		: undefined;
}

/**
 * The property whose code handles the value of `Property`, under each
 * `.with()`, `optionalOf` and class that only names it, and the text of what
 * those `.with()` ask for that no schema shows.
 */
function handlerOf(Property: AnyPropertyConstructor): {
	readonly handler: AnyPropertyConstructor;
	readonly asked: string;
} {
	const asked: Record<string, unknown> = {};
	// Each blueprint has its own callable of the same property.
	let handler = fieldOf(Property) as AnyPropertyConstructor;
	for (;;) {
		const lineage = propertyLineageOf(handler);
		if (lineage?.kind === "factory") break;
		if (lineage?.kind === "refined") {
			for (const [option, value] of Object.entries(lineage.options)) {
				// The last `with` comes first.
				if (SHOWN.has(option) || Object.hasOwn(asked, option)) continue;
				asked[option] = Array.isArray(value) ? setOf(value) : value;
			}
		}
		const base = lineage === undefined ? extendedBy(handler) : lineage.base;
		if (base === undefined) break;
		handler = fieldOf(base) as AnyPropertyConstructor;
	}
	return { handler, asked: textOf(asked) };
}

/** What a factory was asked for that its schema may not show, such as the currency of `moneyOf`. */
function factoryTextOf(Property: AnyPropertyConstructor): string | undefined {
	const lineage = propertyLineageOf(Property);
	if (lineage?.kind !== "factory") return undefined;
	const {
		name: _name,
		default: _default,
		optional: _optional,
		schema: _schema,
		values: _values,
		...args
	} = lineage.args;
	return textOf({
		factory: lineage.factory,
		args: Object.fromEntries(
			Object.entries(args).map(([key, value]) => [
				key,
				Array.isArray(value) ? setOf(value) : value,
			]),
		),
	});
}

/** Whether two properties run the same code on a value, besides their schemas. */
function sameHandling(
	left: AnyPropertyConstructor,
	right: AnyPropertyConstructor,
): boolean {
	const { handler: a, asked } = handlerOf(left);
	const { handler: b, asked: other } = handlerOf(right);
	if (asked !== other) return false;
	if (a === b) return true;
	const made = factoryTextOf(a);
	if (made !== undefined && made === factoryTextOf(b)) return true;
	return [a, b].every(
		(Property) => checkOnlyOf(parsingDefinitionOf(Property)) !== undefined,
	);
}

/** Whether two properties take and give the same values, whatever they are called. */
function sameProperty(
	left: AnyPropertyConstructor,
	right: AnyPropertyConstructor,
): boolean {
	const [a, b] = [left.type, right.type];
	return (
		(a.optional === true) === (b.optional === true) &&
		(a.sensitive === true) === (b.sensitive === true) &&
		(a.unique === true) === (b.unique === true) &&
		textOf(checksOf(rawTypeOf(a.schema))) ===
			textOf(checksOf(rawTypeOf(b.schema))) &&
		sameHandling(left, right)
	);
}

type Fields = Readonly<Record<string, BlueprintField>>;

/** Whether two sets of fields have the same keys, each with the same field. */
function sameFields(left: Fields, right: Fields): boolean {
	const keys = Object.keys(left);
	return (
		keys.length === Object.keys(right).length &&
		keys.every(
			(key) =>
				Object.hasOwn(right, key) &&
				sameField(left[key] as BlueprintField, right[key] as BlueprintField),
		)
	);
}

/**
 * Whether two blueprints mask the same keys: those the record they come from
 * lists as `sensitive`. A property marked so is told by `sameProperty`.
 */
function sameSensitive(left: AnyBlueprint, right: AnyBlueprint): boolean {
	const listed = (blueprint: AnyBlueprint) =>
		textOf(
			setOf(
				sensitiveKeysOf(blueprint).filter(
					(key) =>
						!isMarked((blueprint.properties as Fields)[key], "sensitive"),
				),
			),
		);
	return listed(left) === listed(right);
}

/**
 * Whether two fields, blueprints or lists mean the same. A record or an
 * entity is the same only as the same class: an application registers one.
 */
function sameField(
	left: BlueprintField | undefined,
	right: BlueprintField | undefined,
): boolean {
	if (left === right) return true;
	if (left === undefined || right === undefined) return false;
	const [a, b] = [fieldOf(left), fieldOf(right)] as [unknown, unknown];
	if (a === b) return true;
	// One that takes `null` is not the optional field it is made of.
	const [takes, other] = [clearedFieldOf(a), clearedFieldOf(b)];
	if (takes !== undefined || other !== undefined) {
		return (
			takes !== undefined && other !== undefined && sameField(takes, other)
		);
	}
	if (isProperty(a)) return isProperty(b) && sameProperty(a, b);
	const record = recordFieldOf(a);
	if (record !== undefined) {
		const other = recordFieldOf(b);
		return (
			record.record === other?.record && record.optional === other.optional
		);
	}
	if (isBlueprintList(a)) {
		return (
			isBlueprintList(b) &&
			a.optional === b.optional &&
			(a.minItems ?? 0) === (b.minItems ?? 0) &&
			a.maxItems === b.maxItems &&
			sameField(a.item, b.item)
		);
	}
	if (isBlueprintVariant(a)) {
		return (
			isBlueprintVariant(b) &&
			a.optional === b.optional &&
			a.key === b.key &&
			sameFields(a.variants, b.variants)
		);
	}
	return (
		isBlueprint(a) &&
		isBlueprint(b) &&
		a.optional === b.optional &&
		sameFields(a.properties, b.properties) &&
		sameSensitive(a, b)
	);
}

/** `limits` with each window in milliseconds; the order of the limits, and of a `per`, says nothing. */
const limitsTextOf = (UseCase: object): string =>
	textOf(
		setOf(
			useCaseLimitsOf(UseCase)?.map(({ max, per, window }) => ({
				max,
				per: setOf(limitPathsOf(per)),
				window: windowMsOf(window),
			})),
		),
	);

/** The topics that make a use case live, in one order. */
const liveTextOf = (UseCase: object): string =>
	JSON.stringify([...(useCaseLiveOf(UseCase)?.topics ?? [])].sort());

/** What a use case declares that the class written for it must keep. */
type Declared = Pick<
	AnyUseCaseClass,
	| "useCaseName"
	| "route"
	| "access"
	| "blueprint"
	| "response"
	| "context"
	| "errors"
	| "idempotent"
	| "parts"
>;

/**
 * The options of `useCaseOf` compared, as a spec names them, each with
 * whether two declarations agree on it: those that promise something to who
 * calls, or to who runs the application. An option is here or in
 * `NOT_COMPARED`. @internal
 */
export const COMPARED: readonly (readonly [
	name: string,
	option: string,
	same: (left: Declared, right: Declared) => boolean,
])[] = [
	[
		"route",
		"route",
		(a, b) =>
			a.route === b.route || routeTextOf(a.route) === routeTextOf(b.route),
	],
	["access", "access", (a, b) => sameAccess(a.access, b.access)],
	["input", "blueprint", (a, b) => sameField(a.blueprint, b.blueprint)],
	["response", "response", (a, b) => sameField(a.response, b.response)],
	["context", "context", (a, b) => sameField(a.context, b.context)],
	[
		"errors",
		"errors",
		(a, b) =>
			a.errors === b.errors ||
			(a.errors.length === b.errors.length &&
				a.errors.every((error) => b.errors.includes(error))),
	],
	["idempotent", "idempotent", (a, b) => a.idempotent === b.idempotent],
	["parts", "parts", (a, b) => sameField(a.parts, b.parts)],
	[
		"limits",
		"limits",
		(a, b) =>
			useCaseLimitsOf(a) === useCaseLimitsOf(b) ||
			limitsTextOf(a) === limitsTextOf(b),
	],
	[
		"live",
		"live",
		(a, b) =>
			useCaseLiveOf(a) === useCaseLiveOf(b) || liveTextOf(a) === liveTextOf(b),
	],
];

/**
 * The options of `useCaseOf` left out on purpose, listed in
 * `docs/afora-json.md`: names and documentation, and how the class does its
 * work. @internal
 */
export const NOT_COMPARED: readonly string[] = [
	"name",
	"description",
	"tags",
	"deprecated",
	"presentation",
	"dependencies",
	"flags",
	"steps",
	"strictSteps",
];

/** The names of `COMPARED` that the class `UseCase` and `declaration` do not agree on. @internal */
export const differencesOf = (
	UseCase: Declared,
	declaration: Declared,
): readonly string[] =>
	COMPARED.filter(([, , same]) => !same(UseCase, declaration)).map(
		([name]) => name,
	);

/** Whether two accesses let the same callers through, however they are written. @internal */
export const sameAccess = (
	left: AccessDeclaration | undefined,
	right: AccessDeclaration | undefined,
): boolean => left === right || accessTextOf(left) === accessTextOf(right);

/**
 * `UseCase`, a class written by hand, once it is known to declare what
 * `declaration` does: the same `route`, `access`, `input`, `response`,
 * `context`, `errors`, `idempotent`, `parts`, `limits` and `live`. The application `@afora/codegen` generates calls it
 * for each use case whose `implementation` is an `import`, with the
 * `<Name>Base` of the spec.
 *
 * A class that extends the base and overrides none of them passes with no
 * work. Any other is compared by what it means, not by reference, so a class
 * made by a plugin of a package passes when it matches: documentation, the
 * names of properties, the order of keys, scopes, errors and limits, and a
 * default that is written out make no difference. A record or an entity must be the
 * same class.
 *
 * Throws {@link InvalidApplicationDeclaration}, naming the use case and the
 * keys that differ.
 */
export function checkedUseCase<UseCase extends Declared>(
	UseCase: UseCase,
	declaration: Declared,
): UseCase {
	// Not a use case at all: `applicationOf` says so.
	if (!isUseCaseClass(UseCase)) return UseCase;
	const differ = differencesOf(UseCase, declaration);
	if (differ.length === 0) return UseCase;
	const keys =
		differ.length === 1
			? differ[0]
			: `${differ.slice(0, -1).join(", ")} and ${differ.at(-1)}`;
	const name = declaration.useCaseName;
	throw new InvalidApplicationDeclaration({
		source: name,
		details: {
			reason: `The class of use case "${name}" does not declare the same ${keys} as its spec. Make the two the same, or extend the generated ${name}Base and leave ${differ.length === 1 ? "it" : "them"} out of the class.`,
			useCase: name,
			keys: differ,
		} as { reason: string },
	});
}
