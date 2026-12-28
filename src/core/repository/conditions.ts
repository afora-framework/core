import { Format } from "typebox/format";
import { fieldOf } from "../blueprint/callable";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isEncryptedKey } from "../entity/encrypted";
import { parseField } from "../parse/parse";
import { isProperty } from "../property/is-property";
import { recordNameOf } from "../record/name";
import { rawTypeOf } from "../schema/schema";
import { InvalidRepositoryQuery } from "./exceptions";
import { foldText } from "./fold";
import type { KeyReader } from "./key-reader";
import { baseKeyOf, fieldAt } from "./localized-path";
import type { ProviderQuery } from "./types/query.interface";
import type { AnyRepositoryEntity } from "./types/repository.interface";
import { hasUpgrades } from "./upcast";
import {
	compareScalars,
	isMembership,
	isMissingValue,
	plain,
	sameValue,
} from "./values";

/**
 * An operator of a `where`, as a provider lists those it serves in
 * `capabilities.operators`. Equality and `in` are not listed: every provider
 * serves them.
 */
export type QueryOperator =
	| "gt"
	| "gte"
	| "lt"
	| "lte"
	| "not"
	| "or"
	| "startsWith"
	| "contains";

/** One end of a range. */
export interface RangeBound {
	readonly value: unknown;
	/** Whether a value equal to it is in the range. */
	readonly inclusive: boolean;
}

/** A range of the values of a key: at least one end is given. */
export interface RangeCondition {
	readonly kind: "range";
	readonly lower?: RangeBound;
	readonly upper?: RangeBound;
}

/** A text a value starts with, or holds anywhere. */
export interface TextCondition {
	readonly kind: "text";
	readonly match: "startsWith" | "contains";
	/** The text as it was given. */
	readonly text: string;
	/** What to compare with: `text` when `exact`, else `foldText(text)`, for the folded values. */
	readonly value: string;
	/** Whether the value is compared as it is stored, with its case and accents. */
	readonly exact: boolean;
}

/**
 * What a `where` asks of the value of one key. A row without a value for the
 * key meets none of them.
 */
export type Condition =
	/** A missing value was given (`undefined` or `null`): no row meets it. */
	| { readonly kind: "nothing" }
	| { readonly kind: "equal"; readonly value: unknown }
	/** Its values are present ones; none of them, and no row meets it. */
	| { readonly kind: "in"; readonly values: readonly unknown[] }
	/** A value that is none of these, all present ones. */
	| { readonly kind: "not"; readonly values: readonly unknown[] }
	| RangeCondition
	| TextCondition;

/** A `where` read: every condition of `all` must hold, and one branch of `any`. */
export interface ParsedWhere {
	readonly all: ReadonlyMap<string, Condition>;
	/** The branches of its `or`, each with at least one condition; no row meets an empty list. */
	readonly any?: readonly ReadonlyMap<string, Condition>[];
}

/**
 * How the values of a key are ordered: by number, by code point, or as the ISO
 * 8601 text of a date or of a date and time.
 */
export type OrderKind = "number" | "text" | "date" | "date-time";

const RANGE_OPERATORS = ["gt", "gte", "lt", "lte"] as const;
const RANGE_NAMES: ReadonlySet<string> = new Set(RANGE_OPERATORS);
/** The names that say an object given for a key is an operator, besides `in`. */
const OPERATORS: ReadonlySet<string> = new Set([
	...RANGE_OPERATORS,
	"not",
	"startsWith",
	"contains",
	"exact",
]);
const TEXT_OPERATORS = ["startsWith", "contains"] as const;
/** The most characters a text to search for may have. */
const MAX_TEXT = 200;

/** What the operators need to know of a key. */
interface KeyShape {
	/** Whether its values are scalars: an object given for it can only be an operator. */
	readonly scalar: boolean;
	readonly order?: OrderKind;
	readonly integer: boolean;
	/** The values it is one of: those of an enum, a constant or a boolean. */
	readonly values?: readonly unknown[];
	/** The shapes its values have one of. */
	readonly forms?: readonly KeyShape[];
}

