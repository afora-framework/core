import { Format } from "typebox/format";
import { fieldOf } from "../blueprint/callable";
import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { parseField } from "../parse/parse";
import { isProperty } from "../property/is-property";
import { recordNameOf } from "../record/name";
import { rawTypeOf } from "../schema/schema";
import { InvalidRepositoryQuery } from "./exceptions";
import type { ProviderQuery } from "./types/query.interface";
import type { AnyRepositoryEntity } from "./types/repository.interface";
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
export type QueryOperator = "gt" | "gte" | "lt" | "lte";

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
	| RangeCondition;

/** A `where` read: every condition must hold. */
export interface ParsedWhere {
	readonly all: ReadonlyMap<string, Condition>;
}

/**
 * How the values of a key are ordered: by number, by code point, or as the ISO
 * 8601 text of a date or of a date and time.
 */
export type OrderKind = "number" | "text" | "date" | "date-time";

const RANGE_OPERATORS = ["gt", "gte", "lt", "lte"] as const;
const OPERATORS: ReadonlySet<string> = new Set<QueryOperator>(RANGE_OPERATORS);

/** What the operators need to know of a key. */
interface KeyShape {
	/** Whether its values are scalars: an object given for it can only be an operator. */
	readonly scalar: boolean;
	readonly order?: OrderKind;
	readonly integer: boolean;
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
		return { scalar: isScalar(schema.const), integer: false };
	if (schema.enum !== undefined)
		return { scalar: schema.enum.every(isScalar), integer: false };
	if (anyOf !== undefined) {
		const forms = anyOf.filter((form) => (form as PlainSchema).type !== "null");
		if (forms.length === 1) return shapeOfSchema(forms[0]);
		return {
			scalar: forms.every((form) => shapeOfSchema(form).scalar),
			integer: false,
		};
	}
	if (!SCALARS.includes(type as string)) return VALUE;
	if (type === "boolean") return { scalar: true, integer: false };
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
		const fields = fieldsOf(entity);
		const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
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

/** Whether the numbers of `key` are integers. */
export const holdsIntegers = (
	entity: AnyRepositoryEntity,
	key: string,
): boolean => shapeOf(entity, key).integer;

/** Whether `key` holds scalars, so that an object given for it can only be an operator. */
export const isScalarKey = (
	entity: AnyRepositoryEntity,
	key: string,
): boolean => shapeOf(entity, key).scalar;

/** Whether `name` is an operator that takes an end of a range. */
export const isRangeOperator = (name: string): boolean =>
	(RANGE_OPERATORS as readonly string[]).includes(name);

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

/** What an end of a range of `key` has to be, when `value` is not one; nothing for a key without an order. */
export function boundRefusal(
	entity: AnyRepositoryEntity,
	key: string,
	value: unknown,
): string | undefined {
	const shape = shapeOf(entity, key);
	if (shape.order === undefined) return undefined;
	const bound = boundOf(value, shape);
	return "expected" in bound ? bound.expected : undefined;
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
	const fields = fieldsOf(entity);
	const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
	if (!plain(written) || field === undefined) return equal();
	const names = Object.keys(written);
	const shape = shapeOf(entity, key);
	if (!shape.scalar) {
		// An object is a value of the key, whatever its keys are called.
		if (names.length === 0 || !names.every((name) => OPERATORS.has(name)))
			return equal();
		const { issues } = parseField(field, written, [key], key, true);
		return issues === undefined
			? equal()
			: fail(`"${key}" has no order, so it takes no ${names.join(" nor ")}.`);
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
				: `"${key}" takes a value, { in } or a range (${RANGE_OPERATORS.join(", ")})${unknown === undefined ? "" : `, not "${unknown}"`}.`,
		);
	}
	if (equalityOnly) {
		return fail(
			`"${key}" takes a value or { in } here, not "${names.join('", "')}".`,
		);
	}
	if (shape.order === undefined) {
		return fail(`"${key}" has no order, so it takes no range.`);
	}
	if ((entity.options?.sensitive as readonly string[])?.includes(key)) {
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
	return {
		all: new Map(
			Object.entries(where ?? {}).map(([key, written]) => [
				key,
				conditionOf(entity, key, written, reading),
			]),
		),
	};
}

/** `condition` as a `where` writes it. */
function writtenOf(condition: Condition): unknown {
	switch (condition.kind) {
		case "nothing":
			return undefined;
		case "equal":
			return condition.value;
		case "in":
			return { in: condition.values };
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
	return Object.fromEntries(
		[...parseWhere(entity, where, reading).all].map(([key, condition]) => [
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
}

/** The operators `where` uses, which a provider must list in `capabilities.operators`. */
export function operatorsOf(where: ParsedWhere): ReadonlySet<QueryOperator> {
	const used = new Set<QueryOperator>();
	for (const condition of where.all.values()) {
		if (condition.kind !== "range") continue;
		const { lower, upper } = condition;
		if (lower) used.add(lower.inclusive ? "gte" : "gt");
		if (upper) used.add(upper.inclusive ? "lte" : "lt");
	}
	return used;
}

/** A date as the text it is stored by, so that both compare alike. */
const comparable = (value: unknown): unknown =>
	value instanceof Date ? value.toISOString() : value;

const isNumeric = (value: unknown): boolean =>
	typeof value === "number" || typeof value === "bigint";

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
