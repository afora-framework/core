import { fieldsOfDecl, rootOf } from "./graph";
import { type Field, parseFields } from "./model";
import { everyStepOf } from "./nested-steps";
import { scopeOfRepository } from "./repository-scope";
import type { Decl, Scope } from "./scope";
import { queryAt } from "./search";
import { isIdentifier, isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import {
	fieldOf,
	mayLack,
	type StepType,
	shapesOf,
	typeAt,
	typeOfName,
} from "./step-types";
import { checkTextOperator, isTextOperator } from "./text";
import { sensitiveKeysOf } from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

/*
 * The operators a `where` takes besides equality and `in`: what the core
 * refuses when the query runs is told here, when the spec is checked.
 */

const RANGE = ["gt", "gte", "lt", "lte"] as const;
const PAIRS = [
	["gt", "gte"],
	["lt", "lte"],
] as const;
const isRangeName = (name: string): boolean =>
	(RANGE as readonly string[]).includes(name);

/**
 * Whether `key`, of the fields at `path`, is an end of a range in the input of
 * a use case (`"total.gte"`): how a contract writes the input of a `list` with
 * `filter`.
 */
export function isRangeInput(key: string, path: Path): boolean {
	const [name = "", end = "", ...rest] = key.split(".");
	return (
		rest.length === 0 &&
		isIdentifier(name) &&
		isRangeName(end) &&
		path.length === 4 &&
		path[0] === "useCases" &&
		path[2] === "input"
	);
}

/** What the values of a key are to a `where`. */
interface Ordered {
	/** Its values are texts, of no other form. */
	readonly text?: boolean;
	/** An object given for the key can only be an operator. */
	readonly scalar: boolean;
	/** What a bound is, for a key whose values have an order. */
	readonly bound?: StepType;
	readonly form?: "date" | "dateTime";
	readonly integer?: boolean;
}

/** `undefined` when the spec does not tell what `type` holds. */
export function orderedOf(type: StepType, scope: Scope): Ordered | undefined {
	const [shape] = shapesOf({ types: [type] }, scope) ?? [];
	if (shape === undefined) return undefined;
	if (shape.kind !== "scalar") return { scalar: false };
	if (
		shape.values !== undefined ||
		(shape.type !== "string" && shape.type !== "number")
	) {
		return { scalar: true };
	}
	const root = type.kind === "type" ? rootOf(type.type, scope) : undefined;
	const std = root?.kind === "std" ? root.info : undefined;
	const form =
		std?.name === "date" || std?.name === "dateTime" ? std.name : undefined;
	return {
		scalar: true,
		text: shape.type === "string" && form === undefined,
		bound: typeOfName(shape.type),
		...(form === undefined ? {} : { form }),
		integer:
			shape.type === "number" &&
			(type.kind !== "type" || std?.schemaType === "integer"),
	};
}

/** Whether the values of `field` are known to be no scalar: a list, a nested object, a `json` or a file. */
export function holdsNoScalar(field: Field | undefined, scope: Scope): boolean {
	if (field?.kind === "type" && !field.list) {
		const root = rootOf(field.type, scope);
		if (root?.kind === "std" && root.info.schemaType === "other") return true;
	}
	return field !== undefined && orderedOf(field, scope)?.scalar === false;
}

const FORMS = {
	date: { pattern: /^\d{4}-\d\d-\d\d$/, told: "a date, YYYY-MM-DD" },
	dateTime: {
		pattern: /^\d{4}-\d\d-\d\d[Tt ]\d\d:\d\d.*(?:[Zz]|[+-]\d\d:?\d\d)$/,
		told: "an ISO 8601 date and time",
	},
} as const;

/** The conditions `where` holds together: its own, then those of each branch of its `or`. */
export function conditionsIn(
	where: Json,
	keys: readonly string[],
): readonly { readonly conditions: Json; readonly path: Path }[] {
	if (!Array.isArray(where.or) || keys.includes("or")) {
		return [{ conditions: where, path: [] }];
	}
	const { or, ...rest } = where;
	return [
		{ conditions: rest, path: [] },
		...(or as readonly unknown[]).flatMap((branch, index) =>
			isObject(branch) ? [{ conditions: branch, path: ["or", index] }] : [],
		),
	];
}

/**
 * Every key `where` names, those of the branches of its `or` included, with
 * where it is. An `or` that is not a list of conditions is told to `wrong`; it
 * is a key like any other for an entity that has it among its `keys`.
 */
export function keysOfWhere(
	where: Json,
	keys: readonly string[],
	wrong: (message: string, at: Path) => void,
): readonly { readonly key: string; readonly path: Path }[] {
	const { or } = where;
	const operator = or !== undefined && !keys.includes("or");
	if (operator && !Array.isArray(or)) {
		wrong(
			'"or" takes a list of conditions, written out: [{ "author": "$context.userId" }, { "public": true }].',
			["or"],
		);
	}
	for (const [index, branch] of operator && Array.isArray(or)
		? or.entries()
		: []) {
		if (!isObject(branch) || Object.keys(branch).length === 0) {
			wrong(
				'A branch of "or" needs a condition: an empty one would match every row.',
				["or", index],
			);
		} else if (Object.hasOwn(branch, "or")) {
			wrong('A branch of "or" cannot hold another "or".', ["or", index, "or"]);
		}
	}
	return conditionsIn(where, keys).flatMap(({ conditions, path }) =>
		Object.keys(conditions)
			.filter((key) => key !== "or" || !operator)
			.map((key) => ({ key, path: [...path, key] })),
	);
}

/** What `checkOperators` needs of the check of the step. */
interface OperatorCheck {
	readonly entity: Decl;
	readonly key: string;
	readonly at: Path;
	readonly scope: Scope;
	/** The repository that is read, when the spec tells it. */
	readonly repository: Decl | undefined;
	/** The step takes equality and `in` only, as `patch` does. */
	readonly equalityOnly: boolean;
	readonly fail: (code: string, message: string, at: Path) => void;
	/** Checks a bound against the type it must have. */
	readonly checkBound: (bound: unknown, type: StepType, at: Path) => void;
	/** Checks a value of the key, or `{ in }`, as an equality. */
	readonly checkValue: (value: unknown, at: Path) => void;
}

/**
 * Checks `value`, what a `where` holds for a key, when it is an operator.
 * Gives whether it is one: any other value is compared by equality.
 */
export function checkOperators(value: unknown, check: OperatorCheck): boolean {
	const { entity, key, at, scope, fail } = check;
	if (!isObject(value)) return false;
	const names = Object.keys(value);
	const text = isTextOperator(names);
	if (!text && !names.some((name) => isRangeName(name) || name === "not"))
		return false;
	const ordered = orderedOf(fieldOf(entity, key), scope);
	// An object may be the value of any other key.
	if (ordered?.scalar !== true) return false;
	const wrong = (message: string, path: Path = []) =>
		fail("invalid_where", message, [...at, ...path]);
	if (Object.hasOwn(value, "not")) {
		const { not } = value;
		// `{ in }`, or a value a step computes or writes out.
		const taken =
			!isObject(not) ||
			["in", "expr", "literal"].includes(Object.keys(not).join());
		if (names.length > 1) {
			wrong(`"not" of "${key}" goes with no other operator.`);
		} else if (check.equalityOnly) {
			wrong(`The where of a patch takes a value or { "in" }, not "not".`);
		} else if (!taken) {
			wrong(`"not" of "${key}" takes a value or { "in" }.`, ["not"]);
		} else {
			check.checkValue(not, [...at, "not"]);
		}
		return true;
	}
	if (text) {
		checkTextOperator(value, { ...check, wrong });
		return true;
	}
	const unknown = names.find((name) => !isRangeName(name));
	if (unknown !== undefined) {
		wrong(
			`"${unknown}" does not go with a range of "${key}" (${RANGE.join(", ")}).`,
			[unknown],
		);
	} else if (check.equalityOnly) {
		wrong(
			`The where of a patch takes a value or { "in" }, not a range of "${key}".`,
		);
	} else if (ordered.bound === undefined) {
		wrong(`"${key}" has no order, so it takes no range.`);
	} else if (sensitiveKeysOf(entity, scope).has(key)) {
		wrong(`"${key}" is sensitive and cannot be in a range.`);
	} else {
		const both = PAIRS.find((pair) =>
			pair.every((name) => Object.hasOwn(value, name)),
		);
		if (both) wrong(`"${key}" takes "${both[0]}" or "${both[1]}", not both.`);
		for (const [name, bound] of Object.entries(value)) {
			check.checkBound(bound, ordered.bound, [...at, name]);
			const form = ordered.form && FORMS[ordered.form];
			if (
				form !== undefined &&
				typeof bound === "string" &&
				!bound.startsWith("$") &&
				!form.pattern.test(bound)
			) {
				wrong(`"${name}" of "${key}" takes ${form.told}.`, [name]);
			}
			if (
				ordered.integer &&
				typeof bound === "number" &&
				!Number.isInteger(bound)
			) {
				wrong(`"${name}" of "${key}" takes an integer.`, [name]);
			}
		}
	}
	return true;
}

/** Whether an object given for `key` of `entity` in a `where` can only be an operator. */
export const holdsScalar = (entity: Decl, key: string, scope: Scope): boolean =>
	orderedOf(fieldOf(entity, key), scope)?.scalar === true;

/** The references a value of a `where` may be: itself, or what a `coalesce` gives. */
export function referencesIn(value: unknown): readonly string[] {
	if (typeof value === "string") return [value];
	if (!isObject(value)) return [];
	const given = isObject(value.expr) ? value.expr : value;
	return Array.isArray(given.coalesce)
		? given.coalesce.flatMap(referencesIn)
		: [];
}

/**
 * The first reference of `value` that reads a `json` key of the input, or
 * something inside one, when `value` is compared with a key that holds
 * scalars. Such a value may be an object, which a `where` refuses when the
 * step runs: a key of the type of the entity is refused where the input is.
 */
export function jsonInputOf(
	value: unknown,
	{
		entity,
		key,
		scope,
		input,
	}: {
		readonly entity: Decl;
		readonly key: string;
		readonly scope: Scope;
		readonly input: StepType | undefined;
	},
): string | undefined {
	if (input === undefined) return undefined;
	if (!holdsScalar(entity, key, scope)) return undefined;
	return referencesIn(value).find((text) => {
		const [root, ...path] = text.split(".");
		return (
			root === "$input" &&
			path.some((_, at) => {
				const type = typeAt(input, path.slice(0, at + 1), scope);
				if ("missing" in type || type.kind !== "type") return false;
				const held = rootOf(type.type, scope);
				return held?.kind === "std" && held.info.name === "json";
			})
		);
	});
}

/** What `checkListFilter` needs of the check of the use case. */
interface FilterCheck {
	readonly repository: Decl | undefined;
	readonly entity: Decl | undefined;
	readonly options: Json;
	readonly isKey: (key: unknown) => boolean;
	readonly scope: Scope;
	readonly invalid: (message: string) => void;
}

/** A key the option `filter` of `list` names, and whether it takes a range. */
interface FilterKey {
	readonly key: string;
	readonly range: boolean;
}

export function filterKeysOf(filter: unknown): readonly FilterKey[] {
	const items: readonly unknown[] = Array.isArray(filter) ? filter : [];
	return items.flatMap((item): FilterKey[] =>
		typeof item === "string"
			? [{ key: item, range: false }]
			: isObject(item) && typeof item.key === "string"
				? [{ key: item.key, range: true }]
				: [],
	);
}

/** Checks the option `filter` of `list`, as the standard use case does when it is declared. */
export function checkListFilter(filter: unknown, check: FilterCheck): void {
	const { repository, entity, options, isKey, scope, invalid } = check;
	const wellFormed =
		Array.isArray(filter) &&
		filter.every((item: unknown) =>
			isObject(item)
				? isKey(item.key) &&
					item.range === true &&
					Object.keys(item).length === 2
				: isKey(item),
		);
	if (!wellFormed) {
		invalid(
			'"filter" must be a list of keys of the entity, or of { "key": a key, "range": true }.',
		);
		return;
	}
	const owner = isObject(options.owner) ? options.owner : undefined;
	const where = Array.isArray(options.where) ? options.where : [];
	const tenant = scopeOfRepository(repository)?.key;
	const sensitive =
		entity?.kind === "entity"
			? sensitiveKeysOf(entity, scope)
			: new Set<string>();
	const seen = new Set<string>();
	for (const { key, range } of filterKeysOf(filter)) {
		const field = entity?.kind === "entity" ? fieldOf(entity, key) : undefined;
		const ordered = field && orderedOf(field, scope);
		if (seen.has(key)) invalid(`"filter" names "${key}" twice.`);
		else if (owner && key === (owner.key ?? "ownerId")) {
			invalid(
				`"${key}" is the key of "owner", which already matches it with the caller: leave it out of "filter".`,
			);
		} else if (key === tenant) {
			invalid(
				`"${key}" is the scope key of "${repository?.name}", which every read already matches: leave it out of "filter".`,
			);
		} else if (where.includes(key)) {
			invalid(`"${key}" is in "where", which already matches it.`);
		} else if (sensitive.has(key)) {
			invalid(`"${key}" is sensitive, and a caller cannot filter by it.`);
		} else if (!range && (key === "limit" || key === "offset")) {
			invalid(
				`"${key}" would take the input of the page, "limit" and "offset".`,
			);
		} else if (holdsNoScalar(field, scope)) {
			invalid(`"${key}" does not hold a scalar value to filter by.`);
		} else if (range && ordered && ordered.bound === undefined) {
			invalid(`"${key}" has no order, so it takes no range.`);
		}
		seen.add(key);
	}
}

/** The fields of the input of `useCase`, written in place or a blueprint. */
function inputOf(useCase: Decl, scope: Scope): Readonly<Record<string, Field>> {
	const { input } = useCase.spec;
	if (typeof input === "string") {
		const decl = scope.decls.get(input);
		return (decl && fieldsOfDecl(decl)) ?? {};
	}
	return isObject(input) ? (parseFields(input.fields, [], []) ?? {}) : {};
}

/**
 * `optional_bound`: an end of a range, or the value of a `not`, that is an
 * optional key of the input. A missing value matches nothing, so a call that
 * leaves it out finds no row, where its author most likely meant a range open
 * on that side, or no condition. Only for a
 * step that always runs: one under a condition may have checked it.
 */
export function optionalBoundsOf(scope: Scope): SpecIssue[] {
	const warnings: SpecIssue[] = [];
	for (const useCase of scope.decls.values()) {
		if (useCase.kind !== "useCase" || useCase.via !== undefined) continue;
		const input = inputOf(useCase, scope);
		const present = new Set<unknown>();
		for (const { step, path } of everyStepOf(useCase.spec.implementation)) {
			if (step.ensure === "exists") present.add(step.value);
			if (path.length > 2 || step.when !== undefined) continue;
			if (typeof step.find !== "string") continue;
			const argument = queryAt(step.find.split(".")[1] ?? "");
			const first = Array.isArray(step.args) ? step.args[argument] : undefined;
			if (!isObject(first)) continue;
			if (!isObject(first.where)) continue;
			const conditions = conditionsIn(first.where, []).flatMap(
				({ conditions, path }) =>
					Object.entries(conditions).map(([key, value]) => ({
						key,
						value,
						at: path,
					})),
			);
			for (const { key, value, at } of conditions) {
				if (!isObject(value)) continue;
				const names = Object.keys(value);
				const not = names.join() === "not";
				const text = isTextOperator(names);
				if (!not && !text && !names.every(isRangeName)) continue;
				for (const [name, bound] of Object.entries(value)) {
					const [, given = ""] = /^\$input\.(\w+)$/.exec(String(bound)) ?? [];
					const field = Object.hasOwn(input, given) ? input[given] : undefined;
					if (field === undefined || !mayLack(field, scope)) continue;
					if (present.has(bound)) continue;
					warnings.push({
						path: [
							"useCases",
							useCase.name,
							"implementation",
							...path,
							"args",
							argument,
							"where",
							...at,
							key,
							name,
						],
						code: "optional_bound",
						message: `"$input.${given}" is optional, and a missing value matches nothing: without it "${useCase.name}" finds no row, and not ${not || text ? "all of them" : "a range open on that side"}. ${not ? "Require it, or ask without this condition in a step for that case." : text ? `Require it, or use the standard "list" with "search": ["${key}"], which asks nothing when the call leaves it out.` : `Require it, or use the standard "list" with "filter": [{ "key": "${key}", "range": true }], which leaves out what the call does not give.`}`,
					});
				}
			}
		}
	}
	return warnings;
}