const VALUE: KeyShape = { scalar: false, integer: false };
const SCALARS = ["string", "number", "integer", "boolean", "bigint"];

interface PlainSchema {
	readonly type?: unknown;
	readonly format?: unknown;
	readonly enum?: readonly unknown[];
	readonly const?: unknown;
	readonly anyOf?: readonly unknown[];
}

const isScalar = (value: unknown): boolean =>
	value === null || typeof value !== "object";

function shapeOfSchema(given: unknown): KeyShape {
	const { type, format, anyOf, ...schema } = given as PlainSchema;
	// The values of an enum or a constant are told apart, not ordered.
	if (schema.const !== undefined)
		return {
			scalar: isScalar(schema.const),
			integer: false,
			values: [schema.const],
		};
	if (schema.enum !== undefined)
		return {
			scalar: schema.enum.every(isScalar),
			integer: false,
			values: schema.enum,
		};
	if (anyOf !== undefined) {
		const forms = anyOf.filter((form) => (form as PlainSchema).type !== "null");
		if (forms.length === 1) return shapeOfSchema(forms[0]);
		const shapes = forms.map(shapeOfSchema);
		return {
			scalar: shapes.every(({ scalar }) => scalar),
			integer: false,
			forms: shapes,
		};
	}
	if (!SCALARS.includes(type as string)) return VALUE;
	if (type === "boolean")
		return { scalar: true, integer: false, values: [true, false] };
	if (type === "string") {
		const order = format === "date" || format === "date-time" ? format : "text";
		return { scalar: true, order, integer: false };
	}
	return { scalar: true, order: "number", integer: type !== "number" };
}

const shapes = new WeakMap<object, Map<string, KeyShape>>();

/** The fields of `entity`: none for one a test makes by hand without a blueprint. */
const fieldsOf = (entity: AnyRepositoryEntity) =>
	((entity as { blueprint?: { properties?: object } }).blueprint?.properties ??
		{}) as Readonly<Record<string, BlueprintField | undefined>>;

function shapeOf(entity: AnyRepositoryEntity, key: string): KeyShape {
	const known = shapes.get(entity) ?? new Map<string, KeyShape>();
	shapes.set(entity, known);
	let shape = known.get(key);
	if (shape === undefined) {
		const field = fieldAt(entity, key);
		const property = field && fieldOf(field);
		shape = isProperty(property)
			? shapeOfSchema(rawTypeOf(property.type.schema))
			: VALUE;
		known.set(key, shape);
	}
	return shape;
}

/**
 * How the values of `key` are ordered in the store; `undefined` for a key
 * without an order: a boolean, an enum, or any value that is not a scalar.
 */
export const orderKindOf = (
	entity: AnyRepositoryEntity,
	key: string,
): OrderKind | undefined => shapeOf(entity, key).order;

/** Whether the values of `key` are scalars. */
export const isScalarKey = (
	entity: AnyRepositoryEntity,
	key: string,
): boolean => shapeOf(entity, key).scalar;

/** Whether the numbers of `key` are integers. */
export const holdsIntegers = (
	entity: AnyRepositoryEntity,
	key: string,
): boolean => shapeOf(entity, key).integer;

/**
 * Whether `or` in a `where` of `entity` is the operator: it is the key of an
 * entity that has one of that name.
 */
export const takesOr = (entity: AnyRepositoryEntity): boolean =>
	!Object.hasOwn(fieldsOf(entity), "or");

/**
 * Whether a row may hold `value` for `key`, by its type: what a cursor says of
 * the position it is at. A row keeps a date and time as it was given, and a
 * text with a NUL where the store takes one. With `upgrade` steps, a row of an
 * older version may hold any value.
 */
