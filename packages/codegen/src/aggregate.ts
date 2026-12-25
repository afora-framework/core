import type { Decl, Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import {
	fieldOf,
	listOfType,
	maybeType,
	mayLack,
	objectOfTypes,
	presentType,
	type StepType,
	shapesOf,
	typeOfName,
} from "./step-types";
import { sensitiveKeysOf } from "./use-case";
import { instanceFieldsOf } from "./views";
import { orderedOf } from "./where-operators";

type Path = readonly (string | number)[];

/*
 * The `aggregate` a step reads: what the repository refuses when it runs is
 * told here, when the spec is checked, and what it gives has a type.
 */

const PERIODS = ["hour", "day", "week", "month", "year"];
const FUNCTIONS = ["sum", "avg", "min", "max", "countDistinct"];
const MAX_GROUPS = 10_000;
const MAX_BY = 8;
const MAX_GIVE = 32;

const quoted = (names: readonly string[]) =>
	names.map((name) => `"${name}"`).join(", ");
const isRef = (value: unknown): boolean =>
	typeof value === "string" && value.startsWith("$");

/** What `checkAggregate` needs of the check of the step. */
interface AggregateCheck {
	readonly entity: Decl;
	readonly scope: Scope;
	/** Where the query is. */
	readonly at: Path;
	readonly fail: (
		code: string,
		message: string,
		at: Path,
		meant?: { readonly name: string; readonly among: readonly string[] },
	) => void;
}

/** What the values of a key are to `aggregate`; nothing is known of what the spec does not tell. */
interface Aggregated {
	readonly type: StepType;
	/** `{ amount, currency }`. */
	readonly carried: boolean;
	readonly scalar?: boolean;
	readonly number?: boolean;
	readonly ordered?: boolean;
	readonly integer?: boolean;
	readonly form?: "date" | "dateTime";
}

function aggregatedOf(entity: Decl, key: string, scope: Scope): Aggregated {
	const type = fieldOf(entity, key);
	const carried =
		type.kind === "money" && !type.list && typeof type.currency !== "string";
	if (carried) {
		return { type, carried, scalar: false, number: true, ordered: true };
	}
	const [shape] = shapesOf({ types: [type] }, scope) ?? [];
	const ordered = orderedOf(type, scope);
	if (shape === undefined || ordered === undefined) return { type, carried };
	const number = ordered.bound !== undefined && isNumber(shape);
	return {
		type,
		carried,
		scalar: ordered.scalar,
		number,
		ordered: ordered.bound !== undefined,
		integer: ordered.integer === true,
		...(ordered.form === undefined ? {} : { form: ordered.form }),
	};
}

const isNumber = (shape: { readonly kind: string }): boolean =>
	shape.kind === "scalar" &&
	(shape as { readonly type?: unknown }).type === "number";

/** The name a group is given under, and the key it reads. */
function groupOf(group: unknown): { name: string; key: string } | undefined {
	if (typeof group === "string") return { name: group, key: group };
	if (!isObject(group)) return undefined;
	if (typeof group.currency === "string")
		return { name: "currency", key: group.currency };
	return typeof group.key === "string"
		? { name: group.key, key: group.key }
		: undefined;
}

/** The function of a value of `give`, and its key. */
function functionOf(value: unknown): { fn: string; key: string } | undefined {
	if (!isObject(value)) return undefined;
	const [[fn, key] = [], ...others] = Object.entries(value);
	return others.length === 0 &&
		fn !== undefined &&
		FUNCTIONS.includes(fn) &&
		typeof key === "string"
		? { fn, key }
		: undefined;
}

/** Checks `by`, `give` and `maxGroups` of `query`, as `aggregate` does when it runs. */
export function checkAggregate(query: unknown, check: AggregateCheck): void {
	const { entity, scope, at } = check;
	const wrong = (message: string, path: Path = []) =>
		check.fail("invalid_aggregate", message, [...at, ...path]);
	if (!isObject(query)) {
		wrong(
			'"aggregate" takes its query written out: { "where", "by", "give" }, with what to give of each group by name.',
		);
		return;
	}
	const keys = Object.keys(instanceFieldsOf(entity));
	const sensitive = sensitiveKeysOf(entity, scope);
	/** What `key` holds; `undefined` once told that it cannot be read. */
	const read = (key: string, path: Path): Aggregated | undefined => {
		if (isRef(key)) {
			wrong(`"${key}" must be a key written out, not a reference.`, path);
		} else if (!keys.includes(key)) {
			check.fail(
				"unknown_key",
				`"${key}" is not a key of "${entity.name}".`,
				[...at, ...path],
				{ name: key, among: keys },
			);
		} else if (sensitive.has(key)) {
			wrong(
				`"${key}" is sensitive: it is neither grouped nor aggregated.`,
				path,
			);
		} else return aggregatedOf(entity, key, scope);
		return undefined;
	};
	const names = new Set<string>();
	const taken = (name: string, path: Path) => {
		if (names.has(name)) wrong(`"aggregate" gives "${name}" twice.`, path);
		names.add(name);
	};

	const { by = [], give, maxGroups } = query;
	if (!Array.isArray(by) || by.length > MAX_BY) {
		wrong(`"by" is a list of at most ${MAX_BY} groups, written out.`, ["by"]);
	} else {
		for (const [index, group] of by.entries()) {
			const path = ["by", index];
			const named = groupOf(group);
			if (named === undefined || !isGroup(group)) {
				wrong(
					'A group is a key, { "key", "every", "zone" } or { "currency": a key }.',
					path,
				);
				continue;
			}
			taken(named.name, path);
			const held = read(named.key, path);
			if (held !== undefined) checkGroup(group, named.key, held, path, wrong);
		}
	}
	const given = isObject(give) ? Object.entries(give) : [];
	if (given.length === 0 || given.length > MAX_GIVE) {
		wrong(
			`"give" is an object of 1 to ${MAX_GIVE} values, as { "orders": "count", "revenue": { "sum": "total" } }.`,
			give === undefined ? [] : ["give"],
		);
	}
	for (const [name, value] of given) {
		const path = ["give", name];
		if (!isIdentifier(name)) wrong(`"${name}" must be an identifier.`, path);
		taken(name, path);
		if (value === "count") continue;
		const named = functionOf(value);
		if (named === undefined) {
			wrong(
				`"${name}" is "count" or one of ${FUNCTIONS.map((fn) => `{ "${fn}": a key }`).join(", ")}.`,
				path,
			);
			continue;
		}
		const { fn, key } = named;
		const held = read(key, [...path, fn]);
		if (held === undefined) continue;
		const [fits, needs] =
			fn === "countDistinct"
				? [held.scalar, "scalar"]
				: fn === "sum" || fn === "avg"
					? [held.number, "number"]
					: [held.ordered, "value with an order"];
		if (fits === false) {
			wrong(`"${key}" holds no ${needs}, so it has no "${fn}".`, [...path, fn]);
		}
	}
	if (
		maxGroups !== undefined &&
		(!Number.isInteger(maxGroups) ||
			(maxGroups as number) < 1 ||
			(maxGroups as number) > MAX_GROUPS)
	) {
		wrong(
			`"maxGroups" is a whole number from 1 to ${MAX_GROUPS}, written out.`,
			["maxGroups"],
		);
	}
}

/** Whether `group` has the keys of one of the forms of a group. */
function isGroup(group: unknown): boolean {
	if (!isObject(group)) return typeof group === "string";
	const names = Object.keys(group);
	return Object.hasOwn(group, "currency")
		? names.length === 1
		: Object.hasOwn(group, "every") &&
				names.every((name) => ["key", "every", "zone"].includes(name));
}

function checkGroup(
	group: unknown,
	key: string,
	{ carried, scalar, form, type }: Aggregated,
	path: Path,
	wrong: (message: string, at: Path) => void,
): void {
	if (!isObject(group)) {
		if (scalar === false) {
			wrong(
				`"${key}" does not hold a scalar to group by.${carried ? ` An amount groups by its currency: { "currency": "${key}" }.` : ""}`,
				path,
			);
		}
		return;
	}
	if (Object.hasOwn(group, "currency")) {
		// A property of its own may be an amount: the spec tells that of a scalar.
		if (!carried && (scalar === true || type.kind === "money")) {
			wrong(`"${key}" holds no amount with its currency.`, path);
		}
		return;
	}
	const { every, zone } = group;
	if (!PERIODS.includes(every as string)) {
		wrong(`"every" is one of ${quoted(PERIODS)}, written out.`, [
			...path,
			"every",
		]);
	}
	if (form === undefined && scalar !== undefined) {
		wrong(`"${key}" holds no date, so it groups by no "every".`, path);
	} else if (form === "date" && (zone !== undefined || every === "hour")) {
		wrong(
			`"${key}" holds a date without a time, so it takes no ${zone === undefined ? '"hour"' : '"zone"'}.`,
			path,
		);
	} else if (zone !== undefined && !isZone(zone)) {
		wrong(
			'"zone" is the name of a time zone, as "America/Sao_Paulo", written out.',
			[...path, "zone"],
		);
	}
}

/** Whether `zone` names a time zone. */
function isZone(zone: unknown): boolean {
	if (typeof zone !== "string" || isRef(zone)) return false;
	try {
		new Intl.DateTimeFormat("en", { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/** What `aggregate` gives of `query`: its rows, as TypeScript infers them. */
export function typeOfAggregate(
	query: unknown,
	entity: Decl | undefined,
	scope: Scope,
): StepType {
	if (!isObject(query) || entity === undefined || !isObject(query.give)) {
		return listOfType(typeOfName("json"));
	}
	const by = Array.isArray(query.by) ? query.by : [];
	const fields: Record<string, StepType> = {};
	for (const group of by) {
		const named = groupOf(group);
		if (named === undefined) continue;
		const field = fieldOf(entity, named.key);
		const type =
			typeof group === "string" ? presentType(field) : typeOfName("string");
		fields[named.name] =
			mayLack(field, scope) || field.clearable ? maybeType(type) : type;
	}
	for (const [name, value] of Object.entries(query.give)) {
		const named = functionOf(value);
		if (named === undefined || named.fn === "countDistinct") {
			fields[name] = typeOfName("integer");
			continue;
		}
		const { fn, key } = named;
		const { type, carried, integer, number } = aggregatedOf(entity, key, scope);
		const given =
			fn === "min" || fn === "max" || carried || number === undefined
				? presentType(type)
				: typeOfName(
						integer && (fn === "sum" || type.kind === "money")
							? "integer"
							: "number",
					);
		// Only a group has a value for sure: with no group there may be no row.
		fields[name] =
			by.length === 0 || mayLack(type, scope) || type.clearable
				? maybeType(given)
				: given;
	}
	return listOfType(objectOfTypes(fields));
}