export function holdsAt(
	entity: AnyRepositoryEntity,
	key: string,
	value: unknown,
): boolean {
	const fits = (shape: KeyShape): boolean => {
		if (shape.forms !== undefined) return shape.forms.some(fits);
		if (shape.order === "date-time" && typeof value === "string")
			return Format.IsDateTime(value);
		// One past what a number holds is out of the range of its column too.
		if (typeof value === "bigint" && !Number.isFinite(Number(value)))
			return false;
		return (
			(shape.order === undefined && shape.values === undefined) ||
			"value" in excludedOf(value, shape)
		);
	};
	return (
		isMissingValue(value) || hasUpgrades(entity) || fits(shapeOf(entity, key))
	);
}

/** How a `where` is read, besides what the entity says. */
export interface WhereReading {
	/** The name of the repository, for the source of the exception. */
	readonly source?: string;
	/** Gives a value as it is stored. */
	readonly map?: (key: string, value: unknown) => unknown;
	/** Refuses the operators, for a condition that takes equality and `in` only. */
	readonly equalityOnly?: boolean;
	/** Whether a value is only known later, as a reference of a step: it is not checked. */
	readonly unknown?: (value: unknown) => boolean;
}

/** Why a bound does not fit a key, or the bound as it is stored. */
function boundOf(
	value: unknown,
	{ order, integer }: KeyShape,
): { readonly value: unknown } | { readonly expected: string } {
	switch (order) {
		case "number": {
			const fits =
				typeof value === "bigint" ||
				(integer ? Number.isInteger(value) : Number.isFinite(value));
			return fits
				? { value }
				: { expected: integer ? "an integer" : "a number" };
		}
		case "text":
			return typeof value === "string" ? { value } : { expected: "a text" };
		case "date":
			return typeof value === "string" && Format.IsDate(value)
				? { value }
				: { expected: "a date, YYYY-MM-DD" };
		default: {
			// Every date and time afora writes has this one form, which sorts by time.
			const date =
				value instanceof Date
					? value
					: typeof value === "string" && Format.IsDateTime(value)
						? new Date(value)
						: undefined;
			return date === undefined || Number.isNaN(date.getTime())
				? { expected: "an ISO 8601 date and time" }
				: { value: date.toISOString() };
		}
	}
}

/** Why a value to leave out does not fit a key, or the value as it is stored. */
function excludedOf(
	value: unknown,
	shape: KeyShape,
): { readonly value: unknown } | { readonly expected: string } {
	if (shape.order !== undefined) return boundOf(value, shape);
	if (shape.values !== undefined) {
		return shape.values.includes(value)
			? { value }
			: {
					expected: shape.values.map((one) => JSON.stringify(one)).join(" or "),
				};
	}
	const taken = (shape.forms ?? []).map((form) => excludedOf(value, form));
	return (
		taken.find((one) => "value" in one) ?? {
			expected: taken
				.flatMap((one) => ("expected" in one ? [one.expected] : []))
				.join(" or "),
		}
	);
}

/** Why `text` cannot be searched for, or what to compare the values with. */
function searchedOf(
	text: unknown,
	exact: boolean,
): { readonly value: string } | { readonly expected: string } {
	if (typeof text !== "string" || text === "")
		return { expected: "a text that is not empty" };
	if (text.length > MAX_TEXT)
		return { expected: `a text of at most ${MAX_TEXT} characters` };
	if (/[\0\ud800-\udfff]/u.test(text))
		return { expected: "a text without a NUL or half a surrogate pair" };
	const value = exact ? text : foldText(text);
	// Every value starts with, and holds, the empty text.
	return value === ""
		? { expected: "a text with more than accents" }
		: { value };
}

/** What a text has to be to be searched for regardless of case and accents, when `text` is not it. */
export function searchRefusal(text: string): string | undefined {
	const searched = searchedOf(text, false);
	return "expected" in searched ? searched.expected : undefined;
}

/** The condition `written` asks of `key` of `entity`. */
function conditionOf(
	entity: AnyRepositoryEntity,
	key: string,
	written: unknown,
	reading: WhereReading,
): Condition {
	const { map = (_key, value) => value, equalityOnly = false } = reading;
	const fail = (reason: string): never => {
		throw new InvalidRepositoryQuery({
			source: reading.source ?? recordNameOf(entity),
			details: { reason },
		});
	};
	// One language of a localized field is as secret as the field.
	const base = baseKeyOf(entity, key);
	if (isEncryptedKey(entity, base)) {
		return fail(`"${key}" is encrypted and cannot be in where.`);
	}
	if (isMissingValue(written)) return { kind: "nothing" };
	if (reading.unknown?.(written)) return { kind: "equal", value: written };
	if (isMembership(written)) {
		return {
			kind: "in",
			values: written.in
				.map((value) => map(key, value))
				.filter((value) => !isMissingValue(value)),
		};
	}
	const equal = (): Condition => {
		const value = map(key, written);
		return isMissingValue(value)
			? { kind: "nothing" }
			: { kind: "equal", value };
	};
	const field = fieldAt(entity, key);
	if (!plain(written) || field === undefined) return equal();
	const names = Object.keys(written);
	const shape = shapeOf(entity, key);
	if (!shape.scalar) {
		// An object is a value of the key, whatever its keys are called.
		if (names.length === 0 || !names.every((name) => OPERATORS.has(name)))
			return equal();
		const { issues } = parseField(field, written, [key], key, true);
		if (issues === undefined) return equal();
		return fail(
			names.includes("not")
				? `"${key}" does not hold a scalar, so it takes no "not".`
				: names.some((name) => RANGE_NAMES.has(name))
					? `"${key}" has no order, so it takes no ${names.join(" nor ")}.`
					: `"${key}" is no text, so it takes no ${names.join(" nor ")}.`,
		);
	}
	if (names.join() === "in") {
		if (isMissingValue(written.in)) return { kind: "nothing" };
		if (reading.unknown?.(written.in)) return { kind: "equal", value: written };
		return fail(`"in" of "${key}" takes a list.`);
	}
	const unknown = names.find((name) => !OPERATORS.has(name));
	if (names.length === 0 || unknown !== undefined) {
		return fail(
			unknown === "in"
				? `"in" of "${key}" goes with no other operator.`
				: `"${key}" takes a value, { in }, { not } or a range (${RANGE_OPERATORS.join(", ")})${shape.order === "text" ? `, or ${TEXT_OPERATORS.join(" or ")}` : ""}${unknown === undefined ? "" : `, not "${unknown}"`}.`,
		);
	}
	if (equalityOnly) {
		return fail(
			`"${key}" takes a value or { in } here, not "${names.join('", "')}".`,
		);
	}
	if (Object.hasOwn(written, "not")) {
		if (names.length > 1) {
			return fail(`"not" of "${key}" goes with no other operator.`);
		}
		const given = written.not;
		if (isMissingValue(given)) return { kind: "nothing" };
		if (reading.unknown?.(given)) return { kind: "not", values: [given] };
		if (plain(given) && Object.keys(given).join() !== "in") {
			return fail(`"not" of "${key}" takes a value or { in }.`);
		}
		const list = plain(given) ? given.in : [given];
		if (isMissingValue(list)) return { kind: "nothing" };
		if (reading.unknown?.(list)) return { kind: "not", values: [] };
		if (!Array.isArray(list)) return fail(`"in" of "${key}" takes a list.`);
		const values = list.flatMap((one) => {
			if (isMissingValue(one) || reading.unknown?.(one)) return [one];
			const value = map(key, one);
			if (isMissingValue(value)) return [value];
			// One of another type would leave nothing out, without a word.
			const excluded = excludedOf(value, shape);
			return "expected" in excluded
				? fail(`"not" of "${key}" takes ${excluded.expected}.`)
				: // Equality compares a date and time as it is given, so a row
					// stored in that form is left out too.
					typeof value === "string" && value !== excluded.value
					? [value, excluded.value]
					: [excluded.value];
		});
		// A value that is missing would let through the rows it was to leave out.
		return values.some(isMissingValue)
			? { kind: "nothing" }
			: { kind: "not", values: [...new Set(values)] };
	}
	if (names.some((name) => !RANGE_NAMES.has(name))) {
		const [match, other] = TEXT_OPERATORS.filter((name) =>
			Object.hasOwn(written, name),
		);
		const { exact = false } = written;
		if (match === undefined || other !== undefined) {
			return fail(
				`"${key}" takes one of ${TEXT_OPERATORS.join(" or ")}, not "${names.join('", "')}".`,
			);
		}
		const beside = names.find((name) => name !== match && name !== "exact");
		if (beside !== undefined)
			return fail(`"${match}" of "${key}" goes with no "${beside}".`);
		if (shape.order !== "text")
			return fail(`"${key}" is no text, so it takes no "${match}".`);
		if ((entity.options?.sensitive as readonly string[])?.includes(base))
			return fail(`"${key}" is sensitive and cannot be searched.`);
		if (typeof exact !== "boolean")
			return fail(`"exact" of "${key}" takes true or false.`);
		const text = written[match];
		if (isMissingValue(text)) return { kind: "nothing" };
		if (reading.unknown?.(text))
			return { kind: "text", match, text: "", value: "", exact };
		const searched = searchedOf(text, exact);
		return "expected" in searched
			? fail(`"${match}" of "${key}" takes ${searched.expected}.`)
			: { kind: "text", match, text: text as string, exact, ...searched };
	}
	if (shape.order === undefined) {
		return fail(`"${key}" has no order, so it takes no range.`);
	}
	if ((entity.options?.sensitive as readonly string[])?.includes(base)) {
		return fail(`"${key}" is sensitive and cannot be in a range.`);
	}
	let missing = false;
	const endOf = (
		open: "gt" | "lt",
		closed: "gte" | "lte",
	): RangeBound | undefined => {
		const [both, inclusive] = [
			Object.hasOwn(written, open) && Object.hasOwn(written, closed),
			Object.hasOwn(written, closed),
		];
		if (both) fail(`"${key}" takes "${open}" or "${closed}", not both.`);
		const name = inclusive ? closed : open;
		if (!Object.hasOwn(written, name)) return undefined;
		const value = written[name];
		if (isMissingValue(value)) {
			missing = true;
			return undefined;
		}
		if (reading.unknown?.(value)) return { value, inclusive };
		const bound = boundOf(value, shape);
		return "expected" in bound
			? fail(`"${name}" of "${key}" takes ${bound.expected}.`)
			: { value: bound.value, inclusive };
	};
	const lower = endOf("gt", "gte");
	const upper = endOf("lt", "lte");
	// An end that is missing is not an open one: nothing was asked for there.
	if (missing) return { kind: "nothing" };
	return {
		kind: "range",
		...(lower === undefined ? {} : { lower }),
		...(upper === undefined ? {} : { upper }),
	};
}

/**
 * The conditions `where` holds, by key. A value given for a key that holds
 * scalars is an operator when it is an object; for any other key an object is
 * the value itself.
 *
 * @throws {@link InvalidRepositoryQuery} for an operator the key does not take, or a bound that is not of its type.
 */
export function parseWhere(
	entity: AnyRepositoryEntity,
	where: ProviderQuery["where"],
	reading: WhereReading = {},
): ParsedWhere {
	const conditionsOf = (given: object) =>
		new Map(
			Object.entries(given).map(([key, written]) => [
				key,
				conditionOf(entity, key, written, reading),
			]),
		);
	const branches = branchesOf(entity, where, reading);
	if (branches === undefined) return { all: conditionsOf(where ?? {}) };
	const { or: _, ...rest } = where as Readonly<Record<string, unknown>>;
	return { all: conditionsOf(rest), any: branches.map(conditionsOf) };
}

/**
 * The branches of the `or` of `where`, as they are written, or `undefined`
 * when it has none; one that is missing has no branch, so no row meets it.
 *
 * @throws {@link InvalidRepositoryQuery} for one that is not a list of objects with a key each, or that holds another `or`.
 */
export function branchesOf(
	entity: AnyRepositoryEntity,
	where: ProviderQuery["where"],
	{ source, equalityOnly, unknown }: WhereReading = {},
): readonly Readonly<Record<string, unknown>>[] | undefined {
	if (where === undefined || !Object.hasOwn(where, "or") || !takesOr(entity)) {
		return undefined;
	}
	const fail = (reason: string): never => {
		throw new InvalidRepositoryQuery({
			source: source ?? recordNameOf(entity),
			details: { reason },
		});
	};
	if (equalityOnly) return fail('"or" is not taken here.');
	const { or } = where as { readonly or?: unknown };
	if (isMissingValue(or) || unknown?.(or)) return [];
	if (!Array.isArray(or)) return fail('"or" takes a list of conditions.');
	return or.map((branch: unknown, index) => {
		if (unknown?.(branch)) return {};
		if (!plain(branch) || Object.keys(branch).length === 0) {
			return fail(
				`Branch ${index} of "or" needs a condition: an empty one would match every row.`,
			);
		}
		if (Object.hasOwn(branch, "or")) {
			return fail(`Branch ${index} of "or" cannot hold another "or".`);
		}
		return branch;
	});
}

/** Whether no row meets `where`: a key was given a missing value, or no branch of its `or` can hold. */
export function matchesNothing({ all, any }: ParsedWhere): boolean {
	const impossible = (conditions: ReadonlyMap<string, Condition>) =>
		[...conditions.values()].some(({ kind }) => kind === "nothing");
	return impossible(all) || any?.every(impossible) === true;
}

/** What the steps of a use case ask of the keys of `entity`. */
export const keyReaderFor = (entity: AnyRepositoryEntity): KeyReader => ({
	keys: () => Object.keys(fieldsOf(entity)),
	isScalar: (key) => shapeOf(entity, key).scalar,
	boundRefusal: (key, value) => {
		const shape = shapeOf(entity, key);
		if (shape.order === undefined) return undefined;
		const bound = boundOf(value, shape);
		return "expected" in bound ? bound.expected : undefined;
	},
	takes: (key, value) => {
		try {
			parseWhere(entity, { [key]: value });
			return true;
		} catch (error) {
			if (error instanceof InvalidRepositoryQuery) return false;
			throw error;
		}
	},
});

/** `condition` as a `where` writes it. */
function writtenOf(condition: Condition): unknown {
	switch (condition.kind) {
		case "nothing":
			return undefined;
		case "equal":
			return condition.value;
		case "in":
			return { in: condition.values };
		case "not": {
			const [value, ...others] = condition.values;
			return {
				not:
					value === undefined || others.length > 0
						? { in: condition.values }
						: value,
			};
		}
		case "text":
			return {
				[condition.match]: condition.text,
				...(condition.exact ? { exact: true } : {}),
			};
		default: {
			const { lower, upper } = condition;
			return {
				...(lower && { [lower.inclusive ? "gte" : "gt"]: lower.value }),
				...(upper && { [upper.inclusive ? "lte" : "lt"]: upper.value }),
			};
		}
	}
}

/** `where` checked, with its values as they are stored. */
export function normalizedWhere(
	entity: AnyRepositoryEntity,
	where: Readonly<Record<string, unknown>>,
	reading: WhereReading,
): Record<string, unknown> {
	const { all, any } = parseWhere(entity, where, reading);
	const written = (
		conditions: ReadonlyMap<string, Condition>,
	): Record<string, unknown> =>
		Object.fromEntries(
			[...conditions].map(([key, condition]) => [
				key,
				// Where only equality is taken, a missing value asks for a missing one:
				// one inside an operator does not.
				condition.kind === "nothing" &&
				reading.equalityOnly &&
				!isMissingValue(where[key])
					? { in: [] }
					: writtenOf(condition),
			]),
		);
	return { ...written(all), ...(any && { or: any.map(written) }) };
}

/** The operators `where` uses, which a provider must list in `capabilities.operators`. */
export function operatorsOf(where: ParsedWhere): ReadonlySet<QueryOperator> {
	const used = new Set<QueryOperator>();
	if (where.any !== undefined) used.add("or");
	for (const conditions of [where.all, ...(where.any ?? [])]) {
		for (const condition of conditions.values()) {
			if (condition.kind === "not") used.add("not");
			if (condition.kind === "text") used.add(condition.match);
			if (condition.kind !== "range") continue;
			const { lower, upper } = condition;
			if (lower) used.add(lower.inclusive ? "gte" : "gt");
			if (upper) used.add(upper.inclusive ? "lte" : "lt");
		}
	}
	return used;
}

/**
 * Throws when `where` searches, regardless of case and accents, a key that is
 * not among those of `context.text`, whose folded values a store keeps.
 *
 * @throws {@link InvalidRepositoryQuery} for such a key.
 */
export function assertSearchable(
	source: string,
	text: readonly string[] | undefined,
	{ all, any = [] }: ParsedWhere,
): void {
	for (const conditions of [all, ...any]) {
		for (const [key, condition] of conditions) {
			if (condition.kind !== "text" || condition.exact) continue;
			if (text?.includes(key)) continue;
			// The option text takes whole keys: a language is compared as stored.
			const option = key.includes(".")
				? ""
				: ` the key in the option text of the repository, { text: ["${key}"] }, or`;
			throw new InvalidRepositoryQuery({
				source,
				details: {
					reason: `"${condition.match}" of "${key}" needs${option} { exact: true } to compare the values as they are stored.`,
				},
			});
		}
	}
}

/** A date as the text it is stored by, so that both compare alike. */
const comparable = (value: unknown): unknown =>
	value instanceof Date ? value.toISOString() : value;

const isNumeric = (value: unknown): boolean =>
	typeof value === "number" || typeof value === "bigint";

/** Whether `stored` starts with the text of `condition`, or holds it. Apart from `holds`, which every row of a scan runs. */
function holdsText(condition: TextCondition, stored: unknown): boolean {
	if (typeof stored !== "string") return false;
	const held = condition.exact ? stored : foldText(stored);
	return condition.match === "startsWith"
		? held.startsWith(condition.value)
		: held.includes(condition.value);
}

/** Whether `stored`, the value a row holds, meets `condition`. */
export function holds(condition: Condition, stored: unknown): boolean {
	if (isMissingValue(stored)) return false;
	switch (condition.kind) {
		case "nothing":
			return false;
		case "equal":
			return sameValue(stored, condition.value);
		case "in":
			return condition.values.some((value) => sameValue(stored, value));
		case "not":
			return !condition.values.some((value) => sameValue(stored, value));
		case "text":
			return holdsText(condition, stored);
		default: {
			const { lower, upper } = condition;
			const held = comparable(stored);
			const within = (bound: RangeBound | undefined, side: 1 | -1) => {
				if (bound === undefined) return true;
				const { value, inclusive } = bound;
				// A value of another type is on neither side.
				if (
					isNumeric(held)
						? !isNumeric(value)
						: typeof held !== "string" || typeof value !== "string"
				)
					return false;
				const order = compareScalars(held, value) * side;
				return order > 0 || (inclusive && order === 0);
			};
			return within(lower, 1) && within(upper, -1);
		}
	}
}
